// 统一同步事件总线。
// 一处收更新请求，按数据域排队；用户动作 immediate，后台变更合并。
// 事件只带「哪里变了 / 为什么 / 优先级」，不带数据。壳收到 signal 后按 scope 拉。

export const SYNC_KINDS = Object.freeze([
  'sessions', 'live', 'project', 'git', 'artifacts', 'notify', 'machine',
]);

/**
 * @param {object} [opts]
 * @param {number} [opts.debounceMs] 普通变更的合并窗口。
 * @param {number} [opts.maxQueue] 每个 kind 的待处理上限。
 * @param {number} [opts.maxAttempts] 单次请求最多尝试几次。
 * @param {()=>number} [opts.now] 时钟（测试注入）。
 * @param {(event:object)=>Promise<void>} [opts.onRequest] 真正触发拉取的函数。
 * @param {{warn?:(msg:string)=>void}} [opts.log]
 */
export function createSyncBus({
  debounceMs = 300,
  maxQueue = 64,
  maxAttempts = 2,
  now = () => Date.now(),
  onRequest = async () => {},
  log = null,
} = {}) {
  let stopped = false;
  const lanes = new Map();

  function laneOf(kind) {
    let lane = lanes.get(kind);
    if (!lane) {
      lane = { timer: null, pending: new Map(), queue: [], running: false };
      lanes.set(kind, lane);
    }
    return lane;
  }

  function keyOf(event) {
    if (event.dedupeKey) return event.dedupeKey;
    const s = event.scope ?? {};
    return [event.kind, s.serverId ?? '', s.workspaceId ?? '', s.sessionId ?? '', event.reason ?? ''].join(':');
  }

  async function drain(kind) {
    const lane = laneOf(kind);
    if (lane.running) return;
    lane.running = true;
    try {
      while (!stopped && lane.queue.length > 0) {
        const event = lane.queue.shift();
        try {
          await onRequest(event);
        } catch (err) {
          const attempt = (event.attempt ?? 0) + 1;
          if (attempt < maxAttempts) {
            lane.queue.unshift({ ...event, attempt });
            await new Promise((resolve) => setTimeout(resolve, 10 * attempt));
          } else {
            log?.warn?.(`dsh-pocket: sync ${kind} 放弃 ${event.reason ?? ''} | ${err?.message ?? err}`);
          }
        }
      }
    } finally {
      lane.running = false;
    }
  }

  function flush(kind) {
    const lane = laneOf(kind);
    if (lane.timer !== null) { clearTimeout(lane.timer); lane.timer = null; }
    for (const event of lane.pending.values()) {
      if (lane.queue.length >= maxQueue) {
        lane.queue.shift();
        log?.warn?.(`dsh-pocket: sync ${kind} 队列满，丢掉最旧的一拍`);
      }
      lane.queue.push(event);
    }
    lane.pending.clear();
    void drain(kind);
  }

  function request(event) {
    if (stopped || !event || !SYNC_KINDS.includes(event.kind)) return false;
    const lane = laneOf(event.kind);
    const immediate = event.priority === 'immediate';
    const item = {
      ...event,
      scope: event.scope ?? {},
      priority: immediate ? 'immediate' : 'normal',
      attempt: 0,
      at: now(),
    };
    // 用户动作覆盖同域的后台变更：不必再拉一次旧快照。
    if (immediate) lane.pending.clear();
    lane.pending.set(keyOf(item), item);
    if (immediate) {
      flush(event.kind);
    } else if (lane.timer === null) {
      const timer = setTimeout(() => { lane.timer = null; flush(event.kind); }, debounceMs);
      lane.timer = timer;
      timer.unref?.();
    }
    return true;
  }

  function stop() {
    stopped = true;
    for (const lane of lanes.values()) {
      if (lane.timer !== null) { clearTimeout(lane.timer); lane.timer = null; }
      lane.pending.clear();
      lane.queue.length = 0;
    }
  }

  return { request, stop };
}
