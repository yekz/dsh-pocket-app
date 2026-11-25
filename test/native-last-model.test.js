// 原生新会话沿用上次模型：主动点选要记住，加号建会话要应用，回读要显示这条选择。
// 只测 Node 侧可判定的行为；Kotlin chip 的真机目视归发版门禁。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  validModelPick,
  createNativeLastModel,
} from '../lib/native-last-model.mjs';
import { createCapabilitiesHandler, NATIVE_CAPABILITIES_PATH } from '../lib/native/capabilities.mjs';
import { createNewSessionHandler, NEW_SESSION_PATH } from '../lib/native-new-session.mjs';

/** 每个用例独立 DSH_HOME，settings.json 的持久化互不干扰。 */
async function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'dshp-last-model-'));
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    return await fn(home);
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
}

function fakeRes() {
  return {
    status: 0,
    body: '',
    writeHead(status) { this.status = status; },
    write(chunk) { this.body += chunk; },
    end(chunk) { if (chunk) this.body += chunk; },
  };
}

function fakeReq(body, path) {
  return {
    method: 'POST',
    url: path,
    async *[Symbol.asyncIterator]() { yield JSON.stringify(body); },
  };
}

async function postCapabilities(handler, input) {
  const res = fakeRes();
  await handler.handleRequest(fakeReq(input, NATIVE_CAPABILITIES_PATH), res);
  const line = String(res.body).split(/\r?\n/).find((l) => l.startsWith('data: '));
  return line ? JSON.parse(line.slice(6)) : null;
}

function capabilitiesCtx() {
  const calls = [];
  const apiProxy = {
    sessions: {
      models: async () => ({
        result: {
          ok: true,
          value: {
            groups: [{ id: 'g', models: [{ id: 'm1', name: 'Model1' }] }],
            current: { provider: 'p0', model: 'm0' },
          },
        },
      }),
      selectModel: async (req) => {
        calls.push(req.payload);
        return { result: { ok: true, value: { selected: req.payload } } };
      },
    },
  };
  return { ctx: { get: (name) => (name === 'apiProxy' ? apiProxy : null) }, calls };
}

test('模型选择只认可见字符串，拒绝空值、控制字符与超长字段', () => {
  assert.equal(validModelPick({ provider: 'deepseek', model: 'v4.1-flash' }), true);
  assert.equal(validModelPick({ provider: '', model: 'm' }), false);
  assert.equal(validModelPick({ provider: 'p', model: 'a\nb' }), false);
  assert.equal(validModelPick({ provider: 'x'.repeat(201), model: 'm' }), false);
  assert.equal(validModelPick(null), false);
});

test('adopt 记住上次点选，重建实例后仍能读到（跨会话/重启）', () => withHome(async (home) => {
  const store = createNativeLastModel({ get: () => null });
  store.adopt('s-old', { provider: 'deepseek', model: 'v4.1-flash' });
  const raw = JSON.parse(readFileSync(join(home, 'dsh-pocket', 'settings.json'), 'utf8'));
  assert.deepEqual(raw.lastNativeModel, { provider: 'deepseek', model: 'v4.1-flash' });

  const restarted = createNativeLastModel({ get: () => null });
  assert.deepEqual(restarted.last(), { provider: 'deepseek', model: 'v4.1-flash' });
}));

test('每台电脑各存一份：两个 DSH_HOME 的插件实例互不串模型', async () => {
  const homeA = mkdtempSync(join(tmpdir(), 'dshp-last-model-a-'));
  const homeB = mkdtempSync(join(tmpdir(), 'dshp-last-model-b-'));
  const prev = process.env.DSH_HOME;
  try {
    process.env.DSH_HOME = homeA;
    const computerA = createNativeLastModel({ get: () => null });
    computerA.adopt('s-a', { provider: 'pA', model: 'mA' });

    process.env.DSH_HOME = homeB;
    const computerB = createNativeLastModel({ get: () => null });
    assert.equal(computerB.last(), null, '另一台电脑没选过时不能读到第一台的选择');
    computerB.adopt('s-b', { provider: 'pB', model: 'mB' });

    process.env.DSH_HOME = homeA;
    assert.deepEqual(computerA.last(), { provider: 'pA', model: 'mA' }, '切回第一台仍读自己的模型');
    process.env.DSH_HOME = homeB;
    assert.deepEqual(computerB.last(), { provider: 'pB', model: 'mB' }, '第二台的模型没被第一台覆盖');
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    rmSync(homeA, { recursive: true, force: true });
    rmSync(homeB, { recursive: true, force: true });
  }
});

