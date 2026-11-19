// 产物中枢与下载 handler 的行为测试（补覆盖率：静态守卫测不到的运行分支）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import { createArtifactsHub, createFileDownloadHandler, ARTIFACT_DOWNLOAD_MAX } from '../lib/artifacts.mjs';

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
  res.writeHead = (code, headers) => { res.code = code; res.headers = headers; };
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
  assert.deepEqual(a.artifacts.map((x) => x.path), ['/w/report.md']);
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

test('handleRequest：快照端点出 JSON，未知路径出 404', async () => {
  const hub = makeHub({
    loadEvents: async () => [deliverableRec(1, 1, [{ path: '/w/a.txt' }])],
  });
  const ok = fakeRes();
  await hub.handleRequest(fakeReq('/__dsh-pocket/artifacts?session=sx'), ok);
  assert.equal(ok.code, 200);
  assert.match(ok.headers['content-type'], /json/);
  const body = JSON.parse(ok.written);
  assert.equal(body.artifacts[0].path, '/w/a.txt');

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
  let events = [deliverableRec(1, 1, [{ path: '/w/a.txt' }])];
  const hub = makeHub({ loadEvents: async () => events });
  const req = fakeReq('/__dsh-pocket/artifacts/stream?session=p1');
  const res = fakeRes();
  await hub.handleRequest(req, res);
  const before = res.written;
  events = [deliverableRec(2, 2, [{ path: '/w/b.txt' }])];
  hub.touch();
  hub.touch(); // 防抖：第二次应被吞掉
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(res.written.length > before.length, 'touch 后应推 patch');
  assert.ok(res.written.slice(before).includes('event: patch\ndata: '));
  hub.stop();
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
