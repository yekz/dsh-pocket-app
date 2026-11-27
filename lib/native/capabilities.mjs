// 原生能力端点：把宿主的模型/命令/技能/提问能力暴露给本地聊天页。
//
// 为什么单端点分发：Rust pocket_fetch_stream 桥写死 POST + SSE，白名单只放行
// /__dsh-pocket/native/*。新增独立 GET 端点要动 Rust、重编 .so，成本高。
// 这里复用同一通路：前端 POST {action,...}，端点回一段
// text/event-stream（一个 CAP_RESULT 事件带 JSON result），前端解析即可。
//
// 宿主调用契约来自 mobile plugin v0.5.73 源码调研（agent-11）：
// - 0.2.x 宿主全部走 typertGateway.invoke({namespace,method,args,signal})；
// - 旧 apiProxy 兼容桥仍在（host-bridge.js createApiProxy），已真机验证 sessions.prompt 可用；
// - 命令 args 键必须是宿主 descriptor 名（scope=agentId、params=line+submittedAttachments），
//   错形状会 gateway/arguments-invalid——transport.js:213 已内置 dropUnexpectedArgs 重试；
// - 提问回答首选 apiProxy.respond 的 client-response 信封（questions.js:392-403），
//   无 respond 则回退 gateway.client.respond。

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { brandOf } from '../sessions.mjs';
import { serviceOf } from './service.mjs';
import { readTeamState, setTeamState } from './team.mjs';

/** 能力端点路径（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_CAPABILITIES_PATH = '/__dsh-pocket/native/capabilities';

/** 合并进来的关键词高亮配置（$DSH_HOME/dsh-connect-credits/keywords.json，路径沿用旧文件名）。 */
export const KEYWORDS_REL = 'dsh-connect-credits/keywords.json';
/** 四组高亮色，顺序即组号，与 keywords.json 的 groups 下标一致。 */
export const KEYWORD_GROUPS = 4;

/** 支持的 action 清单（SSOT：守卫与前端共用同一口径）。 */
export const CAP_ACTIONS = Object.freeze([
  'models.list',
  'models.select',
  'commands.list',
  'commands.execute',
  'skills.list',
  'modes.list',
  'modes.select',
  'team.get',
  'team.set',
  'question.cards',
  'question.answer',
]);

/**
 * 把宿主可能给的字符串 / 数字 / 对象 / 数组拍平成可读文本。
 * 宿主的 badge/tag 常是 {text,label,value} 这类对象，直接 String() 会得到
 * "[object Object]"（真机 bug），这里优先取其中的文本字段，取不到就返回空串丢弃。
 */
function flatText(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(flatText).filter(Boolean).join(' ');
  if (typeof v === 'object') {
    for (const k of ['text', 'label', 'name', 'value', 'title', 'display']) {
      const got = flatText(v[k]);
      if (got) return got;
    }
  }
  return '';
}

/** 词表按换行/逗号/分号/顿号切分；空格留在词里（与网页高亮一致）。 */
export function splitKeywords(words) {
  if (typeof words !== 'string') return [];
  return words.split(/[\n,，;；、]+/).map((w) => w.trim()).filter((w) => w && w.length <= 40);
}

/**
 * 读高亮规则：从 $DSH_HOME 下的 KEYWORDS_REL 取四组，
 * 每组 {on, words}。返回 {groups:[{words:[...]}]}，组号=下标+1。
 * 文件缺失/坏 JSON 一律回空，绝不让模型列表因高亮配置失败。
 */
export function readKeywords(home) {
  const base = home || process.env.DSH_HOME || join(homedir(), '.dsh');
  try {
    const raw = JSON.parse(readFileSync(join(base, KEYWORDS_REL), 'utf8'));
    const list = Array.isArray(raw?.groups) ? raw.groups : [];
    const groups = [];
    for (let i = 0; i < KEYWORD_GROUPS; i += 1) {
      const g = list[i];
      groups.push({ words: g && g.on !== false ? splitKeywords(g.words) : [] });
    }
    return { groups };
  } catch {
    return { groups: [] };
  }
}

