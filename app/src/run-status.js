// 运行状态回显：把 AG-UI 的 RUN_* 事件映射为用户可见状态。
// CopilotKit 内部虽订阅了 onRunErrorEvent，但只用它触发重绘，不展示失败原因，
// 因此错误必须自己渲染。纯逻辑抽本模块，node:test 直接测，浏览器侧只接线。

const FALLBACK_ERROR = '运行失败（无详细信息）';

/** 从 RUN_ERROR 事件里提取用户可读的错误文案。兼容 message / error.message / error 字符串。 */
export function runErrorMessage(event) {
  if (!event) return FALLBACK_ERROR;
  const candidates = [event.message, event.error?.message, event.error];
  for (const c of candidates) {
    if (c != null && c !== '') return String(c);
  }
  return FALLBACK_ERROR;
}

/** 是否 RUN_ERROR 事件。 */
export function isRunErrorEvent(event) {
  return !!event && event.type === 'RUN_ERROR';
}

/**
 * 轻量可订阅状态机。getSnapshot 在未变化时返回同一引用，满足
 * React useSyncExternalStore 对 snapshot 引用稳定性的要求。
 */
export function createRunStatus() {
  let snapshot = { status: 'idle', message: null };
  const listeners = new Set();

  const update = (next) => {
    if (next.status === snapshot.status && next.message === snapshot.message) return;
    snapshot = next;
    for (const fn of [...listeners]) {
      try { fn(); } catch { /* 单个订阅者异常不影响其它 */ }
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(fn) {
      if (typeof fn === 'function') listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onEvent(event) {
      const type = event?.type;
      if (type === 'RUN_STARTED') update({ status: 'running', message: null });
      else if (type === 'RUN_ERROR') update({ status: 'error', message: runErrorMessage(event) });
      else if (type === 'RUN_FINISHED') update({ status: 'done', message: null });
      // 其它事件（文本/工具/状态）不改变运行状态
    },
    reset() {
      update({ status: 'idle', message: null });
    },
  };
}
