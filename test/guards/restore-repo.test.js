// 仓库自愈脚本的判定逻辑。
// 脚本本身动文件系统，但两条核心判断是纯函数，先在这里钉死行为。
// 背景：docs/CHANGE_CHECKLIST-PITFALLS.md 5.17（.git 与整仓被插件更新清空）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyPointer, assessStatus } from '../../tools/restore-repo.mjs';

test('.git 不存在判为 missing', () => {
  assert.equal(classifyPointer({ exists: false }).kind, 'missing');
});

test('.git 是真目录判为 directory，提示防清空失效', () => {
  assert.equal(classifyPointer({ exists: true, isDirectory: true }).kind, 'directory');
});

test('gitdir 指针能取出仓外库路径', () => {
  const result = classifyPointer({ exists: true, isDirectory: false, text: 'gitdir: E:/git-meta/dsh-pocket.git' });
  assert.equal(result.kind, 'pointer');
  assert.equal(result.gitdir, 'E:/git-meta/dsh-pocket.git');
});

test('指针容忍行尾空白与换行', () => {
  const result = classifyPointer({ exists: true, isDirectory: false, text: 'gitdir:  E:/git-meta/dsh-pocket.git\n' });
  assert.equal(result.gitdir, 'E:/git-meta/dsh-pocket.git');
});

test('内容不是指针时判为 foreign 并回带原文供人排查', () => {
  const result = classifyPointer({ exists: true, isDirectory: false, text: 'ref: refs/heads/main' });
  assert.equal(result.kind, 'foreign');
  assert.match(result.text, /refs\/heads\/main/);
});

test('少量改动不算被清空', () => {
  const result = assessStatus(' M lib/index.js\n?? tools/restore-repo.mjs\n');
  assert.equal(result.lines.length, 2);
  assert.equal(result.looksWiped, false);
});

test('整批 tracked 文件消失判为被清空', () => {
  const rows = Array.from({ length: 28 }, (_, i) => ` D app/src/file${i}.kt`).join('\n');
  const result = assessStatus(rows);
  assert.equal(result.deleted, 28);
  assert.equal(result.looksWiped, true);
});

test('恰好 20 个删除不触发（阈值是大于 20）', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ` D app/src/file${i}.kt`).join('\n');
  assert.equal(assessStatus(rows).looksWiped, false);
});

test('21 个删除触发', () => {
  const rows = Array.from({ length: 21 }, (_, i) => ` D app/src/file${i}.kt`).join('\n');
  assert.equal(assessStatus(rows).looksWiped, true);
});

test('未跟踪与修改行不计入删除数', () => {
  const result = assessStatus('?? a.js\n M b.js\nA  c.js\n');
  assert.equal(result.deleted, 0);
  assert.equal(result.looksWiped, false);
});

test('空输入不崩', () => {
  assert.deepEqual(assessStatus(''), { lines: [], deleted: 0, looksWiped: false });
  assert.deepEqual(assessStatus(null), { lines: [], deleted: 0, looksWiped: false });
});
