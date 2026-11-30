// 产物中枢与下载 handler 的行为测试（补覆盖率：静态守卫测不到的运行分支）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import { createArtifactsHub, createFileDownloadHandler, ARTIFACT_DOWNLOAD_MAX } from '../lib/artifacts.mjs';
import { fileReadRoots, isFileReadAllowed } from '../lib/web-rpc.js';
import { mkdirSync } from 'node:fs';

function fakeReq(url = '/', method = 'GET') {
  const req = new EventEmitter();
  req.url = url;
  req.method = method;
  return req;
}

function fakeRes() {
  const res = new EventEmitter();
  res.written = '';
  res.code = null;
  res.headers = null;
  // 和 Node 的 ServerResponse.writeHead 同口径：头值含 >0xff 的字符会抛
  // ERR_INVALID_CHAR。旧桩只存头不校验，中文名写进 filename="..." 时假绿。
  res.writeHead = (code, headers) => {
    for (const [key, value] of Object.entries(headers ?? {})) {
      if (/[^\t\x20-\x7e\x80-\xff]/.test(String(value))) {
        const err = new Error(`Invalid character in header content [${key}]`);
        err.code = 'ERR_INVALID_CHAR';
        throw err;
      }
    }
    res.code = code;
    res.headers = headers;
  };
  res.write = (chunk) => { res.written += chunk; return true; };
  res.end = (chunk) => { if (chunk) res.written += chunk; };
  return res;
}

const deliverableRec = (seq, turn, files) => ({
  type: 'event',
  event: { type: 'deliverables/presented', seq, data: { turn, callId: `c${seq}`, files } },
});
const changesRec = (seq, turn) => ({
  type: 'event',
  event: { type: 'workspace/changes', seq, data: { turn } },
});

function makeHub(overrides = {}) {
  return createArtifactsHub({
    loadEvents: async () => [],
    loadChangesSummary: async () => null,
    now: () => 1000,
    pollMs: 100000,
    log: { warn() {} },
    ...overrides,
  });
}

test('snapshot：交付事件解析成产物，命中缓存后不再读宿主', async () => {
  let calls = 0;
  const hub = makeHub({
    loadEvents: async () => {
      calls += 1;
      return [deliverableRec(3, 1, [{ path: '/w/report.md', description: '结果' }])];
    },
  });
  const a = await hub.snapshot('s1');
  const b = await hub.snapshot('s1');
  assert.equal(calls, 1, '命中缓存不应重复构建');
  assert.equal(a, b);
  assert.deepEqual(a.artifacts.map((x) => x.path), [path.resolve('/w/report.md')]);
  assert.equal(a.generatedAt, 1000);
  hub.stop();
});

test('snapshot：只取最近一轮改动，summary 缺失也降级为空', async () => {
  let seenSeq = null;
  const hub = makeHub({
    loadEvents: async () => [changesRec(4, 2), changesRec(9, 5)],
    loadChangesSummary: async (sid, seq) => { seenSeq = seq; return null; },
  });
  const snap = await hub.snapshot('s2');
  assert.equal(seenSeq, 9, '只取 seq 最大的那一轮改动');
  assert.equal(snap.artifacts.length, 0);
  hub.stop();
});

test('getWorkspaceRoots：收集 summary.cwd 供产物端点白名单放行会话工作区', async () => {
  const hub = makeHub({
    loadEvents: async () => [changesRec(9, 5)],
    loadChangesSummary: async () => ({
      cwd: '/ws/session-workspace',
      files: [{ path: 'app/src/a.txt', display: 'app/src/a.txt', added: 1, deleted: 0 }],
    }),
  });
  const snap = await hub.snapshot('s-roots');
  assert.equal(snap.artifacts[0].path, path.resolve('/ws/session-workspace', 'app/src/a.txt'));
  assert.deepEqual(hub.getWorkspaceRoots(), ['/ws/session-workspace'],
    '产物端点要用这个根放行会话工作区里的文件');
  hub.stop();
});

