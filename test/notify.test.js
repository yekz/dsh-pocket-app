// 任务通知（lib/notify.mjs）：事件判定 + 页面轮询端点 + 本机系统通知回退。
//
// 三条业务事件（issue：任务完成 / 任务失败终止 / 需要你回答）都在这里定契约：
//   - turn/end completed → done，turn/end error → error，aborted(user) 不通知
//   - tool/call(name=ask_user_question) → ask，同 callId 只通知一次，tool/result 后释放
//   - 子代理会话一律不通知（否则一个任务刷屏几十条）

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';

import { createNotifyHub, notifyScript, NOTIFY_PATH } from '../lib/notify.mjs';

const SID = 'sess-1';
const session = (extra = {}) => ({ id: SID, header: { id: SID, ...extra } });

/** 起一个只挂 notify 端点的小服务，返回 { url, hub, close }。 */
async function serve(hub) {
  const server = createServer((req, res) => hub.handleRequest(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

const getJson = async (url) => {
  const res = await fetch(url);
  return { status: res.status, headers: res.headers, body: await res.json() };
};

test('turn/end completed → 任务完成通知（正文带会话标题）', () => {
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item) });
  hub.onSessionEvent(session(), { type: 'session/title', data: { title: '修一下登录 bug' } });
  hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });

  assert.equal(hub.size(), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'done');
  assert.match(sent[0].title, /任务完成/);
  assert.match(sent[0].body, /修一下登录 bug/);
});

test('turn/end error → 任务失败通知，正文带错误摘要', () => {
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item) });
  hub.onSessionEvent(session(), {
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { message: 'LLM 连接超时' } } },
  });

  assert.equal(hub.size(), 1);
  assert.equal(sent[0].kind, 'error');
  assert.match(sent[0].title, /任务失败/);
  assert.match(sent[0].body, /LLM 连接超时/);
});

test('用户主动中断（aborted by user）不通知', () => {
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item) });
  for (const reason of [
    { kind: 'aborted', reason: { kind: 'user' } },
    { kind: 'aborted', reason: { kind: 'disposed' } },
    { kind: 'blocked' },
    { kind: 'interrupted' },
  ]) {
    hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 1, reason } });
  }
  assert.equal(hub.size(), 0);
  assert.equal(sent.length, 0);
});

test('ask_user_question → 需要你回答；同 callId 只通知一次，tool/result 后可再通知', () => {
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item) });
  const call = (callId) => ({
    type: 'tool/call',
    data: {
      turn: 1,
      step: 1,
      callId,
      name: 'ask_user_question',
      arguments: JSON.stringify({ questions: [{ id: 'q1', header: '选分支', question: '用哪种方案？' }] }),
    },
  });

  hub.onSessionEvent(session(), call('c1'));
  hub.onSessionEvent(session(), call('c1')); // 重复事件不重复通知
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'ask');
  assert.match(sent[0].title, /需要你的回答/);
  assert.match(sent[0].body, /选分支.*用哪种方案/);

  // 回答后同一个 callId 再出现（重试等）应能再通知。
  // 这里刻意用宿主的真实形状：tool/result.data.message 是 ToolResultMessage，
  // 它的调用 ID 字段叫 toolCallId（dsh-llm/src/message.ts:177），不叫 callId。
  hub.onSessionEvent(session(), { type: 'tool/result', data: { message: { role: 'tool', toolCallId: 'c1' } } });
  hub.onSessionEvent(session(), call('c1'));
  assert.equal(sent.length, 2);
});

test('其它工具调用不通知', () => {
  const hub = createNotifyHub({ sendNative: () => assert.fail('不该发通知') });
  hub.onSessionEvent(session(), { type: 'tool/call', data: { callId: 'c9', name: 'bash', arguments: '{}' } });
  assert.equal(hub.size(), 0);
});

