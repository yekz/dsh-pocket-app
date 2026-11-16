#!/usr/bin/env node
// 把各平台安装包与 update.json 发布到「明天見」服务器。
//
// 用法：
//   node tools/publish-update.mjs                     # 用 tools/publish-update.json 里的配置发布
//   node tools/publish-update.mjs --dry-run           # 只生成 update.json 与打印命令，不上传
//   node tools/publish-update.mjs --notes "修了顶栏"  # 写进 update.json 的 notes
//
// 配置（tools/publish-update.json，先照 tools/publish-update.example.json 复制一份）：
//   {
//     "sshTarget": "user@server",            // scp/ssh 的目标，走 ~/.ssh/config 里的别名也可以
//     "sshKey": "~/chonghuo.pem",            // 可选：私钥路径（不给就用 ssh-agent / 默认密钥）
//     "remoteDir": "/var/www/dsh-pocket",    // 服务器上放安装包与 update.json 的目录
//     "publicBase": "https://example.com/dsh-pocket", // App 访问用的公网前缀
//     "apkName": "dsh-pocket-android-arm64.apk"
//   }
//
// update.json 的字段是 App 端更新逻辑的契约：
//   { version, files: { android: {...}, macos: {...} }, notes, publishedAt }
//
// 顶层**不再**放 url/size/sha256：那组「单文件」字段是最早那版 App 的遗留兼容，
// 而且它永远只指向 Android APK。桌面端老 App 在 files 里找不到 macos 时会退回
// 顶层字段，拿 APK 的版本号弹「电脑端有安卓更新」——这个字段本身就是 bug 源头。
// 现在每个平台只在 files 里领自己的包；缺哪个平台的包，那个平台就不提示更新。
// 代价：只认顶层单文件的极老 Android App 不再收到更新提示（那版早该淘汰）。

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const notesIdx = argv.indexOf('--notes');
const notes = notesIdx >= 0 ? String(argv[notesIdx + 1] ?? '') : '';

const configPath = join(root, 'tools', 'publish-update.json');
if (!existsSync(configPath)) {
  console.error(`缺少配置：${configPath}\n先复制 tools/publish-update.example.json 再按你的服务器改。`);
  process.exit(2);
}
const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
for (const key of ['sshTarget', 'remoteDir', 'publicBase']) {
  if (!cfg[key] || String(cfg[key]).includes('example.com')) {
    console.error(`配置项 ${key} 还没填（当前：${cfg[key] ?? '空'}）`);
    process.exit(2);
  }
}

const pkg = JSON.parse(readFileSync(join(root, 'app', 'package.json'), 'utf8'));
const version = pkg.version;
const apkName = cfg.apkName || 'dsh-pocket-android-arm64.apk';
const apkPath = join(root, 'dist', apkName);
if (!existsSync(apkPath)) {
  console.error(`找不到 APK：${apkPath}\n先跑 npm --prefix app run android`);
  process.exit(2);
}
const dmgName = 'dsh-pocket-macos-arm64.dmg';
const dmgPath = join(root, 'dist', dmgName);
const exeName = 'dsh-pocket-windows-x64-setup.exe';
const exePath = join(root, 'dist', exeName);

const shaOf = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const base = String(cfg.publicBase).replace(/\/$/, '');

// 每个平台只领自己的产物；没有本平台的包时，新版 App 直接判定「无需更新」。
const files = {
  android: { url: `${base}/${apkName}?v=${version}`, size: statSync(apkPath).size, sha256: shaOf(apkPath) },
};
for (const [name, path, remoteName] of [['macos', dmgPath, dmgName], ['windows', exePath, exeName]]) {
  if (!existsSync(path)) continue;
  files[name] = { url: `${base}/${remoteName}?v=${version}`, size: statSync(path).size, sha256: shaOf(path) };
}
const manifest = { version, files, notes, publishedAt: new Date().toISOString() };

const manifestPath = join(root, 'dist', 'update.json');
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`版本 ${version} · 平台 ${Object.keys(files).join(', ')}`);
console.log(`APK sha256 ${files.android.sha256.slice(0, 16)}…`);
if (files.macos) console.log(`dmg sha256 ${files.macos.sha256.slice(0, 16)}…`);
if (files.windows) console.log(`exe sha256 ${files.windows.sha256.slice(0, 16)}…`);
console.log(manifestPath);

const target = `${cfg.sshTarget}:${String(cfg.remoteDir).replace(/\/$/, '')}/`;
const keyArgs = cfg.sshKey ? ['-i', String(cfg.sshKey).replace(/^~(?=\/)/, process.env.HOME ?? '~')] : [];
const push = (local, name) => {
  const cmd = ['scp', '-q', ...keyArgs, local, target + name];
  console.log(`$ ${cmd.join(' ')}`);
  if (!dryRun) execFileSync(cmd[0], cmd.slice(1), { stdio: 'inherit' });
};
const ensureDir = () => {
  const cmd = ['ssh', ...keyArgs, cfg.sshTarget, `mkdir -p '${String(cfg.remoteDir).replace(/'/g, "'\\''")}'`];
  console.log(`$ ${cmd.join(' ')}`);
  if (!dryRun) execFileSync(cmd[0], cmd.slice(1), { stdio: 'inherit' });
};
ensureDir();
push(apkPath, apkName);
if (files.macos) push(dmgPath, dmgName);
if (files.windows) push(exePath, exeName);
push(manifestPath, 'update.json');

console.log(dryRun ? '\n（dry-run，没有真的上传）' : '\n已上传。');
console.log(`App 里的更新清单：${base}/update.json`);