test('snapshot：sessionId 为空时 resolveSession 解析真实会话，changed 项带上它', async () => {
  let resolved = '';
  const hub = makeHub({
    loadEvents: async () => [changesRec(9, 5)],
    loadChangesSummary: async () => ({
      cwd: '/ws',
      files: [{ path: 'a.md', display: 'a.md', added: 1, deleted: 0 }],
    }),
    resolveSession: async () => { resolved = 'session-real-42'; return 'session-real-42'; },
  });
  // 传空串模拟 Rust 壳无 session 参数的 SSE 场景。
  const snap = await hub.snapshot('');
  assert.equal(resolved, 'session-real-42', '空 sessionId 要触发 resolveSession');
  assert.equal(snap.artifacts[0].sessionId, 'session-real-42',
    'changed 产物要带真实会话 id，Kotlin 才能拼出 diff 坐标');
  // 用真实 id 取快照应命中同一份缓存（build 以解析后的 id 为 key）。
  const snap2 = await hub.snapshot('session-real-42');
  assert.equal(snap2, snap, '解析后的会话 id 应作为缓存 key 复用');
  hub.stop();
});

test('snapshot：loadEvents 抛错时降级为空列表并告警', async () => {
  let warned = false;
  const hub = makeHub({
    loadEvents: async () => { throw new Error('boom'); },
    log: { warn() { warned = true; } },
  });
  const snap = await hub.snapshot('s3');
  assert.deepEqual(snap.artifacts, []);
  assert.ok(warned, '降级要告警');
  hub.stop();
});

test('心跳：写失败的连接被清理（ping 发送分支）', async () => {
  const originalSetInterval = globalThis.setInterval;
  const captured = [];
  globalThis.setInterval = (fn, ms) => { captured.push({ fn, ms }); return { unref() {} }; };
  try {
    const hub = makeHub();
    const res = fakeRes();
    // 首帧与 retry 正常写；只有心跳 ping 抛错，模拟连接已断。
    const origWrite = res.write;
    res.write = (chunk) => {
      if (String(chunk).includes(': ping')) throw new Error('closed');
      return origWrite(chunk);
    };
    await hub.handleRequest(fakeReq('/__dsh-pocket/artifacts/stream?session=hb'), res);
    assert.equal(hub.subscriberCount, 1);
    const hb = captured.find((c) => c.ms === 20000);
    assert.ok(hb, '应创建 20s 心跳定时器');
    hb.fn();
    assert.equal(hub.subscriberCount, 0, 'ping 写失败的连接要从订阅者移除');
    hub.stop();
  } finally {
    globalThis.setInterval = originalSetInterval;
  }
});

test('handleRequest：快照端点出 JSON，未知路径出 404', async () => {
  const hub = makeHub({
    loadEvents: async () => [deliverableRec(1, 1, [{ path: '/w/a.txt' }])],
  });
  const ok = fakeRes();
  await hub.handleRequest(fakeReq('/__dsh-pocket/artifacts?session=sx'), ok);
  assert.equal(ok.code, 200);
  assert.match(ok.headers['content-type'], /json/);
  const body = JSON.parse(ok.written);
  assert.equal(body.artifacts[0].path, path.resolve('/w/a.txt'));

  const missing = fakeRes();
  await hub.handleRequest(fakeReq('/__dsh-pocket/nope'), missing);
  assert.equal(missing.code, 404);
  hub.stop();
});

test('handleStream：首帧 snapshot、之后 ping、stop 后不再接受订阅', async () => {
  const hub = makeHub({ loadEvents: async () => [deliverableRec(1, 1, [{ path: '/w/a.txt' }])] });
  const req = fakeReq('/__dsh-pocket/artifacts/stream?session=s4');
  const res = fakeRes();
  await hub.handleRequest(req, res);
  assert.equal(res.code, 200);
  assert.match(res.headers['content-type'], /event-stream/);
  assert.match(res.written, /^retry: 3000\n\n/);
  assert.ok(res.written.includes('event: snapshot\ndata: '), '首帧必须是 snapshot');
  assert.equal(hub.subscriberCount, 1);
  req.emit('close');
  assert.equal(hub.subscriberCount, 0, '断开后取消订阅');

  hub.stop();
  const late = fakeRes();
  await hub.handleRequest(fakeReq('/__dsh-pocket/artifacts/stream?session=s5'), late);
  assert.equal(hub.subscriberCount, 0, 'stop 后不再订阅');
  hub.stop();
});