test('子代理会话不通知（避免一个任务刷屏）', () => {
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item) });
  const sub = { id: 'sub-1', header: { id: 'sub-1', parentSession: SID, origin: 'subagent' } };
  hub.onSessionEvent(sub, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(sent.length, 0);
  assert.equal(hub.size(), 0);
});

test('开关关闭时既不排队也不弹系统通知', () => {
  const sent = [];
  let enabled = false;
  const hub = createNotifyHub({ getEnabled: () => enabled, sendNative: (item) => sent.push(item) });
  hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(hub.size(), 0);
  assert.equal(sent.length, 0);

  enabled = true;
  hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(hub.size(), 1);
});

test('长正文/标题被截断，避免系统通知里溢出', async () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  hub.onSessionEvent(session(), { type: 'session/title', data: { title: 't'.repeat(500) } });
  hub.onSessionEvent(session(), {
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { message: 'x'.repeat(1000) } } },
  });
  const srv = await serve(hub);
  try {
    const { body } = await getJson(`${srv.url}${NOTIFY_PATH}?since=0`);
    const item = body.items[0];
    assert.ok(item.body.length <= 160, `正文需截断，实际 ${item.body.length}`);
    assert.ok(item.body.endsWith('…'), '截断用省略号标记');
    assert.ok(item.title.length <= 80, '标题需截断');
  } finally {
    await srv.close();
  }
});

test('端点：?since=N 只回新通知；首帧不带 since 只对齐基线不回历史', async () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  const srv = await serve(hub);
  try {
    const base = await getJson(`${srv.url}${NOTIFY_PATH}`);
    assert.equal(base.status, 200);
    assert.equal(base.body.ok, true);
    assert.equal(base.body.seq, 0);
    assert.deepEqual(base.body.items, []);

    hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
    const after = await getJson(`${srv.url}${NOTIFY_PATH}?since=0`);
    assert.equal(after.body.seq, 1);
    assert.equal(after.body.items.length, 1);
    assert.equal(after.body.items[0].kind, 'done');

    // 已经拿过 seq=1 → 没有新的
    const nothing = await getJson(`${srv.url}${NOTIFY_PATH}?since=1`);
    assert.deepEqual(nothing.body.items, []);

    // 不带 since（页面首帧）不回历史，避免一开页弹一堆旧通知
    const first = await getJson(`${srv.url}${NOTIFY_PATH}`);
    assert.deepEqual(first.body.items, []);
    assert.equal(first.body.seq, 1);
  } finally {
    await srv.close();
  }
});

test('端点：队列上限 50 条，只保留最近', async () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  for (let i = 0; i < 60; i++) {
    hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: i, reason: { kind: 'completed' } } });
  }
  assert.equal(hub.size(), 50);
  const srv = await serve(hub);
  try {
    const { body } = await getJson(`${srv.url}${NOTIFY_PATH}?since=0`);
    assert.equal(body.items.length, 50);
    assert.equal(body.items[0].seq, 11);
  } finally {
    await srv.close();
  }
});

test('端点：响应不可缓存（通知是一次性的）', async () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  const srv = await serve(hub);
  try {
    const res = await getJson(`${srv.url}${NOTIFY_PATH}?since=0`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  } finally {
    await srv.close();
  }
});

