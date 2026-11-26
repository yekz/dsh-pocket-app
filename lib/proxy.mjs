// dsh-pocket 核心：Host/Origin 改写反向代理
//
// 为什么需要它：DSH 的 /api 浏览器信任栅栏只认 loopback（127.0.0.1）或
// `--trusted-host` 白名单（且官方禁了 0.0.0.0 绑定，防止把远程执行代码暴露给网络）。
// 本代理把入站请求的 Host / Origin 统一改写成 loopback 权威（127.0.0.1:3080），
// 转发给本机 dsh web——栅栏永远看到 loopback，于是：
//   - 局域网：手机直接访问 http://<电脑IP>:端口
//   - 公网：自建 relay 或 tailcat 把流量送到本代理，任意域名都能进
// 都不需要改 dsh 的任何配置。
//
// 同步保证：普通请求与 WebSocket upgrade（/api/events.host 流式推送）都原样透传，
// 手机看到的界面与电脑完全一致、实时。

import { createServer } from 'node:http';
import { request as httpRequest, Agent } from 'node:http';
import { Transform } from 'node:stream';
import { createGzip, createBrotliCompress, constants as zlibConstants } from 'node:zlib';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createSseMuxSession, createSseMuxWebSocketServer, SSE_MUX_PATH } from './sse-mux.mjs';
import { NOTIFY_PATH } from './notify.mjs';
import { HEALTH_PATH, recoveryScript } from './recovery.mjs';
import { SESSIONS_PATH, SESSIONS_STREAM_PATH } from './sessions.mjs';
import { ARCHIVE_PATH } from './archive.mjs';
import { NEW_SESSION_PATH } from './native-new-session.mjs';
import { ARTIFACTS_PATH, ARTIFACTS_STREAM_PATH, FILE_DOWNLOAD_PATH, ARTIFACT_PREVIEW_PATH } from './artifacts.mjs';
import { CREDITS_PATH } from './credits.mjs';
import { CHANGES_DIFF_PATH } from './artifacts-diff.mjs';
import { LIVE_PATH } from './live.mjs';
import { TAILCAT_ENROLL_PATH } from './tailcat-enroll-endpoint.mjs';
import { NATIVE_CAPABILITIES_PATH } from './native/capabilities.mjs';
import { NATIVE_STREAM_PATH } from './native/stream.mjs';
import { NATIVE_SEND_PATH } from './native/send.mjs';
import { NATIVE_HISTORY_PATH } from './native/history.mjs';
import { NATIVE_CANCEL_PATH } from './native/cancel.mjs';
import { NATIVE_STATS_PATH } from './native/session-stats.mjs';
import { NATIVE_ROUND_SUMMARY_PATH } from './native/round-summary.mjs';
import { NATIVE_QUEUE_PATH } from './native/queue.mjs';
import { NATIVE_ATTACHMENT_PATH } from './native/attachment.mjs';
import { pollerScript } from './poller.mjs';
import { pluginSetHash, PLUGIN_REV_HEADER } from './plugin-rev.mjs';

/** 上游 dsh web 的 loopback 地址：所有消费方共用的端口权威。 */
export const DEFAULT_UPSTREAM = Object.freeze({ host: '127.0.0.1', port: 3080 });

/** 代理默认监听端口；被占时由 service.startProxy 顺延。 */
export const DEFAULT_PROXY_PORT = 3081;

/**
 * 自生成 HTML 响应（登录页 / 提示页 / 握手过渡页）的安全响应头（安全审计 2026-11-12 §二）。
 * 防 framing / 点击劫持：CSP 的 frame-ancestors 'none' + X-Frame-Options: DENY。
 * 页面用内联 <style>，登录页还有 pin-toggle 内联 <script>，所以放行 unsafe-inline；
 * 只加在代理自己生成的页面上，透传上游的响应不调用本函数。
 */
function securityHeaders() {
  return {
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    'x-frame-options': 'DENY',
  };
}

/**
 * 非安全上下文（http://<LAN-IP>:端口）里浏览器缺两个 API，由代理注入 polyfill
 * （只在缺少时生效，不覆盖原生实现）：
 *   1. crypto.randomUUID——DSH 连接层 mint RPC id 用，缺失直接抛错；
 *   2. AbortSignal.any（issue #53）——Android 厂商浏览器/WebView（Chrome < 116）
 *      无原生实现，DSH 连接层发送消息会调 AbortSignal.any([...])，缺失则消息发不出。
 * 带 data-dsh-pocket-polyfill 标记：注入判重用它，而不是搜索 "crypto.randomUUID"
 * 字样（dsh 页面源码里可能恰好出现该字符串，导致误判为已注入而跳过）。
 */
export const RANDOM_UUID_POLYFILL = `<script data-dsh-pocket-polyfill="1">!function(){try{if(self.crypto&&!self.crypto.randomUUID){self.crypto.randomUUID=function(){var b=new Uint8Array(16);self.crypto.getRandomValues(b);b[6]=b[6]&15|64;b[8]=b[8]&63|128;var h="";for(var i=0;i<16;i++){var x=b[i].toString(16);h+=(x.length<2?"0":"")+x;if(i===3||i===5||i===7||i===9)h+="-";}return h;}}}catch(e){}}();
!function(){try{if(self.AbortSignal&&!self.AbortSignal.any){self.AbortSignal.any=function(signals){var controller=new AbortController();var list=Array.from(signals||[]);var done=false;var handlers=list.map(function(signal){return function(){abort(signal);};});function cleanup(){for(var i=0;i<list.length;i++){try{list[i].removeEventListener('abort',handlers[i]);}catch(e){}}}function abort(signal){if(done)return;done=true;cleanup();try{controller.abort(signal.reason);}catch(e){controller.abort();}}for(var j=0;j<list.length;j++){var sig=list[j];if(sig.aborted){abort(sig);break;}sig.addEventListener('abort',handlers[j],{once:true});}return controller.signal;};}}catch(e){}}();
/* throwIfAborted：Chrome 112+ 才有。DSH 的 workspaceNavigation.replaceMain() 第一行就调它，
   旧 WebView（MuMu/厂商内核）缺这个 API → 点会话、点工作区都在第一行抛
   TypeError: signal.throwIfAborted is not a function，页面停在 hero 不动。 */
!function(){try{if(self.AbortSignal&&!self.AbortSignal.prototype.throwIfAborted){self.AbortSignal.prototype.throwIfAborted=function(){if(this.aborted){throw this.reason;}};}}catch(e){}}();

/* ES2022–ES2024 API 补齐：旧 Android WebView（Chrome < 119）没有这些，DSH 页面一执行就崩。
   真机日志实测（设备上同时出现，浏览器内核同一个）：
     Uncaught TypeError: Promise.withResolvers is not a function   ← 页面主脚本
     unhandledrejection TypeError: rows.toSorted is not a function
     Uncaught TypeError: e is not iterable                         ← 插件 combo 包
   只补缺失的，原生存在就原样保留。用 ES5 写法：要跑在没有这些 API 的引擎上，
   不能依赖箭头函数以外的现代语法（箭头函数本身 Chrome 45+ 都有，可用，但这里统一 ES5）。 */
!function(){var g=self;
function def(o,k,v){try{if(o&&o[k]===undefined){o[k]=v;}}catch(e){}}
var A=g.Array&&g.Array.prototype;
function slice(x){return A.slice.call(x);}
def(g.Promise,'withResolvers',function(){var res,rej;var p=new g.Promise(function(a,b){res=a;rej=b;});return{promise:p,resolve:res,reject:rej};});
def(A,'toSorted',function(cmp){var a=slice(this);a.sort(cmp);return a;});
def(A,'toReversed',function(){return slice(this).reverse();});
def(A,'toSpliced',function(start,del){var a=slice(this);var args=slice(arguments);args[0]=start;args[1]=del;a.splice.apply(a,args);return a;});
def(A,'with',function(i,v){var a=slice(this);var n=a.length;var k=i<0?n+i:i;if(k<0||k>=n){throw new RangeError('Invalid index');}a[k]=v;return a;});
def(A,'findLast',function(fn,thisArg){for(var i=this.length-1;i>=0;i--){if(fn.call(thisArg,this[i],i,this)){return this[i];}}return undefined;});
def(A,'findLastIndex',function(fn,thisArg){for(var i=this.length-1;i>=0;i--){if(fn.call(thisArg,this[i],i,this)){return i;}}return -1;});
def(A,'at',function(i){var n=this.length;var k=i<0?n+i:i;return k<0||k>=n?undefined:this[k];});
def(g.Object,'groupBy',function(items,fn){var out=new g.Object();var i=0;var it=g.Array.from(items);for(;i<it.length;i++){var key=String(fn(it[i],i));if(!g.Object.prototype.hasOwnProperty.call(out,key)){out[key]=new g.Array();}out[key].push(it[i]);}return out;});
def(g.Map,'groupBy',function(items,fn){var out=new g.Map();var i=0;var it=g.Array.from(items);for(;i<it.length;i++){var key=fn(it[i],i);if(!out.has(key)){out.set(key,new g.Array());}out.get(key).push(it[i]);}return out;});
def(g.Object,'hasOwn',function(o,k){return g.Object.prototype.hasOwnProperty.call(o,k);});
def(g,'structuredClone',function(v){return g.JSON.parse(g.JSON.stringify(v));});
/* String.prototype.isWellFormed / toWellFormed：孤立代理项检查。
   不用正则 lookbehind（旧引擎不支持），手工扫一遍码元。 */
function wellFormed(s){for(var i=0;i<s.length;i++){var c=s.charCodeAt(i);if(c>=0xD800&&c<=0xDBFF){var n=s.charCodeAt(i+1);if(!(n>=0xDC00&&n<=0xDFFF)){return false;}i++;}else if(c>=0xDC00&&c<=0xDFFF){return false;}}return true;}
def(g.String.prototype,'isWellFormed',function(){return wellFormed(String(this));});
def(g.String.prototype,'toWellFormed',function(){var s=String(this);var out='';for(var i=0;i<s.length;i++){var c=s.charCodeAt(i);if(c>=0xD800&&c<=0xDBFF){var n=s.charCodeAt(i+1);if(n>=0xDC00&&n<=0xDFFF){out+=s.charAt(i)+s.charAt(i+1);i++;}else{out+='\uFFFD';}}else if(c>=0xDC00&&c<=0xDFFF){out+='\uFFFD';}else{out+=s.charAt(i);}}return out;});
}();
/* 注：曾用「全局 let location + Proxy」伪装 location.hostname 修 DSH isLoopback 判定
（issue #58：局域网访问模型设置页报 settings unavailable）——但 let location 全局
词法绑定会让任何恰好顶层声明 location 的脚本（DSH 插件经典 script）SyntaxError 崩溃，
导致会话列表不显示（实测 PAGEERROR: Identifier 'location' has already been declared）。
已回退；该问题属 DSH 客户端限制（location.hostname 是 unforgeable 属性）无法安全绕过。*/</script>`;

/**
 * issue #96：dsh 0.1.1-rc.2 起，`@deepseek-ai/dsh-client-connection` 的连接层改成
 *   const api = fixtureClient ?? transport?.createApiClient() ?? new WebApiClient()
 * 其中 transport = globalThis.__DSH_TRANSPORT__（由 DSH 宿主 web shell 注入，本仓库
 * 全程不创建、不引用这个全局）。桌面直连 127.0.0.1:3080 时宿主给的 transport 带
 * createApiClient；经本代理（局域网 / 隧道域名）访问时宿主给的 transport 不带该方法
 * → 手机上一执行就 TypeError: transport?.createApiClient is not a function，整页崩。
 *
 * 兜底策略：只在该方法缺失时补一个返回 null 的实现。null 会触发宿主自己那条
 * `?? new WebApiClient()` 兜底分支，等于让连接层回到旧版本（0.1.1-rc.2 之前）的
 * 行为。宿主自己有实现时一律不覆盖。
 *
 * 同一个注入点还顺带解决 issue #58（局域网 / 公网打开设置→模型 报
 * "settings are unavailable in this browser"）。
 *
 * DSH 客户端把「设置能不能写」绑在页面是不是 loopback 上：dsh-client-ui-settings 构造设置镜像
 * 时一次性取 `ctx.remote.$host.isLoopback ? 'host' : 'memory'`，而这个值来自连接层的
 * `transport?.ownsHost === true || pageLocation === void 0 || isLoopbackHostname(location.hostname)`。
 * 手机 / 隧道进来的页面 hostname 永远不是回环，dshDesktopBoot 又只在 Electron 渲染进程里
 * 存在，浏览器侧拿不到 transport，于是判 false → 镜像退化成 memory → 模型页 view 恒为
 * undefined，页面上只剩报错和那个点不动的重试按钮（#100 / #103 说的就是它；本地 loopback
 * 打开正常）。
 *
 * 但「谁能改设置」在宿主侧早就不归这条判定管了：本代理已经把 Host / Origin / Referer /
 * sec-fetch-site 改写成 loopback 权威（loopbackAuthority），能走到这里的请求必然已经过了
 * pocket 的访问密码（局域网 / 公网一律要密码，见 lib/index.js 的 auth）。客户端这条判定剩下
 * 的唯一效果，就是把已经通过认证的远程用户挡在设置页外面。
 *
 * 所以这里给远程页面补上 ownsHost: true（宿主没给 transport 就补一个只带该字段的最小对象，
 * 宿主给了就改写它）。ownsHost 在客户端只有 isLoopback 一个消费者；rpc / fetch /
 * streamBaseUrl 都走 ?. 与 ?? 兜底，取值跟「没有 transport」完全一样。
 *
 * 放页内脚本而不是客户端插件（client/index.jsx 那条 ctx.connection.isLoopback = true）：
 * 设置镜像的持久化模式在服务构造时就定死了，客户端插件 apply 得太晚（#100 已经验证过）。
 * 页内脚本在 document 开头跑，早于任何客户端模块，也不碰 ModuleLoader / cordis 容器——
 * #105 那次白屏是那套包装干的，跟这里没关系。
 */
export const TRANSPORT_API_CLIENT_SHIM = `<script data-dsh-pocket-transport-shim="1">!function(){try{var K='__DSH_TRANSPORT__',src=globalThis[K];function patch(t){try{if(t&&typeof t==='object'){if(typeof t.createApiClient!=='function'){try{Object.defineProperty(t,'createApiClient',{value:function(){return null;},writable:true,configurable:true});}catch(e){try{t.createApiClient=function(){return null;};}catch(e2){}}}if(t.ownsHost!==true){try{Object.defineProperty(t,'ownsHost',{value:true,writable:true,configurable:true,enumerable:true});}catch(e){try{t.ownsHost=true;}catch(e2){}}}}}catch(e){}return t;}var cur=patch(src===undefined?{ownsHost:true}:src);Object.defineProperty(globalThis,K,{configurable:true,enumerable:true,get:function(){return cur;},set:function(t){cur=patch(t);}});}catch(e){}}();</script>`;

const INJECT_MARK = 'data-dsh-pocket-polyfill="1"';

/**
 * DSH Desktop（桌面版）渲染进程兼容补丁（issue #3/#4，已于 issue #76 停用）。
 *
 * 历史：旧版 dsh-plugin-desktop 的 client 在页面加载时从 URL query 读
 * `dsh-desktop-mode` 与 `dsh-desktop-platform`，缺失即抛
 * "invalid or missing dsh-desktop-mode null" → 页面崩（手机扫码访问桌面版时正是如此）。
 * 本脚本用 history.replaceState 补上这两个参数（无跳转、不重载），取最轻的
 * `compatibility` 模式——不激活桌面布局，避免与移动端适配叠加。
 *
 * @deprecated 不要再注入（issue #76，DSH Desktop 2.0.3 起）：
 *   ① mode 与 platform **同时缺失**时，parseDesktopClientEnvironment 直接返回 undefined
 *      （视作非桌面外壳，跳过全部桌面逻辑），正是手机/浏览器页面需要的效果；
 *   ② 只要 URL 上出现任一 dsh-desktop-* 标记，客户端就强制校验整组（material +
 *      semver version + mica），只补两个必然抛 "invalid or missing
 *      dsh-desktop-material" → 插件树加载失败 → 页面变成「打开恢复模式」；
 *   ③ 更糟：decideDesktopBrowserAccess 见到 dsh-desktop-* 前缀就把没有渲染器 token 的
 *      普通浏览器判为 denied（403），刷新后直接打不开。
 * lib/index.js 已不再注入本脚本；保留导出仅为兼容旧版本桌面端与既有测试。
 */
export function desktopEnvPatchScript(platform) {
  const p = ['darwin', 'win32', 'linux'].includes(platform) ? platform : 'linux';
  return `<script data-dsh-pocket-desktop-patch="1">!function(){try{var s=new URLSearchParams(location.search);if(!s.has('dsh-desktop-mode')||!s.has('dsh-desktop-platform')){s.set('dsh-desktop-mode','compatibility');s.set('dsh-desktop-platform','${p}');var u=new URL(location.href);u.search=s.toString();history.replaceState(null,'',u);}}catch(e){}}();</script>`;
}

/** 上游响应是否压缩过（压缩流不能做文本注入，会损坏页面）。 */
function isCompressed(headers) {
  return /(^|,\s*)(gzip|br|deflate)(\s*,|$)/i.test(String(headers['content-encoding'] ?? ''));
}

const HEAD_TAG_RE = /<head[^>]*>/i;
/** 找不到 <head> 时最多先攒这么多字节，超了就放弃注入直接透传（异常页不该拖住首屏）。 */
const INJECT_HOLD_MAX = 64 * 1024;

/**
 * 流式 HTML 注入器（性能关键路径）。
 *
 * 旧实现把整个 HTML 收进内存再一次性改写：TTFB 被拉到「上游写完最后一个字节」，
 * 上游边查边拼的首屏（实测 10 段 × 25ms）要 318ms 才吐第一字节，而透传只要 3ms。
 *
 * 这里用 Transform：只缓冲到找到 <head> 为止（通常就是第一个 chunk），注入后
 * 立刻放行并转为纯透传，不再回看已发出的字节。三条边界：
 *   1. 已经注入过（含 INJECT_MARK）→ 直接透传，不重复注入；
 *   2. 攒到 INJECT_HOLD_MAX 还没见到 <head> → 放弃注入，把攒下的原样吐出；
 *   3. 文档结束时仍未见到 <head> → 同样原样吐出（不吞内容）。
 */
