// 原生能力端点：把宿主的模型/命令/提问能力暴露给本地聊天页。
// 契约来自 mobile plugin v0.5.73 源码调研（agent-11）：0.2.x 宿主全部走
// typertGateway.invoke({namespace,method,args,signal})，旧 apiProxy 兼容桥仍在。
// 本测验证：
//   ① 路径常量；
//   ② 7 个 action 各自的宿主调用形状（namespace/method/args 不能错）；
//   ③ 信封 ok:false 归一成 JSON error；
//   ④ 非法 action / 缺参返回 400。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NATIVE_CAPABILITIES_PATH,
  CAP_ACTIONS,
  createCapabilitiesHandler,
  normalizeModels,
  normalizeCommands,
  normalizeSkills,
  normalizeModes,
  splitKeywords,
  keywordGroupOf,
  creditsFromSnapshot,
  creditsBySupplier,
  creditsForModelGroup,
} from '../lib/native/capabilities.mjs';

function readRes(res) {
  let body = '';
  let status = 0;
  let headers = {};
  return {
    writeHead(s, h) { status = s; headers = h || {}; },
    write(c) { body += c; },
    end(c) { if (c) body += c; return { status, headers, body }; },
    get headersSent() { return status > 0; },
    result() { return { status, headers, body }; },
  };
}

async function post(handler, input) {
  const res = readRes();
  const req = { url: NATIVE_CAPABILITIES_PATH, method: 'POST', async *[Symbol.asyncIterator]() { yield JSON.stringify(input); } };
  await handler.handleRequest(req, res);
  const { status, body } = res.result();
  // 端点回 SSE：一个 CAP_RESULT 事件的 data 行是 JSON。
  const dataLine = String(body).split(/\r?\n/).find((l) => l.startsWith('data: '));
  return { status, data: dataLine ? JSON.parse(dataLine.slice(6)) : null, raw: body };
}

function harness({ gatewayImpl, apiProxy, questionCards, answerQuestion, creditsOf } = {}) {
  const calls = { gateway: [], api: [], respond: [], answer: [] };
  const gateway = {
    invoke: gatewayImpl || (async (req) => {
      calls.gateway.push(req);
      if (req.method === 'list' && req.namespace === 'commands') return [{ name: 'model', description: '切换模型' }];
      if (req.method === 'listProviders') return { providers: [{ id: 'p1', name: 'Provider1' }] };
      return { ok: true };
    }),
  };
  const sessions = {
    models: async (req) => { calls.api.push({ name: 'models', req }); return { result: { ok: true, value: { groups: [{ id: 'g', models: [{ id: 'm1', name: 'Model1' }] }] } } }; },
    selectModel: async (req) => { calls.api.push({ name: 'selectModel', req }); return { result: { ok: true, value: { selected: { provider: 'p1', model: 'm1' } } } }; },
  };
  const proxy = apiProxy === undefined
    ? {
        sessions,
        // 提问回答：mobile plugin questions.js:392-403 回退路径，同步返回信封。
        respond: async (req) => { calls.respond.push(req); return { result: { ok: true } }; },
      }
    : apiProxy;
  const ctx = {
    get: (name) => (name === 'typertGateway' ? gateway : name === 'apiProxy' ? proxy : null),
  };
  const handler = createCapabilitiesHandler(ctx, {
    listQuestionCards: questionCards || (async () => []),
    answerQuestion: answerQuestion === undefined
      ? undefined
      : async (sessionId, rpcId, payload) => { calls.answer.push({ sessionId, rpcId, payload }); return answerQuestion(sessionId, rpcId, payload); },
    creditsOf: creditsOf || (async () => null),
  });
  return { handler, calls, gateway, proxy };
}

test('路径常量与 action 清单稳定', () => {
  assert.equal(NATIVE_CAPABILITIES_PATH, '/__dsh-pocket/native/capabilities');
  for (const a of ['models.list', 'models.select', 'commands.list', 'commands.execute', 'skills.list', 'modes.list', 'modes.select', 'question.cards', 'question.answer']) {
    assert.ok(CAP_ACTIONS.includes(a), `${a} 必须在 action 清单里`);
  }
});

