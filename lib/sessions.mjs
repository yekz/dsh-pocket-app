import { notifyEnabled } from './settings.mjs';

// 工作区抽屉的数据索引：把宿主的两份真相合成壳能直接渲染的一份列表。
//
// 两份真相：
//   1. 会话列表（sessionController.list）：id、更新时间、运行态、cwd；**不含标题**。
//   2. 工作区注册表（workspaceRegistry）：工作区标题、显示顺序、归档会话集合。
//
// 为什么过滤放在这里：已归档只是注册表里的一个集合成员关系，不是会话自身的属性。
// 壳（App）拿不到注册表，若在壳里再判一次，两处规则迟早漂移，所以插件侧是唯一权威。

/** 会话快照端点：本地短路，不转发上游。 */
export const SESSIONS_PATH = '/__dsh-pocket/sessions';

/** 会话推送端点（SSE）：连上先回一帧 snapshot，之后每次变更回整份 patch。 */
export const SESSIONS_STREAM_PATH = '/__dsh-pocket/sessions/stream';

/** 单个工作区最多下发多少条会话：抽屉不是会话管理器，够翻最近的就够。 */
export const SESSIONS_MAX_PER_WORKSPACE = 50;

/** 整份快照的会话上限，防止异常历史把 SSE 帧撑大。 */
export const SESSIONS_MAX_SESSIONS = 300;

/** 打开过却没发过消息的空会话，超过这个时长就不进抽屉，避免噪声。 */
export const SESSIONS_BLANK_TTL_MS = 24 * 60 * 60 * 1000;

/** 解析不到工作区的会话落到这个虚拟分组，保证不漏会话。 */
export const UNASSIGNED_WORKSPACE_ID = '__unassigned__';

/** 虚拟分组的标题。 */
export const UNASSIGNED_WORKSPACE_TITLE = '未分组';

/** 去掉尾部斜杠；根目录保持原样，避免变成空串。 */
function trimPath(path) {
  if (typeof path !== 'string') return '';
  const trimmed = path.replace(/[\\/]+$/, '');
  return trimmed === '' ? path.slice(0, 1) : trimmed;
}

