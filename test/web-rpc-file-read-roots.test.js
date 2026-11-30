// fileRead 白名单：payload.cwd 不能自行扩大允许根（安全修复）。
//
// 现场：fileReadRoots 无条件把 payload.cwd 并入白名单根。请求方传 cwd:"/" 后，
// path.relative("/", 任意绝对路径) 都不是 ".."，isFileReadAllowed 一律判通过，
// 已鉴权的手机可读本机任意文本文件（≤ 4 MB）。
//
// 现行规则：payload.cwd 只有落在已信任的根之内（宿主 workspaceRegistry 注册的工作区、
// extraRoots、进程 cwd、pocket 状态目录）才并入白名单；否则忽略。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { installPocketRpc, fileReadRoots, isFileReadAllowed } from '../lib/web-rpc.js';
import { POCKET_ENDPOINTS } from '../client/api.js';

let handler = null;

/** 带单个已注册工作区根的宿主 ctx（真实宿主一定有 workspaceRegistry）。 */
function hostCtx(root) {
  return { get: (name) => (name === 'workspaceRegistry' ? { list: () => [{ id: 'w1', path: root }] } : null) };
}

/** 挂上 RPC 并返回直接调端点的小助手。 */
function install(ctx = {}) {
  handler = null;
  installPocketRpc({
    ...ctx,
    connection: { rpc: { handle: (_c, fn) => { handler = fn; return () => {}; } } },
  }, { service: {}, log: { error() {}, warn() {} } });
  return (endpoint, payload) => handler(endpoint, payload);
}

async function tempDir(prefix) {
  return mkdtemp(path.join(tmpdir(), prefix));
}

test('fileReadRoots 忽略文件系统根 cwd：工作区外文件仍被拒', async () => {
  const root = await tempDir('dsh-pocket-ws-');
  const outside = await tempDir('dsh-pocket-out-');
  try {
    const secret = path.join(outside, 'secret.txt');
    await writeFile(secret, 'secret', 'utf8');
    const ctx = hostCtx(root);
    for (const cwd of ['/', '/etc', path.parse(root).root]) {
      const roots = fileReadRoots(ctx, { cwd });
      assert.equal(isFileReadAllowed(secret, roots), false,
        `cwd=${cwd} 不得把白名单扩到文件系统根`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('fileReadRoots 忽略工作区外兄弟目录 cwd', async () => {
  const root = await tempDir('dsh-pocket-ws-');
  const outside = await tempDir('dsh-pocket-out-');
  try {
    const secret = path.join(outside, 'secret.txt');
    await writeFile(secret, 'secret', 'utf8');
    const roots = fileReadRoots(hostCtx(root), { cwd: outside });
    assert.equal(roots.includes(outside), false, '工作区外的 cwd 不得并入白名单根');
    assert.equal(isFileReadAllowed(secret, roots), false, '兄弟目录文件必须被拒');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('fileReadRoots 忽略已注册工作区的父目录 cwd', async () => {
  const root = await tempDir('dsh-pocket-ws-');
  try {
    const parent = path.dirname(root);
    const sibling = path.join(parent, 'dsh-pocket-sibling-secret.txt');
    const roots = fileReadRoots(hostCtx(root), { cwd: parent });
    assert.equal(isFileReadAllowed(sibling, roots), false,
      '工作区父目录 cwd 不得让工作区外的兄弟文件通过');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('fileRead 端点：cwd 传文件系统根时读工作区外文件被拒', async () => {
  const root = await tempDir('dsh-pocket-ws-');
  const outside = await tempDir('dsh-pocket-out-');
  try {
    const secret = path.join(outside, 'secret.txt');
    await writeFile(secret, 'secret', 'utf8');
    const read = install(hostCtx(root));
    for (const cwd of ['/', '/etc', path.parse(root).root]) {
      const res = await read(POCKET_ENDPOINTS.fileRead, { path: secret, cwd });
      assert.equal(res.ok, false, `cwd=${cwd} 不得放行工作区外文件`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('fileRead 端点：cwd 指向工作区外兄弟目录时被拒', async () => {
  const root = await tempDir('dsh-pocket-ws-');
  const outside = await tempDir('dsh-pocket-out-');
  try {
    const secret = path.join(outside, 'secret.txt');
    await writeFile(secret, 'secret', 'utf8');
    const read = install(hostCtx(root));
    const res = await read(POCKET_ENDPOINTS.fileRead, { path: secret, cwd: outside });
    assert.equal(res.ok, false, 'cwd 指向兄弟目录时不得读该目录文件');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('fileRead 端点：工作区根 cwd + 相对路径仍可读（App 预览不回归）', async () => {
  const root = await tempDir('dsh-pocket-ws-');
  try {
    await writeFile(path.join(root, 'ok.txt'), 'hello inside', 'utf8');
    const read = install(hostCtx(root));
    const res = await read(POCKET_ENDPOINTS.fileRead, { path: 'ok.txt', cwd: root });
    assert.equal(res.ok, true, '工作区内文件必须仍可预览');
    assert.equal(res.value.content, 'hello inside');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('fileRead 端点：工作区内子目录 cwd 仍可读', async () => {
  const root = await tempDir('dsh-pocket-ws-');
  try {
    await mkdir(path.join(root, 'sub'));
    await writeFile(path.join(root, 'sub', 'inner.txt'), 'inner', 'utf8');
    const read = install(hostCtx(root));
    const res = await read(POCKET_ENDPOINTS.fileRead, { path: 'inner.txt', cwd: path.join(root, 'sub') });
    assert.equal(res.ok, true, '工作区子目录内的文件必须仍可预览');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('fileRead 端点：cwd 与进程 cwd 相同时仍放行', async () => {
  const read = install();
  const res = await read(POCKET_ENDPOINTS.fileRead, { path: 'package.json', cwd: process.cwd() });
  assert.equal(res.ok, true, '与进程 cwd 相同的 cwd 必须仍放行');
});