test('能力端点回一段 SSE，事件名为 CAP_RESULT', async () => {
  const { handler } = harness();
  const { raw } = await post(handler, { action: 'models.list', sessionId: 's1' });
  assert.match(raw, /^event: CAP_RESULT\ndata: \{/);
  assert.doesNotMatch(raw, /^event: (?!CAP_RESULT\b)/m, '只能有 CAP_RESULT 这一种事件');
});

test('models.list 走 apiProxy.sessions.models，带回 sessionId', async () => {
  const { handler, calls } = harness();
  const { status, data } = await post(handler, { action: 'models.list', sessionId: 's1' });
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.equal(calls.api.length, 1);
  assert.equal(calls.api[0].name, 'models');
  assert.equal(calls.api[0].req.payload.sessionId, 's1');
  assert.ok(Array.isArray(data.groups), '返回里要带模型分组');
});

test('models.select 透传 provider/model/reasoningEffort', async () => {
  const { handler, calls } = harness();
  const { data } = await post(handler, { action: 'models.select', sessionId: 's1', provider: 'p1', model: 'm1', reasoningEffort: 'high' });
  assert.equal(data.ok, true);
  assert.equal(calls.api[0].name, 'selectModel');
  assert.equal(calls.api[0].req.payload.provider, 'p1');
  assert.equal(calls.api[0].req.payload.model, 'm1');
  assert.equal(calls.api[0].req.payload.reasoningEffort, 'high');
});

test('commands.list 走 gateway，namespace=commands / args 用 agentId（不是 sessionId）', async () => {
  const { handler, calls } = harness();
  const { data } = await post(handler, { action: 'commands.list', sessionId: 's1' });
  assert.equal(data.ok, true);
  assert.equal(calls.gateway.length, 1);
  assert.equal(calls.gateway[0].namespace, 'commands');
  assert.equal(calls.gateway[0].method, 'list');
  assert.equal(calls.gateway[0].args.agentId, 's1', '命令作用域键是宿主 descriptor 名 agentId');
  assert.equal(calls.gateway[0].args.sessionId, undefined, '不能塞 sessionId，否则 arguments-invalid');
  assert.ok(Array.isArray(data.items));
  assert.equal(data.items[0].name, 'model');
});

test('skills.list 走 gateway，namespace=skills / args.request 带 sessionId', async () => {
  // 宿主 SessionSkillCatalog 的 @Remote 签名是 list(request: {sessionId}, signal)，
  // typert 生成的 wire 参数名就是 request；塞 sessionId 到顶层会 arguments-invalid。
  const gatewayImpl = async (req) => {
    calls.gateway.push(req);
    if (req.namespace === 'skills' && req.method === 'list') {
      return { result: { ok: true, value: { skills: [
        { name: 'ui-design', description: '做界面设计', whenToUse: '要出 UI 时', modelInvocable: true },
      ] } } };
    }
    return { result: { ok: true, value: {} } };
  };
  const { handler, calls } = harness({ gatewayImpl });
  const { status, data } = await post(handler, { action: 'skills.list', sessionId: 's1' });
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.equal(calls.gateway.length, 1);
  assert.equal(calls.gateway[0].namespace, 'skills');
  assert.equal(calls.gateway[0].method, 'list');
  assert.deepEqual(calls.gateway[0].args, { request: { sessionId: 's1' } });
  assert.equal(calls.gateway[0].args.sessionId, undefined, 'sessionId 只能在 request 里面');
  assert.ok(Array.isArray(data.items));
  assert.equal(data.items[0].name, 'ui-design');
});

test('normalizeSkills 只收有效技能，保留描述与调用标记', () => {
  const items = normalizeSkills({ skills: [
    { name: 'ui-design', description: '做界面', whenToUse: '出 UI 时', modelInvocable: true },
    { name: 'no-desc', modelInvocable: false },
    { name: '', description: '无名' },
    null,
  ] });
  assert.equal(items.length, 2, '无名条目和非对象要丢掉');
  assert.equal(items[0].name, 'ui-design');
  assert.equal(items[0].description, '做界面');
  assert.equal(items[0].whenToUse, '出 UI 时');
  assert.equal(items[0].modelInvocable, true);
  assert.equal(items[1].modelInvocable, false, '仅用户可调用的技能也要列出');
  assert.equal(items[1].description, undefined, '没有描述就不补空串');
});

test('commands.execute 传 line 与空 submittedAttachments', async () => {
  const { handler, calls } = harness();
  await post(handler, { action: 'commands.execute', sessionId: 's1', line: '/model m1' });
  assert.equal(calls.gateway[0].method, 'execute');
  assert.equal(calls.gateway[0].args.agentId, 's1');
  assert.equal(calls.gateway[0].args.line, '/model m1');
  assert.deepEqual(calls.gateway[0].args.submittedAttachments, []);
});

test('question.cards 从注入的 provider 拿，返回卡片数组', async () => {
  const cards = [{ id: 'q1', sessionId: 's1', questions: [{ id: 'a', question: '选哪个？', options: ['A', 'B'] }] }];
  const { handler } = harness({ questionCards: async () => cards });
  const { data } = await post(handler, { action: 'question.cards', sessionId: 's1' });
  assert.equal(data.ok, true);
  assert.deepEqual(data.cards, cards);
});

test('question.answer 首选提问桥：卡由本桥铸 rpcId，只有桥能答', async () => {
  // 宿主 0.2.x 不再给可作答的帧级 rpcId，卡是本桥自己铸的。这种卡走 apiProxy.respond
  // 一定 409，必须先把回答交回挂着的钩子。桥认这条 rpcId 才算答成功。
  const { handler, calls } = harness({ answerQuestion: () => ({ ok: true }) });
  const { data } = await post(handler, {
    action: 'question.answer', sessionId: 's1', rpcId: 'q-1',
    answer: { answers: [{ id: 'a', selected: ['A'] }] },
  });
  assert.equal(data.ok, true);
  assert.equal(calls.answer.length, 1, '必须先交给提问桥');
  assert.equal(calls.answer[0].rpcId, 'q-1');
  assert.deepEqual(calls.answer[0].payload, { answers: [{ id: 'a', selected: ['A'] }] });
  assert.equal(calls.respond.length, 0, '桥认领了就不能再打宿主 respond');
});

test('提问桥报 not-pending 时回退 apiProxy.respond（旧宿主帧级 rpcId 场景）', async () => {
  const { handler, calls } = harness({
    answerQuestion: () => { throw Object.assign(new Error('这条提问已经不在了'), { code: 'not-pending' }); },
  });
  await post(handler, { action: 'question.answer', sessionId: 's1', rpcId: 'rpc1', answer: { answers: [] } });
  assert.equal(calls.answer.length, 1, '先问桥');
  assert.equal(calls.respond.length, 1, '桥不认才回退宿主 respond');
  assert.equal(calls.respond[0].rpcId, 'rpc1');
});

test('提问桥报 invalid-answer 时直接失败，不回退宿主', async () => {
  // 答案形状错是调用方的问题，交给宿主也只会再崩一次（宿主工具内部读 .answers）。
  const { handler, calls } = harness({
    answerQuestion: () => { throw Object.assign(new Error('答案形状不对'), { code: 'invalid-answer' }); },
  });
  const { data } = await post(handler, { action: 'question.answer', sessionId: 's1', rpcId: 'q-1', answer: { answers: [] } });
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'invalid-answer');
  assert.equal(calls.respond.length, 0, '形状错不能回退');
});
test('question.answer 桥不认时用 apiProxy.respond 的 client-response 信封，answers 原样透传', async () => {
  const { handler, calls } = harness();
  const answers = { answers: [{ id: 'a', selected: ['A'] }] };
  await post(handler, { action: 'question.answer', sessionId: 's1', rpcId: 'rpc1', answer: answers });
  assert.equal(calls.respond.length, 1, '首选宿主 respond');
  assert.equal(calls.respond[0].type, 'client-response');
  assert.equal(calls.respond[0].rpcId, 'rpc1');
  assert.deepEqual(calls.respond[0].result.value.answer, answers);
});

