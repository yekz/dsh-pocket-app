// 工作区文件白名单：fileReadRoots 必须从宿主 workspaceRegistry 读出真实工作区根。
// 根因现场：用了不存在的服务名 workspaces，且只读 cwd/root 字段，
// 而宿主返回 Workspace.path，导致工作区内文件点击预览/下载被 403 path-outside-workspace。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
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