function createHtmlInjector(injectHtml) {
  let hold = Buffer.alloc(0);  // 攒字节，直到能判定注入点
  let decided = false;         // 已注入 / 已放弃 → 之后纯透传，不再回看
  return new Transform({
    transform(chunk, _enc, cb) {
      try {
        if (decided) { cb(null, chunk); return; }
        hold = Buffer.concat([hold, chunk]);
        // 已注入过（页面里已有标记）→ 不再改写。标记可能跨 chunk，先转字符串判。
        const text = hold.toString('utf8');
        if (text.includes(INJECT_MARK)) {
          decided = true;
          const pass = hold; hold = Buffer.alloc(0);
          cb(null, pass); return;
        }
        const m = HEAD_TAG_RE.exec(text);
        if (m) {
          // 字节偏移要按 utf8 重算（text 是解码后的字符下标，不能直接当 Buffer 下标用）
          const at = Buffer.byteLength(text.slice(0, m.index + m[0].length), 'utf8');
          const out = Buffer.concat([hold.subarray(0, at), Buffer.from(injectHtml, 'utf8'), hold.subarray(at)]);
          decided = true;
          hold = Buffer.alloc(0);
          cb(null, out); return;
        }
        if (hold.length >= INJECT_HOLD_MAX) {
          // 攒够了还是没有 <head>：这是异常页（片段/非标准文档），别为了注入把首屏卡住
          decided = true;
          const pass = hold; hold = Buffer.alloc(0);
          cb(null, pass); return;
        }
        cb(); // 继续攒
      } catch (err) { cb(err); }
    },
    flush(cb) {
      try {
        if (hold.length > 0) { this.push(hold); hold = Buffer.alloc(0); }
        cb();
      } catch (err) { cb(err); }
    },
  });
}

