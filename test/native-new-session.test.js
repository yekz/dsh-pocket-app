// 原生建会话端点：原生模式不加载 DSH 页面，加号必须在插件侧建出会话并回 id。
// 守卫「输入校验 + 宿主动作 + POST-only + 失败不冒充成功」。

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NEW_SESSION_PATH,
  MAX_BODY_BYTES,
  validWorkspaceId,
  validAgentPreset,
  createNewSessionHandler,
} from '../lib/native-new-session.mjs';

function fakeRes() {
  return {
    status: 0,
    body: '',
    writeHead(status) { this.status = status; },
    end(text) { this.body = text ?? ''; },
  };
}

function fakeReq({ method = 'POST', body = '{}', path = NEW_SESSION_PATH } = {}) {
  const chunks = [Buffer.from(body)];
  return {
    method,
    url: `${path}?token=x`,
    async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; },
  };
}

test('端点路径与 body 上限是本模块唯一的家', () => {
  assert.equal(NEW_SESSION_PATH, '/__dsh-pocket/native/new-session');
  assert.ok(MAX_BODY_BYTES > 0 && MAX_BODY_BYTES <= 64 * 1024);
});

test('工作区 id 只接受可见字符与合理长度', () => {
  assert.equal(validWorkspaceId('269ebbf4-c022-4930-ba38-f7456471696b'), true);
  assert.equal(validWorkspaceId(''), false);
  assert.equal(validWorkspaceId('a\nb'), false);
  assert.equal(validWorkspaceId('x'.repeat(201)), false);
  assert.equal(validWorkspaceId(42), false);
});

test('POST 合法 id 调宿主 sessionController.create 并回新会话 id', async () => {
  const calls = [];
  let touched = 0;
  const handler = createNewSessionHandler({
    ctx: { get: (name) => (name === 'sessionController' ? {
      create: async (request) => {
        calls.push(request);
        return { sessionId: 'session-fresh' };
      },
    } : null) },
    touch: () => { touched += 1; },
  });
  const res = fakeRes();
  await handler.handleRequest(fakeReq({ body: JSON.stringify({ workspaceId: 'ws-1' }) }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, sessionId: 'session-fresh', workspaceTitle: '' });
  assert.deepEqual(calls, [{ workspaceId: 'ws-1' }], '必须把工作区 id 交给宿主');
  assert.equal(touched, 1, '建完要让会话中枢重画，抽屉才拿得到新行');
});

test('回包带上工作区标题，取不到标题也不让建会话失败', async () => {
  const handler = createNewSessionHandler({
    ctx: { get: () => ({ create: async () => ({ sessionId: 's-2' }) }) },
    workspaceTitleOf: async (id) => (id === 'ws-2' ? 'dsh-pocket' : ''),
    touch: () => {},
  });
  const good = fakeRes();
  await handler.handleRequest(fakeReq({ body: JSON.stringify({ workspaceId: 'ws-2' }) }), good);
  assert.equal(JSON.parse(good.body).workspaceTitle, 'dsh-pocket', '外壳据此在总结条左侧与抽屉补一行');
  const missing = fakeRes();
  await handler.handleRequest(fakeReq({ body: JSON.stringify({ workspaceId: 'ws-3' }) }), missing);
  assert.equal(JSON.parse(missing.body).workspaceTitle, '', '标题取不到要回空串，不影响建会话');
});

test('GET 与别的路径不建会话', async () => {
  const calls = [];
  const handler = createNewSessionHandler({
    ctx: { get: () => ({ create: async (r) => calls.push(r) }) },
  });
  const get = fakeRes();
  await handler.handleRequest(fakeReq({ method: 'GET' }), get);
  assert.equal(get.status, 405);
  const other = fakeRes();
  await handler.handleRequest(fakeReq({ path: '/__dsh-pocket/other' }), other);
  assert.equal(other.status, 404);
  assert.deepEqual(calls, []);
});

test('坏 id / 坏 JSON / 宿主缺失都不调宿主', async () => {
  const calls = [];
  const handler = createNewSessionHandler({
    ctx: { get: () => ({ create: async (r) => calls.push(r) }) },
  });
  for (const body of ['{"workspaceId":"a\\nb"}', '{bad', '{}']) {
    const res = fakeRes();
    await handler.handleRequest(fakeReq({ body }), res);
    assert.ok(res.status >= 400 && res.status < 500);
  }
  const missing = fakeRes();
  await createNewSessionHandler({ ctx: { get: () => null } })
    .handleRequest(fakeReq({ body: '{"workspaceId":"ws-1"}' }), missing);
  assert.equal(missing.status, 503);
  assert.deepEqual(calls, []);
});

