// dsh-pocket 网页客户端打包：client/index.jsx → client/client.js
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const sourceDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(sourceDir, '..');
const outputPath = resolve(packageRoot, 'client/client.js');
const loaderId = process.env.DSH_POCKET_CLIENT_ID ?? 'dsh-pocket';
// 默认压缩：这是要随插件分发、被每个 DSH 页面加载的产物，不是调试用中间件。
// 旧实现在非 production 环境下完全不压缩，仓库里提交的 client/client.js 因此一直是
// 未压缩形态（159 KB → gzip 40.9 KB / br 38.0 KB）。
//
// 这里刻意**只压空白与语法、不压标识符**（等价于 "minify: false" + 两个子开关，而不是
// minify: true）：仓库有一批契约测试直接对产物做文本断言（mobile.css.ts 的 MOBILE_CSS
// 模板、mobile-apply 引用的 Mobile* 组件是否真的在产物里有定义等），压掉标识符会让
// 这些守卫全部失效。实测收益对比（同一份源码）：
//   不压缩        159.0 KB / gzip 40.9 / br 38.0
//   ws+syntax     133.5 KB / gzip 35.9 / br 33.7   ← 采用，标识符保留，测试照旧有效
//   full minify   121.2 KB / gzip 34.1 / br 32.1   （多省 1.8 KB，但要重写两处守卫）
// 需要排查时设 DSH_POCKET_CLIENT_NO_MINIFY=1 拿回完全可读的产物。
const noMinify = process.env.DSH_POCKET_CLIENT_NO_MINIFY === '1';
const minifyFlags = noMinify
  ? { minify: false }
  : { minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false };

const result = await build({
  entryPoints: [resolve(sourceDir, 'index.jsx')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: ['chrome100'],
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
  write: false,
  ...minifyFlags,
  legalComments: 'none',
});

const bundled = result.outputFiles?.[0]?.text;
if (!bundled) throw new Error('esbuild did not produce a client bundle');

const wrapped = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(loaderId)},
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    // The DSH client module system provides react as a module, never as a
    // global. esbuild keeps react external (see the build config above) and
    // its classic JSX transform emits bare React.createElement calls for the
    // mobile components (which import only specific hooks, not React itself), so
    // the bundle must bind React itself - otherwise every mobile component
    // crashes at render time with "ReferenceError: React is not defined".
    // 压缩不能把这一行优化掉：它必须留在事实使用点之前。
    var React = require("react");
${bundled}
    return module.exports;
  }
});
`;

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, wrapped, 'utf8');
console.log(`Wrote ${outputPath}`);
