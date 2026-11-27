// DSH 侧栏行内「任务进度 + 子代理树」的纯逻辑
// 这份文件是唯一实现：patch.mjs 读它并把 export 去掉注入 client.js，测试直接 import 它。
// 设计口径见 design/app-design/archive/progress-tree/proto/02-inline.html

/** 两位补零 */
export function dspPad2(value) {
  return value < 10 ? `0${value}` : `${value}`;
}

/** 毫秒转「12s」/「1:05」 */
export function dspDurText(ms) {
  if (!(ms >= 0)) return '';
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${dspPad2(totalSeconds % 60)}`;
}

/** 模型名简化：去 provider 前缀、去品牌前缀、削版本 v、后续词取首字母 */
export function dspShortModel(rawName) {
  if (typeof rawName !== 'string' || rawName === '') return '';
  let name = rawName;
  const cut = Math.max(name.lastIndexOf('/'), name.lastIndexOf(':'));
  if (cut >= 0) name = name.slice(cut + 1);
  name = name.replace(
    /^(deepseek|anthropic|claude|openai|gpt|google|gemini|qwen|aliyun|zhipu|glm|moonshot|kimi|xai|grok|tencent|hunyuan|baidu|ernie|minimax|bytedance|doubao|volcengine|stepfun|sensenova|workbuddy)[-_]/i,
    ''
  );
  if (/^v\d/.test(name)) name = name.slice(1);
  const parts = name.split(/[-_ ]+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].slice(0, 12);
  let tail = '';
  for (let i = 1; i < parts.length; i += 1) tail += parts[i].charAt(0);
  return parts[0] + tail;
}

/**
 * 品牌归一化：把 provider/model 里的各种写法落到 app/src/brand-marks.json 的键。
 * 与安卓 BrandMarks.canonical 同口径；数据里没有的键一律返回 'other'。
 */
export function dspBrandKey(provider, model) {
  const raw = `${provider === undefined || provider === null ? '' : String(provider)}/${model === undefined || model === null ? '' : String(model)}`.toLowerCase();
  if (raw.includes('claude') || raw.includes('anthropic')) return 'claude';
  if (raw.includes('gemini') || raw.includes('google') || raw.includes('palm')) return 'gemini';
  if (raw.includes('gemma')) return 'gemma';
  if (raw.includes('openai') || raw.includes('gpt') || /\/(o1|o3)(\/|$)/.test(raw)) return 'openai';
  if (raw.includes('deepseek')) return 'deepseek';
  if (raw.includes('qwen') || raw.includes('dashscope') || raw.includes('aliyun')) return 'qwen';
  if (raw.includes('glm') || raw.includes('zhipu') || raw.includes('zai')) return 'zai';
  if (raw.includes('kimi') || raw.includes('moonshot')) return 'kimi';
  if (raw.includes('grok') || raw.includes('xai')) return 'xai';
  if (raw.includes('hunyuan') || raw.includes('tencent')) return 'tencent';
  if (raw.includes('doubao') || raw.includes('volc') || raw.includes('bytedance')) return 'bytedance';
  if (raw.includes('ernie') || raw.includes('baidu')) return 'baidu';
  if (raw.includes('minimax') || raw.includes('abab')) return 'minimax';
  if (raw.includes('step')) return 'stepfun';
  if (raw.includes('mimo') || raw.includes('xiaomi')) return 'xiaomimimo';
  if (raw.includes('llama') || raw.includes('meta')) return 'meta';
  if (raw.includes('mistral') || raw.includes('magistral') || raw.includes('codestral')) return 'mistral';
  if (raw.includes('sonar') || raw.includes('perplexity')) return 'perplexity';
  if (raw.includes('nano')) return 'nanobanana';
  if (raw.includes('longcat')) return 'longcat';
  if (raw.includes('cohere') || raw.includes('command') || raw.includes('north')) return 'cohere';
  if (raw.includes('nova')) return 'nova';
  if (raw.includes('beam') || raw.includes('reflection')) return 'reflection';
  if (raw.includes('mercury') || raw.includes('inception')) return 'inception';
  if (raw.includes('celesto')) return 'celestoai';
  if (raw.includes('azure')) return 'azure';
  if (raw.includes('sensenova') || raw.includes('sense nova')) return 'sensenova';
  if (raw.includes('thinkingmachines') || raw.includes('thinking machines')) return 'thinkingmachines';
  if (raw.includes('upstage') || raw.includes('solar')) return 'upstage';
  if (raw.includes('nvidia') || raw.includes('nemotron')) return 'nvidia';
  if (raw.includes('microsoft') || raw.includes('phi-') || raw.includes('phi ')) return 'microsoft';
  if (raw.includes('huawei') || raw.includes('pangu')) return 'huawei';
  if (raw.includes('granite') || raw.includes('ibm')) return 'ibm';
  if (raw.includes('liquid') || raw.includes('lfm')) return 'liquid';
  if (raw.includes('sakana')) return 'sakana';
  if (raw.includes('apodex')) return 'apodex';
  if (raw.includes('kwaikat')) return 'kwaikat';
  if (raw.includes('motif')) return 'motif';
  if (raw.includes('spark')) return 'spark';
  if (raw.includes('ling')) return 'ling';
  return 'other';
}

/** 在跑子代理已进行时长 */
export function dspElapsedMs(sub, now) {
  if (typeof sub.since !== 'number') return -1;
  const end = typeof now === 'number' ? now : Date.now();
  const settled = typeof sub.settled === 'number' && sub.settled > 0 ? sub.settled : 0;
  return Math.max(0, settled + (end - sub.since));
}

/**
 * 一条任务的状态 → 段位状态。
 * 宿主三种来源的词表不同（todos 用 completed / in_progress，团队任务与 Timeline 用 done / active），
 * 这里收成四个词：done 完成、now 进行中、blocked 受阻、todo 其余。
 */
export function dspSegmentState(status) {
  if (status === 'completed' || status === 'done') return 'done';
  if (status === 'in_progress' || status === 'active') return 'now';
  if (status === 'blocked') return 'blocked';
  return 'todo';
}

/**
 * Timeline 投影 → 活动树的叶子任务。
 * 组（有子节点或有 parent 的节点）与 retired 不占格：组的状态由叶子派生，数了就是重复计数。
 * 认不出 shape 时返回空数组，调用方退回 todos 口径，不抛错。
 */
export function dspTimelineLeaves(value) {
  if (value === null || typeof value !== 'object') return [];
  const trees = Array.isArray(value.trees) ? value.trees : [];
  if (trees.length === 0) return [];
  const activeId = typeof value.activeTreeId === 'string' ? value.activeTreeId : '';
  const tree = trees.find((item) => item !== null && item !== undefined && item.id === activeId)
    ?? trees.find((item) => item !== null && typeof item === 'object');
  const tasks = tree !== undefined && Array.isArray(tree.tasks)
    ? tree.tasks.filter((task) => task !== null && typeof task === 'object')
    : [];
  if (tasks.length === 0) return [];
  const parents = new Set();
  for (const task of tasks) {
    if (typeof task.parent === 'string' && task.parent !== '') parents.add(task.parent);
  }
  const leaves = [];
  for (const task of tasks) {
    if (task.status === 'retired') continue;
    const id = typeof task.id === 'string' ? task.id : '';
    if (id !== '' && parents.has(id)) continue;
    leaves.push(task);
  }
  return leaves;
}

/**
 * 从会话列表快照算出这一行要展示的进度。
 * 只给进行中的行与等你回答的行加第二行，其余行不加。
 * 任务来源按可靠性排：待办清单（todos 投影）→ Timeline 活动树叶子 → 团队任务。
 * Timeline 是新宿主替代 Todo 的任务真相；两者不同时算，避免同一件事数两遍。
 * @param summary 会话摘要（含 id、可选 running）
 * @param list 列表快照（projectionsBySession / byId）
 * @param statuses 会话状态 Map
 * @param resolvePending 判定「等你回答」的回调，传入 pendingInteraction.kind，返回可见类型或 undefined
 */
export function dspProgressOf(summary, list, statuses, resolvePending) {
  try {
    if (list === undefined) return undefined;
    const bag = list.projectionsBySession === undefined ? undefined : list.projectionsBySession[summary.id];
    const fallback = list.byId === undefined ? undefined : list.byId[summary.id];
    const values =
      bag !== undefined && bag.values !== undefined
        ? bag.values
        : fallback === undefined || fallback.projectionValues === undefined
          ? undefined
          : fallback.projectionValues;
    if (values === undefined) return undefined;
    const status = statuses === undefined ? undefined : statuses.get(summary.id);
    const running =
      status !== undefined && status.running !== undefined ? status.running === true : summary.running === true;
    const ask =
      status !== undefined &&
      status.pendingInteraction !== undefined &&
      typeof resolvePending === 'function' &&
      resolvePending(status.pendingInteraction.kind) !== undefined;

    let total = 0;
    let done = 0;
    let active = 0;
    let blocked = 0;
    const states = [];
    const rawTodos = values.todos;
    const todos = Array.isArray(rawTodos) ? rawTodos : rawTodos !== null && typeof rawTodos === 'object' && Array.isArray(rawTodos.items) ? rawTodos.items : [];
    const pushState = (taskStatus) => {
      const state = dspSegmentState(taskStatus);
      states.push(state);
      if (state === 'done') done += 1;
      else if (state === 'now') active += 1;
      else if (state === 'blocked') blocked += 1;
    };
    if (todos.length > 0) {
      total = todos.length;
      for (const todo of todos) pushState(todo.status);
    } else {
      const leaves = dspTimelineLeaves(values.timeline);
      if (leaves.length > 0) {
        total = leaves.length;
        for (const leaf of leaves) pushState(leaf.status);
      } else {
        const taskList =
          values.agentTeam !== undefined && Array.isArray(values.agentTeam.tasks) ? values.agentTeam.tasks : [];
        for (const task of taskList) {
          if (task.status === 'deleted') continue;
          total += 1;
          pushState(task.status);
        }
      }
    }

    const catalog = Array.isArray(values.subagentCatalog) ? values.subagentCatalog : [];
    const subs = [];
    let subTotal = 0;
    for (const entry of catalog) {
      if (entry.mode === 'external') continue;
      subTotal += 1;
      const child = list.byId === undefined ? undefined : list.byId[entry.id];
      const childStatus = statuses === undefined ? undefined : statuses.get(entry.id);
      const runningFlag =
        childStatus !== undefined && childStatus.running !== undefined
          ? childStatus.running === true
          : child !== undefined && child.running === true;
      if (!runningFlag) continue;
      const timing =
        child !== undefined && child.projectionValues !== undefined ? child.projectionValues.subagentTiming : undefined;
      const since =
        timing !== undefined && timing.active !== undefined
          ? timing.active.since
          : child !== undefined
            ? child.createdAt
            : undefined;
      subs.push({
        id: entry.id,
        name: entry.name !== undefined ? entry.name : entry.label !== undefined ? entry.label : entry.id,
        since,
        settled: timing !== undefined && typeof timing.settledMs === 'number' ? timing.settledMs : 0,
        through: timing !== undefined && timing.active !== undefined ? timing.active.through : undefined,
      });
    }

    let modelInfo;
    if (values.modelSelection !== undefined) {
      const next = values.modelSelection.next;
      const selection = next !== undefined && next !== null ? next : values.modelSelection.lastUsed;
      if (selection !== undefined && selection !== null) {
        modelInfo = { provider: selection.provider, model: selection.model };
      }
    }

    // 只有「进行中」与「等你回答」的行才展开：跑着的会话要看还剩几件事、卡在哪。
    // 空闲行保持原生高度，不加第二行。
    if (running !== true && ask !== true && subs.length === 0) return undefined;

    return {
      total,
      done,
      active,
      blocked,
      states,
      subTotal,
      subs,
      model: modelInfo,
      ask,
      running,
      hasWork: total > 0 || subs.length > 0,
    };
  } catch {
    return undefined;
  }
}
