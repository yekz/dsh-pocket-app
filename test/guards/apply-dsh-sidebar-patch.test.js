// 守卫：一键应用脚本的哈希口径。
// macOS 上 Electron 用 Info.plist 的 ElectronAsarIntegrity 校验 asar 头哈希，
// 算错或写错键名都会让重打包后的界面白屏，所以把这两处单独钉住。
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { asarHeaderHash, plistHash } from '../../tools/apply-dsh-sidebar-patch.mjs';

/** 按 asar 头布局造一个只有 header 的包：[4][4+payloadLen][payloadLen][jsonLen][json][pad] */
function writeAsarHeader(file, header) {
  const json = Buffer.from(JSON.stringify(header), 'utf8');
  const payloadLen = (4 + json.length + 3) & ~3;
  const head = Buffer.alloc(12);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(4 + payloadLen, 4);
  head.writeUInt32LE(payloadLen, 8);
  const jsonLen = Buffer.alloc(4);
  jsonLen.writeUInt32LE(json.length, 0);
  const pad = Buffer.alloc(payloadLen - 4 - json.length);
  fs.writeFileSync(file, Buffer.concat([head, jsonLen, json, pad]));
  return crypto.createHash('sha256').update(json).digest('hex');
}

test('asarHeaderHash 取 header JSON 的 SHA256，不是整包哈希', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-asar-header-'));
  try {
    const file = path.join(dir, 'app.asar');
    const expected = writeAsarHeader(file, { files: {} });
    const whole = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    assert.equal(asarHeaderHash(file), expected, '头哈希必须等于 header JSON 的 SHA256');
    assert.notEqual(asarHeaderHash(file), whole, '头哈希不能等于整包 SHA256');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('plistHash 能读到键名带点的 Resources/app.asar', { skip: process.platform !== 'darwin' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plist-'));
  try {
    const file = path.join(dir, 'Info.plist');
    fs.writeFileSync(
      file,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>ElectronAsarIntegrity</key><dict>
<key>Resources/app.asar</key><dict><key>hash</key><string>abc123</string></dict>
</dict></dict></plist>
`
    );
    assert.equal(plistHash(file), 'abc123', '点号键名必须转义后读取');
    assert.equal(plistHash(path.join(dir, 'missing.plist')), null, '读不到时返回 null');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('补丁状态按版本号区分：原版 / 本版 / 旧版', async () => {
  const { detectPatchState } = await import('../../tools/apply-dsh-sidebar-patch.mjs');

  assert.equal(detectPatchState('var x=1;'), 'unpatched', '没有注入痕迹是原版');
  assert.equal(detectPatchState('function dspProgressOf(a){}'), 'stale', '有旧版取数函数、没有版本号是旧版补丁');
  assert.equal(
    detectPatchState('const dspPatchRevision=2;\nfunction dspProgressOf(a){}'),
    'stale',
    '2 版没有品牌图标，必须重打'
  );
  assert.equal(
    detectPatchState('const dspPatchRevision=3;\nfunction dspProgressOf(a){}'),
    'patched',
    '带本版版本号才算已打补丁'
  );
});