test('touch：防抖后对订阅会话推 patch', async () => {
  // 用测试门闩把防抖缩到 30ms（生产恒 300ms）。等待按注入值等比缩放：
  // 生产是 300ms 防抖 + 400ms 等待（1.33×），这里同比例取 30ms + 40ms。
  const DEBOUNCE_MS = 30;
  const prev = process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS;
  process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS = String(DEBOUNCE_MS);
  try {
    let events = [deliverableRec(1, 1, [{ path: '/w/a.txt' }])];
    const hub = makeHub({ loadEvents: async () => events });
    const req = fakeReq('/__dsh-pocket/artifacts/stream?session=p1');
    const res = fakeRes();
    await hub.handleRequest(req, res);
    const before = res.written;
    events = [deliverableRec(2, 2, [{ path: '/w/b.txt' }])];
    hub.touch();
    hub.touch(); // 防抖：第二次应被吞掉
    await new Promise((r) => setTimeout(r, Math.round(DEBOUNCE_MS * 1.33)));
    assert.ok(res.written.length > before.length, 'touch 后应推 patch');
    assert.ok(res.written.slice(before).includes('event: patch\ndata: '));
    hub.stop();
  } finally {
    if (prev === undefined) delete process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS;
    else process.env.DSH_POCKET_TEST_ARTIFACTS_DEBOUNCE_MS = prev;
  }
});

test('下载 handler：方法非 GET / 缺路径 / 非法 URL 分别拒绝', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hubtest-'));
  const handler = createFileDownloadHandler({ isAllowed: () => true });
  const method = fakeRes();
  await handler(fakeReq('/__dsh-pocket/file?path=/x', 'POST'), method);
  assert.equal(method.code, 405);

  const missing = fakeRes();
  await handler(fakeReq('/__dsh-pocket/file'), missing);
  assert.equal(missing.code, 400);

  const ok = fakeRes();
  await handler(fakeReq(`/__dsh-pocket/file?path=${encodeURIComponent(path.join(dir, 'a.txt'))}`), ok);
  // 文件不存在 → 400 not-found（stat 失败分支被覆盖）
  assert.equal(ok.code, 400);
});

test('下载 handler：目录被拒、超限文件 413、正常文件字节正确', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hubtest-'));
  const file = path.join(dir, 'a.txt');
  writeFileSync(file, 'hello');
  const big = path.join(dir, 'big.bin');
  writeFileSync(big, Buffer.alloc(ARTIFACT_DOWNLOAD_MAX + 1));

  const handler = createFileDownloadHandler({ isAllowed: () => true });
  const isDir = fakeRes();
  await handler(fakeReq(`/__dsh-pocket/file?path=${encodeURIComponent(dir)}`), isDir);
  assert.equal(isDir.code, 400, '目录应被拒');

  const tooBig = fakeRes();
  await handler(fakeReq(`/__dsh-pocket/file?path=${encodeURIComponent(big)}`), tooBig);
  assert.equal(tooBig.code, 413);

  const good = fakeRes();
  await handler(fakeReq(`/__dsh-pocket/file?path=${encodeURIComponent(file)}&name=${encodeURIComponent('报告.txt')}`), good);
  assert.equal(good.code, 200);
  assert.equal(good.written, 'hello');
  assert.match(good.headers['content-disposition'], /attachment/);
  assert.match(good.headers['content-disposition'], /filename\*=UTF-8/);
});

test('下载 handler：中文名不写进 ASCII filename 头（避免代理 500）', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hubtest-'));
  const file = path.join(dir, 'a.txt');
  writeFileSync(file, 'hello');
  const handler = createFileDownloadHandler({ isAllowed: () => true });
  const res = fakeRes();
  const url = `/__dsh-pocket/file?path=${encodeURIComponent(file)}&name=${encodeURIComponent('报告.txt')}`;
  // 模拟 proxy 的 async 兜底：handler 抛 ERR_INVALID_CHAR 时代理回 500。
  await Promise.resolve(handler(fakeReq(url), res)).catch(() => { res.code = 500; });
  assert.equal(res.code, 200, '中文名不能触发代理的 500 兜底');
  const cd = res.headers['content-disposition'];
  const ascii = cd.match(/filename="([^"]*)"/)?.[1] ?? '';
  assert.match(ascii, /^[\x20-\x7e]*$/, `ASCII filename 不能含非 ASCII 字符：${ascii}`);
  assert.match(cd, /filename\*=UTF-8''%E6%8A%A5%E5%91%8A\.txt/, '真名仍交给 filename*');
});