/** 命中任意词就把模型名整条归到组号最小的组（用户配置里组号即优先级）。0=未命中。 */
export function keywordGroupOf(name, keywords) {
  const text = String(name ?? '').toLowerCase();
  if (!text || !Array.isArray(keywords?.groups)) return 0;
  let best = 0;
  keywords.groups.forEach((g, idx) => {
    for (const word of g?.words || []) {
      if (text.includes(String(word).toLowerCase()) && (best === 0 || idx + 1 < best)) best = idx + 1;
    }
  });
  return best;
}

/** 积分快照 → 按 supplier 分组的可读余额字符串；没数据回 null，不写 0。 */
export function creditsFromSnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.groups)) return null;
  const lines = [];
  for (const g of snapshot.groups) {
    if (!Array.isArray(g?.accounts)) continue;
    for (const a of g.accounts) {
      if (typeof a?.credits !== 'number' || !isFinite(a.credits)) continue;
      lines.push(g.name ? g.name + ' ' + a.credits : String(a.credits));
    }
  }
  return lines.length ? lines.join(' · ') : null;
}

/** 供应商键：小写、去掉非字母数字与汉字，用于模型分组和积分渠道互相匹配。 */
function supplierKey(value) {
  return flatText(value).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}

/** 积分合计 → 展示文本：最多两位小数，去掉末尾 0。 */
function formatCreditTotal(value) {
  if (!Number.isFinite(value)) return null;
  return value.toFixed(2).replace(/\.?0+$/, '');
}

/** 积分快照 → 按渠道求和的字典。缺值不写 0，全缺的渠道不进字典。 */
export function creditsBySupplier(snapshot) {
  const map = new Map();
  if (!snapshot || !Array.isArray(snapshot.groups)) return map;
  for (const g of snapshot.groups) {
    const key = supplierKey(g?.name);
    if (!key || !Array.isArray(g?.accounts)) continue;
    let sum = 0;
    let seen = false;
    for (const a of g.accounts) {
      if (typeof a?.credits !== 'number' || !isFinite(a.credits)) continue;
      sum += a.credits;
      seen = true;
    }
    if (seen) map.set(key, (map.get(key) ?? 0) + sum);
  }
  return map;
}

/** 模型分组 → 匹配渠道的合计，只回一个数。匹配不上回 null，不拿全局串兜底。 */
export function creditsForModelGroup(group, bySupplier) {
  if (!(bySupplier instanceof Map)) return null;
  const keys = [supplierKey(group?.id), supplierKey(group?.name)].filter(Boolean);
  if (!keys.length) return null;
  let total = 0;
  let seen = false;
  for (const [key, value] of bySupplier) {
    // 短键不做包含匹配：'g' 这类 provider id 会误命中一堆渠道。
    const matched = keys.some((k) => k === key
      || (k.length >= 4 && key.length >= 4 && (k.includes(key) || key.includes(k))));
    if (matched) { total += value; seen = true; }
  }
  return seen ? formatCreditTotal(total) : null;
}

