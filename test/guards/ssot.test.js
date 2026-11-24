// SSOT 守卫：同一个事实只能有一个定义处。
//
// 只检查「已经漂移过或明显会漂移」的事实；新增共享常量时优先加到这里，
// 而不是让它在两个文件里各写一遍。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function sources(...dirs) {
  return dirs.flatMap((d) => walk(join(root, d)))
    .filter((f) => /\.(mjs|js|jsx|ts|tsx)$/.test(f));
}

function countMatches(files, needle) {
  const hits = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    let idx = 0;
    while ((idx = src.indexOf(needle, idx)) !== -1) {
      // 命中位置统一成正斜杠：白名单写的是 lib/proxy.mjs 这种形式，
      // Windows 上 relative() 会给 lib\proxy.mjs，不归一会让守卫在 Windows 一律红。
      const rel = relative(root, f).replaceAll('\\', '/');
      hits.push(`${rel}:${src.slice(0, idx).split('\n').length}`);
      idx += needle.length;
    }
  }
  return hits;
}

const SRC = sources('lib', 'bin', 'client', 'server');

function assertSingle(needle, allowed, extra = []) {
  const hits = countMatches(SRC, needle).filter(
    (h) => !extra.some((e) => h.startsWith(e)),
  );
  const wrong = hits.filter((h) => !h.startsWith(allowed));
  assert.deepEqual(wrong, [], `「${needle}」只应定义在 ${allowed}，实际出现在：\n${wrong.join('\n')}`);
}

test('PIN 规则只定义在 lib/index.js', () => {
  assertSingle('const PIN_RE = /^[a-zA-Z0-9]{8,64}$/;', 'lib/index.js');
});

test('通知端点字符串只出现一次', () => {
  assertSingle("'/__dsh-pocket/notify'", 'lib/notify.mjs');
});

test('底栏计数端点字符串只出现一次', () => {
  assertSingle("'/__dsh-pocket/live'", 'lib/live.mjs');
});

test('原生四项统计端点字符串只出现一次', () => {
  assertSingle("'/__dsh-pocket/native/stats'", 'lib/native/session-stats.mjs');
});

test('会话总结卡片端点字符串只出现一次', () => {
  assertSingle("'/__dsh-pocket/native/round-summary'", 'lib/native/round-summary.mjs');
});

test('SSE 合流端点字符串只出现一次', () => {
  assertSingle("'/__dsh-pocket/sse-mux'", 'lib/sse-mux.mjs');
});

test('产物快照 / 推送 / 下载三个端点字符串各只定义一次', () => {
  assertSingle("'/__dsh-pocket/artifacts'", 'lib/artifacts.mjs');
  assertSingle("'/__dsh-pocket/artifacts/stream'", 'lib/artifacts.mjs');
  assertSingle("'/__dsh-pocket/file'", 'lib/artifacts.mjs');
});

test('relay 帧常量只定义在 relay-protocol.mjs', () => {
  assertSingle('export const HEADER_LEN', 'lib/relay-protocol.mjs');
  assertSingle('export const MAX_FRAME_BYTES', 'lib/relay-protocol.mjs');
});

test('RPC 通道名只在 client/api.js 定义', () => {
  assertSingle('export const POCKET_RPC_CHANNEL', 'client/api.js');
});

test('cookie 名只在 lib/proxy.mjs 定义', () => {
  assertSingle("'dsh_pocket_token'", 'lib/proxy.mjs');
});

test('文档里不写死测试数量（数量是派生事实）', () => {
  const docs = walk(join(root, 'docs')).filter((f) => f.endsWith('.md'));
  docs.push(join(root, 'AGENTS.md'), join(root, 'README.md'), join(root, 'README.en.md'));
  const bad = [];
  for (const f of docs) {
    const src = readFileSync(f, 'utf8');
    const cn = src.match(/(?<![\w.])\d{2,4}\+?\s*(?:个)?\s*(?:测试|用例)/g) ?? [];
    const en = src.match(/\b\d{2,4}\+?\s+tests\b/g) ?? [];
    for (const hit of [...cn, ...en]) bad.push(`${relative(root, f).replaceAll('\\', '/')}: ${hit.trim()}`);
  }
  assert.deepEqual(bad, [], `文档不要写死测试数量，改成「跑 npm test」：\n${bad.join('\n')}`);
});
