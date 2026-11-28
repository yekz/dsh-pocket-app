// 会话产物：从 DSH 会话事件派生一份去重后的产物列表。
//
// 纯数据变换（解析事件、合并去重、生成不重名的显示名）与 hub（取数、缓存、SSE）同文件，
// 与 lib/sessions.mjs 同构。hub 只调用上面的纯函数，不复制「交付优先」等语义。

import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { isPreviewable, buildPreviewHtml } from './artifact-preview.mjs';
import { CHANGES_DIFF_PATH } from './artifacts-diff.mjs';
import { GIT_DIFF_PATH } from './git-diff.mjs';
import { SSE_HEARTBEAT_MS } from './protocol-constants.mjs';

/** 产物来源：交付（present）与改动（workspace/changes）。 */
export const ARTIFACT_SOURCE = Object.freeze({ DELIVERED: 'delivered', CHANGED: 'changed' });

/** 单会话产物上限：抽屉不是文件管理器，够翻最近的就够。 */
export const ARTIFACTS_MAX = 50;

/** 快照端点（本地短路，已过 proxy 统一认证）。 */
export const ARTIFACTS_PATH = '/__dsh-pocket/artifacts';
/** SSE 推流端点。 */
export const ARTIFACTS_STREAM_PATH = '/__dsh-pocket/artifacts/stream';
/** 产物文件下载端点（本地短路，已过 proxy 统一 authCheck）。 */
export const FILE_DOWNLOAD_PATH = '/__dsh-pocket/file';
/** 产物预览端点：返回内嵌渲染库的自包含 HTML，供 App 内 WebView 加载（同下载端点鉴权）。 */
export const ARTIFACT_PREVIEW_PATH = '/__dsh-pocket/preview';
/** 单文件下载上限：50 MB。超过拒绝，避免把大文件读进内存打到 node。 */
export const ARTIFACT_DOWNLOAD_MAX = 50 * 1024 * 1024;
/** SSE 心跳：间隔唯一出处在 protocol-constants.mjs，与会话推流同一口径。 */
/** 快照缓存上限：插件长驻会浏览很多会话，封顶防 cache 无限增长（无订阅者的旧会话先淘汰）。 */
const ARTIFACTS_CACHE_MAX = 200;
/**
 * 下载白名单里的会话工作区根上限与 TTL。
 * 长驻插件里历史会话只增不减，根数涨上去后每次鉴权都要做 O(R) 次同步 realpath。
 */
const WORKSPACE_ROOTS_MAX = 64;
const WORKSPACE_ROOTS_TTL_MS = 5 * 60 * 1000;
/**
 * 交付文件的精确路径校验：父目录仍登记进旧白名单接线，但下载端点要在 isAllowed
 * 之后再查一次精确放行。没有 hub 注册产物时不额外拦截，保持独立 handler 的语义。
 */
const artifactAccessProviders = new Set();

/**
 * 落在交付父目录里的请求必须命中产物清单（或真实会话工作区），挡住兄弟文件。
 * 用 path.relative 判包含关系，与 web-rpc 的 isFileReadAllowed 同口径。
 */
function isArtifactReadAllowed(abs) {
  const exactFiles = new Set();
  const restricted = [];
  const openRoots = [];
  for (const provider of artifactAccessProviders) {
    let entries;
    try { entries = provider(); } catch { continue; }
    for (const [root, exact] of entries ?? []) {
      if (exact === null) {
        openRoots.push(root); // 会话工作区：目录内文件照常放行
      } else {
        restricted.push(root);
        for (const file of exact) exactFiles.add(file);
      }
    }
  }
  if (restricted.length === 0) return true;
  if (exactFiles.has(abs)) return true;
  const inside = (root) => {
    try {
      const rel = path.relative(root, abs);
      return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
    } catch { return false; }
  };
  if (openRoots.some(inside)) return true;
  return !restricted.some(inside);
}

