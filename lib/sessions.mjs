import { notifyEnabled, notifyKinds } from './settings.mjs';
import { NOTIFY_KINDS } from './notify.mjs';
import { observeProjectionValues, runningChildIds, summarizeAgents, summarizeTimeline, summarizeTodos, timelineSegments, todoSegments } from './live.mjs';
import { SSE_HEARTBEAT_MS } from './protocol-constants.mjs';
import { serviceOf } from './native/service.mjs';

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

/** 会话推送端点（SSE）：连上先回一帧全量 snapshot，之后每次变更只回一帧空 signal。 */
export const SESSIONS_STREAM_PATH = '/__dsh-pocket/sessions/stream';

/** 单个工作区最多下发多少条会话：抽屉不是会话管理器，够翻最近的就够。 */
export const SESSIONS_MAX_PER_WORKSPACE = 50;

/** 整份快照的会话上限，防止异常历史把 SSE 帧撑大。 */
export const SESSIONS_MAX_SESSIONS = 300;

/** 「进行中」一列最多给多少条会话读任务进度：再多就按更新时间取最近的那批。 */
export const TASKS_MAX_SESSIONS = 24;

/**
 * 单条会话的进度最短多久重读一次（毫秒）。
 *
 * 一轮跑起来时 updatedAt 几乎每个事件都变，抽屉又每 300 毫秒重建一次索引；
 * 不压这一下，每一格进度都要为同一条会话反复开租约、读完整投影。
 * 进度条晚 1.2 秒追上完全看不出来，白读的投影却是真金白银。
 */
const TASKS_MIN_REOBSERVE_MS = 1200;

/** 即使状态没变，进度读数最长复用多久（毫秒）：兜底投影更新而 updatedAt 没动的情况。 */
const TASKS_MAX_CACHE_MS = 15000;

/** 单条会话的进度观察连续失败多少次后清掉缓存读数：投影长期读不出时，旧值不能再当当前进度用。 */
const TASKS_MAX_OBSERVE_FAILURES = 3;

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
 *
 * 空会话（开过没发消息）不在这里判死：它只在「它就是当前打开的那条」时才该出现，
 * 而当前会话是每个客户端各自的本地状态，插件看不到。所以 blank 只随行下发，
 * 由壳按自己的当前会话过滤——和宿主 sessionVisible 的语义一致。
 *
 * @param summary 宿主 sessionController.list 的一行。
 * @param archivedIds 注册表的归档集合（Set 或数组）。
 */
export function shouldHideSession(summary, archivedIds) {
  if (!summary) return true;
  if (asSet(archivedIds).has(summary.sessionId)) return true;
  if (summary.origin === 'subagent') return true;
  if (summary.parentSessionId) return true;
  return false;
}

function titleOfSummary(summary) {
  const title = summary?.projections?.values?.title;
  return typeof title === 'string' ? title : undefined;
}

/**
 * 最后一次人工提问的时间（宿主 sessionListMetadata 投影）。
 *
 * 宿主没有「已读」这个概念——会话列表里没有 lastReadAt / seenAt 这类字段。
 * 所以「跑完了但还没点开过」只能这样推：更新晚于最后一次人类提问，就是跑完没人看。
 * 壳自己记「这条我看过到哪个 updatedAt」，插件只如实给出这个时间基准。
 */
export function promptTimeOf(summary) {
  const at = summary?.projections?.values?.sessionListMetadata?.lastPromptAt;
  return Number.isFinite(at) ? at : 0;
}

/**
 * 提问待用户回答时返回第一个问题的正文，否则返回空串。
 *
 * userQuestions 投影的 active 里还有 state 为 open 的提问，就说明 Agent 正卡在等人回答上。
 * 不在 SessionProjectionSummaryExcluded 名单里，所以列表摘要能直接读到，不用激活会话。
 */
export function waitingQuestionOf(summary) {
  const active = summary?.projections?.values?.userQuestions?.active;
  if (!Array.isArray(active)) return '';
  const open = active.find((item) => item?.state !== 'continued');
  if (!open) return '';
  const first = Array.isArray(open.questions) ? open.questions[0] : null;
  const text = typeof first?.question === 'string' ? first.question.trim() : '';
  return text;
}

/**
 * 会话此刻用的模型：`modelSelection` 投影的 wire view 是 `{lastUsed, next}`，
 * next 是待生效的选择，没有就回落到 lastUsed。不激活 Agent 也能读到。
 */
