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

import { serviceOf } from './native/service.mjs';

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
    todos: { total: 0, pending: 0, inProgress: 0, completed: 0, items: [], segments: [] },
    agents: { total: 0, running: 0, rows: [], members: [] },
    goal: null,
    team: { enabled: false, total: 0, open: 0, tasks: [] },
    timeline: emptyTimeline(),
  };
}

/**
 * 空时间线读数：老宿主没挂 timeline 投影、或会话还没建树时用它。
 * 形状固定，页面与原生层不用判空。
 */
export function emptyTimeline() {
  return {
    enabled: false,
    treeCount: 0,
    activeTreeId: '',
    activeTreeTitle: '',
    total: 0,
    completed: 0,
    inProgress: 0,
    pending: 0,
    blocked: 0,
    paused: 0,
    reportCount: 0,
    items: [],
    nodes: [],
    segments: [],
    reports: [],
    trees: [],
  };
}

/** 时间线叶子标题上限：一行读得完的长度（只截标题，不隐藏条目）。 */
const TIMELINE_TEXT_LIMIT = 120;

/**
 * 时间线不设条数上限：任务、段位、报告、摘要都全量下发。
 * 用户要「有多少列多少」，截断只能发生在文字长度上，不能吞条目。
 * 原生超过 14 格自动退连续条，滚动区装不下由浮窗自己滚，不在数据层丢。
 */

/**
 * 状态 → 段位状态（底栏 / 抽屉 / 浮窗三处共用同一套词表）。
 * 认不出的状态当 pending：宁可留轨，也不要把没见过的状态画成完成。
 */
function segmentState(status) {
  if (status === 'done' || status === 'completed') return 'completed';
  if (status === 'active' || status === 'in_progress') return 'inProgress';
  if (status === 'blocked') return 'blocked';
  return 'pending';
}

/** done=[已步,总步] → 0..1。空 tuple 给 0；总步为 0 也给 0，不除零。 */
function doneFraction(done) {
  if (!Array.isArray(done) || done.length < 2) return 0;
  const [doneSteps, totalSteps] = done;
  if (!Number.isFinite(doneSteps) || !Number.isFinite(totalSteps) || totalSteps <= 0) return 0;
  return Math.max(0, Math.min(1, doneSteps / totalSteps));
}

/** 组按子任务的 timeShare 加权；坏读数当 1，避免零权重把整组算没。 */
function shareOf(task) {
  const share = Number(task?.timeShare);
  return Number.isFinite(share) && share > 0 ? share : 1;
}

/**
 * 任务树 → 每个任务的派生状态与进度。口径与宿主 measureAll 一致：
 * 叶子读自身 done，组按子任务 timeShare 加权；状态按 done > active > blocked > paused > pending 收敛。
 * 环或坏引用只影响那一条分支，不让整棵树递归爆栈。
 */
function deriveMeasures(tasks) {
  const children = new Map();
  const memo = new Map();
  const visiting = new Set();
  for (const task of tasks) {
    if (task.status === 'retired') continue;
    const parent = typeof task.parent === 'string' ? task.parent : '';
    const bucket = children.get(parent);
    if (bucket) bucket.push(task);
    else children.set(parent, [task]);
  }
  const measure = (task) => {
    const id = typeof task.id === 'string' ? task.id : '';
    if (memo.has(id)) return memo.get(id);
    const kids = children.get(id) ?? [];
    const status = typeof task.status === 'string' ? task.status : 'pending';
    if (kids.length === 0 || visiting.has(id)) {
      const leaf = { status, progress: status === 'done' ? 1 : doneFraction(task.done) };
      if (!visiting.has(id)) memo.set(id, leaf);
      return leaf;
    }
    visiting.add(id);
    const values = kids.map((kid) => ({ task: kid, value: measure(kid) }));
    visiting.delete(id);
    const largest = Math.max(...values.map(({ task: kid }) => shareOf(kid)));
    const total = values.reduce((sum, { task: kid }) => sum + shareOf(kid) / largest, 0);
    const states = values.map(({ value }) => value.status);
    const derived = states.every((s) => s === 'done') ? 'done'
      : states.includes('active') ? 'active'
        : states.includes('blocked') ? 'blocked'
          : states.includes('paused') ? 'paused' : 'pending';
    const progress = derived === 'done' ? 1 : Math.min(
      0.9999,
      values.reduce((sum, { task: kid, value }) => sum + (shareOf(kid) / largest) * value.progress, 0) / total,
    );
    const out = { status: derived, progress };
    memo.set(id, out);
    return out;
  };
  for (const task of tasks) if (task.status !== 'retired') measure(task);
  return memo;
}

