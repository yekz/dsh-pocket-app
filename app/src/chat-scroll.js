// 聊天消息流的滚动控制纯逻辑。
// CopilotKit 内置 autoScroll="pin-to-bottom" 管新消息追加，但它不处理两件事：
// ① 首次异步 setMessages 注入历史时不滚到底（threadId 固定，不触发强制贴底）；
// ② 上滚到顶加载更早消息。这里补这两块，浏览器侧（chat.jsx）只做事件接线。
// 纯函数放本模块，node:test 用假 DOM 对象直接测。

const CONTENT_SELECTOR = '[data-testid="copilot-scroll-content"]';

/** 从内容节点往上找第一个真正可滚动的祖先（scrollHeight > clientHeight）。 */
export function findScrollEl(root) {
  if (!root?.querySelector) return null;
  const content = root.querySelector(CONTENT_SELECTOR);
  if (!content) return null;
  let el = content.parentElement;
  while (el) {
    if (el.scrollHeight > el.clientHeight && typeof el.scrollTo === 'function') return el;
    el = el.parentElement;
  }
  return null;
}

/** 距底部是否在阈值内（贴底判定）。 */
export function isNearBottom(el, threshold = 24) {
  if (!el) return true;
  return el.scrollHeight - el.clientHeight - el.scrollTop <= threshold;
}

/** 是否滚到顶部（触发加载更早）。 */
export function isAtTop(el, threshold = 48) {
  if (!el) return false;
  return el.scrollTop <= threshold;
}

/** 把容器滚到底。behavior='instant' 用于首次注入，不做动画。 */
export function scrollToBottom(el, behavior = 'instant') {
  if (!el || typeof el.scrollTo !== 'function') return;
  el.scrollTo({ top: el.scrollHeight, behavior });
}

/**
 * 合并更早一页与当前消息：按 id 去重，更早的排前面。
 * 重叠 id 保留 current 的版本（较新，可能已更新），保证顺序旧→新。
 */
export function mergeOlderMessages(older, current) {
  const prev = Array.isArray(older) ? older : [];
  const next = Array.isArray(current) ? current : [];
  const seen = new Set(next.map((m) => m?.id).filter((id) => id != null));
  const head = prev.filter((m) => m?.id != null && !seen.has(m.id));
  return [...head, ...next];
}

/**
 * 轮询 scrollTop 检测「上滚到顶加载更早」，不依赖 scroll 事件。
 *
 * 真机教训（MuMu WebView + CopilotKit StickToBottom）：scroll 事件完全不可靠——
 * 视觉能滚、贴底用的是 scrollTo（生效），但 onscroll / 捕获阶段 scroll 监听
 * 一次都不触发。历史后台刷新还会重建滚动 DOM 节点，挂在旧节点上的监听也作废。
 * 唯一稳的信号是直接读 scrollTop。用低频 setInterval（默认 150ms，上拉加载
 * 本就不需要实时）轮询 findScrollEl(root) 拿到的容器。
 *
 * 用边沿触发：到顶触发一次，离开顶部再回来才允许下一次。
 * isLoading() 返回 true 时不触发，避免重复请求。返回 detach 函数。
 */
export function attachScroll(root, { onLoadOlder, isLoading, log, topThreshold = 80, intervalMs = 150, scheduler } = {}) {
  if (!root || typeof onLoadOlder !== 'function') return () => {};
  // scheduler 可注入，仅测试用：{ setInterval, clearInterval }。
  const setTimer = scheduler?.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const clearTimer = scheduler?.clearInterval ?? ((id) => clearInterval(id));
  let armed = true;
  let sawScroll = false;
  let lastTop = null;
  const notify = (level, msg) => {
    try { log?.(level, msg); } catch { /* 忽略 */ }
  };
  const tick = () => {
    const el = findScrollEl(root);
    if (!el) return;
    const top = el.scrollTop;
    const range = el.scrollHeight - el.clientHeight;
    if (range < 50) return; // 只认真正可滚动的容器
    if (lastTop === null || Math.abs(top - lastTop) >= 2) {
      if (!sawScroll) {
        sawScroll = true;
        notify('info', `chat-scroll: 滚动监听生效 scrollTop=${top}/${range}`);
      }
      if (!(typeof isLoading === 'function' && isLoading())) {
        if (!isAtTop(el, topThreshold)) {
          armed = true;
        } else if (armed) {
          armed = false;
          notify('info', `chat-scroll: 上滚到顶，加载更早消息 scrollTop=${top}`);
          onLoadOlder();
        }
      }
    }
    lastTop = top;
  };
  const timer = setTimer(tick, intervalMs);
  return () => clearTimer(timer);
}
