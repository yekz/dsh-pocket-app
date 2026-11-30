// 项目信息：把宿主 git 只读命令的输出折成右抽屉要画的那几行。
// 纯函数单测：所有命令输出都注入，不跑真实 git、不碰宿主。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { foldProject, foldGitStatus, foldNumstat, emptyProject, createProjectSource } from '../lib/project.mjs';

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
    git: { staged: [], changed: [], truncated: false, additions: 0, deletions: 0, error: '' },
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
  assert.equal(resolved, path.resolve('/a/.git'));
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
    status: 'M  sub/src/a.js\0 M sub/docs/b.md\0 M outside.txt\0',
  });
  assert.equal(got.git.staged[0].path, 'src/a.js');
  assert.equal(got.git.staged[0].abs, path.resolve('/repo/sub', 'src/a.js'));
  assert.equal(got.git.staged[0].display, 'a.js');
  assert.equal(got.git.changed[0].path, 'docs/b.md');
  assert.equal(got.git.changed[0].abs, path.resolve('/repo/sub', 'docs/b.md'));
  assert.equal(got.git.changed[0].display, 'b.md');
  assert.equal(got.git.staged.length + got.git.changed.length, 2, 'cwd 外的文件不列');
});

test('foldProject：逐文件增删行附到 git 项，路径按 cwd 换算', () => {
  const got = foldProject({
    cwd: '/repo/sub',
    toplevel: '/repo\n',
    gitDir: '/repo/.git\n',
    commonDir: '/repo/.git\n',
    status: ' M sub/a.js\0M  sub/b.js\0?? sub/new.js\0',
    numstat: '5\t2\tsub/a.js\n3\t0\tsub/b.js\n-\t-\tsub/bin.png\n',
  });
  const changedA = got.git.changed.find((f) => f.path === 'a.js');
  assert.deepEqual({ added: changedA.added, deleted: changedA.deleted }, { added: 5, deleted: 2 });
  const stagedB = got.git.staged.find((f) => f.path === 'b.js');
  assert.deepEqual({ added: stagedB.added, deleted: stagedB.deleted }, { added: 3, deleted: 0 });
  const untracked = got.git.changed.find((f) => f.path === 'new.js');
  assert.deepEqual({ added: untracked.added, deleted: untracked.deleted }, { added: 0, deleted: 0 });
});

test('emptyProject 给完整 Git 字段，Kotlin 解析不必猜', () => {
  assert.deepEqual(emptyProject('还没有打开会话').git, {
    staged: [], changed: [], truncated: false, additions: 0, deletions: 0, error: '',
  });
});

test('foldNumstat：按 HEAD 合计增删行，跳过坏行', () => {
  const got = foldNumstat('12\t3\tsrc/a.js\n-\t-\tbinary.png\n4\t0\tsrc/b.js\nnoise\n');
  assert.deepEqual(got, { additions: 16, deletions: 3 });
});

