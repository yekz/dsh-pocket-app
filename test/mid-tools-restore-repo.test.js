// M-37 回归：restore-repo --repair 只补回 deleted 路径，不许用 `git checkout -f HEAD -- .`
// 把用户的未提交改动一起冲掉。第一条测纯解析，第二条起真的仓外 gitdir 跑 CLI。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'tools', 'restore-repo.mjs');

test('M-37：deletedPaths 只取工作区删除行，保留含空格的文件名，忽略改动行', async () => {
  const mod = await import('../tools/restore-repo.mjs');
  assert.equal(typeof mod.deletedPaths, 'function', 'restore-repo 应导出 deletedPaths 供守卫与复用');
  assert.deepEqual(
    mod.deletedPaths([
      ' D gone.txt',
      ' M kept.txt',
      '?? new.txt',
      ' D spaced name.txt',
      'D  staged-deletion.txt',
      '',
    ]),
    ['gone.txt', 'spaced name.txt'],
  );
});

test('M-37：--repair 补回被删文件时，未提交的其它文件改动必须原样保留', () => {
  const base = mkdtempSync(join(tmpdir(), 'mid-tools-restore-'));
  const repo = join(base, 'repo');
  const meta = join(base, 'meta');
  const lost = [];
  try {
    mkdirSync(join(repo, 'tools'), { recursive: true });
    copyFileSync(script, join(repo, 'tools', 'restore-repo.mjs'));

    const git = (args) => execFileSync('git', args, {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    git(['init', '-q']);
    git(['config', 'user.email', 'test@example.invalid']);
    git(['config', 'user.name', 'test']);

    // 24 个删除行触发脚本的 looksWiped 门槛（>20），才会真的走修复分支。
    for (let i = 0; i < 24; i++) {
      const name = `lost-${String(i).padStart(2, '0')}.txt`;
      writeFileSync(join(repo, name), `original ${i}\n`);
      lost.push(name);
    }
    writeFileSync(join(repo, 'keep.txt'), 'committed\n');
    git(['add', '.']);
    git(['commit', '-q', '-m', 'base']);

    // 把 git 元数据移到工作区外，只留仓外指针：这正是脚本要自愈的形态。
    renameSync(join(repo, '.git'), meta);
    writeFileSync(join(repo, '.git'), `gitdir: ${meta}`);

    // 模拟被清空：整批删除 + 一处未提交编辑。
    for (const name of lost) rmSync(join(repo, name));
    writeFileSync(join(repo, 'keep.txt'), 'uncommitted local edit\n');

    execFileSync(process.execPath, [join(repo, 'tools', 'restore-repo.mjs'), '--repair'], {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });

    for (const name of lost) {
      assert.equal(existsSync(join(repo, name)), true, `${name} 应从 HEAD 补回`);
    }
    assert.equal(
      readFileSync(join(repo, 'keep.txt'), 'utf8'),
      'uncommitted local edit\n',
      '未被删的文件不能因为 checkout -f HEAD -- . 被回滚',
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
