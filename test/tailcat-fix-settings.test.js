// H-7 / H-8：settings.json 原子写（同目录临时文件 + rename）与 0600 权限。
//
// 只读用例沿用 test/settings.test.js 的口径：文件权限位模拟用户手改，POSIX 才有效。
// 原子性用 inode 变化观测——原地截断写不会换 inode，rename 换上去的新文件一定会换。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, statSync, writeFileSync, chmodSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const posixOnly = { skip: process.platform === 'win32' };

function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'dshp-tailcat-fix-'));
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  return Promise.resolve(fn(home)).finally(() => {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  });
}

function seed(file, mode) {
  mkdirSync(dirname(file), { recursive: true });
  const raw = JSON.stringify({ lanEnabled: true, tailcatState: 'old-state' }, null, 2);
  writeFileSync(file, raw, { mode });
  chmodSync(file, mode);
  return raw;
}

function tempLeftovers(home) {
  return readdirSync(join(home, 'dsh-pocket')).filter((name) => name.includes('.tmp'));
}

test('H-8：已存在的 settings.json 权限为 0644 时，写入后收敛到 0600', posixOnly, () => withHome(async (home) => {
  const { settingsPath, setLanEnabled, tailcatState } = await import('../lib/settings.mjs');
  const file = settingsPath();
  seed(file, 0o644);

  setLanEnabled(false);

  assert.equal(statSync(file).mode & 0o777, 0o600, '既有文件写后必须 0600，不能只靠创建时的 mode');
  assert.equal(tailcatState(), 'old-state', '只改目标字段，其它字段保留');
}));

test('H-7：写设置用同目录临时文件 + rename，换 inode 而不是原地截断', posixOnly, () => withHome(async (home) => {
  const { settingsPath, setLanEnabled } = await import('../lib/settings.mjs');
  const file = settingsPath();
  seed(file, 0o600);
  const before = statSync(file).ino;

  setLanEnabled(false);

  assert.notEqual(statSync(file).ino, before, '原子替换应换 inode；原地写会保留 inode');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).lanEnabled, false, '新内容必须完整落盘');
  assert.deepEqual(tempLeftovers(home), [], '临时文件必须清理干净');
}));

test('H-7：目标文件只读时写入失败，旧内容与缓存都不被改写', posixOnly, () => withHome(async (home) => {
  const { settingsPath, setLanEnabled, lanEnabled } = await import('../lib/settings.mjs');
  const file = settingsPath();
  const raw = seed(file, 0o600);
  chmodSync(file, 0o400);

  assert.throws(() => setLanEnabled(false), /写入失败|write failed/, '写入失败必须报错');
  assert.equal(readFileSync(file, 'utf8'), raw, '原子写在失败时不能留下截断的半份文件');
  assert.equal(lanEnabled(), true, '缓存失效后旧值仍生效');
  assert.deepEqual(tempLeftovers(home), [], '失败路径也要清掉临时文件');
}));