test('question.answer 无 apiProxy.respond 时回退 gateway', async () => {
  const { handler, calls } = harness({
    apiProxy: { sessions: { models: async () => ({ result: { ok: true, value: {} } }) } },
  });
  await post(handler, { action: 'question.answer', sessionId: 's1', rpcId: 'rpc2', answer: { answers: [] } });
  assert.equal(calls.gateway.length, 1, '回退 gateway');
  assert.equal(calls.gateway[0].namespace, 'client');
});

test('信封 ok:false 归一成 JSON error，不抛穿', async () => {
  const { handler } = harness({ apiProxy: { sessions: {
    models: async () => ({ result: { ok: false, error: { code: 'model-unavailable', message: '模型不可用' } } }),
  } } });
  const { status, data } = await post(handler, { action: 'models.list', sessionId: 's1' });
  assert.equal(status, 200);
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'model-unavailable');
});

test('非法 action 回 SSE ok:false 带 invalid-input', async () => {
  const { handler } = harness();
  const { data } = await post(handler, { action: 'nope', sessionId: 's1' });
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'invalid-input');
});

test('缺 sessionId 回 SSE ok:false', async () => {
  const { handler } = harness();
  const { data } = await post(handler, { action: 'models.list' });
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'invalid-input');
});

test('apiProxy 取用抛错时回退 gateway session.modelCatalog，不把能力调用打成 internal-error', async () => {
  // 桌面宿主没注入 apiProxy：ctx.get('apiProxy') 本身抛 "cannot get property \"apiProxy\" without inject"。
  // 这不算故障，要当「没有这条桥」回退 typertGateway。0.2.x 的目录方法名是 session.modelCatalog，args 只吃 {}。
  const calls = [];
  const gateway = {
    invoke: async (req) => {
      calls.push(req);
      if (req.namespace === 'session' && req.method === 'modelCatalog') {
        return { result: { ok: true, value: { groups: [{ id: 'g', models: [{ id: 'm9', name: 'M9' }] }], default: { provider: 'p', model: 'm9' } } } };
      }
      return { result: { ok: true, value: null } };
    },
  };
  const ctx = {
    get: (name) => {
      if (name === 'typertGateway') return gateway;
      throw new Error(`cannot get property "${name}" without inject`);
    },
  };
  const handler = createCapabilitiesHandler(ctx, { listQuestionCards: async () => [] });
  const { data } = await post(handler, { action: 'models.list', sessionId: 's1' });
  assert.equal(data.ok, true);
  assert.equal(data.groups[0].models[0].id, 'm9');
  assert.deepEqual(data.current, { provider: 'p', model: 'm9' }, '宿主 default 要映射成 current');
  assert.equal(calls[0].namespace, 'session');
  assert.equal(calls[0].method, 'modelCatalog');
  assert.deepEqual(calls[0].args, {}, 'modelCatalog 只吃空 args，多键会被宿主判 arguments-invalid');
});

