// 前端视图模式的权威存储。Rust settings.json 是单一权威：启动时 get_view_mode
// 读一次，之后 pocket://view-mode 事件持续下发。前端所有模式判断都读这里，
// 不再从 localStorage 镜像猜（那份镜像与 Rust 会漂移，正是「顶栏显示网页但实际在
// 原生页」这类状态分离的根源）。localStorage 读写仅留在 chat-config.js 给非 Tauri
// 环境兜底，不参与本模块的决策。
export function createViewModeStore(initial = 'web') {
  let mode = initial === 'native' ? 'native' : 'web';
  const listeners = new Set();

  return {
    /** 应用 Rust 下发的权威值。只认 native/web，其它归一为 web。变化才通知。 */
    apply(next) {
      const value = next === 'native' ? 'native' : 'web';
      if (value === mode) return value;
      mode = value;
      for (const fn of listeners) {
        try { fn(mode); } catch { /* 单个订阅者抛错不影响其他人 */ }
      }
      return value;
    },

    get() {
      return mode;
    },

    /** 订阅模式变化；返回退订函数。 */
    onChange(fn) {
      if (typeof fn !== 'function') return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
