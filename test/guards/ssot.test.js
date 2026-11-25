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

test('tailcat 限速身份头只在 lib/proxy.mjs 定义', () => {
  assertSingle("'x-dsh-pocket-tailcat-client'", 'lib/proxy.mjs');
});

// 数量是派生事实。新增的 N passed / N/M / N 项 / N 例只对「当前态」文档生效：
// 历史方案稿与历史审计是快照，写当时的读数是证据，不是漂移。
const CURRENT_STATE_DOCS = new Set([
  'AGENTS.md', 'README.md', 'README.en.md',
  'docs/testing/测试体系.md', 'docs/开发/本地联调.md', 'docs/待办.md',
  'docs/方案/2026-11-24-最后一轮提示卡.md',
  'docs/方案/2026-11-18-插件包缓存.md',
  'docs/方案/2026-11-17-网络心跳与诊断面板.md',
  'docs/审计/2026-11-25-单源漂移深度审计.md',
]);

// 业务数字（端口、HTTP 状态、源码行数）不是测试读数。
const BUSINESS_NUMBERS = new Set([
  '8790/8791', '502/404', '401/403', '404/503',
  '2674/2607', '2848/4204',
  '30 / 28', '24 / 30', '90 / 73', '10 / 66', '74 / 74', '48 / 68', '218/730',
]);

// 他人条目本轮不动（lead 分配），不拿本守卫替他人收口。
const WAIVED_LINES = new Set(['docs/待办.md:24', 'docs/待办.md:35']);

test('文档里不写死测试数量（数量是派生事实）', () => {
  const docs = walk(join(root, 'docs')).filter((f) => f.endsWith('.md'));
  docs.push(join(root, 'AGENTS.md'), join(root, 'README.md'), join(root, 'README.en.md'));
  const bad = [];
  for (const f of docs) {
    const rel = relative(root, f).replaceAll('\\', '/');
    const src = readFileSync(f, 'utf8');
    const cn = src.match(/(?<![\w.])\d{2,4}\+?\s*(?:个)?\s*(?:测试|用例)/g) ?? [];
    const en = src.match(/\b\d{2,4}\+?\s+tests\b/g) ?? [];
    if (CURRENT_STATE_DOCS.has(rel)) {
      en.push(...(src.match(/\b\d{2,4}\+?\s*(?:passed|failed|tests?)\b/g) ?? []));
      for (const [lineNo, line] of src.split('\n').entries()) {
        if (WAIVED_LINES.has(`${rel}:${lineNo + 1}`)) continue;
        const ratios = line.match(/(?<![\w./-])\d{2,4}\s*\/\s*\d{2,4}(?![\w./-])/g) ?? [];
        const counts = /(?:测试|用例|守卫|passed|failed|npm|check|全绿|通过|绿)/i.test(line)
          ? (line.match(/(?<![\w.])\d{2,4}\s*(?:项|例)(?![\w])/g) ?? [])
          : [];
        for (const hit of [...ratios, ...counts]) {
          if (!BUSINESS_NUMBERS.has(hit) && !BUSINESS_NUMBERS.has(hit.replace(/\s+/g, ''))) {
            en.push(hit);
          }
        }
      }
    }
    for (const hit of [...cn, ...en]) bad.push(`${rel}: ${hit.trim()}`);
  }
  assert.deepEqual(bad, [], `文档不要写死测试数量，改成「跑 npm test」：\n${bad.join('\n')}`);
});