test('宿主建会话失败不回 ok，也不让抽屉重画', async () => {
  let touched = 0;
  const handler = createNewSessionHandler({
    ctx: { get: () => ({ create: async () => { throw new Error('no agent preset'); } }) },
    touch: () => { touched += 1; },
  });
  const res = fakeRes();
  await handler.handleRequest(fakeReq({ body: '{"workspaceId":"ws-1"}' }), res);
  assert.equal(res.status, 502);
  assert.equal(JSON.parse(res.body).ok, false);
  assert.equal(touched, 0);
});

test('宿主回包缺 sessionId 算失败，不让壳拿着空 id 乱开', async () => {
  const handler = createNewSessionHandler({
    ctx: { get: () => ({ create: async () => ({}) }) },
  });
  const res = fakeRes();
  await handler.handleRequest(fakeReq({ body: '{"workspaceId":"ws-1"}' }), res);
  assert.equal(res.status, 502);
  assert.equal(JSON.parse(res.body).ok, false);
});

test('新会话建完默认开启智能体团队', async () => {
  const calls = [];
  const agent = { id: 'a-fresh' };
  const ctx = {
    get: (name) => (name === 'sessionController'
      ? { create: async () => ({ sessionId: 'session-fresh' }), resolveAgent: async () => ({ agent }) }
      : name === 'agentTeams'
        ? { setEnabled: async (a, on) => { calls.push([a, on]); } }
        : null),
  };
  const handler = createNewSessionHandler({ ctx });
  const res = fakeRes();
  await handler.handleRequest(fakeReq({ body: JSON.stringify({ workspaceId: 'ws-1' }) }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, sessionId: 'session-fresh', workspaceTitle: '' });
  assert.deepEqual(calls, [[agent, true]], 'App 新建的会话默认开启团队');
});

test('开团队失败不回滚建会话，仍是成功', async () => {
  const warnings = [];
  const ctx = {
    get: (name) => (name === 'sessionController'
      ? { create: async () => ({ sessionId: 'session-fresh' }), resolveAgent: async () => ({ agent: { id: 'a' } }) }
      : name === 'agentTeams'
        ? { setEnabled: async () => { throw new Error('team persistence failed'); } }
        : null),
  };
  const handler = createNewSessionHandler({ ctx, log: { warn: (m) => warnings.push(m) } });
  const res = fakeRes();
  await handler.handleRequest(fakeReq({ body: JSON.stringify({ workspaceId: 'ws-1' }) }), res);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).ok, true, '团队开关失败不能把会话判成没建成');
  assert.equal(warnings.length, 1);
});

test('宿主没装团队服务时建会话照常成功', async () => {
  const ctx = {
    get: (name) => (name === 'sessionController' ? { create: async () => ({ sessionId: 's-x' }) } : null),
  };
  const res = fakeRes();
  await createNewSessionHandler({ ctx }).handleRequest(fakeReq({ body: JSON.stringify({ workspaceId: 'ws-1' }) }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, sessionId: 's-x', workspaceTitle: '' });
});

test('preset id 只接受可见字符与合理长度', () => {
  assert.equal(validAgentPreset('standard'), true);
  assert.equal(validAgentPreset('cordis'), true);
  assert.equal(validAgentPreset(''), false, '空值由调用方省略，不进请求');
  assert.equal(validAgentPreset('a\nb'), false);
  assert.equal(validAgentPreset('x'.repeat(201)), false);
  assert.equal(validAgentPreset(42), false);
});

test('带 agentPreset 时把模式交给宿主 sessionController.create', async () => {
  const calls = [];
  const handler = createNewSessionHandler({
    ctx: { get: (name) => (name === 'sessionController'
      ? { create: async (request) => { calls.push(request); return { sessionId: 'session-mode' }; } }
      : null) },
  });
  const res = fakeRes();
  await handler.handleRequest(fakeReq({ body: JSON.stringify({ workspaceId: 'ws-1', agentPreset: 'ptc' }) }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [{ workspaceId: 'ws-1', agentPreset: 'ptc' }]);
});

test('坏 preset 在建会话前被拒，不调宿主', async () => {
  const calls = [];
  const handler = createNewSessionHandler({
    ctx: { get: () => ({ create: async (r) => calls.push(r) }) },
  });
  for (const preset of ['a\nb', 'x'.repeat(201), 42]) {
    const res = fakeRes();
    await handler.handleRequest(fakeReq({ body: JSON.stringify({ workspaceId: 'ws-1', agentPreset: preset }) }), res);
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).error, 'invalid-agent-preset');
  }
  assert.deepEqual(calls, []);
});
