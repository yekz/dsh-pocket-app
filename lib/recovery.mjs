// 断线 / 重启恢复（issue：关掉或重启 dsh web 后 pocket 静默死亡）。
//
// 背景：代理跑在 dsh web 进程内（lib/index.js → service.startProxy），关/重启 dsh web
// 时代理跟着一起死 → 页面里的 WebSocket / SSE 全部断开。重启后 sessionKey 与
// launchToken 都变了（会话保持，issue #33），旧登录 cookie 失效；而代理的 401 重试
// 只对浏览器 HTML 导航生效（proxy.mjs 只认 isHtmlRequest），SPA 的 /api 与 WS 的 401
// 一律原样透传 → 页面停在全 401 僵死，既不自恢复也没有任何提示。
//
// 修法：代理暴露一个**免鉴权**的本地短路端点 /__dsh-pocket/health，回当前进程 epoch；
// 注入到页面的脚本每 ~5s 探一次：
//   - 探不到（代理随 dsh web 一起死了）→ 顶部横幅「DSH 已断开或正在重启…」
//   - 探到了但 epoch 与页面注入时不同（dsh web 刚重启过）→ location.reload()，
//     落到密码页重新认证（LAN PIN 稳定，重载即重新种 cookie，无感恢复）
//   - 探到且 epoch 相同 → 隐藏横幅
// epoch 变化同时会让注入内容变 → proxy.mjs 的整体 ETag 跟着变 → reload 不会命中 304。
// 快速隧道重启后域名 + PIN 都会变，旧地址彻底作废、探不到 → 只给「重新扫码」提示，
// 不做自动恢复（这正是用户能感知到、并且知道下一步该做什么的状态）。

export const HEALTH_PATH = '/__dsh-pocket/health';
export const RECOVERY_MARK = 'data-dsh-pocket-recovery="1"';

/** 探不到后的提示。离线超过这个时长，升级为可操作的重新扫码提示。 */
const OFFLINE_REENTER_MS = 15000;
/** 探询间隔。proxy.mjs 的 notify 脚本用 4s；这里稍宽一点，避免和通知轮询叠加。 */
const POLL_INTERVAL_MS = 5000;

/**
 * 是否需要重载：页面注入的 epoch 与当前进程 epoch 都非空且不等，才重载。
 *
 * 两边任一为空都返回 false：页面没带 epoch（旧代理 / CLI 直连没传 processEpoch）或
 * 服务端没带（老版本）时都无从比较，重载只会把一次偶发探询失败放大成白屏。
 *
 * @param {string} myEpoch 页面注入时拿到的进程 epoch
 * @param {string} servedEpoch 健康端点返回的当前进程 epoch
 * @returns {boolean}
 */
export function shouldReload(myEpoch, servedEpoch) {
  return Boolean(myEpoch) && Boolean(servedEpoch) && myEpoch !== servedEpoch;
}

/**
 * 生成注入页面的恢复脚本（完整 <script> 标签）。
 *
 * @param {string} epoch 当前 dsh web 进程的 epoch（由 lib/index.js 每次 apply 生成一次）
 * @returns {string}
 */
export function recoveryScript(epoch) {
  const safeEpoch = JSON.stringify(String(epoch ?? ''));
  const safePath = JSON.stringify(HEALTH_PATH);
  const script = [
    '!function(){try{',
    'if(self.__dshPocketRecovery)return;self.__dshPocketRecovery=1;',
    'var MY_EPOCH=' + safeEpoch + ',EP=' + safePath + ',',
    'OFFLINE_MS=' + OFFLINE_REENTER_MS + ',POLL_MS=' + POLL_INTERVAL_MS + ',',
    'banner=null,offlineSince=0;',
    'function ensureBanner(){',
    'if(banner)return banner;',
    'try{',
    'var d=document.createElement("div");',
    'd.id="__dsh_pocket_recovery_banner";',
    'd.setAttribute(' + JSON.stringify('data-dsh-pocket-recovery-banner') + ',',
    '"1");',
    'd.style.cssText="position:fixed;top:0;left:0;right:0;z-index:2147483646;',
    'padding:10px 14px;font-size:13px;line-height:1.4;text-align:center;',
    'color:#7c2d12;background:#fde68a;box-shadow:0 2px 8px rgba(0,0,0,.18);",',
    'd.style.display="none";',
    '(document.body||document.documentElement).appendChild(d);',
    'banner=d;',
    '}catch(e){}',
    'return banner;',
    '}',
    'function show(msg){var b=ensureBanner();if(!b)return;b.textContent=msg;b.style.display="block";}',
    'function hide(){if(banner){banner.style.display="none";}}',
    'function tick(sig){',
    'fetch(EP+"?_="+Date.now(),{cache:"no-store",credentials:"omit",signal:sig})',
    '.then(function(r){return r.ok?r.json():{ok:false};})',
    '.then(function(j){',
    'if(!j||!j.ok||!j.epoch){throw new Error("bad");}',
    'offlineSince=0;hide();',
    'if(shouldReload(MY_EPOCH,j.epoch)){location.reload();}',
    '})',
    '.catch(function(){',
    'if(!offlineSince)offlineSince=Date.now();',
    'var elapsed=Date.now()-offlineSince;',
    'if(elapsed>=OFFLINE_MS){',
    'show("DSH 已断开很久了。请在电脑端 DSH Pocket 设置页重新扫码（公网地址或密码可能已变化）。");',
    '}else{',
    'show("DSH 已断开或正在重启，正在等待恢复…");',
    '}',
    '});',
    '}',
    // 启动先立刻探一次：代理随 dsh web 一起死时要马上能显示断开横幅，
    // 不能等下一个轮询周期。之后交给共用调度器（lib/poller.mjs）——
    // 单定时器、in-flight 保护、超时 abort、隐藏降频。调度器缺失（调用方传了
    // 不含它的自定义 injectHtml）时就只有这一次探测，不再自己起不受控的 setInterval。
    'tick();',
    'var poll=self.__dshPocketPoll;',
    'if(typeof poll==="function"){poll(POLL_MS,tick);}',
    'try{document.addEventListener("visibilitychange",function(){',
    'if(!document.hidden)tick();});}catch(e){}',
    '}catch(e){}}();',
  ].join('');
  // shouldReload 以字符串内联，避免给浏览器加全局依赖；逻辑与导出函数保持一致。
  return '<script ' + RECOVERY_MARK + '>function shouldReload(a,b){'
    + 'return Boolean(a)&&Boolean(b)&&a!==b;}' + script + '</script>';
}
