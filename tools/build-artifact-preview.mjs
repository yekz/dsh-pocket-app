// 产物预览页渲染库打包：三个开源库 → 单文件 lib/artifact-preview-vendor.js（入库产物）。
// 与 client/build.mjs 同款思路：MuMu WebView 可能无外网，库必须随仓库离线可用。
// markdown-it（MIT）/ highlight.js（BSD-3）/ DOMPurify（Apache-2.0）的许可见各 node_modules 包。
import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const sourceDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(sourceDir, '..');
const outputPath = resolve(packageRoot, 'lib/artifact-preview-vendor.js');

const result = await build({
  entryPoints: [resolve(packageRoot, 'lib/artifact-preview-entry.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome90'],
  write: false,
  minify: true,
  legalComments: 'none',
});
const raw = result.outputFiles?.[0]?.text;
if (!raw) throw new Error('esbuild 未产出预览库 bundle');
// esbuild 压缩产物偶发行尾空格，git diff --check 会拦；入库前去掉，纯空白不影响语义。
const js = raw.replace(/[ \t]+$/gm, '');
await writeFile(outputPath, js, 'utf8');
console.log('Wrote ' + outputPath + ' (' + Buffer.byteLength(js) + ' bytes)');