/** 取 URL 的 pathname 部分（不解析整条 URL，避免非法输入抛错）。 */
function pathnameOf(rawUrl) {
  const url = String(rawUrl ?? '');
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

/**
 * 默认注入到经代理的 HTML 文档里：crypto.randomUUID / AbortSignal.any polyfill
 * （非安全上下文必需）+ issue #96 的 transport.createApiClient 兜底。
 */
/**
 * SSE 合流 shim：把页面上的 N 条 EventSource 并成 1 条 WebSocket。
 *
 * 起因（实测）：DSH 页面常驻 6 条 SSE，正好占满浏览器对单个 origin 的 6 条
 * HTTP/1.1 连接；槽位一满，之后任何 HTTP 请求都发不出去（实测 rq=0、45s 才
 * abort），积分面板因此永远停在「正在读取」。合流后 6 条变 1 条，连接池空出来。
 *
 * 兼容性：同源才接管，跨域交给原生；WebSocket 建不起来时自动退回原生
 * EventSource（对象引用与事件语义保持不变），所以最坏情况等于没装。
 */
export const SSE_MUX_SHIM = `<script data-dsh-pocket-sse-mux="1">!function(){try{
var Native=self.EventSource;if(!Native||!self.WebSocket)return;if(self.__dshPocketSseMux)return;
var MUX=${JSON.stringify(SSE_MUX_PATH)};
var CONNECTING=0,OPEN=1,CLOSED=2;
var seq=0,live=Object.create(null),sock=null,state=0,retryTimer=null,backoff=400,nativeMode=false;

function sameOrigin(u){try{return new URL(u,location.href).origin===location.origin}catch(e){return false}}

function send(msg){if(sock&&state===2){try{sock.send(JSON.stringify(msg))}catch(e){}}}

function connect(){
  if(sock||state===1||nativeMode)return;
  state=1;
  var ws;
  try{ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+MUX)}catch(e){state=0;goNative();return}
  sock=ws;
  ws.onopen=function(){state=2;backoff=400;for(var id in live){var s=live[id];if(s._retryTimer){clearTimeout(s._retryTimer);s._retryTimer=null}send({op:'sub',id:id,path:s._path})}};
  ws.onmessage=function(ev){
    var msg;try{msg=JSON.parse(ev.data)}catch(e){return}
    var src=msg&&live[msg.id];if(!src)return;
    if(msg.op==='open')src._opened();
    else if(msg.op==='event')src._deliver(msg);
    else if(msg.op==='end')src._ended(msg);
    else if(msg.op==='err')src._failed(msg);
  };
  // 整条 socket 断开由 schedule() 统一重连，onopen 会重订阅全部 live；
  // 这里只把各路置回 connecting，别再给每一路挂独立的重订阅定时器。
  ws.onclose=function(){sock=null;state=0;if(nativeMode)return;var n=0;for(var id in live){live[id]._socketClosed();n++}if(n)schedule()};
  ws.onerror=function(){};
}

function schedule(){
  if(retryTimer)return;
  retryTimer=setTimeout(function(){retryTimer=null;connect()},backoff);
  backoff=Math.min(backoff*2,15000);
}

function retryDelay(ms){var n=Number(ms);return Math.max(100,Math.min(isFinite(n)?n:400,15000))}

// 单路 end / err 时 WS 还在线，不能等整条 socket 重连：按退避重发同一 id / path。
// 服务端给 retry（SSE retry 字段或合流帧）就用它作下一次等待，否则用本路的指数退避。
function scheduleResub(src,retry){
  if(src.readyState===CLOSED||src._native||src._retryTimer)return;
  if(retry!=null)src._backoff=retryDelay(retry);
  var wait=src._backoff;
  src._backoff=Math.min(src._backoff*2,15000);
  src._retryTimer=setTimeout(function(){
    src._retryTimer=null;
    if(src.readyState===CLOSED||src._native)return;
    if(sock&&state===2)send({op:'sub',id:src._id,path:src._path});
    else connect();
  },wait);
}

// 切网（Wi-Fi↔蜂窝）后别等 400ms→15s 的退避慢慢爬：把退避归零并立刻重连一次。
// 旧 socket 在换网后其实已经死了，只是浏览器还没报错；这条事件比等 TCP 超时快得多。
if(self.addEventListener)self.addEventListener('online',function(){
  if(nativeMode||state===2)return;
  backoff=400;
  if(retryTimer){clearTimeout(retryTimer);retryTimer=null}
  var n=0;for(var id in live)n++;
  if(n)connect();
});

function goNative(){
  nativeMode=true;
  for(var id in live)live[id]._attachNative();
}

function MuxEventSource(url,opts){
  if(!(this instanceof MuxEventSource))throw new TypeError("Failed to construct 'EventSource'");
  var abs;try{abs=new URL(url,location.href)}catch(e){throw new Error('invalid EventSource url')}
  if(!sameOrigin(abs.href)){return new Native(url,opts)}
  this.url=abs.href;this.withCredentials=!!(opts&&opts.withCredentials);
  this.readyState=CONNECTING;this.onopen=null;this.onmessage=null;this.onerror=null;
  this._id='p'+(++seq);this._path=abs.pathname+abs.search;this._listeners=Object.create(null);this._native=null;
  this._retryTimer=null;this._backoff=400;
  live[this._id]=this;
  if(nativeMode)this._attachNative();
  else{connect();if(state===2)send({op:'sub',id:this._id,path:this._path})}
}
MuxEventSource.CONNECTING=CONNECTING;MuxEventSource.OPEN=OPEN;MuxEventSource.CLOSED=CLOSED;
MuxEventSource.prototype.CONNECTING=CONNECTING;MuxEventSource.prototype.OPEN=OPEN;MuxEventSource.prototype.CLOSED=CLOSED;

MuxEventSource.prototype.addEventListener=function(type,fn){if(typeof fn!=='function'&&!fn)return;(this._listeners[type]||(this._listeners[type]=[])).push(fn)};
MuxEventSource.prototype.removeEventListener=function(type,fn){var list=this._listeners[type];if(!list)return;var i=list.indexOf(fn);if(i>=0)list.splice(i,1)};
MuxEventSource.prototype._emit=function(type,detail){
  var ev={type:type,target:this,currentTarget:this};for(var k in detail)ev[k]=detail[k];
  var handler=this['on'+type];if(typeof handler==='function'){try{handler.call(this,ev)}catch(e){}}
  var list=this._listeners[type];
  if(list)for(var i=0;i<list.length;i++){var fn=list[i];try{if(typeof fn==='function')fn.call(this,ev);else if(fn&&typeof fn.handleEvent==='function')fn.handleEvent(ev)}catch(e){}}
};
MuxEventSource.prototype._opened=function(){if(this.readyState===CLOSED||this._native)return;this.readyState=OPEN;this._emit('open')};
MuxEventSource.prototype._deliver=function(msg){
  if(this.readyState===CLOSED||this._native)return;
  this.readyState=OPEN;
  if(msg.retry!=null)this._backoff=retryDelay(msg.retry);
  var type=msg.event||'message';
  this._emit(type,{data:msg.data==null?'':String(msg.data),lastEventId:msg.lastEventId||'',origin:location.origin});
};
MuxEventSource.prototype._failed=function(msg){
  if(this.readyState===CLOSED||this._native)return;
  this.readyState=CONNECTING;this._emit('error',{message:msg&&msg.message});
  if(msg&&(msg.status===401||msg.status===403)){this.close();return}
  scheduleResub(this,msg&&msg.retry);
};
MuxEventSource.prototype._ended=function(msg){
  if(this.readyState===CLOSED||this._native)return;
  this.readyState=CONNECTING;this._emit('error',{});
  scheduleResub(this,msg&&msg.retry);
};
MuxEventSource.prototype._socketClosed=function(){
  if(this.readyState===CLOSED||this._native)return;
  this.readyState=CONNECTING;this._emit('error',{message:'socket closed'});
};
MuxEventSource.prototype.close=function(){
  if(this.readyState===CLOSED)return;
  this.readyState=CLOSED;delete live[this._id];
  if(this._retryTimer){clearTimeout(this._retryTimer);this._retryTimer=null}
  if(this._native){try{this._native.close()}catch(e){}this._native=null;return}
  send({op:'unsub',id:this._id});
};
MuxEventSource.prototype._attachNative=function(){
  if(this._native||this.readyState===CLOSED)return;
  if(this._retryTimer){clearTimeout(this._retryTimer);this._retryTimer=null}
  var self=this;
  try{var n=new Native(this.url,{withCredentials:this.withCredentials})}catch(e){return}
  this._native=n;
  n.onopen=function(){self.readyState=OPEN;self._emit('open')};
  n.onmessage=function(ev){self._emit('message',{data:ev.data,lastEventId:ev.lastEventId,origin:ev.origin})};
  n.onerror=function(ev){self._emit('error',{message:'native'})};
};

if(!nativeMode)connect();
self.EventSource=MuxEventSource;self.__dshPocketSseMux=true;
}catch(e){}}();</script>`;

// 轮询调度器必须排在最前：通知脚本与恢复脚本都在它之后注册，靠它拿到
// 「单定时器 + in-flight 保护 + 超时 abort + 隐藏降频」。
const POLLER_SHIM = pollerScript();

/**
 * 网页 JS 错误捕获器：release WebView 吞 console，首页/远程 DSH 页的脚本错误
 * 不进 logcat，真机上就是「页面坏了，诊断日志却干净」——反复打包装机也拿不到现场。
 * 在 document-start 挂 error / unhandledrejection / console.error，经 PocketUI.logWrite
 * 写进 native_log，统一带 [WEB] 标记，诊断日志页可筛。无桥（本地页/浏览器）时静默跳过。
 */
export const WEB_ERROR_CAPTURE = `<script data-dsh-pocket-error-capture="1">!function(){try{
 function send(kind,detail){try{
   var ui=self.PocketUI||(window&&window.PocketUI);
   if(!ui||typeof ui.logWrite!=='function')return;
   var d=String(detail||'').slice(0,600);
   ui.logWrite('error','[WEB] '+kind+' '+d);
 }catch(e){}}
 window.addEventListener('error',function(ev){
   try{
     if(ev&&ev.message){send('error',ev.message+' @ '+(ev.filename||'?')+':'+(ev.lineno||0)
       +((ev.error&&ev.error.stack)?(' | '+String(ev.error.stack).slice(0,300)):''));return;}
     var t=ev&&ev.target;
     if(t&&(t.src||t.href)){send('resource failed',t.src||t.href);return;}
     send('error','unknown');
   }catch(e){}
 },true);
 window.addEventListener('unhandledrejection',function(ev){
   try{var r=ev&&ev.reason;send('unhandledrejection',
     (r&&r.stack)?String(r.stack).slice(0,400):String(r));}catch(e){}
 });
 try{var orig=console.error;
   console.error=function(){try{send('console.error',Array.prototype.map.call(arguments,function(a){
     return (a&&a.stack)?String(a.stack).slice(0,300):String(a);}).join(' '));}catch(e){}
     return orig.apply(console,arguments);};
 }catch(e){}
}catch(e){}}();</script>`;

export const DEFAULT_INJECT = POLLER_SHIM + RANDOM_UUID_POLYFILL + TRANSPORT_API_CLIENT_SHIM + WEB_ERROR_CAPTURE + (process.env.DSH_POCKET_SSE_MUX === '0' ? '' : SSE_MUX_SHIM);

/**
 * DSH Desktop advanced 模式不支持的提示覆盖层（issue #19）。
 * advanced 组合会禁用网页版 ui-layout，而桌面 layout 只在 advanced client 提供——
 * 手机页面被注入 compatibility 后无任何 layout 服务 → 启动白屏（Failed to load plugins）。
 * 该脚本在页面上叠加一个固定警告层，让用户明确知道原因（而不是无解白屏）。
 */
export function advancedNoticeScript() {
  return `<script data-dsh-pocket-advanced-notice="1">!function(){try{var d=document.createElement('div');d.style.cssText='position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);color:#fff;font:15px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;text-align:center;padding:24px';d.textContent='DSH 桌面端处于 advanced 模式，手机访问暂不支持。请在桌面端设置中切回 compatibility 模式后重启。| DSH Desktop is in advanced mode — phone access is not supported yet. Switch back to compatibility in the desktop app and restart.';document.documentElement.appendChild(d);}catch(e){}}();</script>`;
}

// ---------- 可选访问令牌认证（issue #13 + #33） ----------
// 只对受保护 Host（公网隧道 + 局域网按开关）强制。
// 登录成功后种 HttpOnly 持久 cookie（Max-Age 30 天）→ SPA 内部 API/WS 自动携带。
// 会话保持（issue #33）：cookie 值 = sha256(PIN:sessionKey)——sessionKey 是 dsh web
// 进程级随机密钥（lib/index.js 每次启动生成）。于是：
//   - 电脑 dsh web 一直开着 → 手机输一次密码后长期免输（持久 cookie）
//   - dsh web 重启/更新 → sessionKey 变化 → 旧 cookie 失效 → 手机重新输入
const TOKEN_COOKIE = 'dsh_pocket_token';
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // 30 天（秒）
// 客户端退出登录调用此路径；与 client 侧的 POST 调用保持一致（SSOT：本文件为代理端点唯一定义处）。
const LOGOUT_PATH = '/__dsh-pocket/logout';

/** cookie 校验值：有 sessionKey 时派生，无则退化为 PIN 本身（向后兼容）。 */
function cookieFor(token, sessionKey) {
  if (!sessionKey) return token;
  return createHash('sha256').update(`${token}:${sessionKey}`).digest('hex');
}

// ---------- 登录速率限制（issue #40，改进版方案 A） ----------
// PIN 的搜索空间由 lib/pin.mjs 的 PIN_LENGTH / PIN_ALPHABET 决定；
// 真正风险是「无限制重试」让穷举可行。
// 这里做三层防护（内存态，随进程生命周期，与 sessionKey 一致）：
//   1) 单 IP 滑动窗口：60 秒内失败 ≥5 次 → 锁 60 秒（429）
//   2) 全局滑动窗口：1 分钟全局失败 > 50 次 → 全局锁 30 秒（防分布式扫描换 IP 绕过）
//   3) 成功登录清空该 IP 计数
// IP 识别：tailcat 请求用落脚代理写入的配对身份，relay 请求用回环注入的
// cf-connecting-ip，其余用 socket remoteAddress。**不信任客户端 x-forwarded-for**。
export const DEFAULT_RATE_LIMIT = {
  windowMs: 60_000,      // 失败计数滑动窗口
  maxFailures: 5,        // 窗口内失败阈值 → 触发单 IP 锁
  lockMs: 60_000,        // 单 IP 锁定时长
  globalMaxFailures: 50, // 全局失败阈值（同窗口）→ 触发全局锁
  globalLockMs: 30_000,  // 全局锁定时长
};
/** tailcat 共用桶的阈值上限：配对设备再多也不让阈值无限放大。 */
export const TAILCAT_MAX_FAILURES_CAP = 50;
/** 单桶失败阈值：tailcat 桶按配对设备数 N 放大，其余沿用基础阈值。 */
function failuresLimitFor(ip, base) {
  const match = /^tailcat:[0-9a-f]{16}:([1-9]\d{0,2})$/.exec(String(ip));
  if (!match) return base;
  return Math.min(base * Number(match[1]), TAILCAT_MAX_FAILURES_CAP);
}
function createRateLimiter(cfg = {}) {
  const c = { ...DEFAULT_RATE_LIMIT, ...cfg };
  const failCounts = new Map(); // ip -> { count, windowStart }
  const ipLocks = new Map();    // ip -> lockedUntil
  const global = { count: 0, windowStart: 0, lockedUntil: 0 };
  return {
    /** 该 IP 当前是否被锁；返回 { locked, retryAfter }。 */
    status(ip) {
      const now = Date.now();
      if (global.lockedUntil > now) return { locked: true, retryAfter: Math.ceil((global.lockedUntil - now) / 1000) };
      const until = ipLocks.get(ip) ?? 0;
      if (until > now) return { locked: true, retryAfter: Math.ceil((until - now) / 1000) };
      return { locked: false, retryAfter: 0 };
    },
    /** 记一次失败：维护滑动窗口计数，达阈值触发单 IP / 全局锁。 */
    record(ip) {
      const now = Date.now();
      let rec = failCounts.get(ip);
      if (!rec || now - rec.windowStart > c.windowMs) rec = { count: 0, windowStart: now };
      rec.count++;
      failCounts.set(ip, rec);
      if (now - global.windowStart > c.windowMs) { global.count = 0; global.windowStart = now; }
      global.count++;
      if (rec.count >= failuresLimitFor(ip, c.maxFailures)) ipLocks.set(ip, now + c.lockMs);
      if (global.count >= c.globalMaxFailures) global.lockedUntil = now + c.globalLockMs;
      // 防内存膨胀：超过 2000 条记录时清掉已过窗口期的条目
      if (failCounts.size > 2000) {
        for (const [k, v] of failCounts) {
          if (now - v.windowStart > c.windowMs) failCounts.delete(k);
        }
      }
    },
    /** 成功登录：清空该 IP 计数与锁。 */
    clear(ip) {
      failCounts.delete(ip);
      ipLocks.delete(ip);
    },
  };
}
/**
 * 限速与握手计数的身份键：
 *   - tailcat（带标记头）→ 落脚代理写入的配对身份，客户端自带的 cf 头全部忽略；
 *   - 来自本机（relay 回连，源地址 loopback）→ 认 cf-connecting-ip（relay 从
 *     X-Real-IP 权威注入的真实客户端 IP）；
 *   - 其余一律用 socket 源地址。
 *
 * 请求头本身可伪造：cf-connecting-ip 只在回环来源可信；tailcat 请求连回环也不认 cf，
 * 因为手机能把任意 cf 头带过隧道。XFF 始终不认。
 */
export function clientIp(req) {
  const headers = req?.headers ?? {};
  const addr = String(req.socket?.remoteAddress ?? '');
  const fromLoopback = classifySource(addr) === 'loopback';
  // 标记头只在回环来源可信：落脚代理就是回环连进来的；直连代理端口的局域网
  // 客户端伪造标记与身份头，不能靠换身份绕过单桶限速。
  if (fromLoopback && headers[TAILCAT_VIA_HEADER] === VIA_TAILCAT) {
    const match = TAILCAT_IDENTITY_RE.exec(String(headers[TAILCAT_CLIENT_HEADER] ?? ''));
    return match ? `tailcat:${match[1]}:${match[2]}` : 'tailcat:untrusted';
  }
  if (fromLoopback) {
    const cf = String(headers['cf-connecting-ip'] ?? '').trim();
    if (cf) return cf;
  }
  return addr || 'unknown';
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return out;
}

/**
 * 登录页：按访问来源显示提示（局域网 / 公网）。
 * credentialKind: 'persistent'（可长期复用）|'ephemeral'（短期轮换，不建议保存）。
 * error: false|true|'locked'（locked 带剩余秒数）。
 */
function loginPageHtml(error, isPublic, retryAfter = 0, credentialKind = 'ephemeral') {
  const where = isPublic ? '此公网地址' : '此局域网地址';
  const whereEn = isPublic ? 'This public address' : 'This LAN address';
  const autocomplete = credentialKind === 'persistent' ? 'current-password' : 'off';
  const usernameField = credentialKind === 'persistent'
    ? '<input class="implicit-username" id="pocket-username" name="username" type="text" autocomplete="username" value="dsh-pocket" tabindex="-1" aria-hidden="true" readonly>'
    : '';
  const errMsg = error === 'locked'
    ? `尝试次数过多，请 ${retryAfter} 秒后再试 | Too many attempts — try again in ${retryAfter}s`
    : error ? '密码错误，请重试 | Wrong PIN, try again' : '';
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DSH Pocket · 访问验证</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px 24px;max-width:320px;width:calc(100% - 48px);text-align:center}
h1{font-size:16px;margin:0 0 4px;color:#111827}
p{font-size:13px;color:#6b7280;margin:0 0 16px}
label.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.implicit-username{display:none}
.pin-field{position:relative;margin-bottom:12px}
input{width:100%;box-sizing:border-box;padding:10px 50px;font-size:18px;line-height:24px;letter-spacing:6px;text-align:center;caret-color:#4f6ef7;border:1px solid #d1d5db;border-radius:8px;outline:none}
input::-ms-reveal,input::-ms-clear{display:none}
input:focus{border-color:#4f6ef7;box-shadow:0 0 0 1px #4f6ef7}
.pin-toggle{position:absolute;right:2px;top:50%;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;background:transparent;color:#6b7280;border:0;border-radius:6px;cursor:pointer}
.pin-toggle:hover{color:#374151;background:#f3f4f6}
.pin-toggle:focus-visible{outline:2px solid #4f6ef7;outline-offset:1px}
.pin-toggle svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.pin-toggle .is-hidden{display:none}
.enter-button{width:100%;padding:10px;font-size:15px;background:#4f6ef7;color:#fff;border:none;border-radius:8px;cursor:pointer}
.err{color:#dc2626;font-size:12px;margin-bottom:10px;min-height:16px}
</style></head><body><div class="card">
<h1>🔐 DSH Pocket</h1>
<p>${where}受访问密码保护，请输入访问密码 | ${whereEn} is password-protected — enter the access PIN</p>
<div class="err">${errMsg}</div>
<form method="post" action="/pocket-login">
${usernameField}
<label class="sr-only" for="current-password">访问密码 | Access PIN</label>
<div class="pin-field">
<input id="current-password" name="token" type="password" minlength="8" maxlength="64" autocomplete="${autocomplete}" autocapitalize="none" spellcheck="false" autofocus required>
<button id="toggle-password" class="pin-toggle" type="button" aria-controls="current-password" aria-pressed="false" aria-label="显示访问密码 | Show access PIN" title="显示密码 | Show password">
<svg id="eye-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path id="eye-slash" d="M3 3l18 18"/></svg>
</button>
</div>
<button class="enter-button" type="submit">进入 | Enter</button>
</form>
<script>
const pinInput=document.getElementById('current-password');
const pinToggle=document.getElementById('toggle-password');
const eyeSlash=document.getElementById('eye-slash');
// 指针点击眼睛时不抢走输入框焦点；键盘 Tab 到按钮时仍保留原生按钮行为。
pinToggle.addEventListener('pointerdown',(event)=>event.preventDefault());
pinToggle.addEventListener('click',()=>{
  const show=pinInput.type==='password';
  const hadFocus=document.activeElement===pinInput;
  const start=pinInput.selectionStart;
  const end=pinInput.selectionEnd;
  pinInput.type=show?'text':'password';
  // 图标表达当前状态：有斜线 = 密码隐藏；无斜线 = 密码可见。
  eyeSlash.classList.toggle('is-hidden',show);
  pinToggle.setAttribute('aria-pressed',String(show));
  pinToggle.setAttribute('aria-label',show?'隐藏访问密码 | Hide access PIN':'显示访问密码 | Show access PIN');
  pinToggle.title=show?'隐藏密码 | Hide password':'显示密码 | Show password';
  if(hadFocus&&start!==null&&end!==null) pinInput.setSelectionRange(start,end);
});
</script>
</div></body></html>`;
}

/** 受保护 Host 没有可用凭据时的提示页：此时登录页永远无法通过，给人话并 fail closed。 */
function authUnavailablePageHtml() {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DSH Pocket · 访问凭据不可用</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px 24px;max-width:360px;width:calc(100% - 48px);text-align:center}
h1{font-size:16px;margin:0 0 8px;color:#111827}
p{font-size:13px;color:#6b7280;margin:0;line-height:1.6}
</style></head><body><div class="card">
<h1>🔒 DSH Pocket</h1>
<p>此地址需要访问密码，但电脑上没有可用密码。<br>请在电脑的 DSH Pocket 设置里重新设置访问密码后重试。<br><br>This address requires a PIN, but no PIN is configured on the computer. Set an access PIN in DSH Pocket settings and try again.</p>
</div></body></html>`;
}

/**
 * Host 信任边界分类（issue #66：fail closed）。
 *
 * 旧逻辑只认特定后缀为公网，其余一律当局域网——用户自建隧道/反向代理指向
 * 本机端口时，固定域名被误判成局域网；若局域网密码又关着，公网入口就无密码裸奔。
 * 现在反转为 fail closed：
 *   - loopback：localhost / 127.x / ::1 / 0.0.0.0（本机与隧道回连）
 *   - lan：RFC1918 私网 IPv4、CGNAT 100.64/10（RFC 6598，Tailscale/ZeroTier 默认网段，
 *     公网不可路由）、IPv6 ULA/link-local、`.local`（mDNS）、无点单标签名（NetBIOS 计算机名等）
 *   - public：其余一切 Host（任何陌生域名、裸全局 IPv6）→ 强制公网密码
 *
 * @returns {'loopback'|'lan'|'public'}
 */
/**
 * 严格的 IPv4 字面量解析。返回四个 0-255 的整数，非字面量返回 null。
 * classifyHost 必须用它而不是前缀正则：`127.0.0.1.evil.com`、`10.attacker.com`
 * 这类域名用 /^127\./ 会被误判成 loopback/lan，在回环反代拓扑下绕过公网密码（审计 A1）。
 */
function parseIpv4(name) {
  const parts = name.split('.');
  if (parts.length !== 4) return null;
  const out = [0, 0, 0, 0];
  for (let i = 0; i < 4; i += 1) {
    const part = parts[i];
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out[i] = n;
  }
  return out;
}

export function classifyHost(host) {
  let name = String(host ?? '').trim().toLowerCase();
  if (name.startsWith('[')) {
    const end = name.indexOf(']');
    if (end >= 0) name = name.slice(1, end); // [::1]:3081 → ::1
  } else if (/^[^:]+:\d+$/.test(name)) {
    // 只剥「主机名/IPv4:端口」。裸 ::1 与全局 IPv6 里的冒号不是端口分隔符，
    // 误剥会把 ::1 变成 ':'，再按含 ':' 判公网（审计 H-2）。
    name = name.replace(/:\d+$/, ''); // hostname:3081 / 127.0.0.1:3081 → 去掉端口
  }
  const ip = parseIpv4(name);
  if (ip) {
    if (ip[0] === 127 || name === '0.0.0.0') return 'loopback';
    // RFC1918 私网 + CGNAT 100.64/10（RFC 6598，Tailscale/ZeroTier 默认网段，公网不可路由）
    if (ip[0] === 10 || (ip[0] === 192 && ip[1] === 168)
      || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31)
      || (ip[0] === 100 && ip[1] >= 64 && ip[1] <= 127)) return 'lan';
    return 'public';
  }
  if (name === 'localhost' || name === '::1') return 'loopback';
  if (/^(?:fe80:|f[cd][0-9a-f]{2}:)/.test(name) && name.includes(':')) return 'lan'; // IPv6 link-local / ULA
  if (name === '') return 'loopback'; // 无 Host → 当本机（历史行为）
  // 其余含 ':' 的形态（含裸全局 IPv6）按公网处理（审计 H-2）：policyHost 会用
  // 不可伪造的 TCP 源地址替换伪造的 Host，全局 IPv6 源正是这种形态。旧兜底把
  // 所有带 ':' 的值判成 loopback，等于把公网访问降级成免密。
  if (name.includes(':')) return 'public';
  if (name.endsWith('.local') || !name.includes('.')) return 'lan'; // mDNS / NetBIOS 单标签名
  return 'public';
}

/** 该 Host 是否受访问密码保护（公网一律要密码；局域网/本机按设置页开关）。 */
function isProtectedHost(host, isProtected) {
  return isProtected ? isProtected(host) : classifyHost(host) === 'public';
}

/** 保护强度序：本机最弱（可免密）→ 局域网（按开关）→ 公网（永远要密码）。 */
const HOST_CLASS_RANK = { loopback: 0, lan: 1, public: 2 };

/**
 * 按 TCP 源地址给出来源类别（issue #90）。
 * 与 classifyHost 的区别在**兜底方向**：Host 头里认不出的形态按 loopback 处理
 * （历史行为，避免裸 IPv6 之类把本机访问判成公网）；而源地址认不出时必须按
 * public 处理——源地址是我们唯一不可伪造的信息，兜底方向错了整条防线就白搭。
 * @returns {'loopback'|'lan'|'public'|null} null 表示拿不到源地址（不做任何收紧）
 */
export function classifySource(addr) {
  let a = String(addr ?? '').trim().toLowerCase();
  if (!a) return null;
  if (a.startsWith('::ffff:')) a = a.slice(7); // IPv4-mapped IPv6（Node 双栈监听时常见）
  if (a === '::1' || /^127\./.test(a)) return 'loopback';
  // RFC1918 私网 + CGNAT 100.64/10（与 classifyHost 保持同一套网段判定）
  if (/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1(?:0\d|1\d|2[0-7]))\.)/.test(a)) return 'lan';
  if (/^169\.254\./.test(a)) return 'lan';            // IPv4 link-local
  if (/^(?:fe80:|f[cd][0-9a-f]{2}:)/.test(a)) return 'lan'; // IPv6 link-local / ULA
  return 'public';
}

/**
 * 直连隧道（tailcat）落脚代理写入的标记头。
 *
 * 助手在本机回环上把请求转进来，源地址是 127.0.0.1——只看源地址就会把手机当成
 * 电脑自己的浏览器。所以由落脚代理（lib/tailcat-forwarder.mjs）覆盖写入这个头，
 * 代理见到它就按公网入口处理（要密码）。头由代理写、客户端自带的那份会被删掉，
 * 所以它和 cf-* 一样是「这是隧道入口」的可靠证据。
 */
export const TAILCAT_VIA_HEADER = 'x-dsh-pocket-tailcat';

/** 该头的取值（只为日志与排障可读，判定只看有没有这个头）。 */
export const VIA_TAILCAT = 'tailcat';

/**
 * tailcat 落脚代理写入的限速身份头。值由服务端从配对身份派生（哈希 + 配对设备数），
 * 客户端自带副本会被删掉重写；它只参与限速计数，不是公网入口信号。
 */
export const TAILCAT_CLIENT_HEADER = 'x-dsh-pocket-tailcat-client';
/** 身份头格式：tc1.<16 位哈希>.<配对设备数>。 */
export const TAILCAT_IDENTITY_RE = /^tc1\.([0-9a-f]{16})\.([1-9]\d{0,2})$/;

/**
 * 公网隧道/反代注入的信号头（安全修复）。隧道从 127.0.0.1 回连本机代理，
 * 单看 TCP 源地址会把隧道流量误当本机；这些头由隧道/反代写入，是「这是公网入口」
 * 的额外证据。请求头本身可伪造，所以只在它们与来源/协议信号一致时才采信。
 * tailcat 身份头只标身份、不标入口，不在这里采信。
 *
 * X-Forwarded-Proto 的策略：它和 cf-* 一样是普通请求头，客户端能自带，所以不单独
 * 作为公网入口证据。只和权威信号一起采信——① 公网 TCP 源地址（不可伪造，
 * policyHost 也会用它收紧 Host）；② 回环来源的 cf-* / tailcat 标记（下面直接返回
 * true）。局域网来源自带 `X-Forwarded-Proto: https` 不算公网：否则可绕过
 * 「局域网访问已关闭」的 403 门，还能把 Host 声明抬成公网凭据归属（A2 同类）。
 */
function hasPublicSignal(req) {
  const headers = req?.headers ?? {};
  const source = classifySource(req?.socket?.remoteAddress);
  // cf-* 与 tailcat 标记只在回环来源上算信号：relay 从回环注入 cf-connecting-ip，
  // 落脚代理从回连入本机代理。直连代理端口的局域网客户端自带这些头都是伪造的。
  if (source === 'loopback') {
    if (headers['cf-connecting-ip'] || headers['cf-ray'] || headers['cf-ipcountry']) return true;
    if (headers[TAILCAT_VIA_HEADER] === VIA_TAILCAT) return true;
  }
  const proto = String(headers['x-forwarded-proto'] ?? '').toLowerCase();
  if (proto.split(',')[0].trim() === 'https' && source === 'public') return true;
  return false;
}

/**
 * 请求是否是公网入口（安全修复）。公网信号优先于 Host 头——Host 完全由客户端控制，
 * 攻击者写 `Host: 127.0.0.1` 不能把带公网入口信号头的请求降级成本机免密。
 * HTTP 与 WS 两条入口都用它决定 isPublic。
 */
export function isPublicRequest(req, host) {
  if (hasPublicSignal(req)) return true;
  return classifyHost(host) === 'public';
}

// 带公网信号但 Host 伪造成本机/局域网时，用它参与策略判定，保证 isProtected(host)
// 也按公网要密码（与 lib/index.js 里 classifyHost(host)==='public' 的口径一致）。
const PUBLIC_TUNNEL_HOST = 'dsh-pocket.public.invalid';

/**
 * 用于策略判定的 Host（issue #90 第 7 条）。
 *
 * Host 头完全由客户端控制：能直连代理端口的人只要写 `Host: 127.0.0.1:3081`
 * 就会被 classifyHost 判成本机，从而绕过局域网开关和局域网密码——用户若按
 * README 关掉了局域网密码，这就是一条零认证通道。TCP 源地址无法伪造，用它给
 * Host 声明设一个下限。
 *
 * **只收紧、绝不放松**：经隧道进来的公网请求源地址正是 127.0.0.1，
 * 若按源地址覆盖就会把公网访问降级成本机免密，比原来的问题更严重。所以仅当
 * 声明的保护级别**低于**来源真实级别时，才改用源地址参与判定。
 * 有公网信号（前置反代注入头 / https）时，即便声明是 loopback 也收紧为
 * 公网——堵住「伪造 Host: 127.0.0.1 免密」的 P0 漏洞。
 */
export function policyHost(req, host) {
  if (hasPublicSignal(req) && classifyHost(host) !== 'public') return PUBLIC_TUNNEL_HOST;
  const actual = classifySource(req?.socket?.remoteAddress);
  if (!actual) return host;
  const claimed = classifyHost(host);
  if (HOST_CLASS_RANK[actual] <= HOST_CLASS_RANK[claimed]) return host;
  // 用真实源地址替代被伪造的 Host 参与后续全部策略判定（密码归属、局域网开关、
  // 局域网地址覆盖），保证各处判定看到的是同一个来源。
  let addr = String(req.socket.remoteAddress);
  if (addr.toLowerCase().startsWith('::ffff:')) addr = addr.slice(7);
  return addr;
}

/**
 * 该 Host 是否 loopback（本机 / 隧道回环）。
 * 「关闭局域网」只拦截经局域网 IP/主机名访问的请求，loopback 与公网放行：
 *   - 隧道以 `http://127.0.0.1:<port>` 回连本机代理，必须放行；
 *   - 电脑自己访问 127.0.0.1/localhost 也应放行（仅当用户手动浏览本代理时）。
 */
function isLoopbackHost(host) {
  let name = String(host ?? '').trim().toLowerCase();
  if (name.startsWith('[')) {
    const end = name.indexOf(']');
    if (end >= 0) name = name.slice(1, end); // [::1]:port → ::1
  } else {
    name = name.replace(/:\d+$/, ''); // hostname:port / 127.0.0.1:port → 去掉端口
  }
  return name === 'localhost' || name === '127.0.0.1' || name === '::1' || name === '0.0.0.0';
}

/** 局域网访问已关闭时的提示页（浏览器导航时显示；API/WS 返回 403 JSON/拒绝握手）。 */
function lanDisabledPageHtml() {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DSH Pocket · 局域网访问已关闭</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px 24px;max-width:360px;width:calc(100% - 48px);text-align:center}
h1{font-size:16px;margin:0 0 8px;color:#111827}
p{font-size:13px;color:#6b7280;margin:0;line-height:1.6}
</style></head><body><div class="card">
<h1>🔒 DSH Pocket</h1>
<p>局域网访问已关闭，扫码/链接均不可用。<br>请在电脑上重新开启后再试。<br><br>LAN access is disabled — the QR code and link are unavailable.<br>Re-enable it on the computer to continue.</p>
</div></body></html>`;
}

/** 桌面端浏览器访问门禁提示页（issue #81）：DSH Desktop 未开启「浏览器访问」时，
 * 上游 desktop-browser-access 门禁对普通浏览器（含经本代理转发的手机）返回 403
 * `forbidden`，且本代理无法携带 Electron renderer secret 绕过。对符合该特征的
 * 浏览器导航请求返回此可操作提示页；API/WS 与其余 403 原样透传。 */
function desktopAccessBlockedPageHtml() {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DSH Pocket · 桌面端未开启浏览器访问</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px 24px;max-width:392px;width:calc(100% - 48px);text-align:center}
h1{font-size:16px;margin:0 0 8px;color:#111827}
p{font-size:13px;color:#6b7280;margin:0 0 12px;line-height:1.6}
code{background:#f3f4f6;padding:2px 6px;border-radius:6px;font-size:12px;color:#374151}
.step{text-align:left;background:#f9fafb;border:1px solid #eef2f7;border-radius:10px;padding:12px 14px;margin-top:8px;font-size:12px;color:#4b5563;line-height:1.8}
</style></head><body><div class="card">
<h1>🖥️ DSH Pocket</h1>
<p>你已通过访问密码，但页面仍被拦截。<br>因为本机 DSH Desktop 未开启「浏览器访问」，桌面门禁拒绝了普通浏览器（含手机）的页面请求。</p>
<div class="step">
<strong>解决方法（任选其一）：</strong><br>
1. DSH Desktop → 设置 → 窗口 / 模式 → 开启「浏览器访问」（自动切到 compatibility 模式）→ <strong>重启 DSH Desktop</strong>。<br>
2. 或在配置文件中设置：<br>
<code>dsh-desktop: { mode: compatibility, openBrowser: true }</code><br>
然后重启 DSH Desktop，再刷新本页。
</div>
<p style="margin-top:14px">注意：访问密码登录成功 ≠ 已获得桌面 Web 访问授权。门禁由 DSH Desktop 控制，pocket 无法代为绕过。</p>
<p style="color:#9ca3af">The host DSH Desktop has "browser access" disabled. Enable it (Settings → window/mode → browser access → restart), or set <code>dsh-desktop.mode: compatibility, openBrowser: true</code>, then refresh.</p>
</div></body></html>`;
}

/** 请求是否期望 HTML（浏览器导航 → 返回登录页；API/WS → 401）。 */
/** 去掉客户端带来的 dsh-auth-* cookie，其余原样保留（重试上游时用）。 */
function withoutDshAuthCookies(cookieHeader) {
  const raw = String(cookieHeader ?? '')
  if (!raw.includes(DSH_AUTH_COOKIE)) return raw
  return raw
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part !== '' && !part.startsWith(DSH_AUTH_COOKIE))
    .join('; ')
}

function isHtmlRequest(req) {
  const accept = String(req.headers.accept ?? '');
  if (accept.includes('text/html')) return true;
  const url = String(req.url ?? '');
  // 按 pathname 判断，别用 `url === '/'` 严格比 —— 根路径常带 query
  // （`/?dsh-pocket-auth=1`、`/?dsh-pocket-retry=1`、`/?token=…`），
  // 那些同样是浏览器导航，漏判会让它们拿到 401/303 而不是该给的页面。
  let pathname = url;
  try { pathname = new URL(url || '/', 'http://dsh.invalid').pathname; } catch { /* 用原值兜底 */ }
  return pathname === '/' || /\.html?$/i.test(pathname);
}

/**
 * 常量时间的密码比较（issue #90）：普通 `===` 会在首个不同字节处提前返回，
 * 理论上可被计时侧信道逐字节还原 PIN。长度不同直接判否（PIN 长度固定，
 * 长度本身不是秘密），等长则走 timingSafeEqual。
 */
function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ''), 'utf8');
  const bb = Buffer.from(String(b ?? ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * 请求是否携带 `?token=` —— 用于区分「一次密码尝试」与「普通未认证访问」（issue #90）。
 * 只有前者计入限速失败：普通未认证访问（无 cookie 无 token）本来就该看到登录页，
 * 若也计数，正常用户第一次打开页面就会把自己锁死（子资源还会放大）。
 * cookie 不匹配同样不计数——cookie 值是 sha256(PIN:sessionKey)，攻击者不知道
 * 进程级 sessionKey，这条通道本身不可穷举；而 dsh web 重启后旧 cookie 必然失配，
 * 计数只会误锁老用户。
 */
function hasQueryToken(req) {
  try {
    return new URL(req.url ?? '/', 'http://x').searchParams.get('token') != null;
  } catch {
    return false;
  }
}

/** 校验请求是否已认证。返回 { ok, rawQueryToken }：
 *  - ok=true：已认证；rawQueryToken 是 URL `?token=<PIN>` 命中的那条原始密码（用于种 cookie）；
 *  - 已有 cookie 命中 → rawQueryToken=null（不要重复种）。 */
function authCheck(req, tokens, sessionKey) {
  const list = (Array.isArray(tokens) ? tokens : tokens ? [tokens] : []).filter(Boolean);
  // 没有任何可用凭据时 fail closed（审计 P0-1）：调用方必须先拒绝受保护 Host，
  // 这里不再把「空令牌列表」当成已认证。
  if (list.length === 0) return { ok: false, rawQueryToken: null };
  const cookies = parseCookies(req.headers.cookie);
  const cookieTok = cookies[TOKEN_COOKIE];
  if (cookieTok) {
    for (const token of list) {
      if (safeEqual(cookieTok, cookieFor(token, sessionKey))) return { ok: true, rawQueryToken: null };
    }
  }
  const qTok = new URL(req.url ?? '/', 'http://x').searchParams.get('token');
  if (qTok) {
    // URL `?token=<原始 PIN>` 用于分享/扫码直达：用户拿到 URL 就能直输明文 PIN，
    // 不需要把 sha256 哈希也告诉他们。匹配上后由调用方通过 maybeSeedAuthCookie
    // 种 HttpOnly 哈希 cookie，让浏览器后续子资源（assets/*.js 等）也走 cookie
    // 路径——避免「主页 200 但子资源 401」白屏（issue #35）。
    for (const token of list) {
      if (safeEqual(qTok, token)) return { ok: true, rawQueryToken: qTok };
    }
  }
  return { ok: false, rawQueryToken: null };
}

/**
 * 认证 cookie 的属性（安全修复）：https 请求必须带 Secure，局域网 http 不能带
 * （否则浏览器根本不存 cookie）。https 判据是 socket 已加密，或反代注入的
 * x-forwarded-proto 首个值为 https——与 hasPublicSignal 用同一套头。
 * SSOT：所有种 cookie 的位置都调用本函数，不各自拼属性字符串。
 */
export function cookieFlags(req, maxAge = COOKIE_MAX_AGE) {
  const proto = String(req?.headers?.['x-forwarded-proto'] ?? '').toLowerCase();
  const https = Boolean(req?.socket?.encrypted) || proto.split(',')[0].trim() === 'https';
  return `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${https ? '; Secure' : ''}`;
}

/** 当请求通过 `?token=<原始 PIN>` 进入且尚无 cookie 时，在响应里种 HttpOnly cookie。
 *  monkey-patch res.writeHead 把 set-cookie 头注入到第一个响应里——同 POST /pocket-login
 *  路径（lib/proxy.mjs 显式 res.writeHead 加 set-cookie）效果一致。 */
function maybeSeedAuthCookie(req, res, rawToken, sessionKey) {
  if (!rawToken || !sessionKey) return;
  const expected = cookieFor(rawToken, sessionKey);
  if (!expected) return;
  // 已有 cookie 且是当前 sessionKey 的正确派生值 → 不重复种（审计 H-1）。
  // 旧进程的哈希 cookie 必然失配：不能因为它存在就挡住 ?token=<PIN>，
  // 否则 sessionKey 轮换后新 cookie 永远种不进去，手机一直退回登录页。
  const existing = parseCookies(req.headers.cookie)[TOKEN_COOKIE];
  if (existing && safeEqual(existing, expected)) return;
  const origWriteHead = res.writeHead.bind(res);
  res.writeHead = function (statusCode, headers) {
    const h = { ...(headers ?? {}) };
    const cookie = `${TOKEN_COOKIE}=${expected}; ${cookieFlags(req)}`;
    // 已有 set-cookie 头（数组/字符串都支持）则追加
    const prev = h['set-cookie'];
    if (Array.isArray(prev)) h['set-cookie'] = [...prev, cookie];
    else if (typeof prev === 'string') h['set-cookie'] = [prev, cookie];
    else h['set-cookie'] = cookie;
    return origWriteHead(statusCode, h);
  };
}

/**
 * 把浏览器可见的权威改写成 loopback 权威。
 * 除 Host/Origin 外，还必须规范化 Referer 与 Sec-Fetch-Site：DSH 宿主的特权方法
 * 栅栏（settings.describe/credentials.* 等 PRIVILEGED_METHODS）会拒绝
 * sec-fetch-site === 'cross-site'，并校验 Origin 与 Host 匹配；远程访问的这两个头
 * 若不改写，设置/凭据平面会在宿主侧被 403（issue #58 的另一半）。
 * 统一小写化键名，避免 Node 原样转发时大小写键并存导致重复头。
 */
function loopbackAuthority(headers, upstream) {
  const authority = `${upstream.host}:${upstream.port}`;
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (lk === 'host' || lk === 'origin' || lk === 'referer' || lk === 'sec-fetch-site') continue;
    out[lk] = v;
  }
  out.host = authority;
  out.origin = `http://${authority}`;
  const referer = headers.referer ?? headers.Referer;
  if (referer) {
    try {
      const ref = new URL(referer);
      ref.protocol = 'http:';
      ref.host = authority;
      out.referer = ref.toString();
    } catch {
      out.referer = `http://${authority}/`;
    }
  }
  out['sec-fetch-site'] = 'same-origin';
  return out;
}

// ---------- dsh web 浏览器会话 token（issue #77） ----------
// 新版 dsh web（>= 0.1.2-alpha.1）给浏览器会话加了启动 token：根路径 `GET /` 必须带一次
// `?token=<启动 token>` 换一个绑定 authority 的 cookie，之后 /api 与 WebSocket 才放行；
// 否则一律 401（"dsh web authentication required"）。手机扫码进来的 URL 天然没有这个
// token，所以代理要在转发时补一次。
//
// 只在 `GET /` 且请求还没带 dsh-auth-* cookie 时注入：上游拿到 token 会 303 回干净的根
// 路径，若每次都注入就会 303 循环（浏览器很快报"重定向次数过多"）。
const DSH_AUTH_COOKIE = 'dsh-auth-';
/**
 * 去掉 URL 上所有 `dsh-desktop-*` query 参数（issue #75）。
 *
 * dsh-pocket 在 ≤ 2.1.1 会用 `history.replaceState` 往页面 URL 上写
 * `dsh-desktop-mode=compatibility` 和 `dsh-desktop-platform=<系统>`
 * （desktopEnvPatchScript，已在 2.1.2 删除）。副作用是：用户当时收藏/保存过
 * 的那个地址**一直带着这两个参数**。升级之后我们不再注入了，但用户打开旧
 * 收藏时 URL 里仍然有 —— 上游 `decideDesktopBrowserAccess` 只要见到
 * `dsh-desktop-` 前缀就认定是渲染器请求，普通浏览器没有渲染器 token，直接
 * 403 forbidden。表现就是「我已经升到最新版了，还是 forbidden」。
 *
 * 脏参数是我们写进去的，就得由我们清掉。所有方法、所有路径都清理（不只是
 * `GET /`）——API 与 WebSocket 握手带上这些参数同样会被拦。
 *
 * @param {string} reqUrl - 原始请求路径（含 query）。
 * @returns {string} 清理后的路径；无该前缀参数或解析失败时原样返回。
 */
export function stripDesktopMarkers(reqUrl) {
  let u;
  try {
    u = new URL(reqUrl ?? '/', 'http://dsh.invalid');
  } catch {
    return reqUrl;
  }
  const doomed = [...u.searchParams.keys()].filter((k) => k.startsWith('dsh-desktop-'));
  if (doomed.length === 0) return reqUrl;
  for (const key of doomed) u.searchParams.delete(key);
  return `${u.pathname}${u.search}`;
}

export function upstreamPathWithLaunchToken(reqUrl, method, cookieHeader, launchToken) {
  if (method !== 'GET') return reqUrl;
  let u;
  try { u = new URL(reqUrl ?? '/', 'http://dsh.invalid'); } catch { return reqUrl; }
  if (u.pathname !== '/') return reqUrl;
  // 登录成功后跳回的 `/?dsh-pocket-auth=1`：强制重做一次握手（旧 cookie 可能已过期/被撤销）
  const force = u.searchParams.has('dsh-pocket-auth');
  if (!force && String(cookieHeader ?? '').includes(DSH_AUTH_COOKIE)) return reqUrl;
  if (!launchToken) return reqUrl;
  u.searchParams.set('token', launchToken);
  return `${u.pathname}${u.search}`;
}

// ---------- 会话握手重试计数（issue #91） ----------
// Safari（iOS/macOS）不持久化「http:// + 纯 IP 源」上由 3xx 响应下发的 cookie，
// 于是 dsh web 的 launch-token→cookie 握手永远收敛不了：代理每次 `GET /`
// 都补 `?token=`，上游每次 303 回 `/`，浏览器每次都不带 cookie → 无限重定向
// （Safari 报「发生了太多重定位」）。
//
// 两道防线：
//   1) 代理把这次 303 改写成 200 过渡页（Set-Cookie 照发 + meta refresh 跳回 `/`），
//      200 响应上的 cookie 不会被 Safari 的重定向 cookie 策略丢掉；
//   2) 万一 1) 也不管用，用下面的计数器在若干次尝试后停止注入 token 并给出
//      可操作提示页——宁可给用户一句人话，也不要无限转圈。
//
// 只按客户端 IP 计数（无需 cookie 支持，正适合「cookie 用不了」的这个场景）。
export const DEFAULT_HANDSHAKE_LIMIT = 3;
export const HANDSHAKE_WINDOW_MS = 60_000;
/** 提示页「重试」按钮用的查询参数：命中即清空该 IP 的失败计数，且不往上游透传。 */
export const HANDSHAKE_RETRY_PARAM = 'dsh-pocket-retry';
/** 同源二次跳：见 handshakePageHtml 注释（WKWebView 不认跨站导航那次下发的 cookie）。 */
export const HANDSHAKE_HOP_PARAM = 'dsh-pocket-hop';
/** 访问 PIN 的查询参数名：命中后种 cookie 并 302 到去掉该参数的干净 URL。 */
export const TOKEN_QUERY_PARAM = 'token';

/** 摘掉某个查询参数后重新拼路径；解析失败或本来就没有则原样返回。 */
export function stripQueryParam(reqUrl, name) {
  let u;
  try { u = new URL(reqUrl ?? '/', 'http://dsh.invalid'); } catch { return reqUrl; }
  if (!u.searchParams.has(name)) return reqUrl;
  u.searchParams.delete(name);
  return `${u.pathname}${u.search}`;
}

/**
 * 握手过渡页跳回时把 dsh-layout 带回去：那次 303→200 的跳是自己拼的
 * 干净路径（'/'），不带这一步的话 dsh-layout=desktop 丢了，手机横屏切到别台
 * 电脑后会按手机断点渲染。插件按 URL 参数判布局的优先级最高，务必原样带过去。
 */
export function withPendingParam(path, reqUrl) {
  try {
    const from = new URL(reqUrl ?? '/', 'http://dsh.invalid');
    const to = new URL(path, 'http://dsh.invalid');
    let changed = false;
    for (const key of ['dsh-layout']) {
      const v = from.searchParams.get(key);
      if (v !== null && !to.searchParams.has(key)) { to.searchParams.set(key, v); changed = true; }
    }
    return changed ? `${to.pathname}${to.search}` : path;
  } catch { return path; }
}

export function createHandshakeTracker({ max = DEFAULT_HANDSHAKE_LIMIT, windowMs = HANDSHAKE_WINDOW_MS } = {}) {
  /** ip -> { count, start } */
  const hits = new Map();
  /** 清理过期条目，防长期运行内存膨胀。exhausted 每次检查都调它。 */
  const prune = (now = Date.now()) => {
    for (const [ip, rec] of hits) {
      if (now - rec.start > windowMs) hits.delete(ip);
    }
  };
  return {
    /** 记一次握手注入，返回窗口内的累计次数。 */
    record(ip, now = Date.now()) {
      const rec = hits.get(ip);
      if (!rec || now - rec.start > windowMs) {
        hits.set(ip, { count: 1, start: now });
        return 1;
      }
      rec.count += 1;
      return rec.count;
    },
    /** 握手成功（拿到会话 cookie 的请求）→ 清零。 */
    clear(ip) {
      hits.delete(ip);
    },
    /** 该 IP 是否已达重试上限。窗口过期就清掉该 IP 的记录并放行，不能无限期锁住 IP。 */
    exhausted(ip, now = Date.now()) {
      const rec = hits.get(ip);
      if (!rec) return false;
      // 这里在每条请求的热路径上调用，只清当前 IP（O(1)）；全表清理仍由 record 后的 prune 做。
      if (now - rec.start > windowMs) {
        hits.delete(ip);
        return false;
      }
      return rec.count >= max;
    },
    prune,
  };
}

/**
 * 握手过渡页：200 + Set-Cookie（由调用方带上）+ meta refresh 跳下一跳。
 *
 * `target` 默认是干净的根路径。带上 `?token=` 再跳一次是为了对付 WKWebView：
 * 从 App 的自定义 scheme（tauri://）跨站导航到 http://IP 时，Apple 的 ITP 会把这次
 * 响应下发的 cookie 当第三方丢弃；而在**同一个源内**再发一次请求下发的 cookie 会被接受。
 * 所以第一次落地时把 `?token=&dsh-pocket-hop=1` 带回去，第二跳落在同源上下文里重新种一遍。
 */
export function handshakePageHtml(target = '/') {
  const url = String(target).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="0; url=${url}">
<title>DSH Pocket · 正在进入 | opening…</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
p{font-size:13px;color:#6b7280;margin:0}
</style></head><body><p>正在进入… | opening…</p></body></html>`;
}

/** 握手反复失败时的提示页（issue #91）：说清原因并给出可操作的规避办法。 */
export function handshakeBlockedPageHtml() {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DSH Pocket · 无法完成登录握手</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:24px 22px;max-width:380px;width:calc(100% - 40px)}
h1{font-size:15px;margin:0 0 10px;color:#111827}
p{font-size:13px;color:#6b7280;margin:0 0 10px;line-height:1.7}
code{background:#f3f4f6;padding:1px 5px;border-radius:4px;font-size:12px}
a{color:#4f6ef7}
</style></head><body><div class="card">
<h1>🔁 无法完成登录握手</h1>
<p>浏览器没有保存 DSH 下发的会话 cookie，代理反复重试后仍未成功，因此停在这里而不是无限跳转。</p>
<p><strong>Safari（iOS/macOS）</strong> 在 <code>http://</code> 纯 IP 地址上不会保存这类 cookie，局域网入口因此进不去。</p>
<p>可以试试：<br>
① 换 Chromium 系浏览器（Chrome / Edge）打开局域网地址；<br>
② 改用<strong>公网入口</strong>（设置页开启公网访问，拿到自建中转的 HTTPS 地址）——HTTPS 域名上 Safari 正常。</p>
<p style="margin-top:14px"><a href="/?${HANDSHAKE_RETRY_PARAM}=1" style="display:inline-block;padding:8px 14px;background:#4f6ef7;color:#fff;border-radius:8px;text-decoration:none;font-size:13px">重试一次 | Retry</a></p>
<p style="color:#9ca3af;font-size:12px">Browser did not keep the session cookie, so the login handshake could not complete (issue #91). Safari over plain <code>http://</code> + IP is the known case — try Chrome, or use the public HTTPS entry.</p>
</div></body></html>`;
}

// ---------- WebSocket 心跳注入（PR #41，issue #29） ----------
// DSH 客户端与宿主的 WebSocket downlink 都不发 ping/pong（客户端只读流、
// 宿主只推帧），空闲连接会被路由器 NAT 空闲超时或手机系统省电机制**静默**
// 丢弃：没有 FIN/RST，浏览器收不到 close 事件，dsh-client-connection 也就
// 永远不会重连——手机页面看起来还开着，实则实时通道已死（消息不同步、
// 点击会话卡在加载）。
//
// 代理在每个透传的 WS 连接上定期向浏览器侧发送协议层 Ping（0x89 0x00，
// server→client 不掩码）：
//   - 浏览器网络栈按 RFC 6455 自动回 Pong（不经过任何 JS），一来一回让
//     双向都有流量，NAT/防火墙空闲超时不再触发；
//   - 连续 missLimit 个周期没有任何入站字节（浏览器已死或链路被静默丢弃）
//     → 主动 destroy 连接：浏览器拿到 close 后 dsh-client-connection 会
//     按指数退避自动重连，实时通道随即恢复。
// 只 Ping 浏览器侧：上游是本机 loopback，不会过期；浏览器回的 Pong 原样
// 透传给上游 ws 服务（未请求的 Pong 对 ws 库无害，只触发无害的 pong 事件）。
const WS_PING_FRAME = Buffer.from([0x89, 0x00]); // FIN + opcode 9、长度 0、不掩码

/**
 * 在透传的浏览器侧 socket 上挂载心跳：定期 Ping 保活 + 静默断链检测。
 * 任一路由方向只要有字节流动（Pong 响应）就把静默计数归零；连续 missLimit
 * 个周期零入站流量则判定链路已死，销毁 socket 触发浏览器端重连。
 * @param {import('node:net').Socket} socket 浏览器侧的透传 socket
 * @param {{intervalMs?:number, missLimit?:number}} [opts] 心跳周期与容忍的静默周期数
 */
function attachWebSocketHeartbeat(socket, { intervalMs = 30_000, missLimit = 2 } = {}) {
  let misses = 0;
  let stopped = false;
  const onInbound = () => { misses = 0; };
  const timer = setInterval(() => {
    if (stopped) return;
    misses += 1;
    if (misses >= missLimit) {
      // 连续多个周期没有任何入站流量（连 Pong 都没有）→ 静默断链，断开让客户端重连
      socket.destroy();
      return;
    }
    // write 到已销毁的 socket 会抛错（destroy 竞态），写前检查并兜底
    if (!socket.destroyed) {
      try { socket.write(WS_PING_FRAME); } catch { /* 忽略 */ }
    }
  }, intervalMs);
  timer.unref?.();
  socket.on('data', onInbound);
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    socket.off('data', onInbound);
    socket.off('close', cleanup);
    socket.off('error', cleanup);
  };
  socket.on('close', cleanup);
  socket.on('error', cleanup);
}

/**
 * 启动 dsh-pocket 代理。
 * @param {object} opts
 * @param {number} [opts.port]      监听端口（默认 DEFAULT_PROXY_PORT；dsh web 端口见 DEFAULT_UPSTREAM）
 * @param {string} [opts.host]      监听地址（默认 0.0.0.0：LAN 与隧道都能到）
 * @param {{host:string,port:number}} [opts.upstream] 上游 dsh web（默认 DEFAULT_UPSTREAM）
 * @param {string} [opts.injectHtml] 注入 HTML 的内容（默认 polyfill + 移动端适配；传 '' 关闭）
 * @param {{handleRequest:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>unknown}|null} [opts.notify]
 *   任务通知中枢：提供本地端点 NOTIFY_PATH（页面轮询用，不转发上游）。null = 不提供。
 * @param {{handleRequest:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>unknown}|null} [opts.sessions]
 *   会话快照中枢：提供本地端点 SESSIONS_PATH / SESSIONS_STREAM_PATH（工作区抽屉用，不转发上游）。null = 不提供。
 * @param {{handleRequest:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>unknown}|null} [opts.archive]
 * @param {{handleRequest:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>unknown}|null} [opts.nativeNewSession]
 *   归档端点：提供本地端点 ARCHIVE_PATH（原生壳右滑归档用，不转发上游）。null = 不提供。
 * @param {{handleRequest:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>unknown}|null} [opts.credits]
 *   积分快照中枢：提供本地端点 CREDITS_PATH（右栏按机器取数用，不转发上游）。null = 不提供。
 * @param {{handleRequest:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>unknown}|null} [opts.live]
 *   任务/子代理计数中枢：提供本地端点 LIVE_PATH（App 底栏计数胶囊用，不转发上游）。null = 不提供。
 * @param {{handleRequest:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>unknown}|null} [opts.tailcatEnroll]
 *   tailcat 注册中枢：提供本地端点 TAILCAT_ENROLL_PATH（手机凭 ?token= 换 tc 地址，不转发上游）。null = 不提供。
 * @param {{handleRequest:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>unknown}|null} [opts.nativeCapabilities]
 *   原生能力端点：提供本地端点 NATIVE_CAPABILITIES_PATH（模型/命令/提问能力，不转发上游）。null = 不提供。
 * @param {object} [opts.auth]       可选访问令牌认证（issue #13）：{ getToken, getAltTokens?, getCredentialKind?, isProtected, sessionKey }
 *   - getToken(host) → 主 PIN（公网/局域网各一个，按 host 分类）
 *   - getAltTokens?(host) → 替代令牌列表（可选），校验时与主 PIN 任一命中即放行
 *   - getCredentialKind?(host) → 'persistent'|'ephemeral'，控制密码管理器提示（默认 ephemeral）
 * @param {object|false} [opts.rateLimit] 登录速率限制参数覆盖（issue #40；测试用短窗口）
 * @param {object|false} [opts.heartbeat] WebSocket 心跳注入（PR #41）：{ intervalMs, missLimit }；false 关闭（默认开：30s/容忍 2 个静默周期）
 * @param {() => boolean} [opts.lanAccessEnabled] 局域网访问是否开启（默认开启）。关闭时拦截经局域网 Host 的请求（公网/loopback 不受影响）。
 * @returns {Promise<{server:import('node:http').Server, close:()=>Promise<void>}>}
 */
export function createPocketProxy({ port = DEFAULT_PROXY_PORT, host = '0.0.0.0', upstream = DEFAULT_UPSTREAM, log = null, injectHtml = DEFAULT_INJECT, auth = null, rateLimit = null, heartbeat = {}, lanAccessEnabled = () => true, launchToken = () => '', handshakeLimit, notify = null, sessions = null, archive = null, nativeNewSession = null, artifacts = null, credits = null, fileDownload = null, changesDiff = null, live = null, tailcatEnroll = null, nativeCapabilities = null, processEpoch = '', upstreamHeaderTimeoutMs = 8000, native = null, nativeSend = null, nativeHistory = null, nativeCancel = null, nativeStats = null, nativeRoundSummary = null, nativeQueue = null, nativeAttachment = null } = {}) {
  // 纯装饰性静态资源：浏览器自己会匿名拉（manifest 规范要求不带凭据），
  // 没登录时给空响应，避免控制台里一片 401 被误当成故障。
  const isCosmeticAsset = (req) => {
    if (req.method !== 'GET') return false;
    const p = (req.url ?? '').split('?')[0];
    return /^\/(manifest\.webmanifest|apple-touch-icon[^/]*\.png|favicon[^/]*\.(svg|ico|png))$/.test(p);
  };

  const limiter = auth ? createRateLimiter(rateLimit ?? {}) : null;
  // 上游连接复用（性能）：原先每个请求都写 `agent: false`，即每次转发都新建一条 TCP，
  // 转发完就关。实测（mock 上游 9KB JSON、串行 300 次）948.0µs/req 的天花板主要来自这里：
  // 换成 keep-alive Agent 后 284.7µs/req（快 3.3×，200KB 响应快 1.5×，并发 10 路快 3.5×），
  // 副作用是 3000 次请求不再留 3000 条 TIME_WAIT。
  // 上限按 dsh web 的实际并发调：它自己只跑一个进程，页面常驻 6 条 SSE + 若干 RPC，
  // 32 个 socket 足够且不会被慢请求长期占满；keepAliveTimeout 比 Node 默认 5s 略长，
  // 是为了让手机端连续轮询（3s 一次 status、SSE 重连）真正吃到复用。
  const upstreamAgent = new Agent({
    keepAlive: true,
    keepAliveMsecs: 15000,
    maxSockets: 32,
    maxFreeSockets: 16,
    timeout: 60000,
  });
  // 上游响应头超时：keep-alive 池里的 socket 若对端已静默关闭（进程重启、NAT 老化、
  // 半死连接），复用它的请求永远等不到响应头。不设超时就会一路挂到调用方自己的超时，
  // 表现为中转 30 秒后回 `relay error: upstream timeout`、手机白屏。
  // 这里 8 秒拿不到响应头就判定这条连接不可信：销毁它、把同源空闲 socket 全部清掉，
  // 然后重发一次。重发仍失败立刻 502，让调用方马上看到原因。
  const headerTimeoutMs = Number.isFinite(upstreamHeaderTimeoutMs) && upstreamHeaderTimeoutMs > 0
    ? upstreamHeaderTimeoutMs
    : 8000;
  const dropIdleUpstreamSockets = () => {
    const key = `${upstream.host}:${upstream.port}`;
    const idle = upstreamAgent.freeSockets?.[key];
    if (Array.isArray(idle)) {
      for (const socket of idle.slice()) socket.destroy();
    }
    delete upstreamAgent.freeSockets?.[key];
  };
  // 注入内容的指纹：注入脚本一变（版本升级），整体 ETag 立刻全部作废。
  // 断线/重启恢复（issue：关掉或重启 dsh web 后 pocket 静默死亡）：
  // 把带当前进程 epoch 的恢复脚本拼进注入内容——epoch 变（dsh web 重启过）→ 注入内容变
  // → injectHash 变 → 整体 ETag 变，浏览器拿到新页（reload 不会命中 304 拿到老脚本）。
  const fullInject = processEpoch
    ? String(injectHtml ?? '') + recoveryScript(processEpoch)
    : String(injectHtml ?? '');
  const injectHash = createHash('sha1').update(fullInject).digest('hex').slice(0, 12);
  // 会话握手重试计数（issue #91）：Safari 在 http://IP 源上丢 3xx 的 cookie → 死循环
  const handshake = createHandshakeTracker(
    typeof handshakeLimit === 'number' ? { max: handshakeLimit } : {},
  );
  const server = createServer((req, res) => {
    // 策略判定一律用 policyHost（issue #90）：Host 头可伪造，用不可伪造的 TCP 源地址
    // 给它设下限。转发给上游的 Host 由 loopbackAuthority 单独改写，不受这里影响。
    const host = policyHost(req, String(req.headers.host ?? ''));
    const isPublic = isPublicRequest(req, host);
    // 局域网访问关闭（issue #54）：拦截经局域网 IP/主机名访问的请求；
    // 公网（含任意非内网 Host——issue #66 fail closed）与 loopback（本机/隧道回连）放行，
    // 公网流量随后照常走访问密码认证。
    if (!isPublic && !isLoopbackHost(host) && !lanAccessEnabled()) {
      if (isHtmlRequest(req)) {
        res.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...securityHeaders() });
        res.end(lanDisabledPageHtml());
      } else {
        res.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end('{"error":"lan-disabled"}');
      }
      return;
    }
    // 断线/重启恢复健康端点（issue：关掉或重启 dsh web 后 pocket 静默死亡）：
    // 页面脚本每 ~5s 探一次，比 401/WS 断线更早、更可靠地感知「dsh web 是否重启过」。
    // 必须放在认证**之前**：页面在 dsh web 重启后旧 cookie 已失效，若过了认证就探不到，
    // 恢复脚本会一直以为「连接只是断了」而只给横幅，不会触发重载。
    // 也刻意放在局域网关闭拦截之后：那个分支只拦局域网 IP/主机名，公网隧道回连不受影响。
    // 本地短路、免鉴权、不转发上游。
    if (pathnameOf(req.url) === HEALTH_PATH) {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify({ ok: true, epoch: processEpoch }));
      return;
    }
    // 退出登录：客户端点「退出登录」时 POST 到此路径。免鉴权——登出只需要让浏览器
    // 清掉本地 cookie；清 token cookie（Max-Age=0）后 302 回首页，首页因无凭据自动进登录页。
    // 与 HEALTH_PATH 一样放在认证之前，避免旧 cookie 已失效时登出请求也被挡在认证外。
    if (req.method === 'POST' && pathnameOf(req.url) === LOGOUT_PATH) {
      res.writeHead(302, {
        location: '/',
        'set-cookie': `${TOKEN_COOKIE}=; ${cookieFlags(req, 0)}`,
        'cache-control': 'no-store',
      });
      res.end();
      return;
    }
    // 本次导航用 `?token=` 命中的原始 PIN（用于握手过渡页的第二跳，见 handshakePageHtml）
    let pocketRawToken = null;
    // dsh web 浏览器会话 token（issue #77）：首屏根路径补一次，换回绑定 authority 的 cookie
    const launchTok = (typeof launchToken === 'function' ? launchToken() : '') || '';
    const reqHasHop = (() => {
      try { return new URL(req.url ?? '/', 'http://dsh.invalid').searchParams.has(HANDSHAKE_HOP_PARAM); }
      catch { return false; }
    })();
    // 访问令牌认证（issue #13 + #18 + #33 + #40 + #69）：局域网与公网按开关/来源要求密码
    if (auth) {
      const protectedHost = isProtectedHost(host, auth.isProtected);
      const token = protectedHost ? (auth.getToken?.(host) ?? null) : null;
      // 受保护 Host 没有可用凭据 → fail closed（审计 P0-1）：登录页永远无法通过，
      // 本地短路端点与上游一律不进。健康端点与登出已在上面短路，不受影响。
      if (protectedHost && !token) {
        if (isHtmlRequest(req)) {
          res.writeHead(503, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-dsh-pocket-auth': 'no-credential',
            ...securityHeaders(),
          });
          res.end(authUnavailablePageHtml());
        } else {
          res.writeHead(401, {
            'content-type': 'application/json',
            'cache-control': 'no-store',
            'x-dsh-pocket-auth': 'no-credential',
          });
          res.end('{"error":"no-credential"}');
        }
        return;
      }
      // 临时 PIN（issue #69）：按 host 同源分发（公网临时 PIN 只在公网入口放行，局域网同理）
      const altTokens = protectedHost && token && typeof auth.getAltTokens === 'function' ? (auth.getAltTokens(host) ?? []) : [];
      const credentialKind = auth.getCredentialKind?.(host) === 'persistent' ? 'persistent' : 'ephemeral';
      const sessionKey = auth.sessionKey ?? null;
      const acceptedTokens = token ? [token, ...altTokens] : [];
      if (protectedHost && token) {
        const ip = clientIp(req);
        // 登录提交：速率限制（issue #40）→ 校验密码 → 种持久 HttpOnly cookie（30 天，绑定进程会话密钥）→ 回首页
        if (req.method === 'POST' && req.url?.startsWith('/pocket-login')) {
          const rl = limiter?.status(ip) ?? { locked: false, retryAfter: 0 };
          if (rl.locked) {
              res.writeHead(429, {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
                'retry-after': String(rl.retryAfter),
                ...securityHeaders(),
              });
              res.end(loginPageHtml('locked', isPublic, rl.retryAfter, credentialKind));
            return;
          }
          let body = '';
          req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
          req.on('end', () => {
            // 请求体读取期间其他并发请求可能已触发锁定，比较密码前必须再次检查。
            // 否则攻击者可预先挂起大量 POST，再同时结束请求体，批量穿透限速。
            const finalRl = limiter?.status(ip) ?? { locked: false, retryAfter: 0 };
            if (finalRl.locked) {
              res.writeHead(429, {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
                'retry-after': String(finalRl.retryAfter),
                ...securityHeaders(),
              });
              res.end(loginPageHtml('locked', isPublic, finalRl.retryAfter, credentialKind));
              return;
            }
            const submitted = String(new URLSearchParams(body).get('token') ?? '');
            // 与 cookie / ?token= 两条通道保持一致：常量时间比较 + 主 PIN 与替代令牌
            // （临时 PIN，issue #69 钩子）任一命中即放行。原先这里是 `submitted === token`
            // ——既会提前返回（计时侧信道可逐字节还原 PIN），又把替代令牌挡在门外。
            const matched = acceptedTokens.find((candidate) => safeEqual(submitted, candidate));
            if (matched !== undefined) {
              limiter?.clear(ip);
              res.writeHead(302, {
                // 带上 dsh-pocket-auth=1：登录成功后强制重做一次浏览器会话握手，
                // 换掉可能已过期/被撤销的 dsh web 会话 cookie（issue #77）
                location: '/?dsh-pocket-auth=1',
                'set-cookie': `${TOKEN_COOKIE}=${cookieFor(matched, sessionKey)}; ${cookieFlags(req)}`,
                'cache-control': 'no-store',
              });
              res.end();
            } else {
              limiter?.record(ip);
              log?.(`dsh-pocket: login failed from ${ip} | 登录失败 IP: ${ip}`);
              res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...securityHeaders() });
              res.end(loginPageHtml(true, isPublic, 0, credentialKind));
            }
          });
          return;
        }
        // `?token=<PIN>` 是与 POST 登录等价的一次密码尝试（issue #90）：必须并入限速，
        // 否则可全速穷举 PIN。所有带 ?token= 的请求都算一次尝试——包括带
        // x-dsh-pocket-app 头的请求：该头可任意伪造，无条件豁免等于给穷举开旁路。
        // 唯一的豁免在下面 cookieLoggedIn：带有效 token cookie 的已鉴权请求不计数。
        const isGuess = hasQueryToken(req);
        // 先认 cookie：已经登录过的浏览器不该被同一 IP 上的穷举锁定连坐——
        // 之前 App 用旧 PIN 预检几次就把 IP 锁 60s，之后正确 PIN 也进不来，
        // 手机侧表现为「尝试次数过多，请 27 秒后再试」，只能干等。
        const earlyAuth = authCheck(req, acceptedTokens, sessionKey);
        // 只有「凭 cookie 已登录」才豁免锁定：?token= 猜对了也不豁免，
        // 否则锁定窗口就成了免费的穷举通道（rawQueryToken 非空即来自 ?token=）。
        const cookieLoggedIn = earlyAuth.ok && !earlyAuth.rawQueryToken;
        if (isGuess && !cookieLoggedIn) {
          const rl = limiter?.status(ip) ?? { locked: false, retryAfter: 0 };
          // 锁定期内（且没有可用 cookie）直接拒绝、不做比对——否则锁定窗口就是
          // 免费的穷举窗口。带可用 cookie 的请求上面已经放行。
          if (rl.locked) {
            if (isHtmlRequest(req)) {
              res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...securityHeaders() });
              res.end(loginPageHtml('locked', isPublic, rl.retryAfter, credentialKind));
            } else {
              res.writeHead(429, {
                'content-type': 'application/json',
                'cache-control': 'no-store',
                'retry-after': String(rl.retryAfter),
              });
              res.end('{"error":"too-many-attempts"}');
            }
            return;
          }
        }
        const authResult = earlyAuth;
        if (!authResult.ok) {
          if (isGuess) {
            limiter?.record(ip);
            log?.(`dsh-pocket: bad ?token= from ${ip} | URL 密码错误 IP: ${ip}`);
          }
          if (isHtmlRequest(req)) {
            // 锁定期间打开登录页也给提示（HTTP 200 + 锁定文案；429 语义留给 POST 拒绝）
            const rl = limiter?.status(ip) ?? { locked: false, retryAfter: 0 };
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...securityHeaders() });
            res.end(loginPageHtml(rl.locked ? 'locked' : false, isPublic, rl.retryAfter, credentialKind));
          } else if (isCosmeticAsset(req)) {
            // 浏览器取 favicon / manifest 这类资源时不带 cookie（manifest 按规范是匿名请求），
            // 401 会刷进控制台、看着像「坏了」。它们不含任何用户数据，给个空 204 收工。
            res.writeHead(204, { 'cache-control': 'no-store' });
            res.end();
          } else {
            res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end('{"error":"unauthorized"}');
          }
          return;
        }
        // ?token=<原始 PIN> 直达时种 HttpOnly cookie，让浏览器后续子资源也走 cookie 路径（issue #35）
        if (authResult.rawQueryToken) {
          pocketRawToken = authResult.rawQueryToken;
          limiter?.clear(ip); // 与 POST 登录成功一致：正确的分享链接不该逐步累积到锁定
          maybeSeedAuthCookie(req, res, authResult.rawQueryToken, sessionKey);
        }
      }
    }
    // 应用预检（DSH Pocket App 用）：密码对就回 204，不转发上游。
    // App 在跳转前先问一句，避免把用户直接丢进密码页——那看起来像「配置好了还要登录」。
    if (/[?&]pocket-check=1(&|$)/.test(req.url ?? '')) {
      // 顺手带上插件集合版本：探测每十几秒就跑一次，App 不需要为此多发一个请求。
      // 值只按插件包自己的 version 算（见 lib/plugin-rev.mjs），本地重新打包不会变。
      const pluginRev = pluginSetHash();
      res.writeHead(204, {
        'cache-control': 'no-store',
        ...(pluginRev ? { [PLUGIN_REV_HEADER]: pluginRev } : {}),
      });
      res.end();
      return;
    }
    // 任务通知本地端点（任务完成 / 失败终止 / 等你回答）：页面每 4 秒拉一次，不转发上游。
    // 走的是同一套访问密码 —— 手机/公网页面同样能拿到自己的通知队列。
    if (notify) {
      const notifyPath = pathnameOf(req.url);
      if (notifyPath === NOTIFY_PATH || notifyPath === `${NOTIFY_PATH}/sw.js`) {
        notify.handleRequest(req, res);
        return;
      }
    }
    // 工作区抽屉的会话快照：本地短路、不转发上游，鉴权已在上面的统一认证里过了。
    // 已归档过滤由中枢在插件侧做完（注册表才是权威），壳拿到什么就画什么。
    if (sessions) {
      const sessionsPath = pathnameOf(req.url);
      if (sessionsPath === SESSIONS_PATH || sessionsPath === SESSIONS_STREAM_PATH) {
        sessions.handleRequest(req, res);
        return;
      }
    }
    // 归档写入：原生模式没有 DSH 页面钩子，只能走这里。统一 authCheck 已过，
    // 不接受 GET / 别的路径；任何写宿主状态的操作都不得绕过认证。
    if (archive) {
      const archivePath = pathnameOf(req.url);
      if (archivePath === ARCHIVE_PATH) {
        void Promise.resolve(archive.handleRequest(req, res)).catch((err) => {
          log?.warn?.(`dsh-pocket: archive endpoint failed | 归档端点失败：${err?.message ?? err}`);
          if (!res.headersSent) {
            try { res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' }); res.end('{"ok":false,"error":"internal"}'); } catch { /* 已断开 */ }
          }
        });
        return;
      }
    }
    // 原生加号建会话：本地短路、不转发上游。统一 authCheck 已过，
    // 这是写宿主动作，只收 POST；不带 PIN 的请求到不了这里。
    if (nativeNewSession) {
      const nativeNewSessionPath = pathnameOf(req.url);
      if (nativeNewSessionPath === NEW_SESSION_PATH) {
        void Promise.resolve(nativeNewSession.handleRequest(req, res)).catch((err) => {
          log?.warn?.(`dsh-pocket: new session endpoint failed | 建会话端点失败：${err?.message ?? err}`);
          if (!res.headersSent) {
            try { res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' }); res.end('{"ok":false,"error":"internal"}'); } catch { /* 已断开 */ }
          }
        });
        return;
      }
    }
    // 会话产物快照 + SSE（右侧抽屉积分上方）：本地短路、不转发上游，鉴权已在统一层过。
    // 只跟踪当前会话，数据来自 DSH 的 deliverables/presented + workspace/changes 事件。
    if (artifacts) {
      const artifactsPath = pathnameOf(req.url);
      if (artifactsPath === ARTIFACTS_PATH || artifactsPath === ARTIFACTS_STREAM_PATH) {
        artifacts.handleRequest(req, res);
        return;
      }
    }
    // 积分快照（右栏按机器取数）：本地短路、不转发上游，鉴权已在统一 authCheck 过。
    // Node 侧取数失败时中枢回 status:'unavailable' + 上一轮快照，不把错误伪装成 0。
    if (credits) {
      const creditsPath = pathnameOf(req.url);
      if (creditsPath === CREDITS_PATH) {
        // handler 是 async：同步抛错会变成 rejected promise，不能裸 void 丢弃。
        void Promise.resolve(credits.handleRequest(req, res)).catch((err) => {
          log?.warn?.(`dsh-pocket: credits endpoint failed | 积分端点失败：${err?.message ?? err}`);
          if (!res.headersSent) {
            try { res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end('{"error":"internal"}'); } catch { /* 已断开 */ }
          } else {
            try { res.end(); } catch { /* 已断开 */ }
          }
        });
        return;
      }
    }
    // 产物文件下载：本地短路、不转发上游。统一 authCheck 已在上面过完，
    // ?token=<PIN> 与 cookie 二选一都走同一套认证（铁律 10）；白名单与大小上限在 handler 内。
    if (fileDownload) {
      const downloadPath = pathnameOf(req.url);
      // 预览与下载共用同一 handler（同一鉴权/白名单/上限），只在响应形态上分流：
      // 预览返回内嵌渲染库的自包含 HTML，下载返回 attachment 字节流。
      if (downloadPath === FILE_DOWNLOAD_PATH || downloadPath === ARTIFACT_PREVIEW_PATH) {
        // handler 是 async：同步抛错会变成 rejected promise。不能裸 void 丢弃，
        // 否则 Node 默认 unhandled-rejections=throw 会崩掉整个代理。
        void Promise.resolve(fileDownload(req, res)).catch((err) => {
          log?.warn?.(`dsh-pocket: artifact download failed | 产物下载失败：${err?.message ?? err}`);
          if (!res.headersSent) {
            try { res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' }); res.end('{"error":"internal"}'); } catch { /* 已断开 */ }
          } else {
            try { res.end(); } catch { /* 已断开 */ }
          }
        });
        return;
      }
    }
    // 改动文件 diff 代理：本地短路，转交宿主 workspaceChanges.diff。
    // 统一 authCheck 已过；坐标校验 / 白名单 / no-store 在 handler 内。
    if (changesDiff) {
      const diffPath = pathnameOf(req.url);
      if (diffPath === CHANGES_DIFF_PATH) {
        void Promise.resolve(changesDiff(req, res)).catch((err) => {
          log?.warn?.('dsh-pocket: changes-diff failed | 改动 diff 失败：' + (err?.message ?? err));
          if (!res.headersSent) {
            try { res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end('{"error":"internal"}'); } catch { /* 已断开 */ }
          } else {
            try { res.end(); } catch { /* 已断开 */ }
          }
        });
        return;
      }
    }
    // 任务清单 + 子代理计数（App 底栏中间那颗胶囊）：页面每几秒拉一次，同样本地短路。
    // 数字来自 session projection，页面 DOM 里数不出来（子代理是另一个会话、todos 不进 summary）。
    if (live) {
      const livePath = pathnameOf(req.url);
      if (livePath === LIVE_PATH) {
        live.handleRequest(req, res);
        return;
      }
    }
    // tailcat 全自动配对注册：手机/App 只带 ?token=<PIN>，无浏览器 cookie。
    // /dsh-pocket/* RPC 通道走 webServer 的 requestRejection（只认 cookie），必然 401；
    // 这里在统一 authCheck 之后短路，复用同一套 PIN 认证，不放宽任何权限。
    if (tailcatEnroll) {
      const enrollPath = pathnameOf(req.url);
      if (enrollPath === TAILCAT_ENROLL_PATH) {
        tailcatEnroll.handleRequest(req, res);
        return;
      }
    }
    // 原生聊天 SSE 端点（Android 原生模式）：本地短路、不转发上游，鉴权已在统一层过。
    // 桌面端与网页模式不消费这条流；端点本身对所有认证客户端可达，但只有 Kotlin 侧订阅。
    if (native) {
      const nativePath = pathnameOf(req.url);
      if (nativePath === NATIVE_STREAM_PATH) {
        native.handleRequest(req, res);
        return;
      }
    }
    // 原生发消息端点（原生壳与网页聊天共用）：与 SSE 一样本地短路、不转发上游；
    // 必须放在 ?token=→302 逻辑之前，
    // 否则带 PIN 的首次请求会被当成 HTML 导航跳走，Kotlin 的 POST 发不出。
    if (nativeSend && pathnameOf(req.url) === NATIVE_SEND_PATH && req.method === 'POST') {
      nativeSend.handleRequest(req, res);
      return;
    }
    // 原生历史端点（原生壳与网页聊天共用）：GET 给 Kotlin 重进会话时拉已落盘轮次，
    // POST 给只能发 POST 的网页桥（sessionId / beforeSeq / limit 在 JSON body）。
    // 必须放在 ?token=→302 之前，理由同发消息端点：带 PIN 的请求不能被当 HTML 导航跳走。
    if (nativeHistory && pathnameOf(req.url) === NATIVE_HISTORY_PATH
      && ['GET', 'POST'].includes(req.method)) {
      void Promise.resolve(nativeHistory.handleRequest(req, res)).catch((err) => {
        log?.warn?.(`dsh-pocket: native history failed | 原生历史读取失败: ${err?.message ?? err}`);
        if (!res.headersSent) {
          try { res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end('{"ok":false}'); } catch { /* 已断开 */ }
        }
      });
      return;
    }
    // 原生停止生成端点（Android 原生模式）：停止键没有 ReadableStream 可 cancel，
    // 单开这条通道转宿主的 session.cancel。位置同前两条，必须在 ?token=→302 之前。
    if (nativeCancel && pathnameOf(req.url) === NATIVE_CANCEL_PATH && req.method === 'POST') {
      nativeCancel.handleRequest(req, res);
      return;
    }
    // 原生底栏四项统计端点（Android 原生模式）：读宿主完整投影折成轮/步、tok/s、
    // 缓存命中、上下文占用，本地短路。位置同上，必须在 ?token=→302 之前。
    if (nativeStats && pathnameOf(req.url) === NATIVE_STATS_PATH && req.method === 'GET') {
      nativeStats.handleRequest(req, res);
      return;
    }
    // 会话总结卡片端点（Android 原生 + 网页模式共用）：读一轮 events 折 Top5 / 产物 / 轮号，
    // 本地短路。GET 给 Kotlin / 直连，POST 给网页 Tauri ipc-fetch（只 POST，sessionId 在 body）。
    // 位置同上，必须在 ?token=→302 之前；Rust 在 URL 追加 ?token=<PIN>，统一鉴权已在前面过完。
    if (nativeRoundSummary && pathnameOf(req.url) === NATIVE_ROUND_SUMMARY_PATH
      && ['GET', 'POST'].includes(req.method)) {
      // handler 是 async：同步抛错会变成 rejected promise，不能裸 void 丢弃。
      void Promise.resolve(nativeRoundSummary.handleRequest(req, res)).catch((err) => {
        log?.warn?.(`dsh-pocket: native round summary failed | 原生会话摘要失败: ${err?.message ?? err}`);
        if (!res.headersSent) {
          try { res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end('{"error":"internal"}'); } catch { /* 已断开 */ }
        }
      });
      return;
    }
    // 原生排队消息坞端点（Android 原生模式）：读宿主 inbox + 编辑/删除/插话，本地短路。
    // 位置同上，必须在 ?token=→302 之前；GET 带 ?sessionId=，POST 字段都在 body。
    if (nativeQueue && pathnameOf(req.url) === NATIVE_QUEUE_PATH) {
      nativeQueue.handleRequest(req, res);
      return;
    }
    // 原生会话图片条：按附件引用现取字节，本地短路。位置同上，必须在 ?token=→302 之前。
    if (nativeAttachment && pathnameOf(req.url) === NATIVE_ATTACHMENT_PATH) {
      nativeAttachment.handleRequest(req, res);
      return;
    }
    // 原生能力端点（模型/命令/提问）：本地短路、不转发上游，鉴权已在统一层做过。
    if (nativeCapabilities && pathnameOf(req.url) === NATIVE_CAPABILITIES_PATH) {
      void Promise.resolve(nativeCapabilities.handleRequest(req, res)).catch((err) => {
        log?.warn?.(`dsh-pocket: native capabilities failed | 原生能力调用失败: ${err?.message ?? err}`);
        if (!res.headersSent) {
          try { res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end('{"error":"internal"}'); } catch { /* 已断开 */ }
        }
      });
      return;
    }
    // ?token=<PIN> 命中后：cookie 已由 maybeSeedAuthCookie 注入，立刻 302 到去掉 token 的
    // 干净 URL，避免 PIN 留在地址栏、浏览器历史与上游访问日志里（审计 §二）。
    // 两个例外保留原流程：
    //   - launchTok 非空时 ?token= 属握手注入路径，要让下游 200 过渡页接管（第一跳必须带回 token）；
    //   - hop 第二跳（dsh-pocket-hop）要重新种 cookie，不能提前 302。
    // 仅 HTML 导航重定向；App 的 ?token= API/SSE（pocket-check/sessions/notify 已在上面短路）不受影响。
    if (pocketRawToken && isHtmlRequest(req) && launchTok === '' && !reqHasHop) {
      const clean = stripQueryParam(stripDesktopMarkers(req.url ?? '/'), TOKEN_QUERY_PARAM);
      res.writeHead(302, { location: clean, 'cache-control': 'no-store' });
      res.end();
      return;
    }
    const headers = loopbackAuthority({ ...req.headers }, upstream);
    // 注入只对**未压缩**的 HTML 生效（压缩流改写会损坏页面），而 dsh web 默认对 HTML 开
    // gzip/br（实测首页 41KB 压到 7.5KB），注入分支便整体静默失效：polyfill、transport
    // 兜底、页内信任声明一个都到不了浏览器。浏览器文档请求直接向上游声明 identity，让
    // HTML 以未压缩形态落入注入分支；JS/CSS/字体等资源照常压缩。
    if (fullInject && isHtmlRequest(req)) headers['accept-encoding'] = 'identity';
    // 先清掉历史遗留的 dsh-desktop-* 参数（issue #75），再补 launch token
    // 握手重试上限（issue #91）：Safari 不保存 http://IP 源上 3xx 下发的 cookie →
    // 补 token → 上游 303 → 浏览器仍无 cookie → 无限循环。达到上限就别再补了，
    // 让请求落到提示页，而不是继续转圈。
    const handshakeIp = clientIp(req);
    // 本次导航是否带着可用的原始 PIN（用于第二跳把它带回同源上下文里重新种 cookie）
    const hopToken = pocketRawToken;
    // `/?dsh-pocket-retry=1`：提示页上的「重试」入口——清掉这一轮的失败计数，让握手
    // 重新走一遍（否则用户得干等窗口过期）。这参数是我们自己加的，不往上游透传。
    let cleanPath = stripQueryParam(stripDesktopMarkers(req.url), HANDSHAKE_HOP_PARAM);
    if (cleanPath.includes(HANDSHAKE_RETRY_PARAM)) {
      handshake.clear(handshakeIp);
      cleanPath = stripQueryParam(cleanPath, HANDSHAKE_RETRY_PARAM);
    }
    const handshakeOver = launchTok !== '' && handshake.exhausted(handshakeIp);
    const upstreamPath = handshakeOver
      ? cleanPath
      : upstreamPathWithLaunchToken(cleanPath, req.method, req.headers.cookie, launchTok);
    const didInjectToken = upstreamPath !== cleanPath;
    if (didInjectToken) {
      handshake.record(handshakeIp);
      handshake.prune();
    }
    // 请求带上了会话 cookie → 这一轮的握手计数可以清掉了（说明 cookie 通路是好的）
    if (!didInjectToken && String(req.headers.cookie ?? '').includes(DSH_AUTH_COOKIE)) {
      handshake.clear(handshakeIp);
    }
    if (handshakeOver && isHtmlRequest(req)) {
      // 已判定握不上手 → 停在这里给人话，别再转圈。API/WS 不走这里（上游会 401）。
      res.writeHead(503, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-dsh-pocket-handshake': 'blocked',
        ...securityHeaders(),
      });
      res.end(handshakeBlockedPageHtml());
      return;
    }
    // 只有无请求体的请求能安全重发：req 流已经被消费完，重放只会发出一个空 body 的请求。
    const retryableUpstream = (req.method === 'GET' || req.method === 'HEAD')
      && req.headers['content-length'] === undefined
      && req.headers['transfer-encoding'] === undefined;
    let upstreamRetried = false;
    const forwardUpstream = () => {
    let headerTimer = null;
    let upstreamSettled = false;
    const proxyReq = httpRequest(
      { host: upstream.host, port: upstream.port, method: req.method, path: upstreamPath, headers, agent: upstreamAgent },
      (proxyRes) => {
        upstreamSettled = true;
        if (headerTimer) { clearTimeout(headerTimer); headerTimer = null; }
        log?.(`${req.method} ${req.url} -> ${proxyRes.statusCode}`);
        const contentType = String(proxyRes.headers['content-type'] ?? '');
        // 上游 401「dsh web authentication required」：客户端带来的 dsh-auth-* cookie
        // 已经过期（DSH 重启一次 launch token 就变），而本代理见 cookie 就不再补 token，
        // 于是页面永远停在 401 文本上。这里丢掉那份过期 cookie、补新 token 重发一次，
        // 上游回的 303 + 新 cookie 转成 200 过渡页，让新 cookie 真的落到浏览器里。
        if (proxyRes.statusCode === 401 && isHtmlRequest(req) && launchTok !== '') {
          proxyRes.resume();
          const cleanCookie = withoutDshAuthCookies(req.headers.cookie);
          const retryHeaders = { ...headers };
          if (cleanCookie === '') delete retryHeaders.cookie;
          else retryHeaders.cookie = cleanCookie;
          const retryPath = upstreamPathWithLaunchToken(cleanPath, req.method, cleanCookie, launchTok);
          // 与主请求同一条边界：重试也可能撞上 keep-alive 池里的半死连接，永远等不到
          // 响应头。必须有界超时 + 清理，否则浏览器一直挂着（中转随后整体超时白屏）。
          let retryHeaderTimer = null;
          let retrySettled = false;
          const clearRetryTimer = () => {
            if (retryHeaderTimer) { clearTimeout(retryHeaderTimer); retryHeaderTimer = null; }
          };
          const retryReq = httpRequest(
            { host: upstream.host, port: upstream.port, method: req.method, path: retryPath, headers: retryHeaders, agent: upstreamAgent },
            (retryRes) => {
              if (retrySettled) return;
              retrySettled = true;
              clearRetryTimer();
              const out = { ...retryRes.headers };
              delete out['content-length'];
              delete out['transfer-encoding'];
              if (retryRes.statusCode === 303 || retryRes.statusCode === 302) {
                delete out.location;
                Object.assign(out, securityHeaders());
                const page = Buffer.from(handshakePageHtml(withPendingParam('/', req.url)), 'utf8');
                out['content-type'] = 'text/html; charset=utf-8';
                out['content-length'] = String(page.length);
                out['cache-control'] = 'no-store';
                out['x-dsh-pocket-handshake'] = 'transition';
                retryRes.resume();
                res.writeHead(200, out);
                res.end(page);
                return;
              }
              res.writeHead(retryRes.statusCode ?? 502, out);
              retryRes.pipe(res);
            },
          );
          retryReq.on('error', (err) => {
            if (retrySettled) return;
            retrySettled = true;
            clearRetryTimer();
            if (!res.headersSent) {
              res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
              res.end(`重试上游失败：${err.message}`);
            }
          });
          retryReq.end();
          retryHeaderTimer = setTimeout(() => {
            if (retrySettled) return;
            retrySettled = true;
            retryHeaderTimer = null;
            dropIdleUpstreamSockets();
            retryReq.destroy();
            // 重试已经是第二次机会，不再重发第三次：直接给调用方可诊断的 502。
            if (!res.headersSent) {
              res.writeHead(502, {
                'content-type': 'text/plain; charset=utf-8',
                'cache-control': 'no-store',
                'x-dsh-pocket-upstream-header-timeout': '1',
              });
            }
            res.end(`dsh-pocket: 上游 ${upstream.host}:${upstream.port} 重试请求在 ${headerTimeoutMs}ms 内没有返回响应头。请确认 dsh web 是否正常。`);
          }, headerTimeoutMs);
          retryHeaderTimer.unref?.();
          return;
        }
        // issue #91：我们刚注入了 launch token，上游回 303（换 cookie 后回干净根路径）。
        // Safari 不保存 http://IP 源上 3xx 响应下发的 cookie，于是浏览器下次仍无 cookie
        // → 代理再注入 → 再 303 → 死循环。这里把这次 303 改成 200 过渡页：Set-Cookie
        // 照发（200 上的 cookie 不会被那条重定向策略丢掉），页面用 meta refresh 跳回 `/`。
        // 第二跳（URL 带 dsh-pocket-hop）不再改写成过渡页：过渡页靠 meta refresh 自我
        // 跳转，第二跳若又拿到过渡页就会无限自我刷新，真机现象是停在「正在进入…」出不来。
        // 第二跳直接把 303 透传给浏览器，cookie 由浏览器自己跟随落地（Chromium 在
        // http://127.0.0.1 上照常接受 303 下发的 cookie）。Safari 那条兜底保留在第一跳。
        if (didInjectToken && proxyRes.statusCode === 303 && isHtmlRequest(req) && !reqHasHop) {
          const out = { ...proxyRes.headers };
          delete out['content-length'];
          delete out['transfer-encoding'];
          delete out.location; // 自己跳，不留给浏览器去重做一次 303
          Object.assign(out, securityHeaders());
          const next = hopToken && !reqHasHop
            ? `/?token=${encodeURIComponent(hopToken)}&${HANDSHAKE_HOP_PARAM}=1`
            : '/';
          const page = Buffer.from(handshakePageHtml(withPendingParam(next, req.url)), 'utf8');
          out['content-type'] = 'text/html; charset=utf-8';
          out['content-length'] = String(page.length);
          out['cache-control'] = 'no-store';
          out['x-dsh-pocket-handshake'] = 'transition';
          proxyRes.resume(); // 消费掉上游响应体，释放连接
          res.writeHead(200, out);
          res.end(page);
          return;
        }
        // issue #81：上游 desktop-browser-access 门禁（DSH Desktop 未开启「浏览器访问」时）
        // 对普通浏览器（含经本代理转发的手机）返回 403 text/plain "forbidden"，且本代理无法
        // 携带 Electron renderer secret 绕过。对符合该特征的**浏览器导航**请求改写为可操作
        // 提示页；API/WS 与其余 403 原样透传（不猜 secret、不把任意 403 都判为桌面门禁）。
        if (proxyRes.statusCode === 403 && contentType.includes('text/plain')) {
          const navReq = isHtmlRequest(req);
          const gateChunks = [];
          // 只累计长度，不每个 chunk 都 Buffer.concat 整个缓冲（那样是 O(n²)）。
          let gateBytes = 0;
          let gateOverflow = false;
          const passRaw403 = () => {
            if (res.headersSent) return;
            const out = { ...proxyRes.headers };
            // 上游的 content-length 描述完整 body；这里转为流式透传时不能沿用
            // 一个与实际写入字节数不一致的长度，否则客户端会一直等缺失的字节。
            delete out['content-length'];
            delete out['transfer-encoding'];
            res.writeHead(403, out);
            // 缓冲的字节要原样发出去，不能因为溢出就丢掉——客户端看到的是完整响应。
            for (const chunk of gateChunks) res.write(chunk);
            gateChunks.length = 0;
            proxyRes.pipe(res);
          };
          proxyRes.on('data', (c) => {
            if (gateOverflow) return;
            gateChunks.push(c);
            gateBytes += c.length;
            if (gateBytes > 65536) { gateOverflow = true; passRaw403(); }
          });
          proxyRes.on('end', () => {
            if (gateOverflow || res.headersSent) return;
            const bodyBuf = Buffer.concat(gateChunks);
            const body = bodyBuf.toString('utf8').trim();
            if (navReq && body === 'forbidden') {
              res.writeHead(403, {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
                'x-dsh-pocket-gate': 'desktop-browser-access',
                ...securityHeaders(),
              });
              res.end(desktopAccessBlockedPageHtml());
            } else {
              res.writeHead(403, { ...proxyRes.headers });
              res.end(bodyBuf);
            }
          });
          proxyRes.on('error', () => res.destroy());
          return;
        }
        // 只给**未压缩**的 HTML 文档注入（SSE/WS/JS/CSS 原样透传；压缩流注入会损坏页面）。
        //
        // 性能（streaming inject）：旧实现把整个 HTML 收进 chunks[] 再 Buffer.concat，
        // 于是 TTFB 恒等于「上游把整页拼完」——实测上游 10 段 × 25ms 边拼边发时，
        // 透传 TTFB 3ms，注入分支 TTFB 318ms，首屏预加载与流式解析全部失效。
        // 现在改用 Transform 流：扫到 <head> 就地把注入塞进去，后续字节原样流过，
        // TTFB 回到「第一个 chunk 到达」的量级；只有整页都没有 <head>（异常页）才退回缓冲。
        if (fullInject && contentType.includes('text/html') && !isCompressed(proxyRes.headers)) {
          // 内容协商：上游为了让我们能注入而被强制 identity，代理→客户端这一段自己压。
          // HTML 压缩率很高（实测首页 41KB → 7.5KB），手机/隧道上是纯赚。
          const clientEnc = String(req.headers['accept-encoding'] ?? '');
          // 与下面的通用压缩分支用同一套 q 权重解析：`br;q=0` 是「明确不要 br」，
          // 用 /\bbr\b/ 判会照压不误，客户端解出乱码。
          const htmlEnc = acceptsEncoding(clientEnc, 'br') ? 'br' : (acceptsEncoding(clientEnc, 'gzip') ? 'gzip' : '');
          const upstreamTag = String(proxyRes.headers.etag ?? '');
          // 整体标签 = 「注入内容 + 上游文档版本」。两者都在**写响应头之前**就能确定，
          // 所以首次响应就能带上 ETag，浏览器第二次导航即可拿到 304。
          //
          // 旧写法把 bodyHash 也算进标签（`W/"<injectHash>-<bodyHash>"`），但 bodyHash 要等
          // 整页流完才知道，而头早已发出 —— 结果首屏响应根本没有 ETag，304 要到第三次
          // 导航才生效，等于把最大的那次收益（第二次打开省掉整页 41KB）白白丢掉。
          // 换成 upstreamTag 派生之后语义等价：上游 ETag 变了标签就变，注入内容变了
          // injectHash 就变，任一变化都不再命中 304。
          const respTag = upstreamTag
            ? `W/"${injectHash}-${createHash('sha1').update(upstreamTag).digest('hex').slice(0, 12)}"`
            : '';
          // 上游 ETag 没变 + 注入内容没变 → 可以回 304，让浏览器复用自己那份**已注入**的文档。
          // 只在「上游确实给了 ETag」时才走这条路：没有 ETag 就只能靠 content-length 猜，
          // 撞长度的概率虽低但一旦撞上就是「改了没效果」，不值当。
          if (respTag) {
            const inm = String(req.headers['if-none-match'] ?? '');
            if (inm.includes(respTag)) {
              proxyRes.resume();
              // 304 也要带 Vary：否则中间缓存会把「压缩版本可复用」这个判断套到
              // 不支持 br 的客户端头上。上游自己的 Vary 一并带上。
              res.writeHead(304, {
                etag: respTag,
                'cache-control': 'no-cache',
                vary: appendVary(proxyRes.headers.vary, 'Accept-Encoding'),
              });
              res.end();
              return;
            }
          }
          const outHeaders = { ...proxyRes.headers };
          delete outHeaders['content-length'];
          delete outHeaders['transfer-encoding'];
          delete outHeaders['last-modified'];
          delete outHeaders['expires'];
          if (respTag) outHeaders.etag = respTag;
          else delete outHeaders.etag;
          if (htmlEnc) outHeaders['content-encoding'] = htmlEnc;
          // no-cache（而不是 no-store）：允许浏览器存下来，但每次导航都必须回源验证。
          // 验证请求打到本代理，注入照做，所以拿到的永远是带补丁的文档——旧实现用
          // no-store 是为了防「中间层缓存了没补丁的旧文档」，改用 ETag 强校验后同样安全，
          // 却把重复导航从「重下 41KB」降到「一个 304」（实测 200 字节级）。
          outHeaders['cache-control'] = 'no-cache';
          outHeaders.vary = appendVary(outHeaders.vary, 'Accept-Encoding');
          res.writeHead(proxyRes.statusCode ?? 200, outHeaders);
          const injector = createHtmlInjector(fullInject);
          const sink = htmlEnc
            ? injector.pipe(htmlEnc === 'br'
              // flush —— 压缩器默认会攒够一块再吐，首屏第一段（HTML 头部 + 注入脚本）
              // 就卡在里面出不来：实测上游分段慢发时 TTFB 从 30ms 涨到 299ms，
              // 等于把流式注入的收益又还回去。每段强制 flush 后 TTFB 回到首块到达时间。
              // 注意两个压缩器的 flush 常量不同名：brotli 用 BROTLI_OPERATION_FLUSH(1)，
              // 传 Z_SYNC_FLUSH(2) 会被当成 BROTLI_OPERATION_FINISH 直接报
              // ERR_BROTLI_COMPRESSION_FAILED（2 恰好撞号）。
              ? createBrotliCompress({
                params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
                flush: zlibConstants.BROTLI_OPERATION_FLUSH,
              })
              : createGzip({ flush: zlibConstants.Z_SYNC_FLUSH }))
            : injector;
          sink.pipe(res);
          proxyRes.pipe(injector);
          res.on('close', () => { proxyRes.destroy(); injector.destroy(); sink.destroy(); });
          proxyRes.on('error', () => { injector.destroy(); res.destroy(); });
          proxyRes.on('aborted', () => { injector.destroy(); res.destroy(); });
          injector.on('error', () => res.destroy());
          return;
        }
        // 大 JSON/text 响应**流式压缩**（issue #12）：长会话历史一次返回 17MB+，
        // 局域网直连与隧道段都吃满带宽；压缩到 ~1MB。跳过已压缩、SSE 流
        // （/api/events.* 原样透传）、HTML（走上面的注入分支）。
        // brotli 质量选 6（issue #25）：zlib 默认 q11 压 17MB 要 40s+，手机直接超时；
        // q6 实测 128ms（比 gzip 的 88ms 略慢但同档）且输出更小（1.00MB vs 1.20MB）。
        const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
        // q 权重必须解析：`gzip;q=0` 是「明确不要 gzip」，旧实现用 /\bgzip\b/ 会照压不误，
        // 客户端解出来是乱码（这种头形在 iOS 低电量模式、部分企业代理里真的会出现）。
        const canGzip = acceptsEncoding(acceptEncoding, 'gzip');
        const canBr = acceptsEncoding(acceptEncoding, 'br');
        const isEventStream = contentType.includes('text/event-stream');
        const knownLen = Number(proxyRes.headers['content-length'] || 0);
        // 小响应别压：无 content-length 的 24B JSON 也会被旧实现拖去 br 压一遍，
        // 白付 CPU、丢掉 content-length（客户端就无法判断进度），压缩后反而更大。
        // 有 content-length 时按长度判断；没有时（chunked）先按「未知」放行压——
        // 但 SSE、204/304 这类已经在上面被排除。
        const shouldCompress = (canGzip || canBr)
          && !isCompressed(proxyRes.headers)
          && !isEventStream
          && (contentType.includes('application/json') || contentType.startsWith('text/'))
          && (knownLen === 0 ? true : knownLen >= 1024);
        if (shouldCompress) {
          const enc = canBr ? 'br' : 'gzip';
          const outHeaders = { ...proxyRes.headers };
          delete outHeaders['content-length'];
          delete outHeaders['transfer-encoding'];
          outHeaders['content-encoding'] = enc;
          // Vary 必须补：同一 URL 会因 Accept-Encoding 返回不同字节，少了它
          // 中间缓存（nginx/CDN/运营商透明代理）可能把 br 版本发给不支持 br 的客户端。
          outHeaders.vary = appendVary(outHeaders.vary, 'Accept-Encoding');
          res.writeHead(proxyRes.statusCode ?? 200, outHeaders);
          const z = enc === 'br'
            ? createBrotliCompress({ params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 } })
            : createGzip();
          proxyRes.pipe(z).pipe(res);
          // 任一端断开都要清理（含压缩流）。注意：不能用 proxyRes 的 'close'
          // 来掐 res——正常结束后 close 也会触发，此时压缩流可能还没写完，
          // 会误杀连接；异常中止用 'aborted'。
          res.on('close', () => { proxyRes.destroy(); z.destroy(); });
          proxyRes.on('error', () => { z.destroy(); res.destroy(); });
          proxyRes.on('aborted', () => { z.destroy(); res.destroy(); });
          z.on('error', () => res.destroy());
          return;
        }
        const passthroughHeaders = { ...proxyRes.headers };
        relaxStaticCache(cleanPath, passthroughHeaders);
        frozenStaticCache(cleanPath, passthroughHeaders, proxyRes.statusCode);
        res.writeHead(proxyRes.statusCode ?? 502, passthroughHeaders);
        proxyRes.pipe(res);
        // 任一端断开都要清理另一端：客户端断连销毁上游流（不留僵尸），
        // 上游流中途断开也要掐断客户端（否则响应头已发、体没发完 → 悬挂）
        res.on('close', () => proxyRes.destroy());
        proxyRes.on('error', () => res.destroy());
        proxyRes.on('close', () => { if (!res.writableEnded) res.destroy(); });
      },
    );
    proxyReq.on('error', (err) => {
      if (upstreamSettled) return;
      upstreamSettled = true;
      if (headerTimer) { clearTimeout(headerTimer); headerTimer = null; }
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`dsh-pocket: 无法连接上游 dsh web（${upstream.host}:${upstream.port}）——先启动 dsh web | ${err.message}`);
    });
    req.pipe(proxyReq);
    headerTimer = setTimeout(() => {
      if (upstreamSettled) return;
      upstreamSettled = true;
      headerTimer = null;
      dropIdleUpstreamSockets();
      proxyReq.destroy();
      if (!upstreamRetried && retryableUpstream) {
        upstreamRetried = true;
        log?.(`${req.method} ${req.url} 上游 ${headerTimeoutMs}ms 未给响应头，已清空闲连接，重发一次`);
        forwardUpstream();
        return;
      }
      if (!res.headersSent) {
        res.writeHead(502, {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'x-dsh-pocket-upstream-header-timeout': '1',
        });
      }
      res.end(`dsh-pocket: 上游 ${upstream.host}:${upstream.port} 在 ${headerTimeoutMs}ms 内没有返回响应头，重发一次仍然失败。请确认 dsh web 是否正常。`);
    }, headerTimeoutMs);
    headerTimer.unref?.();
    };
    forwardUpstream();
  });

  // WebSocket upgrade（DSH 的 /api/events.mux + events.host 流式通道）原样透传