/**
 * 从 session.history 记录里取出事件本体。
 * 两种形态：{type:'event', event:<事件>} 包裹，或直接的事件对象（含 type/seq/data）。
 * 别的记录（header / 未知）返回 null。
 */
export function eventOf(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  if (record.type === 'event') {
    return record.event && typeof record.event === 'object' ? record.event : null;
  }
  if (typeof record.type === 'string' && record.data !== undefined && typeof record.seq === 'number') {
    return record;
  }
  return null;
}

function dataOf(event) {
  return event.data && typeof event.data === 'object' && !Array.isArray(event.data)
    ? event.data
    : {};
}

/**
 * 解析 deliverables/presented 事件。坏数据返回 null，不抛。
 * 形状：{turn, callId, files:[{path, description?}]}
 */
export function parseDeliverableEvent(record) {
  const event = eventOf(record);
  if (!event || event.type !== 'deliverables/presented') return null;
  const data = dataOf(event);
  if (!Array.isArray(data.files)) return null;
  const files = [];
  for (const f of data.files) {
    if (!f || typeof f.path !== 'string' || !f.path) return null;
    const item = { path: f.path };
    if (typeof f.description === 'string' && f.description) item.description = f.description;
    files.push(item);
  }
  return {
    seq: typeof event.seq === 'number' ? event.seq : 0,
    turn: typeof data.turn === 'number' ? data.turn : 0,
    files,
  };
}

/**
 * 解析 workspace/changes 事件。事件只带 {turn}，路径要另取 changes.summary。
 */
export function parseChangesEvent(record) {
  const event = eventOf(record);
  if (!event || event.type !== 'workspace/changes') return null;
  const data = dataOf(event);
  if (typeof data.turn !== 'number') return null;
  return {
    seq: typeof event.seq === 'number' ? event.seq : 0,
    turn: data.turn,
  };
}

/**
 * 把 changes.summary 的文件列表映射成 changed 产物。坏数据返回空数组。
 * added/deleted 是行数，不是增删改类型。
 * 宿主的 path 相对 summary.cwd（durablePathOf），不是插件进程 cwd：这里按它解析成
 * 绝对路径，否则落到不存在的路径，预览/下载端点 stat 失败 → App 显示空白。
 */
export function parseChangesSummary(summary, { seq, turn, sessionId = '' }) {
  if (!summary || !Array.isArray(summary.files)) return [];
  const cwd = typeof summary.cwd === 'string' && summary.cwd ? summary.cwd : '';
  const out = [];
  summary.files.forEach((f, index) => {
    if (!f || typeof f.path !== 'string' || !f.path) return;
    let filePath = f.path;
    if (cwd && !path.isAbsolute(filePath)) {
      try { filePath = path.resolve(cwd, filePath); } catch { /* 保留原样 */ }
    }
    const name = typeof f.display === 'string' && f.display
      ? f.display
      : path.basename(filePath);
    out.push({
      path: filePath,
      name,
      source: ARTIFACT_SOURCE.CHANGED,
      added: typeof f.added === 'number' ? f.added : 0,
      deleted: typeof f.deleted === 'number' ? f.deleted : 0,
      seq,
      turn,
      sessionId,
      // diff 端点要文件在 summary.files 里的下标（宿主 workspaceChanges.diff 的坐标）。
      index,
    });
  });
  return out;
}

/**
 * 合并交付与改动两组产物，按规范化绝对路径去重，交付优先。
 * 返回按 seq 降序、截到 ARTIFACTS_MAX 的数组。
 */
