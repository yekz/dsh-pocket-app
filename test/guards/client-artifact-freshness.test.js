// 入库产物守卫：client/client.js 必须和 client/index.jsx 用 build.mjs 的同款参数重建结果逐字节一致。
//
// npm run check 只查两个关键子串，无法发现「源码改了但忘了重新打包」。
// 这里在内存里重建一次，比对 sha256；测试不写文件，也不替别人打包。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../..', import.meta.url));
const sourceDir = resolve(root, 'client');
const outputPath = resolve(sourceDir, 'client.js');

async function rebuild() {
  const loaderId = process.env.DSH_POCKET_CLIENT_ID ?? 'dsh-pocket-plugin';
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

  // 与 client/build.mjs 的包装模板逐字对齐；改动这里必须同步改 build.mjs。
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
  return wrapped;
}

test('client/client.js 与源码重建结果逐字节一致', async () => {
  const onDisk = await readFile(outputPath);
  const rebuilt = Buffer.from(await rebuild(), 'utf8');
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  assert.equal(
    sha(onDisk),
    sha(rebuilt),
    `client/client.js 已过期：磁盘 ${sha(onDisk)}，重建 ${sha(rebuilt)}。跑 node client/build.mjs 后一起提交`,
  );
});

test('语法扫描覆盖唯一入库的 JSX 源码', async () => {
  const { syntaxErrors } = await import('../../tools/check.mjs');
  const jsx = resolve(dirname(outputPath), 'index.jsx');
  assert.deepEqual(syntaxErrors([jsx]), [], 'client/index.jsx 必须能用 jsx loader 解析');
});
