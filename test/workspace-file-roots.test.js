// 工作区文件白名单：fileReadRoots 必须从宿主 workspaceRegistry 读出真实工作区根。
// 根因现场：用了不存在的服务名 workspaces，且只读 cwd/root 字段，
// 而宿主返回 Workspace.path，导致工作区内文件点击预览/下载被 403 path-outside-workspace。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileReadRoots, isFileReadAllowed } from '../lib/web-rpc.js';

test('工作区内文件进入 fileRead 白名单（workspaceRegistry.list 的 path 字段）', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-pocket-ws-'));
  try {
    await writeFile(path.join(root, 'ok.txt'), 'hello', 'utf8');
    const ctx = {
      get: (name) => name === 'workspaceRegistry'
        ? { list: () => [{ id: 'w1', title: '项目', path: root, sessionIds: [] }] }
        : null,
    };
    const roots = fileReadRoots(ctx, {});
    assert.ok(roots.includes(root), 'workspaceRegistry.list().path 必须进入白名单根');
    assert.equal(isFileReadAllowed(path.join(root, 'ok.txt'), roots), true, '工作区内文件应可读');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('workspaceRegistry 迟到挂载也能取到（不缓存 apply 期引用）', () => {
  let registry = null;
  const ctx = { get: (name) => (name === 'workspaceRegistry' ? registry : null) };
  assert.equal(fileReadRoots(ctx, {}).some((r) => r === '/late/workspace'), false);
  registry = { list: () => [{ path: '/late/workspace' }] };
  assert.equal(fileReadRoots(ctx, {}).includes('/late/workspace'), true,
    '服务晚于 apply 挂上后，下一次调用必须能读到根');
});

test('工作区外文件仍被拒（安全边界不放宽）', () => {
  const ctx = { get: (name) => name === 'workspaceRegistry' ? { list: () => [{ path: '/ws/a' }] } : null };
  const roots = fileReadRoots(ctx, {});
  assert.equal(isFileReadAllowed('/outside/secret.txt', roots), false, '工作区外文件必须拒绝');
});

test('根目录 realpath 命中缓存：第二次请求不再逐根做同步解析', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-pocket-realpath-'));
  try {
    let calls = 0;
    const countedRealpath = (p) => { calls += 1; return p; };
    const roots = [root, path.join(root, 'sub')];
    const opts = { realpath: countedRealpath };
    assert.equal(isFileReadAllowed(path.join(root, 'a.txt'), roots, opts), true);

    const first = calls;
    assert.equal(isFileReadAllowed(path.join(root, 'b.txt'), roots, opts), true);
    assert.equal(calls - first, 1, '两个根的 realpath 都应命中缓存，只解析目标文件一次');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('目标符号链接换指向后立刻按新目标判白名单（目标 realpath 不缓存）', { skip: process.platform === 'win32' }, async () => {
  const inside = await mkdtemp(path.join(tmpdir(), 'dsh-pocket-inside-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'dsh-pocket-outside-'));
  try {
    const ok = path.join(inside, 'ok.txt');
    const secret = path.join(outside, 'secret.txt');
    await writeFile(ok, 'ok', 'utf8');
    await writeFile(secret, 'secret', 'utf8');
    const link = path.join(inside, 'link.txt');
    await symlink(ok, link);
    assert.equal(isFileReadAllowed(link, [inside]), true);

    await rm(link);
    await symlink(secret, link);
    assert.equal(isFileReadAllowed(link, [inside]), false, '换指向后不能再读工作区外的文件');
  } finally {
    await rm(inside, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
