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

// 只认真正的 import / export-from / require 语句，注释里的陈旧引用不算依赖。
const DEP_RE = /\b(?:import|export)\b[^'"\n]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function importSpecs(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return [];
  const specs = [];
  for (const m of line.matchAll(DEP_RE)) specs.push(m[1] ?? m[2] ?? m[3]);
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

test('lib 源码不得 import 或 require app/src（注释里的陈旧引用不算）', () => {
  const bad = [];
  for (const file of libSources) {
    for (const [index, line] of read(file).split(/\r?\n/).entries()) {
      for (const spec of importSpecs(line)) {
        if (spec.includes('app/src')) bad.push(`${relative(root, file)}:${index + 1} → ${spec}`);
      }
    }
  }
  assert.deepEqual(bad, [], `lib 不允许反向依赖 app/src：\n${bad.join('\n')}`);
});
