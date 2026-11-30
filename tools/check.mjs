// 提交前总检的第一段：语法 + 入库产物不变量。
// 测试由 `npm test` 接着跑（docs / 分层 / SSOT 守卫都在里面）。
//
// 语法检查用 esbuild 在进程内一次解析完所有脚本，不用给每个文件
// 起一个 node --check 子进程。实测 651 个脚本从约 28 s 降到约 0.3 s。
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { spawnSync } from 'node:child_process';

export const root = fileURLToPath(new URL('..', import.meta.url));
export const SKIP = new Set(['node_modules', 'dist', '.git', 'target', 'gen', '.agents']);

// backup/dsh-core 是为取证保留的第三方中间产物，不是本仓源码。
// 用户已确认保留该目录；里面可能有半截导出，不参与语法门禁。
export const SKIP_DIRS_IN_SCAN = new Set(['backup/dsh-core']);

// 被 .gitignore 挡住的临时文件（backup/dsh-core/work 下的取证 scratch、打包中间产物等）
// 不是源码，里面可能是半截导出，语法扫描会把它当成红线条目，挡住真正的错。
// 已经入库的文件（含 backup 下被刻意跟踪的重打包材料）照旧扫描。
export function walk(dir, ignored = new Set(), out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, ignored, out);
    else if (!ignored.has(p)) out.push(p);
  }
  return out;
}

export function ignoredFiles(rootDir = root) {
  const listed = spawnSync('git', ['ls-files', '-o', '-i', '--exclude-standard', '-z'], {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (listed.status !== 0 || !listed.stdout) return new Set();
  return new Set(listed.stdout.split('\0').filter(Boolean).map((f) => join(rootDir, f)));
}

export function syntaxErrors(files) {
  const errors = [];
  for (const f of files) {
    try {
      // client/index.jsx 是唯一入库的 JSX 源码；用 js loader 会在标签处误报。
      const loader = f.endsWith('.jsx') ? 'jsx' : 'js';
      transformSync(readFileSync(f, 'utf8'), { loader });
    } catch (e) {
      errors.push(`语法错误 ${relative(root, f)}
${String(e.message || e).trim()}`);
    }
  }
  return errors;
}

export function artifactErrors(rootDir = root) {
  const errors = [];
  const bundle = join(rootDir, 'client/client.js');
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
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  if (!pkg.files?.includes('client')) {
    errors.push('package.json files 必须包含 client（npm 包要带 client/client.js）');
  }
  return errors;
}

export function main() {
  const ignored = ignoredFiles();
  const scripts = walk(root, ignored).filter((f) => /\.(mjs|js|jsx)$/.test(f));
  const errors = [...syntaxErrors(scripts), ...artifactErrors()];
  if (errors.length > 0) {
    console.error(errors.join('\n\n'));
    process.exitCode = 1;
    return;
  }
  console.log(`check: ${scripts.length} 个脚本语法通过，client 产物不变量通过`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
