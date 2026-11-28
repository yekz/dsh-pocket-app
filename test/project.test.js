// 项目信息：把宿主 git 只读命令的输出折成右抽屉要画的那几行。
// 纯函数单测：所有命令输出都注入，不跑真实 git、不碰宿主。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { foldProject, foldGitStatus, emptyProject } from '../lib/project.mjs';

test('主工作树 + 普通分支：branch 取分支名，linked 为 false', () => {
  const cwd = '/repo/sub';
  const got = foldProject({
    cwd,
    branch: 'main\n',
    sha: '63defbc\n',
    toplevel: '/repo\n',
    gitDir: '/repo/.git\n',
    commonDir: '/repo/.git\n',
  });
  assert.deepEqual(got, {
    cwd,
    branch: 'main',
    detached: false,
    worktreePath: '/repo',
    linked: false,
    error: '',
    git: { staged: [], changed: [], truncated: false, error: '' },
  });
});

test('游离 HEAD：branch 取短提交号并标 detached', () => {
  const got = foldProject({
    cwd: '/wt',
    branch: 'HEAD\n',
    sha: 'af630c9\n',
    toplevel: '/wt\n',
    gitDir: '/main/.git/worktrees/wt\n',
    commonDir: '/main/.git\n',
  });
  assert.equal(got.branch, 'af630c9');
  assert.equal(got.detached, true);
  assert.equal(got.linked, true);
});

test('关联工作树：gitDir 与 commonDir 不同即 linked', () => {
  const got = foldProject({
    cwd: '/main/feature-x',
    branch: 'feature/x\n',
    sha: '114a097\n',
    toplevel: '/main/feature-x\n',
    gitDir: '/main/.git/worktrees/feature-x\n',
    commonDir: '/main/.git\n',
  });
  assert.equal(got.linked, true);
  assert.equal(got.worktreePath, '/main/feature-x');
});

test('相对 commonDir 按 cwd 解析后再比，避免误判成关联工作树', () => {
  const got = foldProject({
    cwd: '/repo',
    branch: 'main\n',
    sha: 'abc1234\n',
    toplevel: '/repo\n',
    gitDir: '.git\n',
    commonDir: '.git\n',
  });
  assert.equal(got.linked, false);
});

test('错误优先：有 error 时其余字段清空，抽屉只画错误行', () => {
  const got = foldProject({
    cwd: '/repo',
    branch: 'main\n',
    toplevel: '/repo\n',
    gitDir: '/repo/.git\n',
    commonDir: '/repo/.git\n',
    error: '不是 git 仓库',
  });
  assert.equal(got.error, '不是 git 仓库');
  assert.equal(got.branch, '');
  assert.equal(got.worktreePath, '');
  assert.equal(got.cwd, '');
});

test('cwd 与 toplevel 缺失时给空串，不抛异常', () => {
  const got = foldProject({});
  assert.equal(got.cwd, '');
  assert.equal(got.worktreePath, '');
  assert.equal(got.branch, '');
});

test('绝对路径判定不受路径分隔符影响', () => {
  const resolved = path.resolve('/a', './.git');
  assert.equal(resolved, '/a/.git');
});

test('porcelain -z：X 进 staged、Y 进 changed，未跟踪只进 changed', () => {
  const got = foldGitStatus('M  a.txt\0 M b.txt\0?? c.txt\0AM d.txt\0');
  assert.deepEqual(got.staged, [
    { path: 'a.txt', code: 'M' },
    { path: 'd.txt', code: 'A' },
  ]);
  assert.deepEqual(got.changed, [
    { path: 'b.txt', code: 'M' },
    { path: 'c.txt', code: '?' },
    { path: 'd.txt', code: 'M' },
  ]);
  assert.equal(got.truncated, false);
  assert.equal(got.error, '');
});

test('porcelain -z：忽略文件不列，坏记录跳过不抛', () => {
  const got = foldGitStatus('!! ignored.log\0bad\0M  ok.txt\0');
  assert.deepEqual(got.staged, [{ path: 'ok.txt', code: 'M' }]);
  assert.deepEqual(got.changed, []);
});

test('porcelain -z：每组超过 50 条时截断并置 truncated', () => {
  const staged = Array.from({ length: 51 }, (_, i) => `M  s${i}.txt`).join('\0');
  const changed = Array.from({ length: 51 }, (_, i) => ` M c${i}.txt`).join('\0');
  const got = foldGitStatus(staged + '\0' + changed);
  assert.equal(got.staged.length, 50);
  assert.equal(got.changed.length, 50);
  assert.equal(got.truncated, true);
});

test('Git 状态取数失败：空列表 + 错误说明，不清空其它字段', () => {
  const got = foldGitStatus('M  a.txt', '读取 Git 状态失败');
  assert.deepEqual(got.staged, []);
  assert.deepEqual(got.changed, []);
  assert.equal(got.error, '读取 Git 状态失败');
});

test('foldProject 把 Git 文件坐标补成绝对路径与文件名', () => {
  const got = foldProject({
    cwd: '/repo/sub',
    branch: 'main\n',
    sha: '63defbc\n',
    toplevel: '/repo\n',
    gitDir: '/repo/.git\n',
    commonDir: '/repo/.git\n',
    status: 'M  src/a.js\0 M docs/b.md\0',
  });
  assert.equal(got.git.staged[0].abs, path.join('/repo/sub', 'src/a.js'));
  assert.equal(got.git.staged[0].display, 'a.js');
  assert.equal(got.git.changed[0].abs, path.join('/repo/sub', 'docs/b.md'));
  assert.equal(got.git.changed[0].display, 'b.md');
});

test('emptyProject 给完整 Git 字段，Kotlin 解析不必猜', () => {
  assert.deepEqual(emptyProject('还没有打开会话').git, {
    staged: [], changed: [], truncated: false, error: '',
  });
});
