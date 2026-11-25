// 验收入口必须可用：--check 档不跑全量测试，也要给出可核读数。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('verify:ssot --check 档通过并输出生成物与审计读数', () => {
  const r = spawnSync(process.execPath, ['tools/verify-ssot.mjs', '--check'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /contract: 三端生成物与契约源一致/);
  assert.match(r.stdout, /audit: 已知/);
});
