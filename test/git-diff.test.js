// 右栏 Git diff：端点只做鉴权后的坐标校验、白名单与响应形态；hunk 由 diff.mjs 生成。
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import { join } from 'node:path';
import { apply } from '../lib/index.js';

const mod = await import(new URL('../lib/git-diff.mjs', import.meta.url).href);

function fakeRes() {
  return {
    code: null, headers: null, body: null,
    writeHead(code, headers) { this.code = code; this.headers = headers; },
    end(body) { this.body = body; },
  };
}
const ABS = path.resolve('/repo/src/a.js');
const SAMPLE = {
  kind: 'text', path: ABS, display: 'a.js', before: true, after: true, coarse: false,
  hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' a', '-b', '+c'] }],
};
function makeHandler(extra = {}) {
  const calls = [];
  const handler = mod.createGitDiffEndpoint({
    diff: (abs, scope) => { calls.push([abs, scope]); return Promise.resolve(SAMPLE); },
    isAllowed: (abs) => abs.startsWith(path.resolve('/repo') + path.sep),
    ...extra,
  });
  return { handler, calls };
}
const url = (q) => mod.GIT_DIFF_PATH + '?' + q;

test('Git diff 端点常量只定义一次，独立于改动 diff 端点', () => {
  assert.equal(mod.GIT_DIFF_PATH, '/__dsh-pocket/git-diff');
});

test('unifiedDiff 文本转成预览页要的 hunk 结构', () => {
  const hunks = mod.parseUnifiedHunks('@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -9 +9 @@\n-z\n+Z');
  assert.deepEqual(hunks, [
    { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' a', '-b', '+c'] },
    { oldStart: 9, oldLines: 1, newStart: 9, newLines: 1, lines: ['-z', '+Z'] },
  ]);
});

test('Git diff 端点：按绝对路径与 scope 取 diff，返回 JSON no-store', async () => {
  const { handler, calls } = makeHandler();
  const res = fakeRes();
  await handler({ method: 'GET', url: url('path=' + encodeURIComponent(ABS) + '&scope=staged'), headers: {} }, res);
  assert.deepEqual(calls, [[ABS, 'staged']]);
  assert.equal(res.code, 200);
  assert.match(String(res.headers['content-type']), /application\/json/);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(JSON.parse(res.body).hunks.length, 1);
});

test('Git diff 取数：回包带 unified text，供原生 DiffRender 直接渲染', async () => {
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'gitdifftext-'));
  const f = join(dir, 'a.js');
  await writeFile(f, 'a\nc\n');
  const source = mod.createGitDiffSource({
    cwdOf: async () => dir,
    runGit: async (_cwd, args) => args[0] === 'show' ? 'a\nb\n' : '',
  });
  const got = await source(f, 'unstaged');
  assert.equal(got.text, '@@ -1,3 +1,3 @@\n a\n-b\n+c\n ', 'text 与 hunks 同源');
  await rm(dir, { recursive: true, force: true });
});

test('Git diff 端点：缺 path / 相对路径 / 越界路径 / 坏 scope 一律 400，不调用取数', async () => {
  const { handler, calls } = makeHandler();
  const cases = [
    'scope=staged',
    'path=' + encodeURIComponent('src/a.js') + '&scope=staged',
    'path=' + encodeURIComponent('/repo/../etc/passwd') + '&scope=staged',
    'path=' + encodeURIComponent(ABS) + '&scope=staged%00',
    'path=' + encodeURIComponent(ABS) + '&scope=commit',
  ];
  for (const q of cases) {
    const res = fakeRes();
    await handler({ method: 'GET', url: url(q), headers: {} }, res);
    assert.equal(res.code, 400, q);
  }
  assert.equal(calls.length, 0);
});

test('Git diff 端点：checkAuth 拒绝返回 401，不调用取数', async () => {
  const { handler, calls } = makeHandler({ checkAuth: () => false });
  const res = fakeRes();
  await handler({ method: 'GET', url: url('path=' + encodeURIComponent(ABS) + '&scope=staged'), headers: {} }, res);
  assert.equal(res.code, 401);
  assert.equal(calls.length, 0);
});

test('Git diff 端点：取不到 diff 返回 404，不打挂预览', async () => {
  const { handler } = makeHandler({ diff: () => Promise.resolve(null) });
  const res = fakeRes();
  await handler({ method: 'GET', url: url('path=' + encodeURIComponent(ABS) + '&scope=staged'), headers: {} }, res);
  assert.equal(res.code, 404);
});

test('Git diff 端点：路径在白名单外返回 403，不泄露内容', async () => {
  const { handler, calls } = makeHandler({
    diff: (abs, scope) => {
      calls.push([abs, scope]);
      return Promise.resolve({ ...SAMPLE, path: '/etc/passwd' });
    },
  });
  const res = fakeRes();
  await handler({ method: 'GET', url: url('path=' + encodeURIComponent(ABS) + '&scope=staged'), headers: {} }, res);
  assert.equal(res.code, 403);
  assert.ok(!String(res.body).includes('root'));
  assert.equal(calls.length, 1);
});