/**
 * 任务树 → 深度优先展示顺序。根与每层的孩子都按投影顺序，组行后面紧跟它的子树。
 * 浮窗按 renderTimelineNodes 的父子递归画行，段位、明细、节点都按这份顺序下发，
 * 才不会出现「第 3 格画在别的任务下面」。坏 parent 当根处理，保留计数。
 */
function orderedTasks(tasks) {
  const active = tasks.filter((task) => task?.status !== 'retired');
  const byId = new Map();
  for (const task of active) {
    if (typeof task.id === 'string' && task.id !== '') byId.set(task.id, task);
  }
  const children = new Map();
  const roots = [];
  for (const task of active) {
    const parent = typeof task.parent === 'string' ? task.parent : '';
    if (parent !== '' && byId.has(parent)) {
      const bucket = children.get(parent);
      if (bucket) bucket.push(task);
      else children.set(parent, [task]);
    } else {
      roots.push(task);
    }
  }
  const out = [];
  const seen = new Set();
  const walk = (task) => {
    if (seen.has(task)) return;
    seen.add(task);
    out.push(task);
    const id = typeof task.id === 'string' ? task.id : '';
    for (const kid of children.get(id) ?? []) walk(kid);
  };
  for (const task of roots) walk(task);
  return out;
}

/** 有未退休孩子的任务是组：组行只做标题，不占段位、不进叶子计数。 */
function groupIds(tasks) {
  const ids = new Set();
  for (const task of tasks) {
    const parent = typeof task.parent === 'string' ? task.parent : '';
    if (parent !== '') ids.add(parent);
  }
  return ids;
}

/** 叶子 → 段位。状态与进度只在这里翻译，别处照抄宿主状态名。 */
function segmentOf(task) {
  const status = typeof task?.status === 'string' ? task.status : 'pending';
  return { state: segmentState(status), progress: status === 'done' ? 1 : doneFraction(task.done) };
}

/**
 * todos 投影 → 分段条：一条任务一格，位置与 todos 顺序一一对应。
 * todos 没有百分比；completed / in_progress 都填满自己的格，状态由 state 区分。
 * @param {unknown} todos `todos` 投影的 wire 视图。
 * @returns {Array<{state:string,progress:number}>}
 */
export function todoSegments(todos) {
  const items = Array.isArray(todos) ? todos : [];
  const out = [];
  for (const item of items) {
    const state = segmentState(typeof item?.status === 'string' ? item.status : 'pending');
    out.push({ state, progress: state === 'pending' || state === 'blocked' ? 0 : 1 });
  }
  return out;
}

/**
 * timeline 投影 → 分段条：一片叶子一格，按深度优先树序，与浮窗任务行一一对应。
 * 每格的填充量用该叶子的 done 百分比，不是「前 N 格填绿」。
 * 组与 retired 不占格：它们的状态由叶子派生，画了就是重复计数。
 * @param {unknown} value `timeline` 投影的 wire 视图。
 * @returns {Array<{state:string,progress:number}>}
 */
