// desktop-media-adapter 守卫：桌面 clipboard.write / media.pick 平台适配层。
//
// 桌面壳用 navigator.clipboard.writeText 写纯文本，不用富内容 ClipboardItem。
// media.pick 接 Tauri dialog/fs 插件，只读单文件、原始字节上限 4 MB。
// tauri:dialog/tauri:fs 只在 desktop profile 文件声明，Android 不声明 Tauri 权限。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

const MAIN_JS = read('app/src/main.js');
const CARGO = read('app/src-tauri/Cargo.toml');
const TAURI_CONF = read('app/src-tauri/tauri.conf.json');
const CAP_DEFAULT = read('app/src-tauri/capabilities/default.json');
const CAP_DESKTOP = read('app/src-tauri/capabilities/desktop.json');
const ANDROID_SOURCES = [
  'app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/MainActivity.kt',
  'app/src-tauri/android/native/ChromeConfig.kt',
  'app/src-tauri/android/native/NativeCapabilities.kt',
];

// 找函数体：从声明处的 `{` 起做花括号配平，避免贪心正则吃掉后面的函数。
function functionBody(src, name) {
  const at = src.indexOf(name);
  assert.ok(at !== -1, '找不到 ' + name);
  const open = src.indexOf('{', at);
  assert.ok(open !== -1, name + ' 找不到函数体');
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1);
  }
  assert.fail(name + ' 函数体未闭合');
}

test('桌面没有 ClipboardItem 富内容写入路径', () => {
  assert.ok(!/ClipboardItem/.test(MAIN_JS), '桌面不应出现 ClipboardItem');
  const writeCalls = MAIN_JS.match(/navigator\.clipboard\.write\s*\(/g) || [];
  assert.equal(writeCalls.length, 0, '桌面不应调用 navigator.clipboard.write([...])');
});

test('clipboard.write 只用 navigator.clipboard.writeText(text)', () => {
  const body = functionBody(MAIN_JS, 'async function desktopWriteClipboard');
  assert.ok(body.includes('navigator.clipboard.writeText'), '复制必须走 writeText');
  assert.match(body, /writeText\(\s*value\s*\)/, 'writeText 参数必须是纯文本值');
  assert.match(body, /String\(\s*text/, '入参 text 先转成字符串再写入');
});

test('media.pick 接 Tauri dialog/fs 插件，只读单文件', () => {
  assert.ok(CARGO.includes('tauri-plugin-dialog'), 'Cargo.toml 缺 tauri-plugin-dialog');
  assert.ok(CARGO.includes('tauri-plugin-fs'), 'Cargo.toml 缺 tauri-plugin-fs');
  assert.ok(MAIN_JS.includes("from '@tauri-apps/plugin-dialog'"), 'main.js 缺 plugin-dialog 导入');
  assert.ok(MAIN_JS.includes("from '@tauri-apps/plugin-fs'"), 'main.js 缺 plugin-fs 导入');
  const body = functionBody(MAIN_JS, 'async function desktopPickMedia');
  assert.ok(/desktopDialogOpen\s*\(/.test(body), 'media.pick 必须调 dialog.open');
  assert.match(body, /multiple\s*:\s*false/, 'multiple 必须为 false，只选一个文件');
  assert.match(body, /directory\s*:\s*false/, 'directory 必须为 false，只选文件');
  assert.ok(/desktopFsReadFile\s*\(/.test(body), '必须用 plugin-fs 读文件');
  assert.match(body, /desktopFsReadFile\(\s*filePath\s*,/, '只读 filePath 本身，不拼路径、不写文件');
  assert.ok(!/\bwriteFile\b/.test(body), 'media.pick 不得写文件');
});

test('media.pick 拒绝大于 4 MB 的原始文件', () => {
  const body = functionBody(MAIN_JS, 'async function desktopPickMedia');
  assert.match(MAIN_JS, /DESKTOP_MEDIA_MAX_BYTES\s*=\s*4\s*\*\s*1024\s*\*\s*1024/, '上限按原始字节 4 MB 计算');
  assert.match(body, /bytes\.length\s*>/, '必须校验原始文件字节数（bytes.length 即磁盘字节）');
});

test('tauri:dialog/tauri:fs 只在 desktop profile 文件声明，Android 无 Tauri 权限', () => {
  // chrome-config.json 用 tauri:dialog/tauri:fs 作 capability 名；Tauri 权限用
  // dialog:/fs: 前缀。两者都只在 desktop profile 文件出现。
  for (const perm of ['dialog:default', 'fs:allow-read-file']) {
    assert.ok(CAP_DESKTOP.includes(perm), 'desktop.json 缺 ' + perm);
    assert.ok(!CAP_DEFAULT.includes(perm), 'default.json 不应含 ' + perm + '（桌面与安卓共用）');
    assert.ok(!TAURI_CONF.includes(perm), 'tauri.conf.json 不应含 ' + perm);
  }
  // Android 侧不得出现 Tauri 权限声明（dialog:/fs: 前缀）。chrome-config.json 作为
  // 壳行为配置保留 tauri:dialog/tauri:fs 的能力名字符串，那是配置，不是权限声明。
  for (const p of ANDROID_SOURCES) {
    const src = read(p);
    assert.ok(!/dialog:default/.test(src), p + ' 不应声明 dialog:default');
    assert.ok(!/fs:allow-read-file/.test(src), p + ' 不应声明 fs:allow-read-file');
  }
});
