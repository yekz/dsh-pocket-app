// M-39 回归：`--pin` 不能把下一个以 '-' 开头的 token 当密码吞掉。
// 旧行为下 `--pin --public` 会把 '--public' 变成 8 位 "密码"（刚好过长度门槛），
// 同时公网模式被静默关掉。这里同时测纯 parseArgs 与 CLI 退出码。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, '..', 'bin', 'dsh-pocket.mjs');

test('M-39：--pin 后面跟 --public 必须报「缺少值」，不能把 flag 当密码', async () => {
  const { parseArgs } = await import('../bin/dsh-pocket.mjs');
  assert.throws(() => parseArgs(['--pin', '--public']), (err) => {
    assert.match(String(err.message), /--pin/);
    assert.match(String(err.message), /缺少值/);
    return true;
  });
  assert.throws(() => parseArgs(['--pin', '--host', '127.0.0.1']), /缺少值/);
  assert.throws(() => parseArgs(['--pin']), /缺少值/);
});

test('M-39：合法的 --pin 值仍然生效，且不吞掉后面的 --public', async () => {
  const { parseArgs } = await import('../bin/dsh-pocket.mjs');
  const args = parseArgs(['--pin', 'hunter2!', '--public']);
  assert.equal(args.pin, 'hunter2!');
  assert.equal(args.public, true);
});

test('M-39：CLI 遇到 --pin --public 在启动前退出 1，并写出缺失值提示', async () => {
  // 加 --help 只是为了不让有缺陷的版本真的起服务挂住测试：
  // 旧代码会把 --public 吞成密码后打印帮助并 exit 0；修好后应先报缺失值 exit 1。
  await assert.rejects(
    () => execFileAsync(process.execPath, [cliPath, '--pin', '--public', '--help']),
    (err) => {
      assert.equal(err.code, 1);
      assert.match(String(err.stderr), /--pin/);
      assert.match(String(err.stderr), /缺少值/);
      return true;
    },
  );
});