export function timelineSegments(value) {
  const trees = Array.isArray(value?.trees) ? value.trees : [];
  if (trees.length === 0) return [];
  const activeId = typeof value.activeTreeId === 'string' ? value.activeTreeId : '';
  const tree = trees.find((t) => t?.id === activeId) ?? trees.find((t) => t && typeof t === 'object');
  const tasks = Array.isArray(tree?.tasks) ? tree.tasks.filter((t) => t && typeof t === 'object') : [];
  const ordered = orderedTasks(tasks);
  const groups = groupIds(ordered);
  const out = [];
  for (const task of ordered) {
    if (typeof task.id !== 'string' || groups.has(task.id)) continue;
    out.push(segmentOf(task));
  }
  return out;
}

/**
 * 报告折叠：按 end 倒序列出全部报告，留住层级、时间窗、来源与三段摘要。
 * 报告是分层的定时小结：L0 每 15 分钟、L1 每小时、L2 每 4 小时，上层汇总下层已存的报告。
 * 不设条数上限：有多少列多少。
 * @param {unknown} reports `timeline.reports` 的 wire 视图。
 */
export function summarizeReports(reports) {
  const all = Array.isArray(reports) ? reports.filter((r) => r && typeof r === 'object') : [];
  all.sort((a, b) => Number(b?.end ?? 0) - Number(a?.end ?? 0));
  const summaryOf = (r) => {
    const s = r?.summary && typeof r.summary === 'object' ? r.summary : {};
    const lines = (key) => {
      const arr = Array.isArray(s[key]) ? s[key] : [];
      return arr.filter((x) => typeof x === 'string');
    };
    return { progress: lines('progress'), uncertainties: lines('uncertainties'), userActions: lines('userActions') };
  };
  return all.map((r) => ({
    id: String(r.id ?? ''),
    level: Number.isFinite(r.level) ? r.level : 0,
    start: Number.isFinite(r.start) ? r.start : 0,
    end: Number.isFinite(r.end) ? r.end : 0,
    source: typeof r.source === 'string' ? r.source : '',
    toolCount: Number.isFinite(r.toolCount) ? r.toolCount : 0,
    ...summaryOf(r),
  }));
}

/**
 * 单棵任务树 → 完整视图（计数 + 明细 + 段位）。
 *
 * tasks 是树：父节点是组、状态与进度由叶子派生；只数叶子才不会把一件工作数两遍。
 * `retired` 像共享任务的 deleted 一样排除。
 * @param {object} tree `timeline.trees[]` 里的一棵。
 * @returns {object} 与 emptyTimeline 同形状（去掉 reports，报告是会话级不是树级）。
 */