test('models.select 在 0.2.x 走宿主服务 agent.model.select，不调不存在的网关方法', async () => {
  const selects = [];
  const agent = { model: { select: (sel) => selects.push(sel) } };
  const ctx = {
    get: (name) => {
      if (name === 'sessionController') return { resolveAgent: async (id) => ({ agent }) };
      if (name === 'llm') return { listProviders: () => [{ id: 'p' }], listModels: async () => [{ id: 'm1' }] };
      if (name === 'typertGateway') return { invoke: async () => { throw new Error('不该走网关'); } };
      return undefined;
    },
  };
  const handler = createCapabilitiesHandler(ctx, { listQuestionCards: async () => [] });
  const { data } = await post(handler, { action: 'models.select', sessionId: 's1', provider: 'p', model: 'm1' });
  assert.equal(data.ok, true);
  assert.deepEqual(selects, [{ provider: 'p', model: 'm1' }], '必须把选择落到会话 agent 上');
});
test('normalizeModels 兼容 groups 与裸 models 两种形状', () => {
  const grouped = normalizeModels({ groups: [{ id: 'g', name: 'G', models: [{ id: 'm1', name: 'M1' }] }] });
  assert.equal(grouped.groups[0].models[0].id, 'm1');
  const bare = normalizeModels({ models: [{ id: 'm2', name: 'M2' }] });
  assert.equal(bare.groups[0].models[0].id, 'm2');
});