test('Git diff 端点：审计日志不记 token 原文', async () => {
  const lines = [];
  const log = { info: (s) => lines.push(s), warn: () => {} };
  const { handler } = makeHandler({ log });
  const res = fakeRes();
  await handler({ method: 'GET', url: url('path=' + encodeURIComponent(ABS) + '&scope=staged&token=SUPERSECRETPIN'), headers: {} }, res);
  assert.ok(!lines.join(' | ').includes('SUPERSECRETPIN'));
});

test('Git diff 端点：非 GET 返回 405', async () => {
  const { handler } = makeHandler();
  const res = fakeRes();
  await handler({ method: 'POST', url: url('path=' + encodeURIComponent(ABS) + '&scope=staged'), headers: {} }, res);
  assert.equal(res.code, 405);
});

test('Git diff 取数：git 原生输出为空才退回 staged 取 HEAD 与 index', async () => {
  const calls = [];
  const source = mod.createGitDiffSource({
    cwdOf: () => Promise.resolve(path.resolve('/repo')),
    runGit: (cwd, args) => { calls.push(args.join(' ')); return Promise.resolve(args[1] === 'HEAD:src/a.js' ? 'old' : args[1] === ':src/a.js' ? 'new' : ''); },
    readFile: () => Promise.resolve('unused'),
  });
  const got = await source(ABS, 'staged');
  assert.deepEqual(calls, ['diff --cached --no-color --unified=3 -- src/a.js', 'show HEAD:src/a.js', 'show :src/a.js']);
  assert.equal(got.kind, 'text');
  assert.equal(got.hunks.length, 1);
  assert.deepEqual(got.hunks[0].lines, ['-old', '+new']);
});

test('Git diff 取数：git 原生输出为空才退回 unstaged 取 index 与工作区文件，工作区外路径给 null', async () => {
  const calls = [];
  const source = mod.createGitDiffSource({
    cwdOf: () => Promise.resolve(path.resolve('/repo')),
    runGit: (cwd, args) => { calls.push(args.join(' ')); return Promise.resolve(args[0] === 'show' ? 'old' : ''); },
    readFile: () => Promise.resolve('new'),
    stat: () => Promise.resolve({ isFile: () => true, size: 3 }),
  });
  const got = await source(ABS, 'unstaged');
  assert.deepEqual(calls, ['diff --no-color --unified=3 -- src/a.js', 'show :src/a.js']);
  assert.equal(got.hunks.length, 1);
  const outside = await source(path.resolve('/etc/passwd'), 'unstaged');
  assert.equal(outside, null);
});

test('Git diff 端点：apply 注入的 cwdOf 不引用作用域外变量', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pocket-gitdiff-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  let cleanup = () => {};
  t.after(async () => {
    await cleanup();
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    await rm(dir, { recursive: true, force: true });
  });
  let proxyOptions;
  const ctx = {
    webServer: { port: 3080 },
    connection: { rpc: { handle: () => () => {} } },
    get: () => undefined,
    logger: () => ({ info() {}, warn() {}, error() {} }),
    effect: (callback) => { cleanup = callback(); },
  };
  apply(ctx, {}, {
    home: dir,
    createProxy: async (options) => { proxyOptions = options; return { port: 3081, close: async () => {} }; },
    startTunnel: async () => ({ url: 'https://tunnel.test', kill() {}, onExit() {} }),
    startRelayTunnel: async () => ({ url: 'https://relay.test', kill() {}, onExit() {} }),
    lanIPv4: () => '192.168.1.2',
    lanCandidates: async () => ['192.168.1.2'],
    encodeQr: async () => 'data:qr',
  });
  for (let i = 0; i < 200 && !proxyOptions; i += 1) await setTimeout(10);
  assert.ok(proxyOptions, '代理选项未捕获');
  assert.equal(typeof proxyOptions.gitDiff, 'function');
  const res = fakeRes();
  const file = path.resolve('package.json');
  await proxyOptions.gitDiff({
    method: 'GET',
    url: url('path=' + encodeURIComponent(file) + '&scope=staged'),
    headers: {},
  }, res);
  // 没有当前会话时 cwd 为空，取数返回 null → 404；502 说明 cwdOf 抛了 ReferenceError。
  assert.equal(res.code, 404, String(res.body));
});

test('Git diff 取数：大文件中间插一行，hunk 头只覆盖改动附近，不误报整段', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { execFileSync } = await import('node:child_process');
  const dir = await mkdtemp(join(tmpdir(), 'gitdiff-large-'));
  const run = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  run(['init', '-q']);
  run(['config', 'user.email', 't@t.t']);
  run(['config', 'user.name', 'test']);
  const file = join(dir, 'big.kt');
  const L = String.fromCharCode(10);
  const base = Array.from({ length: 600 }, (_, i) => 'line ' + (i + 1)).join(L) + L;
  await writeFile(file, base);
  run(['add', 'big.kt']);
  await writeFile(file, base.replace('line 100' + L, 'line 100' + L + ' inserted' + L));
  const source = mod.createGitDiffSource({ cwdOf: () => Promise.resolve(dir) });
  const got = await source(file, 'unstaged');
  assert.equal(got.hunks.length, 1);
  assert.equal(got.hunks[0].oldLines, 6, 'git 原生 hunk 只覆盖 3 行上下文 + 改动点，不铺到文件末尾');
  assert.match(got.text, /^@@ -98,6 \+98,7 @@/, 'hunk 头用 git 原生计数');
  await rm(dir, { recursive: true, force: true });
});