test('端点：提供 Service Worker 脚本（Android Chrome 只能走 SW 弹通知）', async () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  const srv = await serve(hub);
  try {
    const res = await fetch(`${srv.url}${NOTIFY_PATH}/sw.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /javascript/);
    assert.equal(res.headers.get('service-worker-allowed'), '/');
    const text = await res.text();
    assert.match(text, /notificationclick/);
    assert.match(text, /openWindow/);
  } finally {
    await srv.close();
  }
});

test('有能弹通知的页面在轮询时，不让本机系统通知重复弹', async () => {
  let now = 1_000_000;
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item), clock: () => now });
  const srv = await serve(hub);
  try {
    // 页面自报权限 granted
    await getJson(`${srv.url}${NOTIFY_PATH}?since=0&perm=granted`);
    hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
    assert.equal(sent.length, 0, '页面能弹就交给页面');

    // 页面活了 21 秒后不再算存活（用户关了手机/浏览器）
    now += 21_000;
    hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
    assert.equal(sent.length, 1, '没有页面了就走本机系统通知');
  } finally {
    await srv.close();
  }
});

test('页面在轮询但拿不到通知权限（http 局域网）→ 仍走本机系统通知', async () => {
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item) });
  const srv = await serve(hub);
  try {
    // 非安全上下文：页面会一直轮询，但 perm 永远不是 granted
    await getJson(`${srv.url}${NOTIFY_PATH}?since=0&perm=unsupported`);
    hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
    assert.equal(sent.length, 1, '这类页面的通知不能被吞掉');
  } finally {
    await srv.close();
  }
});

test('用户正看着页面（focus 心跳在有效期内）不弹系统通知', async () => {
  let now = 1_000_000;
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item), clock: () => now });
  const srv = await serve(hub);
  try {
    await getJson(`${srv.url}${NOTIFY_PATH}?since=0&focus=1`);
    hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
    assert.equal(sent.length, 0);

    now += 16_000; // focus 心跳过期
    hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
    assert.equal(sent.length, 1);
  } finally {
    await srv.close();
  }
});

test('注入脚本：带判重标记、拉本地端点、只在新通知时弹', async () => {
  const script = notifyScript();
  assert.match(script, /data-dsh-pocket-notify="1"/, '注入判重标记');
  assert.ok(script.includes(NOTIFY_PATH), '脚本里带通知端点');
  assert.match(script, /__dshPocketNotifyShim/, '重复注入不会叠加定时器');
  assert.match(script, /new Notification/, '优先页面内通知');
  assert.match(script, /showNotification/, 'Android 走 Service Worker 通道');
  assert.match(script, /requestPermission/);
  // 授权后必须补注册 Service Worker：Android Chrome 不给页面 new Notification，
  // 而 navigator.serviceWorker.ready 在没注册过 SW 时永远不 resolve。
  assert.match(script, /ensureSw/, '授权后补注册 SW');
  assert.match(script, /serviceWorker\.register\(EP\+'\/sw\.js'/, '注册到通知端点下的 sw.js');
  assert.match(script, /__dshPocketNotify/, '设置页可读权限状态');
  // 首帧对齐基线：不带 since 的那次只同步 seq，不弹历史
  assert.match(script, /primed/, '首帧不弹历史通知');
});

test('注入脚本：Android App 里优先走原生 PocketNotify 桥', async () => {
  const script = notifyScript();
  // Android WebView 没有 Web Notification API，页面那条腿在 App 内恒哑，
  // 唯一能弹的是 MainActivity 注入的原生桥 —— 不认它就等于 App 里一条通知都出不来。
  assert.match(script, /self\.PocketNotify/, '探测原生通知桥');
  assert.match(script, /b\.post\(/, '有桥时用原生桥弹');
  assert.match(script, /b\.requestPermission\(\)/, '权限走原生请求');
  // 桥的 permission() 是同步字符串，要能直接当四种状态用
  assert.match(script, /typeof v==='string'\?v:'unsupported'/, '桥的权限值直接透出');
  // 有桥时不必注册 Service Worker（那是浏览器腿的事）
  assert.match(script, /if\(bridge\(\)\)return;/, '有桥就不折腾 Service Worker');
});

test('注入脚本：投递原生桥时带上事件类型，原生才能按类型分渠道', async () => {
  const { notifyScript } = await import('../lib/notify.mjs');
  const script = notifyScript();
  assert.match(script, /b\.post\(it\.title[^)]*it\.kind/, '原生桥调用要把 kind 一起传过去');
});

test('注入脚本：Android App 一打开就请求通知权限（浏览器不自动问）', async () => {
  const script = notifyScript();
  // 原生桥的权限框没有「拒了就永久拒」的副作用，App 里应该主动问一次；
  // 让用户自己去设置页翻按钮，实际结果就是没人授权、一条通知都收不到。
  assert.match(script, /function autoAskInApp\(\)/, '有开机自动申请的实现');
  assert.match(script, /if\(!bridge\(\)\)return;/, '只对原生桥自动申请，浏览器不动');
  assert.match(script, /if\(permission\(\)!=='default'\)return;/, '只在从未问过时申请，不重复弹框');
  assert.match(script, /self\.__dshPocketNotifyAsked=1/, '同一次加载只申请一次');
  assert.match(script, /\nautoAskInApp\(\);/, '页面加载时就会触发');
});

// ---------- 代理层：通知端点是本地短路、不转发上游，且和页面走同一套访问密码 ----------

test('代理：通知端点在本地短路（不转发上游），且受访问密码保护', async () => {
  const { createPocketProxy } = await import('../lib/proxy.mjs');
  const { createHash } = await import('node:crypto');

  let upstreamHits = 0;
  const up = createServer((req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><head></head><body>upstream</body></html>');
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));

  const TOKEN = 'abcd1234';
  const SK = 'sk-notify';
  const cookieOf = (token) => createHash('sha256').update(`${token}:${SK}`).digest('hex');
  const hub = createNotifyHub({ sendNative: () => {} });
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    auth: { getToken: () => TOKEN, isProtected: () => true, sessionKey: SK },
    notify: hub,
  });

  try {
    const get = (path, headers = {}) => new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: proxy.port, path, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end();
    });

    const pub = { Host: 'abc.trycloudflare.com', Accept: 'application/json' };

    // 未登录：通知端点也要密码（不能白拿别人的任务状态）
    const noAuth = await get(`${NOTIFY_PATH}?since=0`, pub);
    assert.equal(noAuth.status, 401);

    // 登录后：本地队列直接返回，上游一次都没被调用
    const authed = await get(`${NOTIFY_PATH}?since=0`, { ...pub, Cookie: `dsh_pocket_token=${cookieOf(TOKEN)}` });
    assert.equal(authed.status, 200);
    assert.equal(JSON.parse(authed.body).ok, true);
    assert.equal(upstreamHits, 0, '通知端点不该转发上游');

    // 普通页面照旧转发
    const page = await get('/', { Host: 'abc.trycloudflare.com', Accept: 'text/html', Cookie: `dsh_pocket_token=${cookieOf(TOKEN)}` });
    assert.equal(page.status, 200);
    assert.equal(upstreamHits, 1, '普通请求仍转发上游');
  } finally {
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
});

test('代理：注入的通知脚本出现在页面 HTML 里（判重、不与 polyfill 冲突）', async () => {
  const { createPocketProxy, DEFAULT_INJECT } = await import('../lib/proxy.mjs');
  const up = createServer((req, res) => {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      // 带 ETag 的上游：注入页的 304 复用依赖它（没有 ETag 就不发整体标签，见 proxy.mjs）
      etag: '"up-v1"',
    });
    res.end('<!doctype html><html><head><title>dsh</title></head><body>x</body></html>');
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const hub = createNotifyHub({ sendNative: () => {} });
  const proxy = await createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.address().port },
    injectHtml: DEFAULT_INJECT + notifyScript(),
    notify: hub,
  });
  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/`, { headers: { Accept: 'text/html' } });
    const html = await res.text();
    assert.match(html, /data-dsh-pocket-notify="1"/, '通知脚本已注入');
    assert.match(html, /data-dsh-pocket-polyfill="1"/, 'polyfill 仍在');
    // 注入页不允许「不复核就直接复用」：要么完全不存（no-store），要么每次回源验证（no-cache）。
    // 本插件用 no-cache + 整体 ETag —— 复核打到代理、注入照做，拿到的永远是带补丁的文档，
    // 同时把重复导航从「重下整页」降到 304。这里守的是语义，不是具体取值。
    const cc = res.headers.get('cache-control') ?? '';
    assert.match(cc, /no-store|no-cache/, '注入页不可不复核直接复用');
    const etag = res.headers.get('etag');
    assert.ok(etag, '首次响应就要有整体 ETag（否则第二次导航拿不到 304）');
    assert.match(res.headers.get('vary') ?? '', /Accept-Encoding/i, '压缩版本必须声明 Vary');

    // 带上拿到的标签再要一次 → 304，且不重发正文
    const second = await fetch(`http://127.0.0.1:${proxy.port}/`, {
      headers: { Accept: 'text/html', 'If-None-Match': etag },
    });
    assert.equal(second.status, 304, '同一份注入文档应命中 304');
    assert.equal(await second.text(), '', '304 不带正文');

    // 注入内容一变（插件升级），旧标签必须立刻失效 —— 否则浏览器会一直用老补丁
    const proxy2 = await createPocketProxy({
      port: 0,
      host: '127.0.0.1',
      upstream: { host: '127.0.0.1', port: up.address().port },
      injectHtml: DEFAULT_INJECT + notifyScript() + '<!-- v2 -->',
      notify: hub,
    });
    try {
      const res2 = await fetch(`http://127.0.0.1:${proxy2.port}/`, {
        headers: { Accept: 'text/html', 'If-None-Match': etag },
      });
      assert.equal(res2.status, 200, '注入内容变了就不能回 304');
      assert.notEqual(res2.headers.get('etag'), etag, '注入内容变了整体标签必须变');
    } finally {
      await proxy2.close();
    }
  } finally {
    await proxy.close();
    await new Promise((r) => up.close(r));
  }
});

