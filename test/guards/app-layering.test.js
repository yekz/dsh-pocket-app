// 分层文本守卫：自动守卫只解析 JS import，看不到 Rust / Kotlin。
// 这里钉住已知的 app→lib 向下例外，并禁止 lib 反向依赖 app/src。
// 规则与 docs/arch-entropy/ADR-004-分层守卫纳入app.md 一致。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(resolve(root, p), 'utf8');

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const libSources = walk(join(root, 'lib')).filter((f) => /\.(mjs|js)$/.test(f));

// 去掉整行注释与块注释，只留可能含依赖语句的代码；陈旧注释引用不算依赖。
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
}

// 全源码匹配（可跨行）：静态 import / export-from、副作用 import、动态 import()、require。
// 按行匹配会漏掉多行 import 与动态 import()，故必须在整份源码上跑。
const DEP_RE = /\b(?:import|export)\b[\s\S]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\bimport\s*['"]([^'"]+)['"]|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function importSpecs(src) {
  const specs = [];
  for (const m of stripComments(src).matchAll(DEP_RE)) specs.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  return specs;
}

test('Rust 测试侧 include_str! 仍从 lib/live.mjs 读取插件源码（app→lib 向下）', () => {
  const rust = read('app/src-tauri/src/tests.rs');
  const exprs = [...rust.matchAll(/include_str!\((.+)\)/g)].map((m) => m[1]);
  assert.ok(
    exprs.some((expr) => /["'][^"']*lib\/live\.mjs["']/.test(expr)),
    'tests.rs 必须保留 include_str!(.../lib/live.mjs)：这是 app→lib 向下读取的已知例外'
  );
});

test('lib 源码不得 import 或 require app/src（含多行与动态 import，注释里的陈旧引用不算）', () => {
  const bad = [];
  for (const file of libSources) {
    for (const spec of importSpecs(read(file))) {
      if (spec.includes('app/src')) bad.push(`${relative(root, file)} → ${spec}`);
    }
  }
  assert.deepEqual(bad, [], `lib 不允许反向依赖 app/src：\n${bad.join('\n')}`);
});