export function buildArtifactList(deliveredGroups, changedGroups) {
  const byPath = new Map();
  const add = (rawPath, item) => {
    if (typeof rawPath !== 'string' || !rawPath) return;
    let abs;
    try { abs = path.resolve(rawPath); } catch { return; }
    const prev = byPath.get(abs);
    // 同一路径被多次交付时，保留 seq 最新的一条（后一次的 description/排序才对）；
    // 改动永不覆盖交付（交付优先）。先到先得会把旧的那条留在列表里。
    if (!prev || (item.source === ARTIFACT_SOURCE.DELIVERED && prev.source === ARTIFACT_SOURCE.DELIVERED && item.seq > prev.seq)) {
      byPath.set(abs, { path: abs, ...item });
    }
  };

  for (const group of Array.isArray(deliveredGroups) ? deliveredGroups : []) {
    if (!group || !Array.isArray(group.files)) continue;
    for (const f of group.files) {
      if (!f || typeof f.path !== 'string') continue;
      const item = {
        name: path.basename(f.path),
        source: ARTIFACT_SOURCE.DELIVERED,
        seq: typeof group.seq === 'number' ? group.seq : 0,
        turn: typeof group.turn === 'number' ? group.turn : 0,
      };
      if (typeof f.description === 'string' && f.description) item.description = f.description;
      add(f.path, item);
    }
  }

  for (const group of Array.isArray(changedGroups) ? changedGroups : []) {
    if (!group || !Array.isArray(group.files)) continue;
    for (const f of group.files) {
      if (!f || typeof f.path !== 'string') continue;
      const item = {
        name: typeof f.name === 'string' && f.name ? f.name : path.basename(f.path),
        source: ARTIFACT_SOURCE.CHANGED,
        added: typeof f.added === 'number' ? f.added : 0,
        deleted: typeof f.deleted === 'number' ? f.deleted : 0,
        seq: typeof f.seq === 'number' ? f.seq : (typeof group.seq === 'number' ? group.seq : 0),
        turn: typeof f.turn === 'number' ? f.turn : (typeof group.turn === 'number' ? group.turn : 0),
      };
      // diff 坐标：只有取数时带全的改动项才有，交付项与旧快照都没有。
      if (typeof f.sessionId === 'string' && f.sessionId) item.sessionId = f.sessionId;
      if (typeof f.index === 'number') item.index = f.index;
      add(f.path, item);
    }
  }

  return [...byPath.values()]
    .sort((a, b) => b.seq - a.seq)
    .slice(0, ARTIFACTS_MAX);
}

/**
 * 给产物生成不重名的显示名。basename 冲突时追加 ` (2)`、` (3)`。
 * 结果写进 usedNames，调用方跨产物复用同一个 Set。
 */
export function artifactName(item, usedNames) {
  const base = typeof item?.name === 'string' && item.name
    ? item.name
    : path.basename(typeof item?.path === 'string' ? item.path : 'file');
  if (!usedNames.has(base)) {
    usedNames.add(base);
    return base;
  }
  // 序号插在扩展名之前，保留文件类型（下载后系统仍认得 .txt）。
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  let n = 2;
  while (usedNames.has(`${stem} (${n})${ext}`)) n++;
  const name = `${stem} (${n})${ext}`;
  usedNames.add(name);
  return name;
}

/**
 * 产物中枢：从宿主事件源取当前会话的交付/改动事件，派生产物列表并经本地端点提供。
 *
 * 只跟踪 SSE 订阅方指定的那一个会话（?session=<id>）；每个会话独立缓存。
 * 宿主有变更时防抖重算并推 patch；有订阅者时按 pollMs 兜底刷新；20s ping 续命。
 * 取数全部走注入函数，缺服务/坏数据降级空列表，不打挂端点。
 *
 * @param {object} opts
 * @param {(sessionId:string, signal:AbortSignal)=>Promise<Array>} opts.loadEvents 读会话历史记录。
 * @param {(sessionId:string, seq:number)=>Promise<object|null>} opts.loadChangesSummary 读一轮改动的文件汇总。
 * @param {()=>number} [opts.now] 时钟（测试注入）。
 * @param {number} [opts.pollMs] 有订阅者时的兜底刷新间隔。
 * @param {object} [opts.log] 日志器。
 */
