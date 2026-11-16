// 当前会话的「任务清单 + 子代理」计数：底栏中间那颗计数胶囊的唯一数据源。
//
// 这两件事都不能从页面 DOM 里抓：
//   1. 任务清单（todo_write）在宿主里是 session projection `todos`，且声明了 summary:false
//      ——会话列表的 summary 里没有它，必须读完整投影；
//   2. 子代理是**另一个会话**（子会话在抽屉里被隐藏），页面只知道「有没有子代理在跑」，
//      数不出个数。
// 所以由插件在进程内读，经代理本地端点交给页面/壳；判据与宿主 UI 一致：
//   - todos 投影：TodoItem[] | null（tool-todo 注册，stateVersion 2）
//   - 子代理目录：subagentCatalog 投影的 wire 视图（父会话**直接**子代的 id/createdAt/mode/label 行）；
//     子代理的子代理不在这一层，底栏只报第一层
//   - 运行态：ctx.agents.get(id).status === 'running'（与 sessionController.list 的 running 同源）

/** 计数端点：本地短路，不转发上游。 */
export const LIVE_PATH = '/__dsh-pocket/live';

/** 计数端点缓存窗口：多个 WebView（手机上可能同时有分屏页）轮询时只算一次。 */
export const LIVE_CACHE_MS = 1500;

/** 接口形状固定，页面不用判空；available=false 表示这台宿主读不到（精简组合/老版本）。 */
export function emptyLive(sessionId = null) {
  return {
    sessionId: sessionId || null,
    available: false,
    generatedAt: 0,
    todos: { total: 0, pending: 0, inProgress: 0, completed: 0 },
    agents: { total: 0, running: 0 },
  };
}

/**
 * 任务清单投影 → 四档计数（纯函数）。
 *
 * 抽屉的逐会话进度条与底栏的计数胶囊共用这一份口径：分格条的格数就是 `total`，
 * 前 `completed` 格填绿、接着 `inProgress` 格填主题色、其余留轨。
 * @param {unknown} todos `todos` 投影的 wire 视图，`TodoItem[] | null`。
 * @returns {{total:number,pending:number,inProgress:number,completed:number}}
 */
export function summarizeTodos(todos) {
  const items = Array.isArray(todos) ? todos : [];
  let pending = 0;
  let inProgress = 0;
  let completed = 0;
  for (const item of items) {
    // 认不出的 status 只计入 total：宁可多显示一条，也不要把模型新加的枚举悄悄吞掉
    if (item?.status === 'completed') completed += 1;
    else if (item?.status === 'in_progress') inProgress += 1;
    else if (item?.status === 'pending') pending += 1;
  }
  return { total: items.length, pending, inProgress, completed };
}

/**
 * 子代理目录 → 抽屉要的明细。
 *
 * 底栏只需要两个数，抽屉那一行下面的树要的是「谁在跑、叫他什么、从什么时候开始」：
 * 名字取目录里的 label（宿主给子会话起的标题），没有就退回 id —— 宁可显示一串
 * id 也不要在树上留空行。只列在跑的：跑完的子代理留在目录里，把树撑长只会让
 * 「现在有几个人在干」看不清。
 *
 * @param {{catalog?: unknown, runningIds?: Iterable<string>}} input 原始投影值。
 * @returns {{total:number, working:number, rows:Array<{id:string,label:string,startAt:number}>}}
 */
export function summarizeAgents({ catalog, runningIds } = {}) {
  const children = Array.isArray(catalog) ? catalog : [];
  const running = runningIds instanceof Set ? runningIds : new Set(runningIds ?? []);
  const rows = [];
  for (const child of children) {
    if (!child?.id || !running.has(child.id)) continue;
    const label = typeof child.label === 'string' && child.label.trim() !== '' ? child.label.trim() : child.id;
    const startAt = Number.isFinite(child.createdAt) ? child.createdAt : 0;
    rows.push({ id: String(child.id), label, startAt });
  }
  // 开始得早的排前面：树从上往下读就是「谁先开始干」。
  rows.sort((a, b) => a.startAt - b.startAt);
  return { total: children.length, working: rows.length, rows };
}

/**
 * 把宿主的两份投影折成计数（纯函数，测试直接对着它断言）。
 * @param {{todos?: unknown, catalog?: unknown, runningIds?: Iterable<string>}} input 原始投影值。
 * @returns {{todos:{total:number,pending:number,inProgress:number,completed:number}, agents:{total:number,running:number}}}
 */
export function summarizeLive({ todos, catalog, runningIds } = {}) {
  const agents = summarizeAgents({ catalog, runningIds });
  return {
    todos: summarizeTodos(todos),
    agents: { total: agents.total, running: agents.working },
  };
}

/** 一次观察释放：observeSession 返回的是租约，不释放会把冷会话钉在缓存里。 */
function releaseObservation(observation) {
  try {
    observation?.[Symbol.dispose]?.();
  } catch { /* 已经释放过 */ }
}

/** 服务按需解析：apply 时宿主未必挂好，抓一次引用会永远是 undefined。 */
function serviceOf(ctx) {
  return (name) => {
    if (typeof ctx?.get === 'function') {
      const got = ctx.get(name);
      if (got) return got;
    }
    return ctx?.[name];
  };
}

