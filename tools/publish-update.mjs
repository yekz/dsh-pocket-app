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
//
// 版本校验：manifest 的 version 来自 app/package.json。每个 dist/ 产物必须先证明
// 自己是这个版本，才允许写 update.json 和上传。APK 内嵌 assets/tauri.conf.json，
// 直接从 zip 里读；其它包由打包步骤在旁边写 <文件名>.version 标记。读不到版本就
// 拒绝发布——dist/ 里的旧 dmg 被当新版上传过，这是有记录的坑（发版流程 §1）。

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/**
 * 从 zip（APK 就是 zip）中央目录里取一个条目。只用 node 标准库，不引入 unzip 依赖。
 * 读不到就返回 null：调用方据此拒绝发布，而不是猜一个版本。
 */
export function readZipEntry(input, wanted) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  let eocd = -1;
  const floor = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= floor; i--) {
    if (buf.length - i >= 22 && buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) return null;

  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== CENTRAL_SIG) return null;
    const method = buf.readUInt16LE(pos + 10);
    const packedSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const local = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;
    if (name !== wanted) continue;
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== LOCAL_SIG) return null;
    const localNameLen = buf.readUInt16LE(local + 26);
    const localExtraLen = buf.readUInt16LE(local + 28);
    const start = local + 30 + localNameLen + localExtraLen;
    const packed = buf.subarray(start, start + packedSize);
    if (method === 8) return inflateRawSync(packed);
    if (method === 0) return Buffer.from(packed);
    return null;
  }
  return null;
}

/** 从 APK 里读 assets/tauri.conf.json 的 version；不是 APK / 读不到时返回 null。 */
export function apkVersion(input) {
  let conf;
  try {
    const raw = readZipEntry(input, 'assets/tauri.conf.json');
    if (!raw) return null;
    conf = JSON.parse(raw.toString('utf8'));
  } catch {
    return null;
  }
  return typeof conf?.version === 'string' && conf.version ? conf.version : null;
}

/** 单个产物的版本：APK 读内嵌配置，其它包读同目录的 <文件名>.version 标记。 */
export function artifactVersion(path, name) {
  if (String(name).endsWith('.apk')) return apkVersion(readFileSync(path));
  const stamp = `${path}.version`;
  if (!existsSync(stamp)) return null;
  const text = readFileSync(stamp, 'utf8').trim();
  return text || null;
}

/** 返回拒绝发布的原因列表；空数组表示所有产物都能证明自己就是 version。 */
export function verifyArtifactVersions(version, artifacts) {
  const problems = [];
  for (const { path, name } of artifacts) {
    const found = artifactVersion(path, name);
    if (found === null) {
      problems.push(`${name}：无法确认产物版本（APK 应有内嵌版本，其它包应附 ${name}.version），`
        + `拒绝把它当 ${version} 发布；请重打包或从 dist/ 移除旧包。`);
    } else if (found !== version) {
      problems.push(`${name}：产物版本 ${found} 与清单版本 ${version} 不一致，`
        + '拒绝发布；请重打包或从 dist/ 移除旧包。');
    }
  }
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  const dryRun = argv.includes('--dry-run');
  const notesIdx = argv.indexOf('--notes');
  const notes = notesIdx >= 0 ? String(argv[notesIdx + 1] ?? '') : '';

  const configPath = join(root, 'tools', 'publish-update.json');
  if (!existsSync(configPath)) {
    console.error(`缺少配置：${configPath}\n先复制 tools/publish-update.example.json 再按你的服务器改。`);
    return 2;
  }
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    console.error(`配置解析失败：${configPath}\n${error.message}`);
    return 2;
  }
  for (const key of ['sshTarget', 'remoteDir', 'publicBase']) {
    if (!cfg[key] || String(cfg[key]).includes('example.com')) {
      console.error(`配置项 ${key} 还没填（当前：${cfg[key] ?? '空'}）`);
      return 2;
    }
  }

  const pkg = JSON.parse(readFileSync(join(root, 'app', 'package.json'), 'utf8'));
  const version = pkg.version;
  const apkName = cfg.apkName || 'dsh-pocket-android-arm64.apk';
  const apkPath = join(root, 'dist', apkName);
  if (!existsSync(apkPath)) {
    console.error(`找不到 APK：${apkPath}\n先跑 npm --prefix app run android`);
    return 2;
  }
  const dmgName = 'dsh-pocket-macos-arm64.dmg';
  const dmgPath = join(root, 'dist', dmgName);
  const exeName = 'dsh-pocket-windows-x64-setup.exe';
  const exePath = join(root, 'dist', exeName);

  // 发布前先对版本：顺序无所谓，但必须在写 update.json 和任何 scp 之前。
  const artifacts = [{ name: apkName, path: apkPath }];
  if (existsSync(dmgPath)) artifacts.push({ name: dmgName, path: dmgPath });
  if (existsSync(exePath)) artifacts.push({ name: exeName, path: exePath });
  const problems = verifyArtifactVersions(version, artifacts);
  if (problems.length > 0) {
    console.error(`❌ 版本校验未通过，已取消发布（清单版本 ${version}）：`);
    for (const problem of problems) console.error(`  - ${problem}`);
    return 2;
  }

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
  return 0;
}

// import 只拿纯函数，绝不触发发布。symlink 场景下先 realpath 再比较。
if (process.argv[1]) {
  let invoked = false;
  try {
    invoked = import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    invoked = false;
  }
  if (invoked) process.exitCode = main();
}