export function createArtifactsHub({
  loadEvents,
  loadChangesSummary,
  loadProject = null,
  resolveSession = null,
  now = () => Date.now(),
  pollMs = 5000,
  log = null,
}) {
  const clients = new Map(); // res -> sessionId
  const cache = new Map(); // sessionId -> {generatedAt, artifacts}
  const inflight = new Map(); // sessionId -> {gen, promise}
  // 宿主事件一到就换代：事件前开始的构建落地时既不写缓存也不记签名。
  let generation = 0;
  // 上一次推出的内容签名（不含 generatedAt）：重建结果没变就跳过 patch。
  const signatures = new Map(); // sessionId -> string
  // 见过的会话工作区 cwd：预览/下载端点据此放行会话工作区的改动文件。
  // 按最近访问排序，容量与 TTL 双封顶，淘汰后不再放行旧工作区。
  // root -> {at, exact}。exact 为 null 表示会话工作区（目录内全放行），
  // 否则是交付文件父目录，只放行 Set 里的精确文件。容量与 TTL 同一张表，不会错位。
  const workspaceRoots = new Map();
  function rememberWorkspaceRoot(root, exactFile = null) {
    if (typeof root !== 'string' || !root) return;
    // 已登记为会话工作区的根保持全放行；新根带精确文件时建集合收窄。
    let exact = workspaceRoots.get(root)?.exact ?? (exactFile ? new Set() : null);
    if (exact && exactFile) exact.add(exactFile);
    workspaceRoots.delete(root);
    workspaceRoots.set(root, { at: now(), exact });
    while (workspaceRoots.size > WORKSPACE_ROOTS_MAX) {
      workspaceRoots.delete(workspaceRoots.keys().next().value);
    }
  }
  function activeWorkspaceRoots() {
    const at = now();
    for (const [root, meta] of workspaceRoots) {
      if (at - meta.at >= WORKSPACE_ROOTS_TTL_MS) workspaceRoots.delete(root);
    }
    return [...workspaceRoots.keys()];
  }
  // 每个 hub 注销自己的 provider；多个 hub 并存时校验取并集。
  const accessProvider = () => {
    activeWorkspaceRoots(); // 先淘汰过期根，别让过期放行继续生效
    return [...workspaceRoots].map(([root, meta]) => [root, meta.exact]);
  };
  artifactAccessProviders.add(accessProvider);
  // touch 防抖生产恒为 300ms。测试可用 DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS 缩短等待，
  // 但必须是正整数；在函数体内读取，保证测试设好 env 后再取值（ESM 静态 import 时序）。
  const TEST_DEBOUNCE = Number(process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS);
  const PROD_TOUCH_DEBOUNCE_MS = 300;
  const TOUCH_DEBOUNCE_MS =
    Number.isInteger(TEST_DEBOUNCE) && TEST_DEBOUNCE > 0
      ? TEST_DEBOUNCE
      : PROD_TOUCH_DEBOUNCE_MS;
  let debounceTimer = null;
  let pendingIds = new Set(); // 防抖窗内收到事件的会话
  let pendingAll = false; // 有事件没带会话 id，下一轮按整表重建
  let pollTimer = null;
  let heartbeatTimer = null;
  let stopped = false;

  const safe = async (fn, fallback, label) => {
    try {
      return await fn();
    } catch (err) {
      log?.warn?.(`dsh-pocket: artifacts ${label} degraded | 产物${label}降级：${err?.message ?? err}`);
      return fallback;
    }
  };

  async function build(sessionId) {
    let buildSessionId = String(sessionId ?? '');
    // 壳按机器拉 SSE 时 URL 没有 ?session=；缺 id 就问宿主当前会话是谁。
    // 解析出的 id 既是 changed 项的 sessionId（Kotlin 拼 diff 坐标要用），也是缓存 key。
    if (!buildSessionId && typeof resolveSession === 'function') {
      try {
        const resolved = await resolveSession();
        if (typeof resolved === 'string' && resolved) buildSessionId = resolved;
      } catch { /* 解析失败保持空，产物降级为空列表 */ }
    }
    // 右栏要显示前三轮的产物。宿主 session.history 的 maxMessages 数的是消息数，
    // 长会话里固定 500 条只覆盖最近一轮，上一轮的 present 事件落在窗外。
    // turnWindow 要求至少跨三轮，取数上界同步放宽。
    const windowOpts = { maxMessages: 2000, turnWindow: { minMessages: 50, minTurns: 3 } };
    const records = await safe(
      () => loadEvents(buildSessionId, new AbortController().signal, windowOpts),
      [],
      'events'
    );
    const rows = Array.isArray(records) ? records : [];
    const delivered = [];
    const changes = [];
    for (const rec of rows) {
      const d = parseDeliverableEvent(rec);
      if (d) { delivered.push(d); continue; }
      const c = parseChangesEvent(rec);
      if (c) changes.push(c);
    }

    // 改动文件每个会话只取最近一轮（seq 最大）——用户默认，不扫全量历史。
    const changedGroups = [];
    if (changes.length > 0) {
      const latest = changes.reduce((a, b) => (b.seq > a.seq ? b : a));
      const summary = await safe(
        () => loadChangesSummary(buildSessionId, latest.seq),
        null,
        'changes.summary'
      );
      if (summary && typeof summary.cwd === 'string' && summary.cwd) rememberWorkspaceRoot(summary.cwd);
      const files = parseChangesSummary(summary, { seq: latest.seq, turn: latest.turn, sessionId: buildSessionId });
      if (files.length > 0) changedGroups.push({ seq: latest.seq, turn: latest.turn, files });
    }

    // APK 等交付产物落在 dist/ 而不是会话工作区，下载端点必须放行它本身。
    // 父目录继续并入旧白名单接线，但只作为兼容；端点另按精确文件校验，兄弟文件不放行。
    for (const group of delivered) {
      for (const f of group.files ?? []) {
        if (typeof f.path !== 'string' || !f.path) continue;
        try {
          const file = path.resolve(f.path);
          const parent = path.dirname(file);
          // 根目录不能当白名单根，退化为按精确文件登记。
          rememberWorkspaceRoot(parent && parent !== path.sep ? parent : file, file);
        } catch { /* 坏路径不进白名单 */ }
      }
    }

    const list = buildArtifactList(delivered, changedGroups);
    const usedNames = new Set();
    const artifacts = list.map((item) => ({ ...item, name: artifactName(item, usedNames) }));
    // 项目信息与产物同源同会话：当前会话的 cwd / 分支 / worktree 也从这台机器取。
    // 取数失败只影响这一节，产物照常给出——org 里一条坏数据不该把整份抽屉打白。
    const project = typeof loadProject === 'function'
      ? await safe(() => loadProject(buildSessionId), null, 'project')
      : null;
    return {
      payload: { generatedAt: now(), artifacts, project },
      resolvedId: buildSessionId,
    };
  }

  /**
   * 内容签名：generatedAt 每轮都变，只比产物正文与项目信息，避免「变了」恒真。
   * 项目信息一起进签名：切分支 / 进 worktree 时产物没变，但这一节必须跟着重画。
   */
  function signatureOf(payload) {
    try {
      return JSON.stringify([payload?.artifacts ?? [], payload?.project ?? null]);
    } catch { return ''; }
  }

  /** 记下签名并封顶，长驻插件浏览再多会话也不会让这张表无限长。 */
  function rememberSignature(key, value) {
    signatures.delete(key);
    signatures.set(key, value);
    if (signatures.size > ARTIFACTS_CACHE_MAX) {
      const active = new Set(clients.values());
      for (const oldKey of signatures.keys()) {
        if (signatures.size <= ARTIFACTS_CACHE_MAX) break;
        if (!active.has(oldKey)) signatures.delete(oldKey);
      }
    }
  }

  /** 取当前快照；命中缓存直接回，并发调用共用同一次构建。 */
  function snapshot(sessionId) {
    const key = String(sessionId ?? '');
    if (cache.has(key)) return Promise.resolve(cache.get(key));
    const gen = generation;
    const active = inflight.get(key);
    if (active && active.gen === gen) return active.promise;
    const p = build(key)
      .then(({ payload, resolvedId }) => {
        if (gen !== generation) {
          // 事件在构建期间到达：结果已经陈旧，改由同代构建重新取数。
          return snapshot(key);
        }
        cache.set(key, payload);
        rememberSignature(key, signatureOf(payload));
        // 空 sessionId 拉到的快照也用解析后的真实 id 缓存，壳下次带 id 来能直接命中。
        if (resolvedId && resolvedId !== key) {
          cache.set(resolvedId, payload);
          rememberSignature(resolvedId, signatureOf(payload));
        }
        // LRU：插新后超上限就淘汰最旧且当前无人订阅的会话，别让缓存随历史会话数无限长。
        if (cache.size > ARTIFACTS_CACHE_MAX) {
          const subscribed = new Set(clients.values());
          for (const oldKey of cache.keys()) {
            if (cache.size <= ARTIFACTS_CACHE_MAX) break;
            if (!subscribed.has(oldKey)) cache.delete(oldKey);
          }
        }
        return payload;
      })
      .finally(() => {
        // 只有当前在途项由自己清理，陈旧构建不能删掉后一代的条目。
        if (inflight.get(key)?.promise === p) inflight.delete(key);
      });
    inflight.set(key, { gen, promise: p });
    return p;
  }

  /**
   * 有变更：只重建有订阅者的会话（带 id 时只重建那一条）。
   * 重建后比内容签名，产物没变就不推——5 秒轮询与 300ms 防抖不再制造空 patch。
   */
  function broadcast(ids = null) {
    const subscribed = new Set(clients.values());
    const targets = ids && ids.size > 0
      ? [...ids].filter((sid) => subscribed.has(sid))
      : [...subscribed];
    for (const sid of targets) {
      const previous = signatures.get(sid);
      cache.delete(sid);
      void snapshot(sid).then((payload) => {
        if (stopped) return;
        if (signatures.get(sid) === previous) return; // 内容没变，不必惊动订阅者
        const text = `event: patch\ndata: ${JSON.stringify(payload)}\n\n`;
        for (const [res, s] of clients) {
          if (s !== sid) continue;
          try { res.write(text); } catch { clients.delete(res); }
        }
      });
    }
  }

  function ensureTimers() {
    if (stopped) return;
    if (pollTimer === null) {
      pollTimer = setInterval(() => { if (clients.size > 0) broadcast(); }, pollMs);
      pollTimer.unref?.();
    }
    if (heartbeatTimer === null) {
      heartbeatTimer = setInterval(() => {
        for (const res of clients.keys()) {
          try { res.write(': ping\n\n'); } catch { clients.delete(res); }
        }
      }, SSE_HEARTBEAT_MS);
      heartbeatTimer.unref?.();
    }
  }

  function dropTimers() {
    if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null; }
    if (heartbeatTimer !== null) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  }

  /** 连接是否还活着：异步构建期间可能已经断开，且不一定留下可观察的事件。 */
  function streamGone(req, res) {
    return Boolean(
      req?.aborted || req?.destroyed ||
      res?.destroyed || res?.writableEnded || res?.writableFinished ||
      req?.socket?.destroyed || res?.socket?.destroyed
    );
  }

  async function handleStream(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const sessionId = url.searchParams.get('session') ?? '';
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    let closed = false;
    const cleanup = () => {
      closed = true;
      clients.delete(res);
      if (clients.size === 0) dropTimers();
    };
    // 先挂清理再 await：构建期间断开的连接也会命中 cleanup，不会被登记成僵尸订阅者。
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('error', cleanup);
    let current;
    try {
      current = await snapshot(sessionId);
    } catch {
      current = { generatedAt: now(), artifacts: [] };
    }
    if (stopped || closed || streamGone(req, res)) {
      try { res.end(); } catch { /* 连接已断，不必再回写 */ }
      return;
    }
    res.write(`event: snapshot\ndata: ${JSON.stringify(current)}\n\n`);
    clients.set(res, sessionId);
    ensureTimers();
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;
    if (pathname === ARTIFACTS_STREAM_PATH) return handleStream(req, res);
    if (pathname !== ARTIFACTS_PATH) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"error":"not-found"}');
      return;
    }
    const sessionId = url.searchParams.get('session') ?? '';
    const body = await snapshot(sessionId);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  /** 宿主有变更：防抖重算，避开一回合内多条事件的重复构建。 */
  function touch(event) {
    if (stopped) return;
    generation += 1; // 在途构建属于上一代，落地时必须丢弃
    // 先让全部会话的 GET 快照失效。broadcast 只重建有订阅者的会话，
    // 没有订阅者时不清缓存，snapshot 会一直返回变更前的旧内容。
    cache.clear();
    const sid = event?.sessionId ?? event?.session?.id ?? event?.session?.sessionId ?? '';
    if (sid) pendingIds.add(String(sid));
    else pendingAll = true; // 事件没带会话 id 时只能整表重建，避免漏掉子会话的变更
    if (debounceTimer !== null) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      broadcast(pendingAll ? null : pendingIds);
      pendingIds = new Set();
      pendingAll = false;
    }, TOUCH_DEBOUNCE_MS);
    debounceTimer.unref?.();
  }

  function stop() {
    stopped = true;
    artifactAccessProviders.delete(accessProvider);
    if (debounceTimer !== null) { clearTimeout(debounceTimer); debounceTimer = null; }
    dropTimers();
    for (const res of clients.keys()) { try { res.end(); } catch { /* 已断开 */ } }
    clients.clear();
  }

  return {
    handleRequest,
    snapshot,
    touch,
    stop,
    /** 当前订阅者数量（测试与日志用）。 */
    get subscriberCount() { return clients.size; },
    /** 见过的会话工作区 cwd（有容量与 TTL）：产物端点把它并入 fileReadRoots 白名单。 */
    getWorkspaceRoots() { return activeWorkspaceRoots(); },
  };
}