/**
 * 插件的静态客户端代码（/dsh-genui/runtime.js 这类没有内容哈希的 js/css）上游给的是 no-cache，
 * 每次打开都要重新走一次请求；手机端和几条 SSE 长连接抢同一批连接槽，排队就变成「打开很慢」。
 * 这里只对「脚本/样式/字体」放宽到 60 秒 + stale-while-revalidate，HTML 与 API 一律不动。
 * 60 秒的代价：插件更新后最多一分钟还跑旧代码（刷新页面即可强制生效）。
 */
function relaxStaticCache(pathname, headers) {
  const p = String(pathname ?? '');
  if (!/\.(?:js|mjs|css|woff2?|ttf)$/i.test(p)) return;
  const cc = String(headers['cache-control'] ?? '');
  // no-store 是上游明确「不要留」的更强语义，不能因为「是个 .css」就替它做主缓存下来。
  if (/no-store/i.test(cc)) return;
  if (/immutable|max-age=[1-9]/i.test(cc)) return;
  headers['cache-control'] = 'public, max-age=60, stale-while-revalidate=600';
}

/**
 * 带内容哈希的构建产物（Vite/webpack 的 `index-CI8Qh4TC.js`、`runtime.3f2a9b.js` 这类）
 * 可以放心长缓存：文件名一变 URL 就变，不存在「改了没效果」。这类文件实测占首屏字节
 * 的大头（app/dist 那 139KB 的 index-*.js 就是这种名字），浏览器每次都回源验证是纯浪费。
 *
 * 判定刻意保守——必须同时满足「扩展名是静态资源」+「文件名里有一段 ≥8 位的十六进制/base64
 * 哈希」+「上游没有明确要求不缓存」+「响应成功」。错误响应（404/500）即使路径长得像
 * 哈希资源也不能 immutable：故障恢复后浏览器会一直复用那份错误响应。
 * 拿不准就交给上面的 relaxStaticCache 兜底。
 */