export function modelOfSummary(summary) {
  const selection = summary?.projections?.values?.modelSelection;
  const picked = selection?.next ?? selection?.lastUsed;
  if (!picked || typeof picked.provider !== 'string' || typeof picked.model !== 'string') return null;
  if (picked.provider.trim() === '' || picked.model.trim() === '') return null;
  return { provider: picked.provider, model: picked.model };
}

// 模型名 → 品牌：顺序敏感，先具体的后泛化的（和 dsh-claude-style 的 brands.models 同一套判定思路）。
// 品牌决定了抽屉里挂哪个图标：壳按 brand 去 app/src/brand-marks.json 取随包的 mark，
// 取不到才退回这里的 mark 字与 color（认不出的 provider 也有一个字母可画）。
const BRANDS = [
  { brand: 'deepseek', color: '#4d6bfe', mark: 'D', test: /deepseek/i },
  { brand: 'claude', color: '#d97757', mark: 'C', test: /claude|sonnet|opus|haiku/i },
  { brand: 'openai', color: '#10a37f', mark: 'O', test: /gpt|(^|[^a-z0-9])o[1-9](-|$)/i },
  // Gemma 排在 Gemini 前面：`gemini|gemma` 写在一起时 gemma 会被认成 gemini，
  // 抽屉里就挂错图标（两个品牌各有自己的 mark）。
  { brand: 'gemma', color: '#446eff', mark: 'G', test: /gemma/i },
  { brand: 'gemini', color: '#4285f4', mark: 'G', test: /gemini/i },
  { brand: 'zai', color: '#2f6feb', mark: 'G', test: /glm/i },
  { brand: 'kimi', color: '#1f2328', mark: 'K', test: /kimi|k3/i },
  { brand: 'qwen', color: '#615ced', mark: 'Q', test: /qwen/i },
  { brand: 'tencent', color: '#0052d9', mark: 'H', test: /hunyuan|hy\d/i },
  { brand: 'bytedance', color: '#325ab4', mark: 'B', test: /doubao|seed|volc/i },
  { brand: 'stepfun', color: '#1a73e8', mark: 'S', test: /step/i },
  { brand: 'minimax', color: '#e8563f', mark: 'M', test: /minimax|m3/i },
  { brand: 'xiaomimimo', color: '#ff6900', mark: 'M', test: /mimo/i },
  { brand: 'meta', color: '#0866ff', mark: 'L', test: /llama/i },
  { brand: 'xai', color: '#111111', mark: 'X', test: /grok/i },
  { brand: 'mistral', color: '#fa520f', mark: 'M', test: /mistral|magistral|codestral/i },
  { brand: 'baidu', color: '#2932e1', mark: 'E', test: /ernie/i },
  { brand: 'perplexity', color: '#20808d', mark: 'P', test: /sonar|perplexity/i },
  // 剩下这几个是 claude-style 也认的品牌，图标表里有 mark，规则别漏。
  { brand: 'nanobanana', color: '#f5b400', mark: 'N', test: /nano-?banana/i },
  { brand: 'longcat', color: '#111111', mark: 'L', test: /longcat/i },
  { brand: 'cohere', color: '#39594d', mark: 'C', test: /command-?[ar]|cohere|north/i },
  { brand: 'nova', color: '#ff6200', mark: 'N', test: /(^|[^a-z])nova/i },
  { brand: 'reflection', color: '#1e3207', mark: 'R', test: /beam|reflection/i },
  { brand: 'inception', color: '#111111', mark: 'I', test: /mercury|inception/i },
  { brand: 'azure', color: '#0078d4', mark: 'A', test: /azure/i },
  { brand: 'celestoai', color: '#111111', mark: 'C', test: /celesto/i },
  // 下面这些来自 2026-11-25 的图标同步：上游 dsh-claude-style 0.22.2 比仓库多了这些 mark。
  // 顺序同样敏感：`sensenova` 含 `nova`，必须排在 nova 前面；`spark` 与 `ling` 都短，放最后。
  { brand: 'sensenova', color: '#5b2ad8', mark: 'S', test: /sensenova|sense ?nova/i },
  { brand: 'thinkingmachines', color: '#111111', mark: 'T', test: /thinking ?machines/i },
  { brand: 'upstage', color: '#7d5ef7', mark: 'U', test: /upstage|solar/i },
  { brand: 'nvidia', color: '#76b900', mark: 'N', test: /nvidia|nemotron/i },
  { brand: 'microsoft', color: '#00a4ef', mark: 'M', test: /microsoft|(^|[^a-z])phi[- _]?\d/i },
  { brand: 'huawei', color: '#cf0a2c', mark: 'H', test: /huawei|pangu/i },
  { brand: 'ibm', color: '#052fad', mark: 'I', test: /granite|(^|[^a-z])ibm/i },
  { brand: 'liquid', color: '#0f62fe', mark: 'L', test: /liquid|(^|[^a-z])lfm/i },
  { brand: 'sakana', color: '#111111', mark: 'S', test: /sakana/i },
  { brand: 'apodex', color: '#111111', mark: 'A', test: /apodex/i },
  { brand: 'kwaikat', color: '#111111', mark: 'K', test: /kwaikat/i },
  { brand: 'motif', color: '#111111', mark: 'M', test: /motif/i },
  { brand: 'spark', color: '#1e5ef3', mark: 'S', test: /spark/i },
  { brand: 'ling', color: '#144dff', mark: 'L', test: /(^|[^a-z])ling([^a-z]|$)/i },
];