test('applyTo 把记住的模型写到新会话，并把那条会话记为已采用', async () => {
  const { ctx, calls } = capabilitiesCtx();
  const store = createNativeLastModel(ctx);
  store.adopt('s-old', { provider: 'p1', model: 'm1' });
  const pick = await store.applyTo('s-new');
  assert.deepEqual(pick, { provider: 'p1', model: 'm1' });
  assert.deepEqual(calls, [{ sessionId: 's-new', provider: 'p1', model: 'm1' }]);
  assert.deepEqual(store.currentFor('s-new'), { provider: 'p1', model: 'm1' });
});

test('applyTo 失败返回 null，不把没写成功的会话记为已采用', async () => {
  const store = createNativeLastModel({ get: () => null });
  store.adopt('s-old', { provider: 'p1', model: 'm1' });
  assert.equal(await store.applyTo('s-fail'), null);
  assert.equal(store.currentFor('s-fail'), null);
});

test('models.select 成功 → 记住这条选择；models.list 只对采用过的会话回读它', async () => {
  await withHome(async () => {
    const { ctx } = capabilitiesCtx();
    const store = createNativeLastModel(ctx);
    const handler = createCapabilitiesHandler(ctx, {
      rememberModel: (sid, pick) => store.adopt(sid, pick),
      modelCurrentFor: (sid) => store.currentFor(sid),
    });
    const picked = await postCapabilities(handler, {
      action: 'models.select', sessionId: 's1', provider: 'p1', model: 'm1',
    });
    assert.equal(picked.ok, true);

    const adopted = await postCapabilities(handler, { action: 'models.list', sessionId: 's1' });
    assert.deepEqual(adopted.current, { provider: 'p1', model: 'm1' });
    const other = await postCapabilities(handler, { action: 'models.list', sessionId: 's2' });
    assert.deepEqual(other.current, { provider: 'p0', model: 'm0' }, '没采用过的会话仍用宿主默认');
  });
});

test('加号建会话：宿主回 id 后应用上次模型，仍回 200 且只建一次', async () => {
  const { ctx, calls } = capabilitiesCtx();
  const store = createNativeLastModel(ctx);
  store.adopt('s-old', { provider: 'p1', model: 'm1' });
  let created = 0;
  let touched = 0;
  const sessionCtx = {
    get: (name) => (name === 'sessionController'
      ? { create: async () => { created += 1; return { sessionId: 's-new' }; } }
      : ctx.get(name)),
  };
  const handler = createNewSessionHandler({
    ctx: sessionCtx,
    touch: () => { touched += 1; },
    applyLastModel: (sid) => store.applyTo(sid),
  });
  const res = fakeRes();
  await handler.handleRequest(fakeReq({ workspaceId: 'ws-1' }, NEW_SESSION_PATH), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, sessionId: 's-new' });
  assert.equal(created, 1);
  assert.equal(touched, 1);
  assert.deepEqual(calls, [{ sessionId: 's-new', provider: 'p1', model: 'm1' }]);
});

test('应用模型失败不阻断建会话，也不让抽屉少画一行', async () => {
  let created = 0;
  let touched = 0;
  // 应用抛错只该记日志，宿主建会话照常成功并回 id。
  const handler = createNewSessionHandler({
    ctx: { get: (name) => (name === 'sessionController'
      ? { create: async () => { created += 1; return { sessionId: 's-new' }; } }
      : null) },
    touch: () => { touched += 1; },
    applyLastModel: async () => { throw new Error('model unavailable'); },
  });
  const res = fakeRes();
  await handler.handleRequest(fakeReq({ workspaceId: 'ws-1' }, NEW_SESSION_PATH), res);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).sessionId, 's-new');
  assert.equal(created, 1);
  assert.equal(touched, 1);
});