/** 真实 git 仓库：不注入命令输出，直接跑 git，拦住「命令参数非法」这类盲区。 */
function makeGitRepo() {
  const root = mkdtempSync(path.join(tmpdir(), 'pocket-git-'));
  const sub = path.join(root, 'sub');
  mkdirSync(sub);
  writeFileSync(path.join(sub, 'a.txt'), 'a\n');
  writeFileSync(path.join(root, 'outside.txt'), 'o\n');
  const git = (cwd, args) => execFileSync(
    'git', ['-c', 'user.email=a@b', '-c', 'user.name=x', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  git(root, ['init', '-q']);
  git(root, ['add', '.']);
  git(root, ['commit', '-qm', 'init']);
  return { root, sub, git };
}

test('真实 git 仓库：loadProject 取到 staged / changed，路径相对会话 cwd', async () => {
  const { root, sub, git } = makeGitRepo();
  try {
    writeFileSync(path.join(sub, 'a.txt'), 'a\nstaged\n');
    git(sub, ['add', 'a.txt']);
    writeFileSync(path.join(sub, 'a.txt'), 'a\nstaged\nworktree\n');
    writeFileSync(path.join(root, 'outside.txt'), 'o\noutside cwd\n');
    const warns = [];
    const source = createProjectSource({
      listSummaries: async () => [{ sessionId: 's1', cwd: sub }],
      log: { warn: (m) => warns.push(m) },
    });
    const got = await source.loadProject('s1');
    assert.equal(got.error, '', warns.join('\n'));
    assert.equal(got.git.error, '', warns.join('\n'));
    assert.deepEqual(got.git.staged.map((r) => r.path), ['a.txt']);
    assert.deepEqual(got.git.changed.map((r) => r.path), ['a.txt']);
    assert.equal(got.git.staged[0].abs, path.join(sub, 'a.txt'));
    assert.equal(got.git.changed[0].abs, path.join(sub, 'a.txt'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** 假 git 执行器：记录每条命令的 cwd，返回对应 stdout，不跑真实 git。 */
function fakeGitRunner(outputByArg) {
  const calls = [];
  const runGit = async (cwd, args) => {
    calls.push({ cwd, args: [...args] });
    return outputByArg[args[1] ?? args[0]] ?? '';
  };
  return { runGit, calls };
}

const MAIN_GIT_OUTPUT = {
  '--abbrev-ref': 'main\n',
  '--short': 'abc1234\n',
  '--show-toplevel': '/repo\n',
  '--absolute-git-dir': '/repo/.git\n',
  '--git-common-dir': '/repo/.git\n',
  '--numstat': '13\t2\tsrc/a.js\n',
};

test('关联工作树会话：workingDirectory 投影优先，git 命令都跑在工作树里', async () => {
  const wt = '/repo/.agents/worktrees/feature-x';
  const { runGit, calls } = fakeGitRunner({
    ...MAIN_GIT_OUTPUT,
    '--abbrev-ref': 'feature/x\n',
    '--show-toplevel': `${wt}\n`,
    '--absolute-git-dir': '/repo/.git/worktrees/feature-x\n',
  });
  const source = createProjectSource({
    listSummaries: async () => [{ sessionId: 's1', cwd: '/repo' }],
    readWorkingDirectory: async (sid) => (sid === 's1' ? wt : ''),
    dirExists: (p) => p === wt,
    runGit,
  });
  const got = await source.loadProject('s1');
  assert.equal(got.error, '');
  assert.equal(got.cwd, wt, '真实 cwd 取投影，不是会话身份里的工作区根');
  assert.equal(got.branch, 'feature/x');
  assert.equal(got.linked, true);
  assert.equal(got.worktreePath, wt);
  assert.deepEqual(
    { additions: got.git.additions, deletions: got.git.deletions },
    { additions: 13, deletions: 2 },
  );
  assert.ok(calls.length > 0, 'git 命令确实发出');
  assert.ok(calls.every((c) => c.cwd === wt), `所有 git 命令都在工作树里跑：${JSON.stringify(calls)}`);
});

test('投影为空时回退会话列表 cwd', async () => {
  const { runGit } = fakeGitRunner(MAIN_GIT_OUTPUT);
  const source = createProjectSource({
    listSummaries: async () => [{ sessionId: 's1', cwd: '/repo' }],
    readWorkingDirectory: async () => null,
    runGit,
  });
  const got = await source.loadProject('s1');
  assert.equal(got.cwd, '/repo');
  assert.equal(got.linked, false);
});

test('投影指向已删除的工作树时回退会话列表 cwd', async () => {
  const { runGit } = fakeGitRunner(MAIN_GIT_OUTPUT);
  const source = createProjectSource({
    listSummaries: async () => [{ sessionId: 's1', cwd: '/repo' }],
    readWorkingDirectory: async () => '/repo/.agents/worktrees/already-gone',
    runGit,
  });
  const got = await source.loadProject('s1');
  assert.equal(got.cwd, '/repo', '失效的工作树路径不能顶掉可用的会话 cwd');
  assert.equal(got.linked, false);
});