/**
 * 读一条会话的完整投影值，用完即释放。
 *
 * `todos` 等投影声明了 `summary:false`，会话列表摘要里读不到，只能走这条路。
 * 租约必须在 finally 里释放，否则这条会话会被钉在宿主的投影缓存里。
 *
 * @param {object} ctx 插件上下文。
 * @param {string} sessionId 会话 id。
 * @returns {Promise<object|null>} 宿主没挂查询服务时返回 null，其余情况返回投影值（可能是空对象）。
 */
export async function observeProjectionValues(ctx, sessionId) {
  const query = serviceOf(ctx)('sessionQuery');
  if (typeof query?.observeSession !== 'function') return null;
  const observation = await query.observeSession(sessionId, { projectionMode: 'all' });
  try {
    return observation?.projections?.values ?? {};
  } finally {
    releaseObservation(observation);
  }
}

/** 目录里哪些子会话正在跑：agent 服务是宿主判 running 的同源，比看会话在不在内存里准。 */
export function runningChildIds(agents, catalog) {
  const running = new Set();
  if (!agents || typeof agents.get !== 'function') return running;
  for (const child of Array.isArray(catalog) ? catalog : []) {
    if (!child?.id) continue;
    try {
      if (agents.get(child.id)?.status === 'running') running.add(child.id);
    } catch { /* 会话已回收 */ }
  }
  return running;
}

/**
 * 宿主上下文 → 计数读取函数。
 * @param {object} ctx 插件上下文（服务按需解析：apply 时宿主未必挂好）。
 * @returns {{readLive:(sessionId:string)=>Promise<object>}}
 */
export function hostLiveSource(ctx) {
  const svc = (name) => {
    if (typeof ctx?.get === 'function') {
      const got = ctx.get(name);
      if (got) return got;
    }
    return ctx?.[name];
  };

  return {
    /**
     * 读一条会话的任务/子代理计数。
     * @param {string} sessionId 逻辑会话 id；空值表示页面还没定到会话。
     * @returns {Promise<object>} 与 emptyLive 同形状。
     */
    async readLive(sessionId) {
      if (!sessionId) return emptyLive();
      const values = await observeProjectionValues(ctx, sessionId);
      if (values === null) {
        // 宿主没挂查询服务：返回「读不到」而不是抛错，底栏只是不显示这颗胶囊
        return { ...emptyLive(sessionId), generatedAt: Date.now() };
      }
      return {
        sessionId,
        available: true,
        generatedAt: Date.now(),
        ...summarizeLive({
          todos: values.todos,
          catalog: values.subagentCatalog,
          runningIds: runningChildIds(svc('agents'), values.subagentCatalog),
        }),
      };
    },
  };
}

/**
 * 计数中枢：页面轮询时复用一份短缓存，`touch()` 让下一次轮询重算。
 * @param {object} options 配置。
 * @param {(sessionId:string)=>Promise<object>} options.readLive 取数函数。
 * @param {()=>number} [options.now] 时钟（测试注入）。
 * @param {{warn:Function}} [options.log] 日志。
 * @param {number} [options.cacheMs] 缓存窗口。
 * @param {number} [options.maxSessions] 缓存里最多留几条会话。
 */
export function createLiveHub({
  readLive,
  now = () => Date.now(),
  log = null,
  cacheMs = LIVE_CACHE_MS,
  maxSessions = 32,
} = {}) {
  /** @type {Map<string, {at:number, body:object}>} */
  const cache = new Map();
  let stopped = false;

  async function snapshot(sessionId) {
    if (stopped) return emptyLive(sessionId);
    const key = sessionId || '';
    const hit = cache.get(key);
    if (hit && now() - hit.at < cacheMs) return hit.body;
    let body;
    try {
      body = await readLive(key);
    } catch (err) {
      // 读不到就让底栏退回不显示：计数是锦上添花，不能把端点打成 500 让页面刷错误
      log?.warn?.(`dsh-pocket: live counts degraded | 任务计数降级：${err?.message ?? err}`);
      body = emptyLive(sessionId);
    }
    const next = { ...(body ?? emptyLive(sessionId)), generatedAt: now() };
    cache.set(key, { at: now(), body: next });
    while (cache.size > maxSessions) cache.delete(cache.keys().next().value);
    return next;
  }

  /** 会话有变化：丢掉缓存，下一次轮询重算（可只丢一条）。 */
  function touch(sessionId) {
    if (stopped) return;
    if (sessionId) cache.delete(String(sessionId));
    else cache.clear();
  }

  async function handleRequest(req, res) {
    const path = String(req.url ?? '').split('?')[0];
    if (path !== LIVE_PATH) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"error":"not-found"}');
      return;
    }
    const query = new URL(String(req.url ?? '/'), 'http://x').searchParams;
    const sessionId = query.get('session') ?? '';
    // 页面还没定到会话（首屏、切会话的空档）：直接给空计数，不去宿主里白扫一遍
    const body = sessionId ? await snapshot(sessionId) : emptyLive();
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  function stop() {
    stopped = true;
    cache.clear();
  }

  return {
    handleRequest,
    snapshot,
    touch,
    stop,
    /** 缓存条数（测试与日志用）。 */
    get cachedSessions() { return cache.size; },
  };
}