// ---------- 事件类型补全：待审批 / 计划评审（宿主事件契约见 docs/方案） ----------
// 宿主的审批事件是 approval/asked + approval/decided（dsh-user-approval），
// 计划评审没有独立事件，只表现为 tool/call name='exit_plan_mode'（dsh-plan-mode 走 userQuestions）。

test('approval/asked → 待审批通知，同 id 只通知一次，decided 后可再通知', () => {
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item) });
  const asked = (id) => ({
    type: 'approval/asked',
    data: { id, toolName: 'bash', callId: 'call-1', reason: '要执行 rm -rf 清理构建目录' },
  });

  hub.onSessionEvent(session(), asked('ap-1'));
  hub.onSessionEvent(session(), asked('ap-1')); // 同一审批重复事件不重复通知
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'approval');
  assert.match(sent[0].title, /待审批/);
  assert.match(sent[0].body, /bash/);

  // 裁决后释放，同一个 id 再出现（重试）应能再通知
  hub.onSessionEvent(session(), { type: 'approval/decided', data: { id: 'ap-1', outcome: 'allowed-once' } });
  hub.onSessionEvent(session(), asked('ap-1'));
  assert.equal(sent.length, 2);
});

test('exit_plan_mode → 计划评审通知，正文取计划首个标题', () => {
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item) });
  hub.onSessionEvent(session(), {
    type: 'tool/call',
    data: {
      turn: 1,
      step: 1,
      callId: 'p1',
      name: 'exit_plan_mode',
      arguments: JSON.stringify({ plan: '# 重构通知链路\n\n## 步骤\n1. 加事件\n2. 加渠道' }),
    },
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'plan');
  assert.match(sent[0].title, /计划评审/);
  assert.match(sent[0].body, /重构通知链路/);
});