/** provider id 里能看出的品牌关键字（模型名认不出时的第二判据）。 */
const PROVIDER_HINTS = [
  { brand: 'deepseek', test: /deepseek/i },
  { brand: 'openai', test: /openai|gpt/i },
  { brand: 'claude', test: /claude|anthropic/i },
  { brand: 'gemini', test: /gemini|google/i },
  { brand: 'zai', test: /zai|glm|bigmodel/i },
  { brand: 'kimi', test: /kimi|moonshot/i },
  { brand: 'qwen', test: /qwen|dashscope|aliyun|qoder/i },
  { brand: 'tencent', test: /hunyuan|tencent/i },
  { brand: 'bytedance', test: /doubao|volc|bytedance/i },
  { brand: 'sensenova', test: /sensenova|raccoon/i },
  { brand: 'spark', test: /xfyun|iflytek|loomy/i },
];

const NEUTRAL_BRAND_COLOR = '#8a8378';

/**
 * 给一条会话挑徽标：模型名 → provider 关键字 → provider 首字母。
 * 认不出也不返回 null——抽屉里那一格必须画得出东西，否则行高会跳。
 */
export function brandOf(model, provider) {
  const name = typeof model === 'string' ? model : '';
  for (const entry of BRANDS) {
    if (name !== '' && entry.test.test(name)) return { brand: entry.brand, color: entry.color, mark: entry.mark };
  }
  const providerId = typeof provider === 'string' ? provider : '';
  for (const hint of PROVIDER_HINTS) {
    if (hint.test.test(providerId)) {
      const known = BRANDS.find((b) => b.brand === hint.brand);
      if (known) return { brand: known.brand, color: known.color, mark: known.mark };
    }
  }
  const initial = providerId.trim().charAt(0).toUpperCase();
  return { brand: 'other', color: NEUTRAL_BRAND_COLOR, mark: /^[A-Z0-9]$/.test(initial) ? initial : '?' };
}

