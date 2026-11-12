#!/usr/bin/env node
// 把 Android APK 与 update.json 发布到「明天見」服务器。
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
//     "remoteDir": "/var/www/dsh-pocket",    // 服务器上放 apk 与 update.json 的目录
//     "publicBase": "https://example.com/dsh-pocket", // App 访问用的公网前缀
//     "apkName": "dsh-pocket-android-arm64.apk"
//   }
//
// update.json 的字段是 App 端更新逻辑的契约：
//   { version, url, size, sha256, notes, publishedAt }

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

const buf = readFileSync(apkPath);
const sha256 = createHash('sha256').update(buf).digest('hex');
const size = statSync(apkPath).size;
const base = String(cfg.publicBase).replace(/\/$/, '');
// 两种形状都写：顶层 url/size/sha256（老版本 App 只认这个，默认当安卓包），
// files.android（新版本 App 按平台挑产物，以后加 mac/windows 直接往里塞）。
const artifact = { url: `${base}/${apkName}?v=${version}`, size, sha256 };
const manifest = {
  version,
  ...artifact,
  files: { android: { ...artifact } },
  notes,
  publishedAt: new Date().toISOString(),
};

const manifestPath = join(root, 'dist', 'update.json');
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`版本 ${version} · ${(size / 1024 / 1024).toFixed(1)}MB · sha256 ${sha256.slice(0, 16)}…`);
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
push(manifestPath, 'update.json');

console.log(dryRun ? '\n（dry-run，没有真的上传）' : '\n已上传。');
console.log(`App 里的更新清单：${base}/update.json`);
