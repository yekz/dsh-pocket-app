// 页面轮询调度器（性能 P1）：注入脚本共用的**一条**定时器。
//
// 背景：注入到页面的两条轮询各自起 setInterval —— 任务通知 4 秒一次拉
// /__dsh-pocket/notify，断线恢复 5 秒一次探 /__dsh-pocket/health。两条都：
//   - 没有「上一轮还没回来就跳过」的保护 → 链路一抖就叠一堆挂起的 fetch；
//   - 没有超时 → 挂起的连接不会被释放；
//   - 页面隐藏后仍按原间隔跑。
// 在手机上这三点叠加的后果很直接：射频一直高功率（发烫），并且 WebView 对同一
// host 的 HTTP/1.1 并发连接（约 6 条）被挂起请求占满后，页面自己的 /api 与 SSE
// 全部排队 —— 表现就是整页「卡死」，连底栏点击都没反应。
//
// 这里把「什么时候跑」统一收口：
//   - 全页只留 1 条 setInterval（1 秒一跳，按各任务的 next 到期时间触发）；
//   - 同一任务上一轮还在跑就跳过本轮，绝不并发；
//   - 每轮给任务一个 AbortSignal，超时自动 abort 并释放，下一轮重新开始；
//   - 页面隐藏时间隔放大 HIDDEN_FACTOR 倍，切回前台立刻补跑一次。
//
// 脚本以字符串注入页面，测试时用 node:vm 直接跑 pollerBody()（见 test/poller.test.js）。

/** 注入判重标记（和通知/恢复脚本一样写在 <script> 属性上）。 */
export const POLLER_MARK = 'data-dsh-pocket-poller="1"';

/**
 * 调度器脚本正文（不含 <script> 标签）。
 *
 * 页面上暴露的唯一入口：`self.__dshPocketPoll(间隔毫秒, 函数)`，返回注销函数。
 * 回调收到一个 AbortSignal（浏览器没有 AbortController 时是 undefined）。
 *
 * @returns {string}
 */
export function pollerBody() {
  return [
    '!function(){try{',
    'if(self.__dshPocketPoll)return;',
    // 1 秒一跳：到期判断本身极便宜，真正的网络请求由各任务的间隔决定。
    'var TICK=1000,TIMEOUT=4000,HIDDEN_FACTOR=6;',
    'var tasks=[],timer=0;',
    // 页面隐藏时把间隔放大：后台标签页/切走的 WebView 不值得按前台频率打网络。
    'function iv(ms){try{return document.hidden?ms*HIDDEN_FACTOR:ms;}catch(e){return ms;}}',
    'function run(t){',
    'if(t.running)return;',
    't.running=1;',
    'var ctrl=null,done=false,to=0;',
    'try{if(typeof AbortController==="function")ctrl=new AbortController();}catch(e){}',
    'function finish(){if(done)return;done=true;t.running=0;if(to){try{clearTimeout(to);}catch(e){}to=0;}}',
    'try{to=setTimeout(function(){try{if(ctrl)ctrl.abort();}catch(e){}finish();},TIMEOUT);}catch(e){}',
    'var p=null;',
    'try{p=t.fn(ctrl?ctrl.signal:undefined);}catch(e){finish();return;}',
    'if(p&&typeof p.then==="function"){try{p.then(finish,finish);}catch(e){finish();}}else finish();',
    '}',
    'function step(){',
    'var now=Date.now();',
    'for(var i=0;i<tasks.length;i++){',
    'var t=tasks[i];',
    'if(now<t.next)continue;',
    't.next=now+iv(t.ms);',
    'run(t);',
    '}',
    '}',
    'function start(){if(timer)return;try{timer=setInterval(step,TICK);}catch(e){timer=0;}}',
    'function stop(){if(!timer)return;try{clearInterval(timer);}catch(e){}timer=0;}',
    'self.__dshPocketPoll=function(ms,fn){',
    'var t={ms:ms,next:Date.now()+iv(ms),fn:fn,running:false};',
    'tasks.push(t);start();',
    'return function(){var i=tasks.indexOf(t);if(i<0)return;tasks.splice(i,1);if(!tasks.length)stop();};',
    '};',
    // 切回前台立刻补跑一次：后台被放大后的间隔可能还差很久才到点，
    // 而用户刚回到页面时最在意的就是「状态是不是最新的」。
    'try{document.addEventListener("visibilitychange",function(){if(!document.hidden)step();});}catch(e){}',
    '}catch(e){}}();',
  ].join('');
}

/**
 * 完整可注入的 <script> 标签。放在 DEFAULT_INJECT 最前面，
 * 保证通知脚本与恢复脚本注册时调度器一定已存在。
 *
 * @returns {string}
 */
export function pollerScript() {
  return `<script ${POLLER_MARK}>${pollerBody()}</script>`;
}