function rowOf(summary, pinned, tasks = null, agents = null, signals = null) {
  const title = titleOfSummary(summary);
  const untitled = typeof title !== 'string' || title.trim() === '';
  const model = modelOfSummary(summary);
  // 事件流信号优先于投影：审批 approval/asked、计划评审 exit_plan_mode 和
  // 不带 timeout 的 blocking 提问都不进宿主 userQuestions 投影，只有事件流能读到。
  const signal = signals?.[summary.sessionId];
  const signalWaiting = typeof signal?.waiting === 'string' ? signal.waiting : '';
  return {
    id: summary.sessionId,
    title: title ?? null,
    // 没有标题的会话在抽屉里显示「新会话」，不要拿工作区名去顶——
    // 那样一排会话全会写成同一个目录名，看着像重复数据。
    untitled,
    displayTitle: displayTitleOf(title, summary.cwd, summary.sessionId),
    // 空会话只在「它就是当前打开的那条」时该出现：当前会话是客户端本地状态，
    // 插件不知道，所以只如实上报，由壳过滤。
    blank: summary.blank === true,
    updatedAt: Number.isFinite(summary.updatedAt) ? summary.updatedAt : 0,
    running: summary.running === true,
    agentAvailable: summary.agentAvailable === true,
    model: model === null ? null : { ...model, ...brandOf(model.model, model.provider) },
    pinned,
    // 「跑完了但没点开过」的判据：更新晚于最后一次人工提问。宿主没有已读态，
    // 只有这个时间基准；谁的视线落在这条上，是每个客户端各自的事，壳自己记。
    promptAt: promptTimeOf(summary),
    // 本轮开始时刻：插件在 turn/start 记下的事件时间。它是「进行中」时长的起点，
    // 与网页端同一口径；0 表示这一轮没被观测到（壳回退 promptAt）。
    turnAt: Number.isFinite(signal?.turnAt) && signal.turnAt > 0 ? signal.turnAt : 0,
    // 有值就表示 Agent 卡在等人回答上，内容是这个问题的正文（弹窗与红问号都用它）。
    // 事件流信号优先；没信号时回落投影，兼容老宿主与正在跑的旧插件。
    waiting: signalWaiting || waitingQuestionOf(summary),
    // 等待的类型（ask / plan / approval）：壳按它选通知渠道，缺省空串让壳回落 ask。
    // 老插件没有这张表，投影里也看不出是审批还是提问——那边一律按 ask 处理。
    waitKind: signalWaiting && typeof signal?.kind === 'string' ? signal.kind : '',
    // 计划模式的权威态来自宿主 plan 投影的 active。pending 是「已选待提交」，
    // 提交失败时会被撤回，不能提前点亮顶栏图标。
    planActive: summary?.projections?.values?.plan?.active === true,
    // 失败摘要：来自 turn/end error 的事件流信号，原生据此画红叉；没有就是空串。
    error: typeof signal?.error === 'string' ? signal.error : '',
    // 任务清单的四档计数；没有清单（或没给它读）就是 null，壳据此不画进度条。
    tasks: tasks ?? null,
    // 子代理：总数 / 在跑的几个 / 明细。没有子代理（或没给它读）就是 null，
    // 壳据此整行一个像素都不动——那是绝大多数会话的样子。
    agents: agents ?? null,
  };
}

/**
 * 这条会话值不值得为它读一次完整投影。
 *
 * 「进行中」那一列收的是「还没轮到你处理」的会话：跑着的、卡在等回答的、跑完没看过的。
 * 空闲会话读了也只会显示一条全空的轨，白开一次租约。
 */
function wantsTaskProgress(summary) {
  if (!summary || summary.blank === true) return false;
  // 子代理会话自己也会「在跑」，但它永远不出现在可见行里（buildIndex 会剔掉）。
  // 让它占候选名额，挤掉的是一条真正要显示的父会话——那条被挤掉的行会连徽标带树一起消失。
  if (summary.origin === 'subagent' || summary.parentSessionId) return false;
  if (summary.running === true) return true;
  if (waitingQuestionOf(summary) !== '') return true;
  const promptAt = promptTimeOf(summary);
  return promptAt > 0 && Number(summary.updatedAt ?? 0) > promptAt;
}

/** 进度读数的缓存判别式：会话状态一动就失效，没动就复用上次的观察结果。 */
function taskStampOf(summary) {
  return `${Number(summary?.updatedAt ?? 0)}:${summary?.running === true ? 1 : 0}:${waitingQuestionOf(summary)}`;
}

/**
 * 哪些宿主事件会改任务清单或子代理目录。
 *
 * 子代理的进度发生在**子会话**里，父会话的 updatedAt 可能几十秒不动，
 * 所以光靠 taskStampOf 抓不到；这些事件必须主动清掉进度缓存，否则推帧一直是旧计数。
 * 普通事件（改标题、切模型）不动任务，不清缓存——24 条候选每条重开一次投影租约很贵。
 */
// timeline_tree 建树也会改任务计数，名字里没有 task，得单独列进正则。
const PROGRESS_EVENT_RE = /^(subagent|task|todos|agent|timeline)[\/\-:]/i;

/** 判断一条 session/event 是否影响任务/子代理计数（导出供测试）。 */
export function isProgressEvent(event) {
  if (!event || typeof event !== 'object') return false;
  const type = typeof event.type === 'string' ? event.type : '';
  if (PROGRESS_EVENT_RE.test(type)) return true;
  const session = event.session ?? event;
  const origin = session?.origin ?? session?.header?.origin;
  if (origin === 'subagent' || session?.parentSessionId) return true;
  return type === 'tool/result' && /todo|task|subagent|timeline/i.test(String(event.data?.name ?? ''));
}

