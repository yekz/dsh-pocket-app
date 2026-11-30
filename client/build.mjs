// dsh-pocket 网页客户端打包：client/index.jsx → client/client.js
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const sourceDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(sourceDir, '..');
const outputPath = resolve(packageRoot, 'client/client.js');
const loaderId = process.env.DSH_POCKET_CLIENT_ID ?? 'dsh-pocket-plugin';
// 默认压缩：产物随插件分发、被每个 DSH 页面加载，不是调试用中间件。
// 这里只压空白与语法、不压标识符：仓库的契约测试直接对产物做文本断言
// （mobile.css.ts 的 MOBILE_CSS 模板、mobile-apply 引用的 Mobile* 组件是否真的在
// 产物里有定义等），压掉标识符会让这些守卫失效。全量压缩还能再省一点体积，
// 但需要重写守卫，当前不采用。
// 排查时设 DSH_POCKET_CLIENT_NO_MINIFY=1 拿回完全可读的产物。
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