/** 目录路径 → 显示用的名字（最后一段）。 */
export function workspaceTitleOf(path) {
  const trimmed = trimPath(path);
  if (trimmed === '') return '';
  if (trimmed === '/' || trimmed === '\\') return trimmed;
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/** 用户标题 → 目录名 → 会话 id，和页面里看到的显示名保持同一优先级。 */
export function displayTitleOf(title, cwd, id) {
  if (typeof title === 'string' && title.trim() !== '') return title.trim();
  const fromPath = workspaceTitleOf(cwd);
  if (fromPath !== '') return fromPath;
  return String(id);
}

function asSet(ids) {
  if (ids instanceof Set) return ids;
  if (Array.isArray(ids)) return new Set(ids);
  return new Set();
}

/**
 * 该不该把这个会话挡在抽屉外。
 * @param summary 宿主 sessionController.list 的一行。
 * @param archivedIds 注册表的归档集合（Set 或数组）。
 * @param now 判定「空会话是否太久」的当前时间（ms）。
 */
export function shouldHideSession(summary, archivedIds, now) {
  if (!summary) return true;
  if (asSet(archivedIds).has(summary.sessionId)) return true;
  if (summary.origin === 'subagent') return true;
  if (summary.parentSessionId) return true;
  if (summary.blank === true && Number.isFinite(summary.updatedAt) && now - summary.updatedAt > SESSIONS_BLANK_TTL_MS) {
    return true;
  }
  return false;
}

function titleOfSummary(summary) {
  const title = summary?.projections?.values?.title;
  return typeof title === 'string' ? title : undefined;
}

function rowOf(summary, pinned) {
  const title = titleOfSummary(summary);
  const untitled = typeof title !== 'string' || title.trim() === '';
  return {
    id: summary.sessionId,
    title: title ?? null,
    // 没有标题的会话在抽屉里显示「新会话」，不要拿工作区名去顶——
    // 那样一排会话全会写成同一个目录名，看着像重复数据。
    untitled,
    displayTitle: displayTitleOf(title, summary.cwd, summary.sessionId),
    updatedAt: Number.isFinite(summary.updatedAt) ? summary.updatedAt : 0,
    running: summary.running === true,
    agentAvailable: summary.agentAvailable === true,
    pinned,
  };
}

function compareRows(a, b) {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return b.updatedAt - a.updatedAt;
}

/**
 * 把宿主上下文适配成中枢要的四个取数函数。
 *
 * 为什么单独成函数：这段逻辑是「宿主 API 怎么用」的唯一一处，直接写在 apply() 里既
 * 测不到、又会在下次合并时被顺手改掉。宿主少挂服务（老版本 / 精简组合）时各自降级成
 * 空集合，端点仍然照常回 200——抽屉显示「还没有会话」比整个端点报错好。
 *
 * @param {object} ctx 插件上下文（真实宿主里是 cordis 的 ctx）
 */
export function hostSessionsSource(ctx) {
  // 服务按需解析：插件 apply 时宿主未必已经挂上 sessionController / workspaceRegistry，
  // 在 apply 期间抓一次引用会永远是 undefined（抽屉于是长期空白）。ctx.get() 是宿主的标准取法，
  // 老宿主没有 get 时退回属性访问。
  const svc = (name) => {
    if (typeof ctx?.get === 'function') {
      const got = ctx.get(name);
      if (got) return got;
    }
    return ctx?.[name];
  };
  const registry = () => svc('workspaceRegistry');
  return {
    // 会话列表：冷会话只读持久 header 与 projection 缓存，不打开日志正文（宿主保证）。
    listSummaries: async (signal) => {
      const controller = svc('sessionController');
      if (typeof controller?.list !== 'function') return [];
      const value = await controller.list({}, signal ?? new AbortController().signal);
      return Array.isArray(value?.items) ? value.items : [];
    },
    // 工作区：id/标题/路径按注册表顺序给出；status 只区分目录还在不在。
    listWorkspaces: async () => {
      const list = typeof registry()?.list === 'function' ? registry().list() : [];
      return Promise.all(Array.from(list, async (workspace) => ({
        id: workspace?.id,
        title: workspace?.title,
        path: workspace?.path,
        status: (await workspace?.status?.()) === 'missing-dir' ? 'missing-dir' : 'ok',
      })));
    },
    archivedIds: () => registry()?.archivedSessionIds ?? [],
    pinnedIds: () => registry()?.pinnedSessionIds ?? [],
    // 这台电脑是谁：App 用 platform 画 mac/win 图标，用 notifyEnabled 显示通知开关。
    // 只读进程事实与本地设置，不碰宿主状态。
    hostInfo: () => ({
      platform: process.platform,
      notifyEnabled: notifyEnabled(),
    }),
  };
}

/**
 * 合成一份抽屉快照。
 * @param {object} input
 * @param {number} input.now 生成时间（ms），同时用于空会话判定。
 * @param {Array} input.summaries 宿主会话列表。
 * @param {Array<{id:string,title:string,path:string,status:string}>} input.workspaces 注册表工作区（按显示顺序）。
 * @param {Iterable<string>} input.archivedIds 归档会话集合。
 * @param {Iterable<string>} input.pinnedIds 置顶会话集合。
 */
export function buildIndex({ now, summaries, workspaces, archivedIds, pinnedIds, host = null }) {
  const archived = asSet(archivedIds);
  const pinned = asSet(pinnedIds);

  const groups = new Map();
  for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
    const path = trimPath(workspace?.path);
    groups.set(path, {
      id: String(workspace?.id ?? path),
      title: typeof workspace?.title === 'string' && workspace.title.trim() !== '' ? workspace.title.trim() : workspaceTitleOf(path),
      path,
      status: workspace?.status === 'missing-dir' ? 'missing-dir' : 'ok',
      sessions: [],
    });
  }

  let unassigned = null;
  const unassignedOf = () => {
    if (!unassigned) {
      unassigned = {
        id: UNASSIGNED_WORKSPACE_ID,
        title: UNASSIGNED_WORKSPACE_TITLE,
        path: '',
        status: 'ok',
        sessions: [],
      };
    }
    return unassigned;
  };

  for (const summary of Array.isArray(summaries) ? summaries : []) {
    if (shouldHideSession(summary, archived, now)) continue;
    const cwd = trimPath(summary?.cwd ?? '');
    const group = (cwd !== '' ? groups.get(cwd) : undefined) ?? unassignedOf();
    group.sessions.push(rowOf(summary, pinned.has(summary.sessionId)));
  }

  const ordered = [...groups.values()];
  if (unassigned) ordered.push(unassigned);

  let truncated = false;
  let total = 0;
  const out = [];
  for (const group of ordered) {
    group.sessions.sort(compareRows);
    if (group.sessions.length > SESSIONS_MAX_PER_WORKSPACE) {
      group.sessions.length = SESSIONS_MAX_PER_WORKSPACE;
      truncated = true;
    }
    if (total + group.sessions.length > SESSIONS_MAX_SESSIONS) {
      const room = Math.max(0, SESSIONS_MAX_SESSIONS - total);
      group.sessions.length = Math.min(group.sessions.length, room);
      truncated = true;
    }
    total += group.sessions.length;
    out.push(group);
  }

  // host 描述「这台电脑是哪台」：App 靠 platform 画 mac/win 图标，
  // 靠 notifyEnabled 在设置页显示任务通知开关的当前值。
  return { generatedAt: now, truncated, host, workspaces: out };
}

/** SSE 心跳间隔：中间层（nginx/cloudflared）默认 60s 空闲断流，20s 留足余量。 */
const HEARTBEAT_MS = 20000;

