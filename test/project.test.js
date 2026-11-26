// 项目信息：把宿主 git 只读命令的输出折成右抽屉要画的那几行。
// 纯函数单测：所有命令输出都注入，不跑真实 git、不碰宿主。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { foldProject } from '../lib/project.mjs';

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
