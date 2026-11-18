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
 * 给滚动容器挂上「上滚到顶加载更早」的监听。
 * 用边沿触发（once）：到顶触发一次，离开顶部再回来才允许下一次。
 * isLoading() 返回 true 时不触发，避免重复请求。返回 detach 函数。
 */
export function attachScroll(el, { onLoadOlder, isLoading, log, topThreshold = 80 } = {}) {
  if (!el || typeof onLoadOlder !== 'function') return () => {};
  let armed = true;
  let sawScroll = false;
  const notify = (level, msg) => {
    try { log?.(level, msg); } catch { /* 忽略 */ }
  };
  const onScroll = () => {
    if (!sawScroll) {
      sawScroll = true;
      notify('info', `chat-scroll: 滚动监听生效 scrollTop=${el.scrollTop}/${el.scrollHeight - el.clientHeight}`);
    }
    if (typeof isLoading === 'function' && isLoading()) return;
    if (!isAtTop(el, topThreshold)) {
      armed = true;
      return;
    }
    if (!armed) return;
    armed = false;
    notify('info', `chat-scroll: 上滚到顶，加载更早消息 scrollTop=${el.scrollTop}`);
    onLoadOlder();
  };
  el.onscroll = onScroll;
  return () => {
    if (el.onscroll === onScroll) el.onscroll = null;
  };
}
