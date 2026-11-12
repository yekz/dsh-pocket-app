// 只发底栏脚本的热更新（不发 App）：
//   node tools/publish-bar.mjs            # 导出 + 上传
//   node tools/publish-bar.mjs --dry-run  # 只导出、打印将要做什么
//
// 上传后用公开地址校验一遍内容确实换了（按 sha256 比），
// 免得出现「传了但 CDN/缓存还是旧的」这种假成功。

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cfgPath = join(root, 'tools/publish-update.json');
if (!existsSync(cfgPath)) {
  console.error('缺 tools/publish-update.json（里面是 sshTarget / sshKey / remoteDir / publicBase）');
  process.exit(1);
}
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
const dry = process.argv.includes('--dry-run');

const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', cwd: root });
const sshKey = cfg.sshKey ? cfg.sshKey.replace(/^~(?=\/)/, process.env.HOME) : null;
const sshArgs = sshKey ? ['-i', sshKey, '-o', 'StrictHostKeyChecking=accept-new'] : [];
const remoteDir = cfg.remoteDir;
const base = (cfg.publicBase || '').replace(/\/+$/, '');

run('node', ['tools/export-bar.mjs', '--check']);

const file = join(root, 'dist/pocket-bar.js');
const body = readFileSync(file);
const sha = createHash('sha256').update(body).digest('hex');

console.log(`\n准备上传 pocket-bar.js → ${cfg.sshTarget}:${remoteDir}/`);
console.log(`  ${body.length} bytes  sha256 ${sha.slice(0, 16)}…`);
if (dry) {
  console.log('\n--dry-run：到此为止');
  process.exit(0);
}

run('ssh', [...sshArgs, cfg.sshTarget, `mkdir -p ${remoteDir}`]);
run('scp', [...sshArgs, file, `${cfg.sshTarget}:${remoteDir}/pocket-bar.js`]);

const url = `${base}/pocket-bar.js?t=${Date.now()}`;
const res = await fetch(url);
if (!res.ok) {
  console.error(`\n上传后校验失败：GET ${url} → HTTP ${res.status}`);
  process.exit(1);
}
const got = createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex');
if (got !== sha) {
  console.error(`\n线上内容和本地不一致：线上 ${got.slice(0, 16)}… / 本地 ${sha.slice(0, 16)}…`);
  process.exit(1);
}
console.log(`\n已上线：${base}/pocket-bar.js`);
console.log('手机上杀掉 App 重开（或等下次页面加载）就会用新脚本，不用重装。');