test('计划评审不再重复发「需要你回答」（exit_plan_mode 归 plan 不归 ask）', () => {
  const sent = [];
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item) });
  hub.onSessionEvent(session(), {
    type: 'tool/call',
    data: { turn: 1, step: 1, callId: 'p1', name: 'exit_plan_mode', arguments: JSON.stringify({ plan: '# 计划' }) },
  });
  assert.equal(sent.length, 1, '只发一条');
  assert.equal(sent[0].kind, 'plan');
});

test('按事件类型关闭某一类后，该类不再生成通知（其它类不受影响）', () => {
  const sent = [];
  let kinds = { done: true, error: true, approval: false, ask: true, plan: true };
  const hub = createNotifyHub({ sendNative: (item) => sent.push(item), getKinds: () => kinds });

  hub.onSessionEvent(session(), { type: 'approval/asked', data: { id: 'ap-1', toolName: 'bash' } });
  assert.equal(hub.size(), 0, '审批类被关掉');

  hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(hub.size(), 1, '完成类仍可通知');
  assert.equal(sent[0].kind, 'done');

  kinds = { ...kinds, approval: true, done: false };
  hub.onSessionEvent(session(), { type: 'approval/asked', data: { id: 'ap-2', toolName: 'bash' } });
  hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
  assert.equal(hub.size(), 2, '只多了审批那条');
  assert.equal(sent[1].kind, 'approval');
});

