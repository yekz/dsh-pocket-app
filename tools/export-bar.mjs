// 把 App 内置的底层注入脚本导出成 dist/pocket-bar.js —— 这份文件就是热更新的载荷。
//
// App 每次启动会从 https://dsh-pocket.chonghuo.vip/pocket-bar.js 拉一次，
// 只要新文件里还带着 __CSS__ / __HTML__ 占位符，就替换掉内置模板：
// 于是改底栏样式、胶囊文案、调试面板这类小调整，不用重新发 App。
//
// 用法：
//   node tools/export-bar.mjs          # 生成 dist/pocket-bar.js
//   node tools/export-bar.mjs --check  # 只校验能不能解析、产物是否完整

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const libRs = join(root, 'app/src-tauri/src/lib.rs');

const source = readFileSync(libRs, 'utf8');
const match = source.match(/const INJECT_JS: &str = r#"([\s\S]*?)"#;/);
if (!match) {
  console.error('没在 app/src-tauri/src/lib.rs 里找到 `const INJECT_JS: &str = r#"..."#;`');
  process.exit(1);
}

const script = match[1];
for (const marker of ['__CSS__', '__HTML__', '__PIN__', '__ORIGIN__']) {
  if (!script.includes(marker)) {
    console.error(`脚本缺少占位符 ${marker}，App 会拒绝加载这份热更新`);
    process.exit(1);
  }
}

const out = join(root, 'dist/pocket-bar.js');
if (!existsSync(dirname(out))) mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, script);

if (process.argv.includes('--check')) {
  new Function(script); // 语法错会直接抛
  console.log(`ok ${out} ${Buffer.byteLength(script)} bytes`);
} else {
  console.log(`wrote ${out} ${Buffer.byteLength(script)} bytes`);
}