test('handleStream：snapshot 构建抛错时仍推空首帧', async () => {
  let nowCalls = 0;
  const hub = makeHub({
    // build() 里的 now() 先抛一次让 snapshot 拒绝；handleStream 的 catch 回退再调一次恢复正常。
    now: () => { nowCalls += 1; if (nowCalls === 1) throw new Error('clock broken'); return 1000; },
    log: { warn() {} },
  });
  const req = fakeReq('/__dsh-pocket/artifacts/stream?session=boom');
  const res = fakeRes();
  await hub.handleRequest(req, res);
  assert.match(res.written, /event: snapshot\ndata: \{/);
  assert.ok(res.written.includes('"artifacts":[]'), '降级首帧也应带空 artifacts');
  hub.stop();
});

test('snapshot：超过缓存上限时淘汰旧会话（LRU 分支）', async () => {
  // cache 上限 200；连建 205 个会话触发淘汰分支，保证长驻插件的缓存不无限长。
  const hub = makeHub({
    loadEvents: async (sid) => [deliverableRec(1, 1, [{ path: `/w/${sid}.txt` }])],
  });
  for (let i = 0; i < 205; i += 1) await hub.snapshot(`sess-${i}`);
  // 再取第一个：已被淘汰则重新构建，仍正常返回（不会因淘汰而损坏取数）。
  const again = await hub.snapshot('sess-0');
  assert.equal(again.artifacts[0].path, path.resolve('/w/sess-0.txt'));
  hub.stop();
});

test('下载 handler：authCheck 拒绝回 401，不读文件字节', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hubtest-'));
  const file = path.join(dir, 'secret.txt');
  writeFileSync(file, 'top-secret');
  let audited = null;
  const handler = createFileDownloadHandler({
    isAllowed: () => true,
    checkAuth: () => false,
    log: { info(s) { audited = s; } },
  });
  const res = fakeRes();
  await handler(fakeReq(`/__dsh-pocket/file?path=${encodeURIComponent(file)}`), res);
  assert.equal(res.code, 401);
  assert.ok(!res.written.includes('top-secret'), '401 不得回任何文件字节');
  assert.ok(audited && audited.includes('unauthorized'), '401 要审计');
});

test('下载 handler：畸形 URL 返回 400，不读任何字节', async () => {
  const handler = createFileDownloadHandler({ isAllowed: () => true });
  const res = fakeRes();
  await handler(fakeReq('http://[malformed'), res);
  assert.equal(res.code, 400);
});

test('下载 handler：文件名取 basename，空名回退到路径名', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hubtest-'));
  const file = path.join(dir, 'real.txt');
  writeFileSync(file, 'data');
  const handler = createFileDownloadHandler({ isAllowed: () => true, log: { log() {} } });

  // name 带目录成分 → 只取 basename，且写进 filename
  const withDir = fakeRes();
  await handler(fakeReq(`/__dsh-pocket/file?path=${encodeURIComponent(file)}&name=${encodeURIComponent('sub/fake.txt')}`), withDir);
  assert.equal(withDir.code, 200);
  assert.match(withDir.headers['content-disposition'], /fake\.txt/);

  // name 为空 → 回退到 path 的 basename
  const emptyName = fakeRes();
  await handler(fakeReq(`/__dsh-pocket/file?path=${encodeURIComponent(file)}&name=`), emptyName);
  assert.equal(emptyName.code, 200);
  assert.match(emptyName.headers['content-disposition'], /real\.txt/);
});

test('预览全链：summary.cwd 解析 + 白名单放行 + handler 返回正文（回归空白页）', async () => {
  const ws = mkdtempSync(path.join(tmpdir(), 'hub-e2e-'));
  const file = path.join(ws, 'app', 'src', 'a.md');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, 'HELLO_PREVIEW_BODY');
  const hub = makeHub({
    loadEvents: async () => [changesRec(9, 5)],
    loadChangesSummary: async () => ({
      cwd: ws,
      files: [{ path: 'app/src/a.md', display: 'app/src/a.md', added: 1, deleted: 0 }],
    }),
  });
  const snap = await hub.snapshot('e2e');
  assert.equal(snap.artifacts[0].path, file, '相对路径要按会话工作区 cwd 解析成真实文件');
  const extraRoots = hub.getWorkspaceRoots();
  assert.deepEqual(extraRoots, [ws]);
  const handler = createFileDownloadHandler({
    isAllowed: (abs) => isFileReadAllowed(abs, fileReadRoots({}, {}, extraRoots)),
  });
  const res = fakeRes();
  await handler(fakeReq(
    '/__dsh-pocket/preview?path=' + encodeURIComponent(snap.artifacts[0].path) + '&name=a.md',
  ), res);
  assert.equal(res.code, 200, '预览端点应返回正文，不是 400/403 空白');
  assert.ok(res.written.includes('HELLO_PREVIEW_BODY'), '正文要在预览页里');
  hub.stop();
});