/** 归一模型目录：兼容宿主 groups 与裸 models 两种形状。 */
export function normalizeModels(value) {
  const groups = Array.isArray(value?.groups)
    ? value.groups
    : (Array.isArray(value?.models) ? [{ id: 'all', name: '模型', models: value.models }] : []);
  const cleanGroups = groups
    .filter((g) => g && (Array.isArray(g.models)))
    .map((g) => ({
      ...(g.id !== undefined ? { id: flatText(g.id) } : {}),
      ...(g.name !== undefined ? { name: flatText(g.name) } : {}),
      // 积分余额（网页侧挂在供应商分组上），透传给原生面板显示。
      ...(flatText(g.credits) ? { credits: flatText(g.credits) } : {}),
      ...(flatText(g.balance) ? { credits: flatText(g.balance) } : {}),
      models: g.models
        .filter((m) => m && (typeof m.id === 'string' || typeof m.model === 'string'))
        .map((m) => ({
          id: String(m.id ?? m.model),
          // 品牌图标：与抽屉会话行同一份推导（brandOf），原生面板据此在模型名左侧画 logo。
          // 先用展示名再退到 id：渠道的 id 常是别名（qmodel_latest），品牌词只在名字里。
          // 名字认不出时 brandOf 退到供应商关键字，再认不出给 brand='other' + 首字母 mark。
          ...brandOf(flatText(m.name) || String(m.id ?? m.model), flatText(g.id)),
          ...(flatText(m.name) ? { name: flatText(m.name) } : {}),
          ...(flatText(m.description) ? { description: flatText(m.description) } : {}),
          // 倍率/计数徽章原字段名透传给原生面板；缺失就不带该字段，面板据此不显示 badge。
          ...(flatText(m.badge) ? { badge: flatText(m.badge) } : {}),
          ...(flatText(m.multiplier) ? { multiplier: flatText(m.multiplier) } : {}),
          ...(flatText(m.price) ? { price: flatText(m.price) } : {}),
          ...(flatText(m.context) ? { context: flatText(m.context) } : {}),
          // 促销/状态标签：真实字段是 promos / promotion / activityDiscount（dsh-connect-credits）。
          // 归一成字符串数组透传给原生；每个 promo 取 badge.label / badge.zh / label。
          ...(() => {
            const tags = [];
            const grab = (o) => {
              if (!o || typeof o !== 'object') return;
              const b = o.badge;
              const label = flatText(typeof b === 'object' ? (b.label || b.zh || b.text) : b)
                || flatText(o.label) || flatText(o.zh) || flatText(o.text);
              if (label) tags.push(label);
            };
            if (Array.isArray(m.promos)) m.promos.forEach(grab);
            if (m.promotion) grab(m.promotion);
            if (m.activityDiscount) {
              const ad = m.activityDiscount;
              const cur = ad.current || {};
              const label = flatText(cur.discountType) || flatText(ad.offPeak) || flatText(ad.subsidy);
              if (label) tags.push(label);
            }
            // 兼容旧的 tags / tag 字段
            if (Array.isArray(m.tags)) m.tags.forEach((t) => { const s = flatText(t); if (s) tags.push(s); });
            if (flatText(m.tag)) tags.push(flatText(m.tag));
            return tags.length ? { tags } : {};
          })(),
        })),
    }));
  return {
    ...(value?.current ? { current: value.current } : {}),
    ...(value?.defaultModel ? { defaultModel: value.defaultModel } : {}),
    groups: cleanGroups,
  };
}

/** 归一命令列表：过滤无名命令，保留 input.hint。 */
export function normalizeCommands(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((d) => d && typeof d.name === 'string' && d.name)
    .map((d) => ({
      name: d.name,
      ...(typeof d.description === 'string' ? { description: d.description } : {}),
      ...(d.input?.hint !== undefined ? { input: { hint: String(d.input.hint) } } : {}),
    }));
}

/**
 * 归一技能目录：宿主 `skills/list` 回 `{skills:[...]}`，只保留用户可调用条目的展示字段。
 * 无名条目与 null 直接丢掉；可选字段缺失就不带，交给原生面板按需省略。
 */
export function normalizeSkills(value) {
  const list = Array.isArray(value) ? value : (Array.isArray(value?.skills) ? value.skills : []);
  return list
    .filter((s) => s && typeof s.name === 'string' && s.name)
    .map((s) => ({
      name: s.name,
      ...(typeof s.description === 'string' ? { description: s.description } : {}),
      ...(typeof s.whenToUse === 'string' ? { whenToUse: s.whenToUse } : {}),
      modelInvocable: s.modelInvocable === true,
    }));
}

/** 宿主的展示文案可能是 LocalizedText：优先中文，再英文，最后退回普通拍平。 */
function localizedText(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of ['zh', 'zh-CN', 'en']) {
      const got = flatText(value[key]);
      if (got) return got;
    }
  }
  return flatText(value);
}