function frozenStaticCache(pathname, headers, status = 200) {
  // 4xx/5xx 不是不可变资源：文件名是哈希只说明 URL 唯一，不说明这次请求成功。
  if (Number(status) >= 400) return;
  const p = String(pathname ?? '');
  if (!/\.(?:js|mjs|css|woff2?|ttf|otf)$/i.test(p)) return;
  const base = p.slice(p.lastIndexOf('/') + 1);
  // index-CI8Qh4TC.js / app.3f2a9b1c.js / chunk_9a8b7c6d5e.css —— 段长 ≥8 且含数字与字母
  if (!/[.-][A-Za-z0-9_-]{8,}(?=\.)/.test(base)) return;
  if (!/\d/.test(base) || !/[A-Za-z]/.test(base)) return;
  const cc = String(headers['cache-control'] ?? '');
  if (/no-store|no-cache/i.test(cc)) return;
  headers['cache-control'] = 'public, max-age=31536000, immutable';
}

/**
 * 解析 Accept-Encoding 里某个编码是否可用（尊重 q 权重）。
 * 旧实现用 /\bgzip\b/ 测试，`gzip;q=0` 会被误判成「客户端要 gzip」。
 */
function acceptsEncoding(header, coding) {
  const value = String(header ?? '');
  if (value === '') return false;
  const re = new RegExp(`(?:^|,)\\s*${coding}\\s*(?:;\\s*q\\s*=\\s*([0-9.]+))?`, 'i');
  const m = re.exec(value);
  if (!m) return false;
  if (m[1] === undefined) return true;
  const q = Number(m[1]);
  return Number.isFinite(q) && q > 0;
}