function foldTree(tree) {
  const out = emptyTimeline();
  const tasks = Array.isArray(tree?.tasks) ? tree.tasks.filter((t) => t && typeof t === 'object') : [];
  const ordered = orderedTasks(tasks);
  const groups = groupIds(ordered);
  const measures = deriveMeasures(tasks);
  const clip = (text) => text.length > TIMELINE_TEXT_LIMIT ? `${text.slice(0, TIMELINE_TEXT_LIMIT)}…` : text;
  out.activeTreeId = String(tree?.id ?? '');
  out.activeTreeTitle = typeof tree?.title === 'string' ? tree.title : '';

  for (const task of ordered) {
    if (typeof task.id !== 'string' || groups.has(task.id)) continue;
    const status = typeof task.status === 'string' ? task.status : 'pending';
    out.total += 1;
    if (status === 'done') out.completed += 1;
    else if (status === 'active') out.inProgress += 1;
    else {
      out.pending += 1;
      if (status === 'blocked') out.blocked += 1;
      else if (status === 'paused') out.paused += 1;
    }
    const title = typeof task.title === 'string' ? task.title : '';
    const done = Array.isArray(task.done) && task.done.length >= 2
      ? [Number(task.done[0]) || 0, Number(task.done[1]) || 0] : [0, 0];
    const note = typeof task.note === 'string' ? task.note : '';
    const details = typeof task.details === 'string' ? task.details : '';
    out.items.push({
      title: title.length > TIMELINE_TEXT_LIMIT ? `${title.slice(0, TIMELINE_TEXT_LIMIT)}…` : title,
      status,
      priority: typeof task.priority === 'string' ? task.priority : '',
      done,
      note: note.length > TIMELINE_TEXT_LIMIT ? `${note.slice(0, TIMELINE_TEXT_LIMIT)}…` : note,
      details,
    });
    out.segments.push(segmentOf(task));
  }
  // 层级明细另发一份：计数仍只算叶子，浮窗按 id/parent 还原父子结构。
  // 组的 status / progress 由子任务派生，done 换成 0..100 便于行尾百分比共用一套读数。
  for (const task of ordered) {
    const id = typeof task.id === 'string' ? task.id : '';
    const parent = typeof task.parent === 'string' ? task.parent : '';
    const group = groups.has(id);
    const measured = measures.get(id) ?? { status: 'pending', progress: 0 };
    const status = group ? measured.status : (typeof task.status === 'string' ? task.status : 'pending');
    const title = typeof task.title === 'string' ? task.title : '';
    const note = typeof task.note === 'string' ? task.note : '';
    const details = typeof task.details === 'string' ? task.details : '';
    const done = group
      ? [Math.round(measured.progress * 100), 100]
      : (Array.isArray(task.done) && task.done.length >= 2
        ? [Number(task.done[0]) || 0, Number(task.done[1]) || 0] : [0, 0]);
    out.nodes.push({
      id,
      parent,
      group,
      title: clip(title),
      status,
      priority: typeof task.priority === 'string' ? task.priority : '',
      done,
      progress: measured.progress,
      note: clip(note),
      details,
    });
  }
  out.enabled = out.total > 0;
  return out;
}

/**
 * timeline 投影 → 全部任务树（纯函数）。
 *
 * 一个会话可以有多组任务树。活动树由 activeTreeId 指定，排第一；其余按投影顺序。
 * 每棵树带完整计数/明细/段位：浮窗切树时不必再向宿主取数。
 * @param {unknown} value `timeline` 投影的 wire 视图。
 * @returns {Array<object>} 与 emptyTimeline 同形状，多一个 active 标记。
 */
export function summarizeTrees(value) {
  const trees = Array.isArray(value?.trees) ? value.trees : [];
  if (trees.length === 0) return [];
  const activeId = typeof value?.activeTreeId === 'string' ? value.activeTreeId : '';
  const found = trees.findIndex((t) => t?.id === activeId);
  const activeIndex = found >= 0 ? found : 0;
  const activeTree = trees[activeIndex];
  const ordered = [activeTree, ...trees.filter((_, i) => i !== activeIndex)];
  return ordered.filter((t) => t && typeof t === 'object').map((tree) => ({
    ...foldTree(tree),
    active: tree === activeTree,
  }));
}

/**
 * Timeline 工具的 session 投影 → 三界面共用的计数与明细（纯函数）。
 *
 * 关键口径：tasks 是一棵树，父节点是组、状态与进度由叶子派生；
 * 只数叶子才不会把同一件工作数两遍。`retired` 像共享任务的 deleted 一样排除。
 * 状态名照抄宿主（active / done / ...），不翻译成 todos 的 in_progress —— 翻译放在展示层，
 * 免得底栏与浮窗各翻一套。
 *
 * @param {unknown} value `timeline` 投影的 wire 视图：`{trees,activeTreeId,reports}`。
 * @returns {object} 与 emptyTimeline 同形状。
 */
