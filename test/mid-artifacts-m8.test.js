// M-8 审计回归：交付产物的父目录进了 fileReadRoots 后，同目录兄弟文件也会被放行下载。
// 下载端点必须只放行产物清单里的精确文件，APK 等交付文件本身仍可下载。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createArtifactsHub, createFileDownloadHandler } from '../lib/artifacts.mjs';
import { fileReadRoots, isFileReadAllowed } from '../lib/web-rpc.js';

function fakeReq(url) {
  const req = { url, method: 'GET', headers: {} };
  return req;
}

function fakeRes() {
  const res = {
    code: null,
    written: '',
    writeHead(code) { this.code = code; return this; },
    write(chunk) { this.written += String(chunk); return true; },
    end(chunk) { if (chunk) this.written += String(chunk); return this; },
  };
  return res;
}

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'mid-m8-'));
  const deliverable = path.join(dir, 'dist', 'app.apk');
  const sibling = path.join(dir, 'dist', 'secrets.txt');
  mkdirSync(path.dirname(deliverable), { recursive: true });
  writeFileSync(deliverable, 'APK_BODY');
  writeFileSync(sibling, 'SIBLING_SECRET');
  const hub = createArtifactsHub({
    loadEvents: async () => [{
      type: 'deliverables/presented',
      seq: 1,
      data: { turn: 1, files: [{ path: deliverable }] },
    }],
    loadChangesSummary: async () => null,
    now: () => 1_000,
  });
  return { dir, deliverable, sibling, hub };
}

async function handlerFor(hub) {
  await hub.snapshot('m8');
  // 复现真实接线：父目录来自 getWorkspaceRoots，和 lib/index.js 的 isAllowed 同源。
  const extraRoots = hub.getWorkspaceRoots();
  return createFileDownloadHandler({
    isAllowed: (abs) => isFileReadAllowed(abs, fileReadRoots({}, {}, extraRoots)),
  });
}

test('M-8：交付文件父目录下的兄弟文件不得下载', async () => {
  const { sibling, hub } = setup();
  try {
    const handler = await handlerFor(hub);
    const res = fakeRes();
    await handler(fakeReq('/__dsh-pocket/file?path=' + encodeURIComponent(sibling)), res);
    assert.equal(res.code, 403, '兄弟文件不在产物清单内，必须回 403 而不是读正文');
    assert.ok(!res.written.includes('SIBLING_SECRET'), '响应不得泄露兄弟文件内容');
  } finally {
    hub.stop();
  }
});

test('M-8：会话工作区内的兄弟文件仍可下载，收窄只针对交付父目录', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mid-m8-ws-'));
  const cwd = path.join(dir, 'workspace');
  const listed = path.join(cwd, 'a.md');
  const sibling = path.join(cwd, 'b.md');
  mkdirSync(cwd, { recursive: true });
  writeFileSync(listed, 'LISTED');
  writeFileSync(sibling, 'WORKSPACE_SIBLING');
  const hub = createArtifactsHub({
    loadEvents: async () => [{
      type: 'event',
      event: { type: 'workspace/changes', seq: 2, data: { turn: 1 } },
    }],
    loadChangesSummary: async () => ({
      cwd,
      files: [{ path: 'a.md', display: 'a.md', added: 1, deleted: 0 }],
    }),
    now: () => 1_000,
  });
  try {
    const handler = await handlerFor(hub);
    const res = fakeRes();
    await handler(fakeReq('/__dsh-pocket/file?path=' + encodeURIComponent(sibling)), res);
    assert.equal(res.code, 200, '工作区内的改动文件不受交付精确校验影响');
    assert.ok(res.written.includes('WORKSPACE_SIBLING'), '工作区兄弟文件正文仍可达');
  } finally {
    hub.stop();
  }
});

test('M-8：交付产物本身仍可下载，父目录根仍登记给旧接线', async () => {
  const { deliverable, hub } = setup();
  try {
    const handler = await handlerFor(hub);
    assert.ok(hub.getWorkspaceRoots().includes(path.dirname(deliverable)),
      'SDK 侧旧断言：父目录仍需在根列表里，TTL/cap 行为不变');
    const res = fakeRes();
    await handler(fakeReq('/__dsh-pocket/file?path=' + encodeURIComponent(deliverable)), res);
    assert.equal(res.code, 200, 'APK 等交付文件必须照常下载');
    assert.ok(res.written.includes('APK_BODY'), '交付文件正文必须可达');
  } finally {
    hub.stop();
  }
});