/**
 * 归一宿主模式清单：agentPresets 的 roster 是最全的一份，加载失败的模式不进选择列表。
 * current 是这条会话自己的 preset id；defaultId 供新建会话预选。
 */
export function normalizeModes(value, currentId = '') {
  const rows = Array.isArray(value?.presets) ? value.presets : (Array.isArray(value) ? value : []);
  const items = rows
    .filter((r) => r && typeof r.id === 'string' && r.id && !r.broken)
    .map((r) => {
      const name = localizedText(r.name);
      const description = localizedText(r.description);
      return {
        id: r.id,
        name: name || r.id,
        ...(description ? { description } : {}),
        isDefault: r.isDefault === true,
      };
    });
  return {
    items,
    current: typeof currentId === 'string' ? currentId : '',
    defaultId: items.find((i) => i.isDefault)?.id ?? '',
  };
}

/** 统一信封解包：{result:{ok:true,value}} → value；ok:false 抛带 code 的 Error。 */
function unwrap(resp) {
  if (resp?.result?.ok === false) {
    const err = resp.result.error ?? {};
    const e = new Error(err.message || '宿主调用失败');
    e.code = err.code || 'host-error';
    throw e;
  }
  return resp?.result?.value ?? resp;
}

/**
 * 造能力端点 handler。
 * @param {object} ctx 插件上下文（get/on）。
 * @param {{listQuestionCards?:(sessionId:string)=>Promise<object[]>,
 *          answerQuestion?:(sessionId:string,rpcId:string,payload:object)=>object,
 *          keywordsOf?:()=>object, creditsOf?:()=>Promise<object|null>, log?:object}} options
 */