test('normalizeModels 给每个模型带品牌键，认不出退回供应商首字母', () => {
  const grouped = normalizeModels({ groups: [
    { id: 'qoder', name: 'Qoder', models: [
      // 渠道 id 是别名，品牌词只出现在展示名里：图标必须按名字认。
      { id: 'qmodel_latest', name: 'Kimi-K3.1-Pro · x1.00' },
      { id: 'smodel', name: 'Sonus · x8.00' },
    ] },
    { id: 'unknown-vendor', name: 'Unknown Vendor', models: [{ id: 'zzz-9', name: 'Zzz 9' }] },
  ] });
  const [kimi, sonus, unknown] = [
    grouped.groups[0].models[0], grouped.groups[0].models[1], grouped.groups[1].models[0],
  ];
  assert.equal(kimi.brand, 'kimi', '展示名认得出品牌就给 brand，别名 id 不该把图标带偏');
  assert.equal(sonus.brand, 'qwen', '名字认不出时按供应商关键字兜底');
  assert.equal(unknown.brand, 'other', '认不出的品牌标成 other');
  assert.equal(unknown.mark, 'U', 'other 时按供应商首字母兜底，不留空位');
});

test('normalizeCommands 过滤无名命令并保留 input.hint', () => {
  const items = normalizeCommands([{ name: 'model', description: '切换', input: { hint: '/model' } }, { description: '无名' }, null]);
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'model');
  assert.equal(items[0].input.hint, '/model');
});
test('splitKeywords 按分隔符切词，词内空格保留，空词丢弃', () => {
  assert.deepEqual(splitKeywords('v4.1,flash\n免费、seed-2.1-turbo'), ['v4.1', 'flash', '免费', 'seed-2.1-turbo']);
  assert.deepEqual(splitKeywords('限时 免费'), ['限时 免费'], '空格留在词里');
  assert.deepEqual(splitKeywords(undefined), []);
});

test('keywordGroupOf 命中取最小组号，未命中/无规则回 0', () => {
  const kw = { groups: [{ words: ['v4.1'] }, { words: ['free', 'flash'] }, { words: [] }, { words: ['claude'] }] };
  assert.equal(keywordGroupOf('DeepSeek-V4.1-Flash', kw), 1, '同时命中第 1、2 组取第 1 组');
  assert.equal(keywordGroupOf('HY4-Flash', kw), 2);
  assert.equal(keywordGroupOf('Qwen4-Max', kw), 0, '没命中走默认无色');
  assert.equal(keywordGroupOf('anything', { groups: [] }), 0, '没规则不报错');
});

test('creditsFromSnapshot 折叠各账号余额，没数据回 null 不写 0', () => {
  const snap = { groups: [{ name: 'WorkBuddy', accounts: [{ credits: 100 }, { credits: 50 }] }, { name: 'Qoder', accounts: [{ credits: null }] }] };
  assert.equal(creditsFromSnapshot(snap), 'WorkBuddy 100 · WorkBuddy 50');
  assert.equal(creditsFromSnapshot({ groups: [] }), null);
  assert.equal(creditsFromSnapshot(null), null);
});

test('creditsBySupplier 按渠道求和，缺值不算 0', () => {
  const snap = { groups: [
    { name: 'WorkBuddy', accounts: [{ credits: 100 }, { credits: 50 }, { credits: null }] },
    { name: 'WorkBuddy 国内版', accounts: [{ credits: 0.5 }] },
    { name: 'Trae', accounts: [{ credits: null }] },
  ] };
  const map = creditsBySupplier(snap);
  assert.equal(map.get('workbuddy'), 150, '同渠道多个账号求和');
  assert.equal(map.get('workbuddy国内版'), 0.5);
  assert.equal(map.has('trae'), false, '全是缺值就不进字典');
  assert.equal(creditsBySupplier(null).size, 0);
});

test('creditsForModelGroup 只回一个合计，没匹配不拿全局串兜底', () => {
  const map = creditsBySupplier({ groups: [
    { name: 'WorkBuddy', accounts: [{ credits: 100.5 }, { credits: 50 }] },
    { name: 'WorkBuddy 国内版', accounts: [{ credits: 0.25 }] },
    { name: 'Trae', accounts: [{ credits: 20 }] },
  ] });
  assert.equal(creditsForModelGroup({ id: 'workbuddy', name: 'WorkBuddy' }, map), '150.75', '同名渠道的账号并成一个合计');
  assert.equal(creditsForModelGroup({ id: 'trae-global' }, map), '20', '区域后缀也应归到同一渠道');
  assert.equal(creditsForModelGroup({ id: 'mystery', name: '未知渠道' }, map), null);
  assert.equal(creditsForModelGroup({}, map), null, '没有分组键就不猜');
});