/**
 * 会话快照中枢：算一次、缓存、推给所有订阅者（SSE）。
 *
 * 只读宿主的两份真相，不改任何状态；宿主没有对应服务时（老版本）返回空列表，
 * 而不是抛错——抽屉因此能优雅降级成「该机器插件版本过旧」。
 *
 * @param {object} opts
 * @param {(signal:AbortSignal)=>Promise<Array>} opts.listSummaries 宿主会话列表。
 * @param {()=>Promise<Array<{id:string,title:string,path:string,status:string}>>|Array} opts.listWorkspaces 工作区。
 * @param {()=>Iterable<string>} opts.archivedIds 归档会话集合。
 * @param {()=>Iterable<string>} opts.pinnedIds 置顶会话集合。
 * @param {()=>number} [opts.now] 时钟（测试注入）。
 * @param {number} [opts.refreshDebounceMs] 变更合并窗口。
 * @param {number} [opts.pollMs] 有订阅者时的兜底刷新间隔。
 */
export function createSessionsHub({
  listSummaries,
  listWorkspaces,
  archivedIds = () => [],
  pinnedIds = () => [],
  now = () => Date.now(),
  refreshDebounceMs = 300,
  pollMs = 30000,
  hostInfo = null,
  log = null,
}) {
  const clients = new Set();
  let latest = null;
  let inflight = null;
  let debounceTimer = null;
  let pollTimer = null;
  let heartbeatTimer = null;
  let stopped = false;

  const safe = async (fn, fallback) => {
    try {
      return await fn();
    } catch (err) {
      log?.warn?.(`dsh-pocket: sessions index degraded | 会话索引降级：${err?.message ?? err}`);
      return fallback;
    }
  };

  async function build() {
    const summaries = await safe(() => listSummaries(new AbortController().signal), []);
    const workspaces = await safe(() => listWorkspaces(), []);
    latest = buildIndex({
      now: now(),
      summaries: Array.isArray(summaries) ? summaries : [],
      workspaces: Array.isArray(workspaces) ? workspaces : [],
      archivedIds: await safe(() => archivedIds(), []),
      pinnedIds: await safe(() => pinnedIds(), []),
      host: await safe(() => hostInfo(), null),
    });
    return latest;
  }

  /** 取当前快照；并发调用共用一次构建。 */
  function snapshot() {
    if (inflight) return inflight;
    inflight = build().finally(() => { inflight = null; });
    return inflight;
  }

  function frame(event, payload) {
    return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  }

  function broadcast(payload) {
    const text = frame('patch', payload);
    for (const res of clients) {
      try { res.write(text); } catch { clients.delete(res); }
    }
  }

  function ensureTimers() {
    if (stopped) return;
    if (pollTimer === null) {
      pollTimer = setInterval(async () => {
        if (clients.size === 0) return; // 没人看就不算
        broadcast(await snapshot());
      }, pollMs);
      pollTimer.unref?.();
    }
    if (heartbeatTimer === null) {
      heartbeatTimer = setInterval(() => {
        for (const res of clients) {
          try { res.write(': ping\n\n'); } catch { clients.delete(res); }
        }
      }, HEARTBEAT_MS);
      heartbeatTimer.unref?.();
    }
  }

  function dropTimers() {
    if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null; }
    if (heartbeatTimer !== null) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  }

  async function handleStream(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    let current;
    try {
      current = await snapshot();
    } catch {
      current = { generatedAt: now(), truncated: false, host: null, workspaces: [] };
    }
    if (stopped) { res.end(); return; }
    res.write(frame('snapshot', current));
    clients.add(res);
    ensureTimers();
    const cleanup = () => {
      clients.delete(res);
      if (clients.size === 0) dropTimers();
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('error', cleanup);
  }

  async function handleRequest(req, res) {
    const path = String(req.url ?? '').split('?')[0];
    if (path === SESSIONS_STREAM_PATH) return handleStream(req, res);
    if (path !== SESSIONS_PATH) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"error":"not-found"}');
      return;
    }
    const body = await snapshot();
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  /** 宿主有变更：合并窗口后重算一次并推送（没有订阅者时只更新缓存）。 */
  function touch() {
    if (stopped || debounceTimer !== null) return;
    debounceTimer = setTimeout(async () => {
      debounceTimer = null;
      const next = await snapshot();
      if (clients.size > 0) broadcast(next);
    }, refreshDebounceMs);
    debounceTimer.unref?.();
  }

  function stop() {
    stopped = true;
    if (debounceTimer !== null) { clearTimeout(debounceTimer); debounceTimer = null; }
    dropTimers();
    for (const res of clients) { try { res.end(); } catch { /* 已断开 */ } }
    clients.clear();
  }

  return {
    handleRequest,
    snapshot,
    touch,
    stop,
    /** 当前订阅者数量（测试与日志用）。 */
    get subscriberCount() { return clients.size; },
  };
}
