// SSOT 验收入口：仿 startkit verify_ssot.sh 的分层交付。
//   --check  生成物新鲜度 + 漂移棘轮（快）
//   --quick  再加契约守卫自证
//   默认      再加 npm run check 全量
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
const mode = argv.includes('--check') ? 'check' : (argv.includes('--quick') ? 'quick' : 'full');
const node = process.execPath;
let pass = 0;
let fail = 0;

function run(name, command, args) {
  const r = spawnSync(command, args, { stdio: 'inherit' });
  if (r.status === 0) pass += 1;
  else fail += 1;
  console.log(`[verify:ssot] ${r.status === 0 ? '✅' : '❌'} ${name}`);
}

console.log(`[verify:ssot] 模式=${mode}`);
run('生成物新鲜度', node, ['tools/gen-contracts.mjs', '--check']);
run('漂移棘轮', node, ['tools/audit-ssot.mjs', '--strict']);

if (mode !== 'check') {
  run('契约守卫自证', node, ['--test', 'test/guards/contract-freshness.test.js', 'test/guards/contract-guard-liveness.test.js', 'test/guards/contract-verify.test.js']);
}
if (mode === 'full') {
  run('全量总检', 'npm', ['run', 'check']);
}

console.log(`[verify:ssot] 通过 ${pass}，失败 ${fail}`);
if (fail > 0) process.exitCode = 1;