test('models.list 真机分组 id 不收到全局积分串', async () => {
  const ids = ['deepseek-account', 'modlens-our-free-model', 'qoder', 'qoder-global'];
  const apiProxy = { sessions: { models: async () => ({ result: { ok: true, value: {
    groups: ids.map((id) => ({ id, models: [{ id: id + '-m', name: 'M' }] })),
  } } }) } };
  const creditsOf = async () => ({ groups: [
    { name: 'WorkBuddy', accounts: [{ credits: 3091 }] },
    { name: 'Trae', accounts: [{ credits: 2100 }] },
    { name: 'Qoder', accounts: [{ credits: 1058 }] },
  ] });
  const { handler } = harness({ apiProxy, creditsOf });
  const { data } = await post(handler, { action: 'models.list', sessionId: 's1' });
  assert.equal(data.credits, 'WorkBuddy 3091 · Trae 2100 · Qoder 1058');
  assert.equal(data.groups[0].credits, undefined, 'DeepSeek 账户组没有对应渠道');
  assert.equal(data.groups[1].credits, undefined, 'modlens 免费模型组没有对应渠道');
  for (const g of data.groups) {
    assert.notEqual(g.credits, data.credits, g.id + ' 不能拿到全局积分串');
  }
  assert.equal(data.groups[2].credits, '1058', 'Qoder 组只显示自己的合计');
});

test('models.list 按渠道把积分写进对应分组，不把全局串复制到每组', async () => {
  const apiProxy = { sessions: { models: async () => ({ result: { ok: true, value: { groups: [
    { id: 'workbuddy', models: [{ id: 'wb-1', name: 'WB-Model' }] },
    { id: 'trae', models: [{ id: 'tr-1', name: 'TR-Model' }] },
    { id: 'mystery', models: [{ id: 'x-1', name: 'X-Model' }] },
    { id: 'host-own', credits: '宿主自带 7', models: [{ id: 'h-1', name: 'H-Model' }] },
  ] } } }) } };
  const creditsOf = async () => ({ groups: [
    { name: 'WorkBuddy', accounts: [{ credits: 100 }, { credits: 50 }] },
    { name: 'Trae', accounts: [{ credits: 20 }] },
  ] });
  const { handler } = harness({ apiProxy, creditsOf });
  const { data } = await post(handler, { action: 'models.list', sessionId: 's1' });
  assert.equal(data.groups[0].credits, '150', 'WorkBuddy 组只显示自己的合计');
  assert.equal(data.groups[1].credits, '20', 'Trae 组只显示自己的合计');
  assert.equal(data.groups[2].credits, undefined, '没有匹配渠道的分组不该带积分');
  assert.equal(data.groups[3].credits, '宿主自带 7', '宿主自带的组尾积分不能被覆盖');
  assert.equal(data.credits, 'WorkBuddy 100 · WorkBuddy 50 · Trae 20', '顶层全局串仍保留');
});

test('team.get 回可用性与开关状态', async () => {
  const agent = { id: 'a1' };
  const ctx = {
    get: (name) => (name === 'agentTeams'
      ? { isEnabled: (a) => a === agent }
      : name === 'sessionController'
        ? { resolveAgent: async () => ({ agent }) }
        : null),
  };
  const handler = createCapabilitiesHandler(ctx, { creditsOf: async () => null });
  const { data } = await post(handler, { action: 'team.get', sessionId: 's1' });
  assert.deepEqual(data, { ok: true, available: true, enabled: true });
});

test('team.get 在宿主没装团队服务时回 available:false', async () => {
  const handler = createCapabilitiesHandler({ get: () => null }, { creditsOf: async () => null });
  const { data } = await post(handler, { action: 'team.get', sessionId: 's1' });
  assert.deepEqual(data, { ok: true, available: false, enabled: false });
});