// ── 会话状态信号（抽屉问号/失败图标用）─────────────────────────────
// 通知队列是「发过就消费」的，抽屉要的却是「当前这一刻卡在哪」——
// 同一份 session/event 再折出一份可查询的每会话状态，供 /sessions 快照读取。

test('listSignals：ask_user_question 挂起给出 waiting，tool/result 后清空', () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  hub.onSessionEvent(session(), {
    type: 'tool/call',
    data: { turn: 1, step: 1, callId: 'a1', name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ header: '确认', question: '继续吗？' }] }) },
  });
  assert.match(hub.listSignals()[SID].waiting, /继续吗/, '普通提问要进 waiting，让抽屉亮问号');
  hub.onSessionEvent(session(), { type: 'tool/result', data: { callId: 'a1' } });
  assert.equal(hub.listSignals()[SID].waiting, '', '工具结束后问号要灭');
});

test('listSignals：exit_plan_mode 与 approval/asked 也算 waiting，各自被 decided/result 清掉', () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  hub.onSessionEvent(session(), {
    type: 'tool/call',
    data: { turn: 1, step: 1, callId: 'p1', name: 'exit_plan_mode', arguments: JSON.stringify({ plan: '# 计划标题' }) },
  });
  assert.match(hub.listSignals()[SID].waiting, /计划标题/, '计划评审要进 waiting');
  hub.onSessionEvent(session(), { type: 'tool/result', data: { callId: 'p1' } });
  assert.equal(hub.listSignals()[SID].waiting, '', '计划评审结束问号灭');

  hub.onSessionEvent(session(), { type: 'approval/asked', data: { id: 'ap-1', toolName: 'bash' } });
  assert.notEqual(hub.listSignals()[SID].waiting, '', '审批要进 waiting');
  hub.onSessionEvent(session(), { type: 'approval/decided', data: { id: 'ap-1', outcome: 'allowed-once' } });
  assert.equal(hub.listSignals()[SID].waiting, '', '审批决定后问号灭');
});

test('listSignals：turn/end error 记 error，下一轮 turn/start 清掉', () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  hub.onSessionEvent(session(), {
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { message: 'LLM 超时' } } },
  });
  assert.match(hub.listSignals()[SID].error, /LLM 超时/, '失败要进 error，让抽屉画红叉');
  hub.onSessionEvent(session(), { type: 'turn/start', data: { turn: 2 } });
  assert.equal(hub.listSignals()[SID].error, '', '新一轮开始后失败标记要清掉');
});

test('listSignals：turn/end completed 清掉 waiting，不误留问号', () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  hub.onSessionEvent(session(), {
    type: 'tool/call',
    data: { turn: 1, step: 1, callId: 'a1', name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ question: '继续吗？' }] }) },
  });
  assert.notEqual(hub.listSignals()[SID].waiting, '', '先有问号');
  hub.onSessionEvent(session(), { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(hub.listSignals()[SID].waiting, '', '完成时要清掉残留问号');
});

