// 分层守卫：依赖只能向下，跨层例外必须显式登记。
//
// 覆盖 lib / client / server / bin / tools / app/src 的 JS（含 JSX / TS / TSX）。
// app 的 Rust / Kotlin 不在此守卫的解析范围内，其已知例外由 app-layering.test.js 钉住。
// 规则与 docs/ARCHITECTURE.md §4 / §6 一致；改规则前先改文档。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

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

const LAYERS = ['lib', 'client', 'server', 'bin', 'tools', 'app/src'];
const SOURCE_RE = /\.(mjs|js|jsx|ts|tsx)$/;

function importsOf(file) {
  const src = readFileSync(file, 'utf8');
  const specs = [];
  const re = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const spec = m[1] ?? m[2];
    if (spec.startsWith('.')) specs.push(spec);
  }
  return specs;
}

const TRY_EXT = ['', '.mjs', '.js', '.jsx', '.ts', '.tsx', '/index.mjs', '/index.js', '/index.jsx', '/index.ts', '/index.tsx'];

function resolves(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec);
  return TRY_EXT.some((ext) => existsSync(base + ext));
}

function layerOf(file) {
  const rel = relative(root, file);
  return LAYERS.find((l) => rel === l || rel.startsWith(`${l}/`)) ?? null;
}

const files = LAYERS.flatMap((l) => walk(join(root, l))).filter((f) => SOURCE_RE.test(f));

test('所有相对 import 都能解析到真实文件', () => {
  const broken = [];
  for (const f of files) {
    for (const spec of importsOf(f)) {
      if (!resolves(f, spec)) broken.push(`${relative(root, f)} → ${spec}`);
    }
  }
  assert.deepEqual(broken, [], `相对 import 指向不存在的文件：\n${broken.join('\n')}`);
});

test('lib 不得依赖 client / server / bin / app（唯一例外 web-rpc → client/api.js）', () => {
  const bad = [];
  for (const f of files.filter((x) => layerOf(x) === 'lib')) {
    for (const spec of importsOf(f)) {
      const target = resolve(dirname(f), spec);
      const rel = relative(root, target);
      if (!/^(client|server|bin|app)\//.test(rel)) continue;
      const isAllowed = relative(root, f) === 'lib/web-rpc.js' && rel === 'client/api.js';
      if (!isAllowed) bad.push(`${relative(root, f)} → ${rel}`);
    }
  }
  assert.deepEqual(bad, [], `lib 不允许反向依赖：\n${bad.join('\n')}`);
});

test('client 不得依赖 lib / server / bin', () => {
  const bad = [];
  for (const f of files.filter((x) => layerOf(x) === 'client')) {
    for (const spec of importsOf(f)) {
      const rel = relative(root, resolve(dirname(f), spec));
      if (/^(lib|server|bin)\//.test(rel)) bad.push(`${relative(root, f)} → ${rel}`);
    }
  }
  assert.deepEqual(bad, [], `client 只能依赖自身与外部包：\n${bad.join('\n')}`);
});

test('server 只能从 lib 引入 relay-protocol.mjs', () => {
  const bad = [];
  for (const f of files.filter((x) => layerOf(x) === 'server')) {
    for (const spec of importsOf(f)) {
      const rel = relative(root, resolve(dirname(f), spec));
      if (rel.startsWith('lib/') && rel !== 'lib/relay-protocol.mjs') {
        bad.push(`${relative(root, f)} → ${rel}`);
      }
    }
  }
  assert.deepEqual(bad, [], `server 与 lib 的耦合必须保持最小：\n${bad.join('\n')}`);
});

test('bin 只依赖 lib（以及 node 内置 / 第三方包）', () => {
  const bad = [];
  for (const f of files.filter((x) => layerOf(x) === 'bin')) {
    for (const spec of importsOf(f)) {
      const rel = relative(root, resolve(dirname(f), spec));
      if (/^(client|server|app)\//.test(rel)) bad.push(`${relative(root, f)} → ${rel}`);
    }
  }
  assert.deepEqual(bad, [], `CLI 不应依赖浏览器包或部署件：\n${bad.join('\n')}`);
});

test('app/src 不得横向依赖 client / server / bin', () => {
  const bad = [];
  for (const f of files.filter((x) => layerOf(x) === 'app/src')) {
    for (const spec of importsOf(f)) {
      const rel = relative(root, resolve(dirname(f), spec));
      if (/^(client|server|bin)\//.test(rel)) bad.push(`${relative(root, f)} → ${rel}`);
    }
  }
  assert.deepEqual(bad, [], `app/src 只能依赖自身与 lib：\n${bad.join('\n')}`);
});