/**
 * 产物文件下载 handler（GET /__dsh-pocket/file?path=&name=&token=）。
 *
 * 鉴权由 proxy 统一 authCheck 在短路前完成，这里只认注入的 checkAuth 结果：
 * 拒绝时回 401 且不返回任何字节，不泄露文件存在性。路径白名单也由注入的
 * isAllowed 判定（复用 isFileReadAllowed + fileReadRoots，SSOT 在 web-rpc.js），
 * 避免 artifacts → web-rpc → service → proxy → artifacts 的 ESM 环。
 *
 * @param {object} opts
 * @param {(abs:string)=>boolean} opts.isAllowed 路径是否在允许的工作区白名单内。
 * @param {(req:object)=>boolean} [opts.checkAuth] 额外鉴权（proxy 层已过统一认证时默认真）。
 * @param {object} [opts.log] 日志器，审计日志走 info/warn。
 * @param {typeof fsp.readFile} [opts.readFile] 注入的读文件函数（测试用），默认真实 fs。
 * @returns {(req:object, res:object)=>Promise<void>}
 */
export function createFileDownloadHandler({ isAllowed, checkAuth = () => true, log = null, readFile = fsp.readFile, vendorJs = '' }) {
  const send = (res, code, body, headers = {}) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    });
    res.end(payload);
  };

  return async function handleDownload(req, res) {
    const audit = (result, abs, size) => {
      const line = `dsh-pocket: artifact download ${result} | 产物下载 ${result}`;
      const detail = ` path=${abs ? path.basename(abs) : '-'} size=${size ?? '-'}`;
      (log?.info ?? log?.log)?.call(log, line + detail);
    };

    if (req.method !== 'GET') return send(res, 405, { error: 'method-not-allowed' });
    if (!checkAuth(req)) {
      audit('unauthorized', null, null);
      return send(res, 401, { error: 'unauthorized' });
    }

    let url;
    try { url = new URL(req.url ?? '/', 'http://localhost'); } catch {
      return send(res, 400, { error: 'bad-request' });
    }
    const raw = (url.searchParams.get('path') ?? '').trim();
    if (!raw) return send(res, 400, { error: 'missing-path' });

    let abs;
    try { abs = path.resolve(raw); } catch {
      return send(res, 400, { error: 'invalid-path' });
    }
    if (typeof isAllowed !== 'function' || !isAllowed(abs) || !isArtifactReadAllowed(abs)) {
      audit('forbidden', abs, null);
      return send(res, 403, { error: 'path-outside-workspace' });
    }

    let stat;
    try { stat = await fsp.stat(abs); } catch {
      return send(res, 400, { error: 'not-found' });
    }
    if (stat.isDirectory()) return send(res, 400, { error: 'is-directory' });
    if (stat.size > ARTIFACT_DOWNLOAD_MAX) {
      audit('too-large', abs, stat.size);
      return send(res, 413, { error: 'too-large' });
    }

    let buf;
    try { buf = await readFile(abs); } catch {
      audit('read-failed', abs, null);
      return send(res, 400, { error: 'read-failed' });
    }
    // name 完全来自 URL query，可注入 CRLF / 控制字符：直接塞进 filename="..."
    // 会让 res.writeHead 抛 ERR_INVALID_CHAR，async handler 变成 rejected promise。
    // 先取 basename，再剥掉所有控制字符与引号，只保留安全字符给 ASCII 回退；
    // 非 ASCII 名（如中文）交给 RFC5987 的 filename*，那里已全程 encodeURIComponent。
    const rawName = (url.searchParams.get('name') ?? '').trim() || path.basename(abs);
    const baseName = path.basename(rawName) || path.basename(abs);
    const safeAscii = baseName.replace(/[\u0000-\u001f\u007f"\\]/g, '_') || 'download';
    const name = baseName.replace(/[\u0000-\u001f\u007f]/g, '');
    const encoded = encodeURIComponent(name);
    audit('ok', abs, stat.size);

    // 预览端点：只对可预览的文本返回自包含 HTML；三库已随仓库离线打包。
    // 鉴权 / 白名单 / 大小上限 / 不记 token 全部走上面同一条路，不放宽任何边界。
    if (url.pathname === ARTIFACT_PREVIEW_PATH && isPreviewable(name)) {
      // diff 坐标由预览 URL 的 query 带入；三件齐全才在标题栏显示「diff」切换。
      // token 沿用加载预览页时 proxy 种的 cookie（同源 fetch 自动带），这里不拼 token 进 URL。
      const diffSessionId = (url.searchParams.get('sessionId') ?? '').trim();
      const diffSeq = (url.searchParams.get('seq') ?? '').trim();
      const diffIndex = (url.searchParams.get('index') ?? '').trim();
      // 右栏 Git 文件预览带 gitScope：它读的是工作树当前状态，不是会话改动事件。
      // 绝对路径只用已过白名单的 raw，scope 只认 staged / unstaged。
      const gitScope = (url.searchParams.get('gitScope') ?? '').trim();
      const diffUrl = (gitScope === 'staged' || gitScope === 'unstaged')
        ? GIT_DIFF_PATH + '?' + new URLSearchParams({ path: raw, scope: gitScope })
        : (diffSessionId && /^\d+$/.test(diffSeq) && /^\d+$/.test(diffIndex))
          ? CHANGES_DIFF_PATH + '?' + new URLSearchParams({ sessionId: diffSessionId, seq: diffSeq, index: diffIndex })
          : '';
      const html = buildPreviewHtml({ vendorJs, name, content: buf.toString('utf8'), diffUrl });
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': String(Buffer.byteLength(html, 'utf8')),
        'cache-control': 'no-store',
      });
      res.end(html);
      return;
    }

    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': String(buf.length),
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`,
    });
    res.end(buf);
  };
}