test('listSignals：每条信号带 kind，跨机器通知才分得清该走哪个渠道', () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  hub.onSessionEvent(session(), {
    type: 'tool/call',
    data: { turn: 1, step: 1, callId: 'a9', name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ question: '继续吗？' }] }) },
  });
  assert.equal(hub.listSignals()[SID].kind, 'ask', '普通提问按 ask 渠道');
  hub.onSessionEvent(session(), { type: 'tool/result', data: { callId: 'a9' } });
  assert.equal(hub.listSignals()[SID].kind, '', '问题答完后类型要一起清掉，别留在下一条事件上');

  hub.onSessionEvent(session(), {
    type: 'tool/call',
    data: { turn: 2, step: 1, callId: 'p9', name: 'exit_plan_mode', arguments: JSON.stringify({ plan: '# 计划' }) },
  });
  assert.equal(hub.listSignals()[SID].kind, 'plan', '计划评审按 plan 渠道');
  hub.onSessionEvent(session(), { type: 'tool/result', data: { callId: 'p9' } });

  hub.onSessionEvent(session(), { type: 'approval/asked', data: { id: 'ap9', toolName: 'bash' } });
  assert.equal(hub.listSignals()[SID].kind, 'approval', '审批按 approval 渠道');
  hub.onSessionEvent(session(), { type: 'approval/decided', data: { id: 'ap9', outcome: 'allowed' } });
  assert.equal(hub.listSignals()[SID].kind, '', '审批结束后类型清空');
});

// 回答动作必须能立刻灭问号：晚到的 tool/result 不是唯一凭据。
test('clearWaiting：按 callId 清问号，callId 对不上不动正在挂的那一问', () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  hub.onSessionEvent(session(), {
    type: 'tool/call',
    data: {
      turn: 1, step: 1, callId: 'c1', name: 'ask_user_question',
      arguments: JSON.stringify({ questions: [{ question: '第一问？' }] }),
    },
  });
  assert.match(hub.listSignals()[SID].waiting, /第一问/, '提问后先亮问号');

  assert.equal(hub.clearWaiting(SID, 'c-other'), false, '别的 callId 不能清掉这一问');
  assert.match(hub.listSignals()[SID].waiting, /第一问/, '错配后问号要留着');

  assert.equal(hub.clearWaiting(SID, 'c1'), true, '作答成功应立即清');
  assert.equal(hub.listSignals()[SID].waiting, '', '清完 waiting 要空');
  assert.equal(hub.listSignals()[SID].kind, '', 'kind 要同进同退');
});

test('clearWaiting：老宿主没给 callId 时清当前会话挂着的那一问', () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  hub.onSessionEvent(session(), {
    type: 'tool/call',
    data: {
      turn: 1, step: 1, callId: 'c9', name: 'ask_user_question',
      arguments: JSON.stringify({ questions: [{ question: '老宿主提问？' }] }),
    },
  });
  assert.equal(hub.clearWaiting(SID), true, '不带 callId 也要能清');
  assert.equal(hub.listSignals()[SID].waiting, '', '问号要灭');
});

test('user/message 的 user-question-reply 按 callId 清问号（超时后补答）', () => {
  const hub = createNotifyHub({ sendNative: () => {} });
  hub.onSessionEvent(session(), {
    type: 'tool/call',
    data: {
      turn: 1, step: 1, callId: 'c2', name: 'ask_user_question',
      arguments: JSON.stringify({ questions: [{ question: '补答这题？' }] }),
    },
  });
  const reply = (callId) => ({
    type: 'user/message',
    data: { source: { kind: 'user-question-reply', callId }, content: [] },
  });
  hub.onSessionEvent(session(), reply('c-other'));
  assert.match(hub.listSignals()[SID].waiting, /补答这题/, '别人的回答不能清这一问');
  hub.onSessionEvent(session(), reply('c2'));
  assert.equal(hub.listSignals()[SID].waiting, '', '自己的补答要灭问号');
});