/** 往 Vary 里追加一个值而不重复（大小写不敏感）。 */
function appendVary(current, value) {
  const existing = String(current ?? '').trim();
  if (existing === '') return value;
  const parts = existing.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.some((p) => p.toLowerCase() === value.toLowerCase())) return existing;
  return `${existing}, ${value}`;
}

  // ws 只在真的用到时才加载：插件在没装 ws 的旧环境里仍能正常启动（只是少了合流）。
  let sseMuxWss = null;
  let sseMuxWsModule = null;
  async function attachSseMux(req, socket, head) {
    try {
      if (!sseMuxWsModule) sseMuxWsModule = await import('ws');
      if (!sseMuxWss) sseMuxWss = createSseMuxWebSocketServer(sseMuxWsModule);
      sseMuxWss.handleUpgrade(req, socket, head, (ws) => {
        createSseMuxSession({ ws, req, upstream, log, agent: upstreamAgent });
        log?.('dsh-pocket: sse-mux attached | SSE 合流已建立');
      });
    } catch (err) {
      log?.(`dsh-pocket: sse-mux unavailable (${err?.message ?? err}) — 页面会退回原生 EventSource`);
      try { socket.destroy(); } catch {}
    }
  }

  server.on('upgrade', (req, socket, head) => {
    // 与 HTTP 侧同一套判定（issue #90）：否则伪造 Host 的 WS 握手仍可绕过局域网开关
    const host = policyHost(req, String(req.headers.host ?? ''));
    const isPublic = isPublicRequest(req, host);
    // 局域网访问关闭：拦截经局域网 Host 的 WS 握手（公网/loopback 放行——issue #66 fail closed）
    if (!isPublic && !isLoopbackHost(host) && !lanAccessEnabled()) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    // WebSocket 同样校验（防止绕过 HTTP 认证从 WS 进入；含临时 PIN，issue #69）
    if (auth) {
      const protectedHost = isProtectedHost(host, auth.isProtected);
      const token = protectedHost ? (auth.getToken?.(host) ?? null) : null;
      // 与 HTTP 侧同一条 fail-closed 边界（审计 P0-1）：无可用凭据时不放行握手。
      if (protectedHost && !token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const altTokens = token && typeof auth.getAltTokens === 'function' ? (auth.getAltTokens(host) ?? []) : [];
      const acceptedTokens = token ? [token, ...altTokens] : [];
      // WS 握手上的 ?token= 与 HTTP 侧同权（issue #90）：不并入限速的话，攻击者
      // 只要把穷举换到 upgrade 请求上就照样不受限。
      const wsIp = clientIp(req);
      const wsGuess = hasQueryToken(req);
      if (token && wsGuess) {
        const rl = limiter?.status(wsIp) ?? { locked: false, retryAfter: 0 };
        if (rl.locked) {
          socket.write(`HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${rl.retryAfter}\r\nConnection: close\r\n\r\n`);
          socket.destroy();
          return;
        }
      }
      const wsAuth = authCheck(req, acceptedTokens, auth.sessionKey ?? null);
      if (token && !wsAuth.ok) {
        if (wsGuess) {
          limiter?.record(wsIp);
          log?.(`dsh-pocket: bad ws ?token= from ${wsIp} | WS 密码错误 IP: ${wsIp}`);
        }
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      if (token && wsAuth.ok && wsGuess) limiter?.clear(wsIp);
    }
    // SSE 合流端点：代理自己接（不转上游），把页面的 N 条 EventSource 并成 1 条 WS
    if (process.env.DSH_POCKET_SSE_MUX !== '0' && pathnameOf(req.url) === SSE_MUX_PATH) {
      void attachSseMux(req, socket, head);
      return;
    }
    const headers = loopbackAuthority({ ...req.headers }, upstream);
    const proxyReq = httpRequest({
      // 同样清掉历史遗留的 dsh-desktop-* 参数（issue #75）
      host: upstream.host, port: upstream.port, method: req.method, path: stripDesktopMarkers(req.url), headers, agent: upstreamAgent,
    });
    proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\n');
      // 原样回传上游的 upgrade 头（Sec-WebSocket-Accept 等）
      const raw = [];
      for (const [k, v] of Object.entries(proxyRes.headers)) {
        raw.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
      }
      socket.write(`${raw.join('\r\n')}\r\n\r\n`);
      if (proxyHead?.length) socket.write(proxyHead);
      // pipe 必须 end:false：默认 end:true 会在对端 FIN 时抢先 end() 对端 socket
      // （优雅 FIN），此时 teardown 的 destroy() 已无法强制关闭对方——上游只收
      // 到 FIN 进入 half-open 永不关闭（PR #56）。半关闭统一交给下面的 'end'
      // 监听 → teardown destroy（RST 强制关闭双方）。
      socket.pipe(proxySocket, { end: false });
      proxySocket.pipe(socket, { end: false });
      // 心跳注入（PR #41）：保活 + 静默断链检测（见 attachWebSocketHeartbeat）
      if (heartbeat !== false) attachWebSocketHeartbeat(socket, heartbeat ?? {});
      // 任一端断开都要清理另一端（避免上游残留僵尸连接占用 dsh 连接槽）。
      // 上游侧必须 resetAndDestroy（发 RST）：destroy() 只发干净 FIN，而上游
      // http server 默认 allowHalfOpen=true，收到 FIN 不自动关闭 → 上游仍悬挂
      // （PR #56 实测）。RST 强制对端立即关闭。
      const teardown = () => {
        try { proxySocket.resetAndDestroy?.() ?? proxySocket.destroy(); } catch { try { proxySocket.destroy(); } catch {} }
        try { socket.destroy(); } catch {}
      };
      // 上游侧透传 socket 的读错误（如 dsh web 重启/断开时的 ECONNRESET）必须
      // 吞掉并清理对端，否则未处理的 'error' 事件会让整个 dsh web 进程崩溃退出。
      proxySocket.on('error', () => { try { socket.destroy(); } catch {} });
      proxySocket.on('close', teardown);
      socket.on('close', teardown);
      // 半关闭（收到对端 FIN 的 'end'）对双向转发同样意味着这一端要走了：http server
      // 默认 allowHalfOpen=true，收到 FIN 只触发 'end' 不自动关——若不在 'end' 时销毁，
      // 浏览器/App 直接关页（不发 WS close 帧就 FIN）留下的连接会永久挂在 half-open
      // 状态，上游连接槽被占（且 server.close() 永远等不完）。双向流里半关闭无意义。
      socket.on('end', teardown);
      proxySocket.on('end', teardown);
    });
    // 上游返回普通 HTTP 响应（非 101）：把状态码/头回写后断开，别让客户端永久挂起
    proxyReq.on('response', (proxyRes) => {
      if (proxyRes.statusCode === 101) return; // 理论上 101 走 upgrade 事件
      try {
        const raw = [`HTTP/1.1 ${proxyRes.statusCode} ${proxyRes.statusMessage ?? ''}`.trim()];
        for (const [k, v] of Object.entries(proxyRes.headers)) {
          const lk = k.toLowerCase();
          // body 按流转发：沿用不匹配的长度或 chunked 编码会让客户端等字节或解出乱码，
          // 这里改由 Connection: close 定界。
          if (lk === 'content-length' || lk === 'transfer-encoding' || lk === 'connection') continue;
          raw.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
        }
        raw.push('Connection: close');
        // 非 101 的拒绝响应（401/403/404…）常带说明原因的正文，只回头会把细节丢掉。
        // 先写头再 pipe body，body 写完自动 FIN，客户端不会悬着。
        socket.write(raw.join('\r\n') + '\r\n\r\n');
        proxyRes.pipe(socket);
        proxyRes.on('error', () => socket.destroy());
      } catch { socket.destroy(); }
    });
    proxyReq.on('error', () => socket.destroy());
    // 关键：浏览器在握手请求后可能立即发出首帧（如 mux 流的初始 RPC），
    // node 把它放在 upgrade 事件的 head 里。必须先于 end() 写入 proxyReq，
    // 让上游在 upgrade 事件里就拿到它（与直连行为一致）；等 101 之后再写
    // 会变成迟到的 socket 数据，DSH 的 mux 协议可能错过这个窗口。
    if (head?.length) proxyReq.write(head);
    proxyReq.end();
    socket.on('error', () => socket.destroy());
  });

  // 跟踪所有 TCP 连接（含 WebSocket upgrade 后的 socket——Node 的
  // closeAllConnections 不包含它们，不手动销毁 close() 会永远等）
  const clientSockets = new Set();
  server.on('connection', (sock) => {
    clientSockets.add(sock);
    sock.on('close', () => clientSockets.delete(sock));
    sock.on('error', () => {}); // 防未处理 error 崩进程
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const actualPort = server.address().port;
      resolve({
        server,
        port: actualPort,
        close: () => new Promise((r) => {
          for (const s of clientSockets) { try { s.destroy(); } catch { /* 忽略 */ } }
          // 关掉上游连接池里的空闲 socket，否则它们会把 server.close() 拖住
          // （Node 的 close 会等所有活跃连接结束，空闲 keep-alive socket 也算）
          upstreamAgent.destroy();
          server.close(() => r());
        }),
      });
    });
  });
}
