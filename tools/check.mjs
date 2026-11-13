// 提交前总检的第一段：语法 + 入库产物不变量。
// 测试由 `npm test` 接着跑（docs / 分层 / SSOT 守卫都在里面）。
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', '.git', 'target', 'gen']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const errors = [];

const scripts = walk(root).filter((f) => /\.(mjs|js)$/.test(f));
for (const f of scripts) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) {
    errors.push(`语法错误 ${relative(root, f)}\n${(r.stderr || '').trim()}`);
  }
}

const bundle = join(root, 'client/client.js');
if (!existsSync(bundle)) {
  errors.push('缺少 client/client.js：改过 client/ 后必须 node client/build.mjs 并提交产物');
} else {
  const src = readFileSync(bundle, 'utf8');
  const required = [
    ['window.__ModuleLoader__.load', '产物必须是 DSH 模块加载器包装'],
    ['var React = require("react")', '产物必须给 mobile 组件绑定 React'],
  ];
  for (const [needle, why] of required) {
    if (!src.includes(needle)) errors.push(`client/client.js 缺少「${needle}」：${why}`);
  }
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (!pkg.files?.includes('client')) {
  errors.push('package.json files 必须包含 client（npm 包要带 client/client.js）');
}

if (errors.length > 0) {
  console.error(errors.join('\n\n'));
  process.exit(1);
}
console.log(`check: ${scripts.length} 个脚本语法通过，client 产物不变量通过`);