/**
 * 进度事件的两级会话 id：事件所属会话，以及它的父会话。
 *
 * 子会话里的子代理进度写在父会话的投影上，所以两条都要失效；
 * 取不到 id 时调用方按整表失效兜底，不漏老宿主的事件形状。
 */
function progressIdsOf(event) {
  if (!event || typeof event !== 'object') return { id: '', parentId: '' };
  const session = event.session && typeof event.session === 'object' ? event.session : null;
  const firstOf = (values) => values.find((value) => typeof value === 'string' && value !== '') ?? '';
  return {
    id: firstOf([event.sessionId, session?.id, session?.sessionId, session?.header?.id, event.data?.sessionId]),
    parentId: firstOf([event.parentSessionId, session?.parentSessionId, event.data?.parentSessionId]),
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
export function hostSessionsSource(ctx, { now = () => Date.now() } = {}) {
  // 服务按需解析：插件 apply 时宿主未必已经挂上 sessionController / workspaceRegistry，
  // 在 apply 期间抓一次引用会永远是 undefined（抽屉于是长期空白）。ctx.get() 是宿主的标准取法，
  // 老宿主没有 get 时退回属性访问。
  const svc = serviceOf(ctx);
  const registry = () => svc('workspaceRegistry');
  /**
   * 逐会话进度读数的缓存：键是 sessionId，值是上一次观察的结果与当时的判别式。
   *
   * 任务进度与子代理明细出自同一次 observeSession（`todos` 与 `subagentCatalog`
   * 都在 `projectionMode:'all'` 的返回值里），所以两条读数共用一个缓存条目：
   * 各存一份会让抽屉每轮重建索引把同一条会话观察两遍。
   */
  const progressCache = new Map();
  // 与 progressCache 同键：单条会话连续观察失败次数，成功一次就清零。
  const progressFailures = new Map();

  /**
   * 任务进度的口径：todos 优先；宿主开了「用 Timeline 代替 Todo」时 todos 为空，
   * 这时退回 timeline 的叶子计数，并带上 source 让抽屉画「线」标记。
   * 两处共用一份 summarizeTimeline，不能各写一套叶子判定。
   */
  function foldTasks(values) {
    const todos = summarizeTodos(values?.todos);
    if (todos.total > 0) return { ...todos, segments: todoSegments(values?.todos) };
    const timeline = summarizeTimeline(values?.timeline);
    if (!timeline.enabled) return { ...todos, segments: todoSegments(values?.todos) };
    return {
      total: timeline.total,
      completed: timeline.completed,
      inProgress: timeline.inProgress,
      pending: timeline.pending,
      source: 'timeline',
      segments: timelineSegments(values?.timeline),
    };
  }

  /** 读一条会话的进度：缓存命中就直接给，没命中就观察一次并同时折出两样。 */
  async function readProgress(summary, at) {
    const id = summary?.sessionId;
    if (typeof id !== 'string' || id === '') return null;
    const stamp = taskStampOf(summary);
    const hit = progressCache.get(id);
    const age = hit ? at - hit.at : Infinity;
    // 刚读过就先用旧读数（哪怕状态已变），状态没变则一直用到兜底窗口结束。
    // 但跑着的会话例外：状态没变不代表数字没变，子代理随时起、随时停，updatedAt
    // 却可能几十秒不动。让它吃满兜底窗口，抽屉的徽标就比底栏慢一轮（4/4 对 5/5）。
    const reuse = Boolean(hit) && (age < TASKS_MIN_REOBSERVE_MS
      || (summary?.running !== true && hit.stamp === stamp && age < TASKS_MAX_CACHE_MS));
    if (hit && reuse) {
      return hit;
    }
    let entry;
    try {
      const values = await observeProjectionValues(ctx, id);
      entry = {
        at,
        stamp,
        tasks: foldTasks(values),
        agents: summarizeAgents({ catalog: values?.subagentCatalog, runningIds: runningChildIds(svc('agents'), values?.subagentCatalog) }),
      };
    } catch {
      // 单条读失败只丢它自己：一条坏的会话不能把整列进度拖成空白，
      // 也不能让抽屉端点报错（这里不记日志，每轮重试都会刷同一行）。
      // 偶尔失败沿用上一次成功读数；连续失败达到阈值就清缓存，旧值不能再当当前进度。
      const failures = (progressFailures.get(id) ?? 0) + 1;
      if (failures >= TASKS_MAX_OBSERVE_FAILURES) {
        progressCache.delete(id);
        progressFailures.delete(id);
        return null;
      }
      progressFailures.set(id, failures);
      return hit ?? null;
    }
    progressFailures.delete(id);
    progressCache.set(id, entry);
    return entry;
  }

  /** 候选会话：只要「进行中」那一列的，按最近更新取前 N 条。 */
  function progressCandidates(summaries) {
    const rows = Array.isArray(summaries) ? summaries.filter(wantsTaskProgress) : [];
    // 超出上限时留最近更新的：老会话的进度条没人看，读它只是白花一次租约。
    rows.sort((a, b) => Number(b?.updatedAt ?? 0) - Number(a?.updatedAt ?? 0));
    return rows.slice(0, TASKS_MAX_SESSIONS);
  }
  return {
    // 逐会话的任务进度：todos 投影声明了 summary:false，会话列表里读不到，只能按需观察。
    // 只读「进行中」那一列的候选，并且同一份状态只观察一次——抽屉每 5 秒重建一次索引，
    // 全量重读会把每条会话的完整投影都翻一遍。
    listTasks: async (summaries) => {
      if (typeof svc('sessionQuery')?.observeSession !== 'function') return {};
      const out = {};
      for (const summary of progressCandidates(summaries)) {
        // 每条紧邻观察前取时钟：慢轮里轮首 at 会把先观察的几条误判成超过最短间隔。
        const entry = await readProgress(summary, now());
        if (entry) out[summary.sessionId] = entry.tasks;
      }
      // 退出「进行中」的会话留在缓存里没用，顺手清掉，别跟着历史一直涨。
      if (progressCache.size > TASKS_MAX_SESSIONS * 4) {
        for (const id of progressCache.keys()) {
          if (!(id in out)) progressCache.delete(id);
        }
      }
      return out;
    },
    // 子代理明细：与任务进度同一次观察，键是会话 id，值是 {total, working, rows}。
    // 树只画「在跑的那几个」，但总数要带回去——徽标写的就是 working/total。
    listAgents: async (summaries) => {
      if (typeof svc('sessionQuery')?.observeSession !== 'function') return {};
      const out = {};
      for (const summary of progressCandidates(summaries)) {
        // 与 listTasks 一样逐条取时钟，避免慢轮让第二批整批重读。
        const entry = await readProgress(summary, now());
        if (entry) out[summary.sessionId] = entry.agents;
      }
      return out;
    },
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
    // 这台电脑是谁：App 用 platform 画 mac/win 图标，用 notifyEnabled / notifyKinds 显示通知开关。
    // 只读进程事实与本地设置，不碰宿主状态。
    hostInfo: () => ({
      platform: process.platform,
      notifyEnabled: notifyEnabled(),
      notifyKinds: notifyKinds(NOTIFY_KINDS),
    }),
    // 进度事件按会话精确失效：只丢事件所属会话（及其父会话）的读数与失败次数，
    // 别的会话留住 at，1200ms 最短重读窗口才不会被事件风暴打穿。没有 id 才整表失效。
    invalidateProgress: (sessionId, parentSessionId) => {
      const ids = [sessionId, parentSessionId].filter((id) => typeof id === 'string' && id !== '');
      if (ids.length === 0) {
        progressCache.clear();
        progressFailures.clear();
        return;
      }
      for (const id of ids) {
        progressCache.delete(id);
        progressFailures.delete(id);
      }
    },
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
export function buildIndex({ now, summaries, workspaces, archivedIds, pinnedIds, host = null, tasks = null, agents = null, signals = null }) {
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

  const allRows = [];
  for (const summary of Array.isArray(summaries) ? summaries : []) {
    if (shouldHideSession(summary, archived)) continue;
    const cwd = trimPath(summary?.cwd ?? '');
    const group = (cwd !== '' ? groups.get(cwd) : undefined) ?? unassignedOf();
    const row = rowOf(summary, pinned.has(summary.sessionId), tasks?.[summary.sessionId], agents?.[summary.sessionId], signals);
    group.sessions.push(row);
    allRows.push(row);
  }

  // 子代理树标「等你回答」：子代理本身是独立会话，它的 waiting 就在自己的摘要上。
  // 必须读过滤前的 summaries——子会话被 shouldHideSession 挡在列表外，allRows 里没有它。
  // 按 id 抄进父会话的 agents.rows：只加字段、不加行，「跑完的不上树」口径不变；
  // 抄不到就给空串，界面与改前完全一致。
  const childWaitingById = new Map();
  for (const summary of Array.isArray(summaries) ? summaries : []) {
    const w = waitingQuestionOf(summary);
    if (w) childWaitingById.set(summary.sessionId, w);
  }
  for (const row of allRows) {
    if (!Array.isArray(row.agents?.rows) || row.agents.rows.length === 0) continue;
    row.agents = {
      ...row.agents,
      rows: row.agents.rows.map((child) => ({ ...child, waiting: childWaitingById.get(child.id) ?? '' })),
    };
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

/** SSE 心跳：间隔唯一出处在 protocol-constants.mjs，与产物推流同一口径。 */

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
 * @param {()=>void} [opts.invalidateProgress] 子代理/任务事件到来时清进度缓存的钩子。
 */
export function createSessionsHub({
  listSummaries,
  listWorkspaces,
  listTasks = null,
  listAgents = null,
  listSignals = null,
  archivedIds = () => [],
  pinnedIds = () => [],
  now = () => Date.now(),
  refreshDebounceMs = 300,
  pollMs = 5000,
  hostInfo = null,
  invalidateProgress = null,
  log = null,
}) {
  const clients = new Set();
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
    const rows = Array.isArray(summaries) ? summaries : [];
    const workspaces = await safe(() => listWorkspaces(), []);
    // 进度要等会话列表出来才知道该读哪几条，所以排在这里；宿主没给取数函数就整块空。
    const tasks = listTasks ? await safe(() => listTasks(rows), null) : null;
    // 子代理明细要等会话列表出来才知道给谁读，和任务进度同一个理由排在后面。
    const agents = listAgents ? await safe(() => listAgents(rows), null) : null;
    // 事件流信号是 notify hub 常驻折出的每会话 {waiting,error}，同步读即可。
    const signals = listSignals ? await safe(() => listSignals(), null) : null;
    return buildIndex({
      now: now(),
      summaries: rows,
      workspaces: Array.isArray(workspaces) ? workspaces : [],
      tasks,
      agents,
      signals,
      archivedIds: await safe(() => archivedIds(), []),
      pinnedIds: await safe(() => pinnedIds(), []),
      host: await safe(() => hostInfo(), null),
    });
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

  /**
   * 变更只发信号：壳读到任意字节就重新拉一次全量快照，不解析帧体。
   * 过去把整份 snapshot 当 patch 推过去，壳照样丢弃再重拉，纯粹多传多算一遍。
   */
  function broadcast() {
    const text = frame('signal', {});
    for (const res of clients) {
      try { res.write(text); } catch { clients.delete(res); }
    }
  }

  function ensureTimers() {
    if (stopped) return;
    if (pollTimer === null) {
      pollTimer = setInterval(async () => {
        if (clients.size === 0) return; // 没人看就不算
        await snapshot(); // 缓存仍要更新，GET 端点直接命中
        broadcast();
      }, pollMs);
      pollTimer.unref?.();
    }
    if (heartbeatTimer === null) {
      heartbeatTimer = setInterval(() => {
        for (const res of clients) {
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
  function touch(event) {
    if (stopped) return;
    // 子代理/任务进度写在子会话投影里，父会话 updatedAt 不变、taskStampOf 抓不到。
    // 这类事件必须清掉进度缓存，重算才会读到新计数；普通事件不清，避免 24 条全量重开租约。
    if (isProgressEvent(event)) {
      const { id, parentId } = progressIdsOf(event);
      invalidateProgress?.(id, parentId);
    }
    if (debounceTimer !== null) return;
    debounceTimer = setTimeout(async () => {
      debounceTimer = null;
      await snapshot();
      if (clients.size > 0) broadcast();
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

  /**
   * 新建会话这类必须立刻上屏的变更：取消合并窗口，重算并推一次信号。
   * 普通 touch 的 300ms 窗口会把新行压到下一拍，抽屉就只能等。
   */
  function touchNow() {
    if (stopped) return Promise.resolve();
    if (debounceTimer !== null) { clearTimeout(debounceTimer); debounceTimer = null; }
    return (async () => {
      await snapshot();
      if (clients.size > 0) broadcast();
    })();
  }

  return {
    handleRequest,
    handleStream,
    snapshot,
    touch,
    touchNow,
    stop,
    /** 当前订阅者数量（测试与日志用）。 */
    get subscriberCount() { return clients.size; },
  };
}
