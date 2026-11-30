// fileRead 白名单（安全修复）：只允许读取 DSH 工作区 / 用户显式传入的工作目录内的文件。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { installPocketRpc, isFileReadAllowed } from '../lib/web-rpc.js';
import { POCKET_ENDPOINTS } from '../client/api.js';

/** 挂 RPC：workspaceRoot 注册成宿主工作区根（真实宿主一定有 workspaceRegistry，
 *  payload.cwd 只有落在已注册的根内才会并入白名单）。 */
function makeConn(workspaceRoot = null) {
  let handler = null;
  installPocketRpc({
    get: (name) => (workspaceRoot && name === 'workspaceRegistry'
      ? { list: () => [{ id: 'w1', path: workspaceRoot }] }
      : null),
    connection: { rpc: { handle: (_c, fn) => { handler = fn; return () => {}; } } },
  }, {
    service: {},
    log: { error() {}, warn() {} },
  });
  return (ep, payload) => handler(ep, payload);
}

test('fileRead：cwd 之外的文件被拒，cwd 内的文件可读', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-pocket-fr-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'dsh-pocket-out-'));
  try {
    await writeFile(path.join(root, 'ok.txt'), 'hello inside', 'utf8');
    await writeFile(path.join(outside, 'secret.txt'), 'secret outside', 'utf8');
    const read = makeConn(root);

    const good = await read(POCKET_ENDPOINTS.fileRead, { path: 'ok.txt', cwd: root });
    assert.equal(good.ok, true, 'cwd 内文件可读');
    assert.equal(good.value.content, 'hello inside');

    const bad = await read(POCKET_ENDPOINTS.fileRead, { path: path.join(outside, 'secret.txt'), cwd: root });
    assert.equal(bad.ok, false, 'cwd 外文件必须被拒');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('fileRead：../ 逃逸被拒', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-pocket-fr-'));
  try {
    await mkdir(path.join(root, 'sub'));
    await writeFile(path.join(root, 'secret.txt'), 'escape secret', 'utf8');
    const read = makeConn();

    const bad = await read(POCKET_ENDPOINTS.fileRead, { path: '../secret.txt', cwd: path.join(root, 'sub') });
    assert.equal(bad.ok, false, '../ 逃逸必须被拒');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('isFileReadAllowed：符号链接指向白名单外也被拒', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-pocket-fr-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'dsh-pocket-out-'));
  try {
    await writeFile(path.join(outside, 'secret.txt'), 'symlink secret', 'utf8');
    const { symlink } = await import('node:fs/promises');
    try {
      await symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
    } catch {
      // Windows 无开发者模式不能建符号链接：跳过该断言
      return;
    }
    assert.equal(isFileReadAllowed(path.join(root, 'link.txt'), [root]), false, '符号链接目标越界必须被拒');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