test('team.set 把布尔目标状态交给宿主', async () => {
  const calls = [];
  const agent = { id: 'a1' };
  const ctx = {
    get: (name) => (name === 'agentTeams'
      ? { setEnabled: async (a, on) => { calls.push([a, on]); } }
      : name === 'sessionController'
        ? { resolveAgent: async () => ({ agent }) }
        : null),
  };
  const handler = createCapabilitiesHandler(ctx, { creditsOf: async () => null });
  const { data } = await post(handler, { action: 'team.set', sessionId: 's1', enabled: false });
  assert.deepEqual(data, { ok: true, available: true, enabled: false });
  assert.deepEqual(calls, [[agent, false]]);
});

test('team.set 缺 enabled 或非布尔值直接拒', async () => {
  const handler = createCapabilitiesHandler({ get: () => null }, { creditsOf: async () => null });
  const { data } = await post(handler, { action: 'team.set', sessionId: 's1' });
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'invalid-input');
});

test('normalizeModes 归一宿主模式清单：本地化名称、默认项、坏条目', () => {
  const out = normalizeModes({ presets: [
    { id: 'standard', name: { zh: '标准模式', en: 'Standard' }, description: { zh: '通用任务' }, isDefault: true },
    { id: 'ptc', name: 'PTC 模式', isDefault: false },
    { id: 'broken', name: '坏模式', broken: 'load failed', isDefault: false },
    { name: '无名' },
    null,
  ] }, 'standard');
  assert.deepEqual(out.items, [
    { id: 'standard', name: '标准模式', description: '通用任务', isDefault: true },
    { id: 'ptc', name: 'PTC 模式', isDefault: false },
  ], '无名与加载失败的模式不能进清单');
  assert.equal(out.current, 'standard');
  assert.equal(out.defaultId, 'standard', '默认 preset 要单列，供新会话预选');
});

test('modes.list 从宿主 agentPresets 读清单，并读当前会话的 preset', async () => {
  const calls = [];
  const agentPresets = {
    remoteExportList: async () => {
      calls.push('roster');
      return { presets: [
        { id: 'standard', name: '标准模式', isDefault: true },
        { id: 'ptc', name: 'PTC 模式', isDefault: false },
      ] };
    },
  };
  const sessions = { get: (id) => { calls.push('get:' + id); return { header: { agentPreset: 'ptc' } }; } };
  const handler = createCapabilitiesHandler({ get: (n) => (n === 'agentPresets' ? agentPresets : n === 'sessions' ? sessions : null) });
  const { data } = await post(handler, { action: 'modes.list', sessionId: 's1' });
  assert.equal(data.ok, true);
  assert.equal(data.items.length, 2);
  assert.equal(data.current, 'ptc', '当前模式取这条会话自己的 preset，不取宿主默认');
  assert.deepEqual(calls, ['roster', 'get:s1']);
});

test('modes.list 当前模式取投影，不被冻结的创建 header 带偏', async () => {
  const calls = [];
  const agentPresets = {
    remoteExportList: async () => ({ presets: [
      { id: 'standard', name: '标准模式', isDefault: true },
      { id: 'minimal', name: '极简模式' },
    ] }),
    presetForSession: (session) => { calls.push('projection:' + session.id); return 'minimal'; },
  };
  const sessions = { get: () => ({ id: 's1', header: { agentPreset: 'standard' } }) };
  const handler = createCapabilitiesHandler({ get: (n) => (n === 'agentPresets' ? agentPresets : n === 'sessions' ? sessions : null) });
  const { data } = await post(handler, { action: 'modes.list', sessionId: 's1' });
  assert.equal(data.ok, true);
  assert.equal(data.current, 'minimal', 'select 记进投影后，芯片要读新值，不读创建时的 header');
  assert.deepEqual(calls, ['projection:s1']);
});

test('投影读取抛错时退回 header，不让芯片变空', async () => {
  const agentPresets = {
    remoteExportList: async () => ({ presets: [{ id: 'standard', name: '标准模式', isDefault: true }] }),
    presetForSession: () => { throw new Error('projection unavailable'); },
  };
  const sessions = { get: () => ({ id: 's1', header: { agentPreset: 'standard' } }) };
  const handler = createCapabilitiesHandler({ get: (n) => (n === 'agentPresets' ? agentPresets : n === 'sessions' ? sessions : null) });
  const { data } = await post(handler, { action: 'modes.list', sessionId: 's1' });
  assert.equal(data.current, 'standard', '老宿主没有投影能力时仍用 header 兜底');
});