export function summarizeTimeline(value) {
  const trees = Array.isArray(value?.trees) ? value.trees : [];
  if (trees.length === 0) return emptyTimeline();

  const activeId = typeof value?.activeTreeId === 'string' ? value.activeTreeId : '';
  const tree = trees.find((t) => t?.id === activeId) ?? trees.find((t) => t && typeof t === 'object') ?? null;
  if (!tree) return emptyTimeline();

  const treesView = summarizeTrees(value);
  // 活动树的视图就是树列表第一项（summarizeTrees 把它排在最前）。
  const active = treesView[0] ?? foldTree(tree);
  return {
    ...active,
    treeCount: trees.length,
    reportCount: Array.isArray(value.reports) ? value.reports.length : 0,
    reports: summarizeReports(value.reports),
    trees: treesView,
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

/** 浮窗任务卡最多列几条：再多也读不完，底栏给的是全量计数。 */
const TODO_ITEMS_LIMIT = 60;

/** 浮窗任务卡一条的长度上限：模型偶尔写整段话，卡片只留能读完的部分。 */
const TODO_TEXT_LIMIT = 200;

/**
 * 任务清单投影 → 浮窗逐条明细（纯函数）。
 *
 * 与 summarizeTodos 同一份投影：计数给底栏，明细给浮窗任务卡。status 原样透传，
 * 认不出的状态由调用方当普通行画，不在这里改写成 pending。
 * @param {unknown} todos `todos` 投影的 wire 视图。
 * @returns {Array<{content:string,status:string}>} 最多 60 条。
 */
export function todoItems(todos) {
  const items = Array.isArray(todos) ? todos : [];
  const out = [];
  for (const item of items) {
    if (out.length >= TODO_ITEMS_LIMIT) break;
    const content = typeof item?.content === 'string' ? item.content : '';
    out.push({
      content: content.length > TODO_TEXT_LIMIT ? `${content.slice(0, TODO_TEXT_LIMIT)}…` : content,
      status: typeof item?.status === 'string' ? item.status : 'pending',
    });
  }
  return out;
}

/** 目标投影允许的四个阶段：认不出的当作进行中，不把卡片画成空状态。 */
const GOAL_PHASES = new Set(['active', 'paused', 'blocked', 'complete']);

/** 目标正文上限：浮窗里读得完的长度，全文仍可用宿主自己的目标面板。 */
const GOAL_TEXT_LIMIT = 400;

/**
 * 目标投影 → 浮窗目标卡（纯函数）。
 *
 * 宿主没开目标时投影值是 `undefined`，卡片要整段不显示，所以这里回 null 而不是空对象。
 * @param {unknown} value `goal` 投影的 wire 视图（`GoalProjection | null`）。
 * @returns {null | {objective:string,phase:string,roundsStarted:number,maxRounds:number,updatedAt:number,blockedReason:string}}
 */
export function summarizeGoal(value) {
  if (!value || typeof value !== 'object') return null;
  const snapshot = value.goal && typeof value.goal === 'object' ? value.goal : value;
  if (typeof snapshot.objective !== 'string') return null;
  const objective = snapshot.objective.length > GOAL_TEXT_LIMIT
    ? `${snapshot.objective.slice(0, GOAL_TEXT_LIMIT)}…`
    : snapshot.objective;
  const blocked = snapshot.blockedReason;
  return {
    objective,
    phase: GOAL_PHASES.has(snapshot.phase) ? snapshot.phase : 'active',
    roundsStarted: Number.isFinite(value.roundsStarted)
      ? value.roundsStarted
      : (Number.isFinite(snapshot.roundsStarted) ? snapshot.roundsStarted : 0),
    maxRounds: Number.isFinite(snapshot.maxGoalRounds) ? snapshot.maxGoalRounds : 0,
    updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : 0,
    // 空态发空串，不发 JSON null：安卓侧 optString 会把 null 读成字符串 "null" 显示成「等：null」。
    blockedReason: typeof blocked?.message === 'string' ? blocked.message : '',
  };
}

/** 共享任务卡上限：任务队列再长，浮窗也只列前 50 条，计数仍报全量。 */
const TEAM_TASKS_LIMIT = 50;

/**
 * 共享任务投影 → 浮窗共享任务卡（纯函数）。
 *
 * 已删除的任务不进总数：宿主 UI 也不画它们。ready 只对 pending 有意义——
 * 有前置的任务还没轮到，行尾显示「等 N 个前置」。
 * @param {unknown} view `agentTeam` 投影的 wire 视图。
 * @returns {{enabled:boolean,total:number,open:number,tasks:Array<{id:string,subject:string,status:string,ownerName:string,ready:boolean,blockedBy:number}>}}
 */
export function summarizeTeam(view) {
  const enabled = view?.enabled === true;
  const all = Array.isArray(view?.tasks) ? view.tasks : [];
  const live = all.filter((task) => task && task.status !== 'deleted');
  let open = 0;
  for (const task of live) {
    if (task.status !== 'completed') open += 1;
  }
  const tasks = live.slice(0, TEAM_TASKS_LIMIT).map((task) => {
    const blockedBy = Array.isArray(task.blockedBy) ? task.blockedBy.length : 0;
    return {
      id: String(task.id ?? ''),
      subject: typeof task.subject === 'string' ? task.subject : '',
      status: typeof task.status === 'string' ? task.status : 'pending',
      ownerName: typeof task.ownerName === 'string' ? task.ownerName : '',
      ready: task.status === 'pending' && blockedBy === 0,
      blockedBy,
    };
  });
  return { enabled, total: live.length, open, tasks };
}

/**
 * 会话摘要的 tokenUsage → 会话累计消耗。口径与 DSH 自己的子代理面板一致：
 * uncachedInput + output + cacheRead + cacheWrite 四项相加。
 *
 * 四项缺一就返回 null：面板对「没有这个数」的画法是不画，不能把缺项当 0 画出来。
 * @param {unknown} usage 摘要 projections.values.tokenUsage。
 * @returns {number|null} 累计 token；读不到给 null。
 */
export function tokenTotalOf(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const keys = ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];
  let total = 0;
  for (const key of keys) {
    const n = usage[key];
    if (!Number.isFinite(n) || n < 0) return null;
    total += n;
  }
  return total;
}

/**
 * 会话列表摘要 → 按子会话 id 索引的 token 明细。
 *
 * 会话列表已经把每条会话的摘要（含 tokenUsage 投影）下发了，这里只做折取：
 * 不逐条 observeSession，也不把别的会话算进团队卡。
 * @param {unknown} summaries 宿主 sessionController.list 的 items。
 * @param {unknown} catalog 当前会话的直接子代理目录。
 * @returns {Map<string, number>} 子会话 id → token 累计。
 */
export function childTokenTotals(summaries, catalog) {
  const ids = new Set(
    (Array.isArray(catalog) ? catalog : []).filter((c) => c?.id).map((c) => String(c.id)),
  );
  const out = new Map();
  for (const summary of Array.isArray(summaries) ? summaries : []) {
    const id = summary?.sessionId;
    if (!ids.has(id)) continue;
    const total = tokenTotalOf(summary?.projections?.values?.tokenUsage);
    if (total !== null) out.set(String(id), total);
  }
  return out;
}

/**
 * 会话列表摘要 → 子代理的**活跃**时长（毫秒），按子会话 id 索引。
 *
 * 不能用 catalog.createdAt 算「跑了多久」：同一批 fork 出来的子代理创建时刻相同，
 * 会显示成一排一样的时长。宿主自己的子代理面板用 subagentTiming：
 * settledMs（已结束的 turn 累计）+ 当前活跃 turn 的区间；在跑算到 now，收工算到 through。
 * 读不到就留 null，由 UI 写「时长未知」，不拿创建时间冒充。
 * @param {unknown} summaries 宿主 sessionController.list 的 items。
 * @param {unknown} catalog 当前会话的直接子代理目录。
 * @param {Iterable<string>} runningIds 正在跑的子代理 id。
 * @param {number} now 当前时刻，测试可注入。
 * @returns {Map<string, number|null>} 子会话 id → 活跃毫秒数（null = 没读到）。
 */
export function childTimingTotals(summaries, catalog, runningIds, now = Date.now()) {
  const ids = new Set(
    (Array.isArray(catalog) ? catalog : []).filter((c) => c?.id).map((c) => String(c.id)),
  );
  const running = runningIds instanceof Set ? runningIds : new Set(runningIds ?? []);
  const out = new Map();
  for (const summary of Array.isArray(summaries) ? summaries : []) {
    const id = summary?.sessionId;
    if (!ids.has(String(id))) continue;
    const values = summary?.projections?.values ?? summary?.projectionValues ?? {};
    const timing = values.subagentTiming;
    if (!timing || typeof timing !== 'object') continue;
    if (!Number.isFinite(timing.settledMs) || timing.settledMs < 0) {
      out.set(String(id), null);
      continue;
    }
    let total = timing.settledMs;
    const active = timing.active;
    if (active && Number.isFinite(active.since) && Number.isFinite(active.through)) {
      const isRunning = running.has(id) || running.has(String(id));
      const end = isRunning ? now : active.through;
      total += Math.max(0, end - active.since);
    }
    out.set(String(id), Math.max(0, Math.round(total)));
  }
  return out;
}

/**
 * 子代理目录 → 抽屉要的明细。
 *
 * 底栏只需要两个数，抽屉那一行下面的树要的是「谁在跑、叫他什么、从什么时候开始」：
 * 名字取目录里的 label（宿主给子会话起的标题），没有就退回 id —— 宁可显示一串
 * id 也不要在树上留空行。只列在跑的：跑完的子代理留在目录里，把树撑长只会让
 * 「现在有几个人在干」看不清。
 *
 * rows 只列在跑的（抽屉的树）；members 列全部子代（浮窗团队卡要能画出收工的）。
 * token 只有浮窗要：从会话列表摘要折出的明细按 id 对号，读不到留 null。
 * @param {{catalog?: unknown, runningIds?: Iterable<string>, tokenTotals?: Map<string, number>, timings?: Map<string, number|null>}} input 原始投影值。
 * @returns {{total:number, working:number, rows:Array<{id:string,label:string,startAt:number,activeMs:number|null}>, members:Array<{id:string,label:string,startAt:number,running:boolean,tokens:number|null,activeMs:number|null}>}}
 */
export function summarizeAgents({ catalog, runningIds, tokenTotals, timings } = {}) {
  const children = Array.isArray(catalog) ? catalog : [];
  const running = runningIds instanceof Set ? runningIds : new Set(runningIds ?? []);
  const rows = [];
  const members = [];
  for (const child of children) {
    if (!child?.id) continue;
    const id = String(child.id);
    const label = typeof child.label === 'string' && child.label.trim() !== '' ? child.label.trim() : id;
    const startAt = Number.isFinite(child.createdAt) ? child.createdAt : 0;
    const isRunning = running.has(child.id);
    const tokens = tokenTotals instanceof Map ? (tokenTotals.get(id) ?? null) : null;
    const activeMs = timings instanceof Map ? (timings.get(id) ?? null) : null;
    members.push({ id, label, startAt, running: isRunning, tokens, activeMs });
    if (isRunning) rows.push({ id, label, startAt, activeMs });
  }
  // 开始得早的排前面：树从上往下读就是「谁先开始干」。
  rows.sort((a, b) => a.startAt - b.startAt);
  // 团队卡反过来：正在跑的排前面，同档里新的在上——一眼看到谁还在干。
  members.sort((a, b) => (a.running === b.running ? b.startAt - a.startAt : (a.running ? -1 : 1)));
  return { total: children.length, working: rows.length, rows, members };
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
export function hostLiveSource(ctx, { listTimeoutMs = 4000, listTtlMs = 1000, now = Date.now } = {}) {
  const svc = serviceOf(ctx);
  // token 与时长来自同一份 list 摘要。短 TTL 让分屏格的多次轮询共用一列全表；
  // 失败不写缓存，下一次轮询立刻重试。
  let listCache = null;
  async function listSummaries(controller) {
    const at = now();
    if (listCache && at - listCache.at < listTtlMs) return listCache.items;
    // 宿主 list 挂起时用超时门切断，避免页面已经 abort 了读还在后台累积。
    const listed = await controller.list({}, AbortSignal.timeout(listTimeoutMs));
    const items = Array.isArray(listed?.items) ? listed.items : [];
    listCache = { at: now(), items };
    return items;
  }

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
      const catalog = values.subagentCatalog;
      const runningIds = runningChildIds(svc('agents'), catalog);
      const counts = summarizeLive({ todos: values.todos, catalog, runningIds });
      // token 累计只在会话列表摘要里：一次 list 折全表，不逐条 observeSession。
      // 读失败不拖累端点——团队卡少一格读数，也不该让底栏整颗胶囊消失。
      let tokenTotals = new Map();
      let agentTimings = new Map();
      try {
        const controller = svc('sessionController');
        if (typeof controller?.list === 'function') {
          const items = await listSummaries(controller);
          tokenTotals = childTokenTotals(items, catalog);
          // 时长与 token 来自同一份 list 摘要，不额外开租约逐条 observeSession。
          agentTimings = childTimingTotals(items, catalog, runningIds, Date.now());
        }
      } catch { /* token 与时长是锦上添花：读失败就少一格读数，不拖累底栏与浮窗 */ }
      const agents = summarizeAgents({ catalog, runningIds, tokenTotals, timings: agentTimings });
      return {
        sessionId,
        available: true,
        generatedAt: Date.now(),
        // 计数给底栏与抽屉，明细给浮窗：同一份投影、同一次观察，不可能两处各报一套
        todos: { ...counts.todos, items: todoItems(values.todos), segments: todoSegments(values.todos) },
        agents: { total: agents.total, running: agents.working, rows: agents.rows, members: agents.members },
        goal: summarizeGoal(values.goal),
        team: summarizeTeam(values.agentTeam),
        timeline: summarizeTimeline(values.timeline),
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
  // 同一会话的并发请求共用一次宿主读；版本号让 touch 之后的旧读不回写缓存。
  /** @type {Map<string, Promise<object>>} */
  const inflight = new Map();
  const versions = new Map();
  let stopped = false;

  async function snapshot(sessionId) {
    if (stopped) return emptyLive(sessionId);
    const key = sessionId || '';
    const hit = cache.get(key);
    if (hit && now() - hit.at < cacheMs) return hit.body;
    const pending = inflight.get(key);
    if (pending) return pending;
    const version = versions.get(key) ?? 0;
    const task = (async () => {
      let body;
      try {
        body = await readLive(key);
      } catch (err) {
        // 读不到就让底栏退回不显示：计数是锦上添花，不能把端点打成 500 让页面刷错误
        log?.warn?.(`dsh-pocket: live counts degraded | 任务计数降级：${err?.message ?? err}`);
        body = emptyLive(sessionId);
      }
      const next = { ...(body ?? emptyLive(sessionId)), generatedAt: now() };
      if ((versions.get(key) ?? 0) === version) {
        cache.set(key, { at: now(), body: next });
        while (cache.size > maxSessions) cache.delete(cache.keys().next().value);
      }
      return next;
    })().finally(() => { if (inflight.get(key) === task) inflight.delete(key); });
    inflight.set(key, task);
    return task;
  }

  /** 会话有变化：丢掉缓存，下一次轮询重算（可只丢一条）。 */
  function touch(sessionId) {
    if (stopped) return;
    if (sessionId) {
      const key = String(sessionId);
      cache.delete(key);
      versions.set(key, (versions.get(key) ?? 0) + 1);
    } else {
      cache.clear();
      versions.clear();
    }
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
    inflight.clear();
    versions.clear();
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