test('下载 handler：name 含 CRLF/控制字符时净化，不抛 ERR_INVALID_CHAR', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hubtest-'));
  const file = path.join(dir, 'real.txt');
  writeFileSync(file, 'data');
  const handler = createFileDownloadHandler({ isAllowed: () => true });

  // CRLF 注入：历史上 name 直接进 filename="..." 会让 writeHead 抛 ERR_INVALID_CHAR
  // （async handler → rejected promise → 代理可能崩）。净化后必须仍能 200。
  const injected = fakeRes();
  const evilName = 'a.txt\r\nX-Injected: yes';
  await handler(fakeReq(`/__dsh-pocket/file?path=${encodeURIComponent(file)}&name=${encodeURIComponent(evilName)}`), injected);
  assert.equal(injected.code, 200);
  const cd = injected.headers['content-disposition'];
  assert.ok(!cd.includes('\r') && !cd.includes('\n'), '响应头不得含 CRLF');
  // ASCII 回退里控制字符被换成下划线，filename* 里编码后的值也不含裸 CR/LF。
  // 关键安全属性是「注入不出新的头行」；注入文本本身当文件名保留下来无害。
  assert.match(cd, /filename="[^"\r\n]*"/);
  assert.ok(!/filename="[^"]*[_\s]X-Injected\r/.test(cd), '不能形成新的响应头行');
  assert.ok(!/%0[Dd]%0[Aa]/.test(cd), 'filename* 不能残留编码后的 CRLF');
});

test('下载 handler：读文件失败回 400 并审计（注入失败分支）', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hubtest-'));
  const file = path.join(dir, 'gone.txt');
  writeFileSync(file, 'x');
  let audited = '';
  const handler = createFileDownloadHandler({
    isAllowed: () => true,
    readFile: async () => { throw new Error('EIO'); },
    log: { info(s) { audited = s; } },
  });
  const res = fakeRes();
  await handler(fakeReq(`/__dsh-pocket/file?path=${encodeURIComponent(file)}`), res);
  assert.equal(res.code, 400);
  assert.ok(audited.includes('read-failed'), '读失败要审计');
});

test('下载 handler：isAllowed 缺失或非函数一律 403', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hubtest-'));
  const file = path.join(dir, 'a.txt');
  writeFileSync(file, 'x');
  const url = `/__dsh-pocket/file?path=${encodeURIComponent(file)}`;
  const noFn = fakeRes();
  await createFileDownloadHandler({})(fakeReq(url), noFn);
  assert.equal(noFn.code, 403);

  const denied = fakeRes();
  await createFileDownloadHandler({ isAllowed: () => false })(fakeReq(url), denied);
  assert.equal(denied.code, 403);
});

test('产物取数请求三轮窗口，能覆盖上一轮的交付事件', async () => {
  let payload = null;
  const hub = createArtifactsHub({
    loadEvents: async (_sid, _signal, opts) => { payload = opts; return []; },
    loadChangesSummary: async () => null,
    now: () => 1,
  });
  await hub.snapshot('session-x');
  assert.ok(payload, 'loadEvents 必须收到窗口参数');
  assert.equal(payload.turnWindow?.minTurns, 3, '至少覆盖三轮');
  hub.stop();
});

test('交付产物登记所在目录为下载白名单根，APK 等非代码文件可下载', async () => {
  const hub = createArtifactsHub({
    loadEvents: async () => [{
      type: 'deliverables/presented', seq: 12,
      data: { turn: 2, files: [{ path: path.resolve('/tmp/out/app.apk') }] },
    }],
    loadChangesSummary: async () => null,
    now: () => 1,
  });
  const snap = await hub.snapshot('session-apk');
  assert.equal(snap.artifacts.length, 1);
  assert.ok(
    hub.getWorkspaceRoots().includes(path.resolve('/tmp/out')),
    '交付文件的父目录必须并入白名单，否则下载端点回 403',
  );
  hub.stop();
});