test('modes.list 没有直连服务时回退 gateway agentPresets.list', async () => {
  const seen = [];
  const gatewayImpl = async (req) => {
    seen.push(req);
    if (req.namespace === 'agentPresets' && req.method === 'list') {
      return { result: { ok: true, value: { presets: [{ id: 'standard', name: '标准模式', isDefault: true }] } } };
    }
    return { result: { ok: true, value: {} } };
  };
  const { handler } = harness({ gatewayImpl });
  const { data } = await post(handler, { action: 'modes.list', sessionId: 's1' });
  assert.equal(data.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].namespace, 'agentPresets');
  assert.equal(seen[0].method, 'list');
  assert.equal(data.items[0].id, 'standard');
});

test('modes.list 是宿主级清单，没有 sessionId 也能拉', async () => {
  const presets = { remoteExportList: async () => ({ presets: [{ id: 'standard', name: '标准模式', isDefault: true }] }) };
  const handler = createCapabilitiesHandler({ get: (n) => (n === 'agentPresets' ? presets : null) });
  const { data } = await post(handler, { action: 'modes.list' });
  assert.equal(data.ok, true);
  assert.equal(data.items[0].id, 'standard');
  assert.equal(data.current, '');
});

test('模式清单保留宿主原始名字，中文显示由 App 侧负责', () => {
  const out = normalizeModes({ presets: [
    { id: 'standard', name: 'standard', isDefault: true },
    { id: 'design', name: '设计模式' },
    { name: '无名' },
  ] });
  assert.deepEqual(out.items.map((i) => i.name), ['standard', '设计模式'],
    '端点不翻译名字：宿主给什么就传什么，中文名只在 App 显示层兜底');
});

test('modes.select 对当前会话的 agent 调宿主 agentPresets.select', async () => {
  const calls = [];
  const agent = { id: 's1', ctx: {} };
  const ctx = {
    get: (name) => (name === 'sessionController'
      ? { resolveAgent: async (id) => { calls.push('resolve:' + id); return { agent }; } }
      : name === 'agentPresets'
        ? { select: async (a, preset) => { calls.push(`select:${a.id}:${preset}`); return preset; } }
        : null),
  };
  const handler = createCapabilitiesHandler(ctx);
  const { data } = await post(handler, { action: 'modes.select', sessionId: 's1', agentPreset: 'minimal' });
  assert.equal(data.ok, true);
  assert.equal(data.preset, 'minimal');
  assert.deepEqual(calls, ['resolve:s1', 'select:s1:minimal']);
});

test('老宿主没有 select 时退回 agentPresets.recompose', async () => {
  const calls = [];
  const agent = { id: 's1', ctx: { tag: 'ctx' } };
  const ctx = {
    get: (name) => (name === 'sessionController'
      ? { resolveAgent: async () => ({ agent }) }
      : name === 'agentPresets'
        ? { recompose: async (c, preset) => { calls.push(`recompose:${c.tag}:${preset}`); return preset; } }
        : null),
  };
  const { data } = await post(createCapabilitiesHandler(ctx), { action: 'modes.select', sessionId: 's1', agentPreset: 'ptc' });
  assert.equal(data.ok, true);
  assert.deepEqual(calls, ['recompose:ctx:ptc']);
});

test('modes.select 缺 preset 或宿主没有 agentPresets 时失败', async () => {
  const noPreset = await post(createCapabilitiesHandler({ get: () => null }), { action: 'modes.select', sessionId: 's1' });
  assert.equal(noPreset.data.ok, false);
  assert.equal(noPreset.data.error.code, 'invalid-input');
  const noService = await post(createCapabilitiesHandler({ get: () => null }), { action: 'modes.select', sessionId: 's1', agentPreset: 'ptc' });
  assert.equal(noService.data.ok, false);
  assert.equal(noService.data.error.code, 'agent-unavailable');
});