export function createCapabilitiesHandler(ctx, { listQuestionCards = async () => [], answerQuestion = null, keywordsOf = () => readKeywords(), creditsOf = async () => null, log = null } = {}) {
  const svc = serviceOf(ctx);
  const gatewayInvoke = async (namespace, method, args) => {
    const gateway = svc('typertGateway');
    if (typeof gateway?.invoke !== 'function') throw Object.assign(new Error('宿主网关不可用'), { code: 'gateway-unavailable' });
    const request = { namespace, method, args, signal: new AbortController().signal };
    // connection 同 apiProxy 一样可能未注入：取它抛错不该连累整次调用。
    let peer = null;
    try {
      peer = svc('connection')?.browserPeer;
    } catch {
      peer = null;
    }
    if (peer && typeof peer === 'object') request.peer = peer;
    return gateway.invoke(request);
  };
  const apiCall = async (namespace, method, payload) => {
    // 桌面宿主没有注入 apiProxy：取 context 属性本身就会抛
    // "cannot get property \"apiProxy\" without inject"。取不到或调用抛错都当「没有这条桥」，
    // 交给调用方回退 typertGateway，别把整次能力调用打成 internal-error。
    let target;
    try {
      target = svc('apiProxy')?.[namespace];
    } catch {
      return null;
    }
    if (typeof target?.[method] !== 'function') return null;
    try {
      return unwrap(await target[method].call(target, {
        rpcId: `native-cap-${method}-${randomId()}`,
        method: `${namespace}.${method}`,
        payload,
      }, new AbortController().signal));
    } catch (err) {
      // 信封错误（带 code）是宿主明确拒绝，照原样抛给调用方；
      // 只有「桥不可用」这类取用/调用异常才回退 gateway。
      if (err?.code) throw err;
      log?.warn?.(`dsh-pocket: apiProxy ${namespace}.${method} 不可用，回退 gateway: ${err?.message ?? err}`);
      return null;
    }
  };

  /** 会话模型直连宿主服务：0.2.x 网关没有 selectModel，宿主把它做在 agent.model.select 上。
   * 与 mobile plugin host-bridge/session-model.js 同一条路（ctx.get('sessionController') + ctx.get('llm')）。
   * 服务不在就返回 null，交给调用方回退网关。
   */
  async function selectViaServices(sessionId, selected) {
    let controller = null;
    let llm = null;
    try {
      controller = svc('sessionController');
      llm = svc('llm');
    } catch {
      return null;
    }
    if (typeof controller?.resolveAgent !== 'function' || !llm) return null;
    const resolved = await controller.resolveAgent(sessionId);
    const agent = resolved?.agent ?? resolved?.value?.agent ?? null;
    if (!agent?.model || typeof agent.model.select !== 'function') return null;
    // 宿主 agent.model.select 只认 {provider, model, reasoningEffort}；带 sessionId 会被拒。
    const pick = { provider: selected.provider, model: selected.model };
    if (selected.reasoningEffort) pick.reasoningEffort = selected.reasoningEffort;
    agent.model.select(pick);
    return { selected: { ...pick } };
  }

  /** 宿主全局模型目录 → 归一形状：gateway session.modelCatalog 回 {groups, default, routableProviders}。
   * 旧字段名 default 就是「新会话会用哪个」，对齐 normalizeModels 的 current/defaultModel。
   */
  function catalogToValue(catalog) {
    const fallback = catalog && typeof catalog.default === 'object' ? catalog.default : null;
    return {
      ...(catalog && typeof catalog === 'object' ? catalog : {}),
      ...(fallback ? { current: catalog.current ?? fallback, defaultModel: catalog.defaultModel ?? fallback } : {}),
    };
  }

  async function runAction(input) {
    const action = String(input.action ?? '');
    const sessionId = String(input.sessionId ?? '');
    // 模式清单是宿主级的，App 在进会话前就要拉来做缓存与新建浮窗，没有 sessionId。
    if (!sessionId && action !== 'modes.list') {
      throw Object.assign(new Error('缺 sessionId'), { code: 'invalid-input' });
    }

    switch (action) {
      case 'models.list': {
        // 首选 apiProxy.sessions.models（兼容桥已验证可用），无则退回 gateway session.models。
        let value = await apiCall('sessions', 'models', { sessionId });
        if (value === null) {
          // 0.2.x 的模型目录是宿主全局的：gateway session.modelCatalog 只吃空 args，
          // 会话自己的选择要另读 session/projections（此处不读，退回全局默认即可）。
          const raw = await gatewayInvoke('session', 'modelCatalog', {});
          value = catalogToValue(unwrap(raw));
        }
        const result = { ok: true, ...normalizeModels(value) };
        // 三块装饰各自解耦：缺 keywords 只不上色，缺积分只不显示组尾，都不影响模型列表本身。
        try {
          result.keywords = keywordsOf();
        } catch { result.keywords = { groups: [] }; }
        try {
          const snapshot = await creditsOf();
          result.credits = creditsFromSnapshot(snapshot);
          // 组尾只显示本渠道余额：全局串写进每个分组会让弹窗里同一串积分重复 N 次。
          // 宿主自带的 credits 优先；匹配不上渠道的分组留空，不猜。
          const bySupplier = creditsBySupplier(snapshot);
          for (const g of result.groups) {
            if (g.credits) continue;
            const own = creditsForModelGroup(g, bySupplier);
            if (own) g.credits = own;
          }
        } catch { result.credits = null; }
        return result;
      }
      case 'models.select': {
        const provider = String(input.provider ?? '');
        const model = String(input.model ?? '');
        if (!provider || !model) throw Object.assign(new Error('缺 provider/model'), { code: 'invalid-input' });
        const payload = { sessionId, provider, model };
        if (input.reasoningEffort) payload.reasoningEffort = String(input.reasoningEffort);
        let value = await apiCall('sessions', 'selectModel', payload);
        if (value === null) {
          // 0.2.x 没有 selectModel 网关方法：宿主把它挂在会话 agent.model.select 上。
          value = await selectViaServices(sessionId, payload);
          if (value === null) value = unwrap(await gatewayInvoke('session', 'selectModel', { request: payload }));
        }
        return { ok: true, selected: value?.selected ?? payload };
      }
      case 'commands.list': {
        // 命令直走 gateway，args 键必须是 agentId（宿主 descriptor 名）。
        const raw = await gatewayInvoke('commands', 'list', { agentId: sessionId });
        return { ok: true, items: normalizeCommands(unwrap(raw)) };
      }
      case 'commands.execute': {
        const line = String(input.line ?? '');
        if (!line) throw Object.assign(new Error('缺 line'), { code: 'invalid-input' });
        const raw = await gatewayInvoke('commands', 'execute', {
          agentId: sessionId,
          line,
          submittedAttachments: Array.isArray(input.submittedAttachments) ? input.submittedAttachments : [],
        });
        return { ok: true, execution: unwrap(raw) };
      }
      case 'skills.list': {
        // 宿主 SessionSkillCatalog 的 @Remote 签名是 list(request: {sessionId}, signal)，
        // typert wire 参数名就是 request（与 commands 的 agentId 不同，别混用）。
        const raw = await gatewayInvoke('skills', 'list', { request: { sessionId } });
        return { ok: true, items: normalizeSkills(unwrap(raw)) };
      }
      case 'modes.list': {
        // 模式清单是宿主级的：直连 agentPresets 优先，老宿主没有注入时退 gateway。
        let roster = null;
        const presets = svc('agentPresets');
        if (typeof presets?.remoteExportList === 'function') {
          roster = unwrap(await presets.remoteExportList());
        } else {
          roster = unwrap(await gatewayInvoke('agentPresets', 'list', {}));
        }
        // 当前模式是会话级的：宿主把 select 记进 agentPreset 投影，header 是创建时的
        // 冻结值，select 不会改它。先读投影，读不到再退回 header（老宿主没有投影服务）。
        // 冷会话两样都读不到就留空，绝不用工具名猜一个宿主没有的模式。
        let current = '';
        try {
          const store = svc('sessions');
          const session = typeof store?.get === 'function' ? store.get(sessionId) : null;
          if (session && typeof presets?.presetForSession === 'function') {
            try {
              current = presets.presetForSession(session) || '';
            } catch {
              current = '';
            }
          }
          if (!current && session?.header?.agentPreset) current = session.header.agentPreset;
        } catch {
          current = '';
        }
        return { ok: true, ...normalizeModes(roster, current) };
      }
      case 'modes.select': {
        const preset = String(input.agentPreset ?? input.preset ?? '');
        if (!preset) throw Object.assign(new Error('缺 agentPreset'), { code: 'invalid-input' });
        const presets = svc('agentPresets');
        const controller = svc('sessionController');
        if (!presets || typeof controller?.resolveAgent !== 'function') {
          throw Object.assign(new Error('宿主没有 agentPresets / sessionController'), { code: 'agent-unavailable' });
        }
        const resolved = await controller.resolveAgent(sessionId);
        const agent = resolved?.agent ?? resolved?.value?.agent ?? null;
        if (!agent) {
          throw Object.assign(new Error('这条会话还没有 Agent'), { code: 'agent-unavailable' });
        }
        // 新会话还没发第一句：select 是宿主推荐的入口；老宿主没有时退 recompose。
        if (typeof presets.select === 'function') {
          await presets.select(agent, preset);
        } else if (typeof presets.recompose === 'function' && agent.ctx) {
          await presets.recompose(agent.ctx, preset);
        } else {
          throw Object.assign(new Error('宿主不支持改模式'), { code: 'agent-unavailable' });
        }
        return { ok: true, preset };
      }
      case 'team.get': {
        // 团队开关是会话级状态（宿主投影 agentTeam.enabled）：原生壳进会话读一次，
        // 模型面板据此画开关，输入栏据此决定画不画团队图标。
        return { ok: true, ...(await readTeamState(ctx, sessionId)) };
      }
      case 'team.set': {
        if (typeof input.enabled !== 'boolean') {
          throw Object.assign(new Error('缺 enabled 布尔值'), { code: 'invalid-input' });
        }
        // 只认根会话：宿主的 setEnabled 对子会话会抛 TEAM_LEAD_REQUIRED，原样带回给壳提示。
        return { ok: true, ...(await setTeamState(ctx, sessionId, input.enabled)) };
      }
      case 'question.cards': {
        const cards = await listQuestionCards(sessionId);
        return { ok: true, cards: Array.isArray(cards) ? cards : [] };
      }
      case 'question.answer': {
        const rpcId = String(input.rpcId ?? '');
        const answer = input.answer;
        if (!rpcId || !answer || typeof answer !== 'object') {
          throw Object.assign(new Error('缺 rpcId/answer'), { code: 'invalid-input' });
        }
        // 先交给提问桥：宿主 0.2.x 不再给可作答的帧级 rpcId，卡是本桥自己铸的，
        // 走 apiProxy.respond 一定 409，只有桥能把回答交回挂着的钩子。
        if (typeof answerQuestion === 'function') {
          try {
            return { ok: true, ...((await answerQuestion(sessionId, rpcId, answer)) ?? {}) };
          } catch (err) {
            // 形状错是调用方的问题，交给宿主只会再崩一次，直接失败。
            if (err?.code !== 'not-pending') throw err;
            // 桥不认这条 rpcId（旧宿主帧级 id）→ 回退宿主 respond。
          }
        }
        const api = svc('apiProxy');
        // 首选 apiProxy.respond 的 client-response 信封（mobile plugin questions.js:392-403 回退路径）。
        if (typeof api?.respond === 'function') {
          const resp = await api.respond({
            type: 'client-response',
            rpcId,
            result: { ok: true, value: { sessionId, answer } },
          });
          if (resp?.result?.ok === false) unwrap(resp);
          return { ok: true };
        }
        // 回退 gateway（namespace=client / method=respond）。
        await gatewayInvoke('client', 'respond', { rpcId, sessionId, answer });
        return { ok: true };
      }
      default:
        throw Object.assign(new Error(`未知 action: ${action}`), { code: 'unknown-action' });
    }
  }

  async function handleRequest(req, res) {
    const path = String(req.url ?? '').split('?')[0];
    if (path !== NATIVE_CAPABILITIES_PATH || req.method !== 'POST') {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end('{"error":"not-found"}');
      return;
    }
    let result;
    try {
      // 按字节累积再一次性解码：中文命令/提问的 UTF-8 字节会被 TCP 拆到两个 chunk，
      // 逐 chunk 转字符串会把半个汉字变成 U+FFFD（与 send.mjs / cancel.mjs 同一教训）。
      const chunks = [];
      let totalBytes = 0;
      for await (const c of req) {
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
        totalBytes += buf.length;
        if (totalBytes > 2 * 1024 * 1024) throw new Error('body too large | 请求体过大');
        chunks.push(buf);
      }
      const raw = Buffer.concat(chunks, totalBytes).toString('utf8');
      const input = raw ? JSON.parse(raw) : {};
      if (!CAP_ACTIONS.includes(String(input.action ?? ''))) {
        throw Object.assign(new Error('非法 action'), { code: 'invalid-input' });
      }
      result = await runAction(input);
    } catch (err) {
      log?.warn?.(`dsh-pocket: capability failed action=${err?.code || '?'} | 能力调用失败: ${err?.message ?? err}`);
      result = { ok: false, error: { code: err?.code || 'internal-error', message: String(err?.message ?? err) } };
    }

    // 复用 SSE 通路：一个结果事件带 JSON，前端按 event/data 解析。
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(`event: CAP_RESULT\ndata: ${JSON.stringify(result)}\n\n`);
    res.end();
  }

  return { handleRequest };
}

let counter = 0;
function randomId() {
  counter += 1;
  return `${Date.now().toString(36)}-${counter}`;
}
