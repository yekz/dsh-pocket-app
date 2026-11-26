// M-38 回归：publish-update 不许把 package.json 的版本盖到来源不明 / 版本不符的
// dist/ 产物上。这里手工造一个只含 assets/tauri.conf.json 的迷你 APK（zip），
// 不依赖仓库里是否真的有 9 MB 的 APK，也不碰网络（一律 --dry-run）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'tools', 'publish-update.mjs');
const APK = 'dsh-pocket-android-arm64.apk';

function crc32(buf) {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function makeApk(version) {
  const name = Buffer.from('assets/tauri.conf.json');
  const payload = Buffer.from(JSON.stringify({ version }));
  const packed = deflateRawSync(payload);
  const crc = crc32(payload);

  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);

  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(payload.length, 24);
  central.writeUInt16LE(name.length, 28);
  name.copy(central, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length + packed.length, 16);
  return Buffer.concat([local, packed, central, eocd]);
}

function makeProject(apkVersion, extra = []) {
  const base = mkdtempSync(join(tmpdir(), 'mid-tools-publish-'));
  mkdirSync(join(base, 'tools'));
  mkdirSync(join(base, 'app'));
  mkdirSync(join(base, 'dist'));
  copyFileSync(script, join(base, 'tools', 'publish-update.mjs'));
  writeFileSync(join(base, 'app', 'package.json'), JSON.stringify({ version: '9.9.9' }));
  writeFileSync(join(base, 'tools', 'publish-update.json'), JSON.stringify({
    sshTarget: 'test@invalid.example',
    remoteDir: '/tmp/publish',
    publicBase: 'https://example.invalid/dsh-pocket',
  }));
  writeFileSync(join(base, 'dist', APK), makeApk(apkVersion));
  for (const name of extra) writeFileSync(join(base, 'dist', name), Buffer.from('stale binary'));
  return base;
}

function run(base) {
  return execFileSync(process.execPath, [join(base, 'tools', 'publish-update.mjs'), '--dry-run'], {
    cwd: base, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('M-38：apkVersion 从 APK 的 assets/tauri.conf.json 读出内嵌版本', async () => {
  const mod = await import('../tools/publish-update.mjs');
  assert.equal(typeof mod.apkVersion, 'function', 'publish-update 应导出 apkVersion 供校验复用');
  assert.equal(mod.apkVersion(makeApk('0.3.256')), '0.3.256');
  assert.equal(mod.apkVersion(Buffer.from('not a zip')), null);
});

test('M-38：APK 内嵌版本与清单版本不符 → 拒绝发布，且不生成 update.json', () => {
  const base = makeProject('8.8.8');
  try {
    assert.throws(() => run(base), (err) => {
      assert.equal(err.status, 2, '版本不符应以非零码退出');
      assert.match(String(err.stderr), /8\.8\.8/, '错误里要写出产物版本');
      assert.match(String(err.stderr), /9\.9\.9/, '错误里要写出清单版本');
      return true;
    });
    assert.equal(existsSync(join(base, 'dist', 'update.json')), false, '拒绝发布时不能写清单');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('M-38：无法确认版本的 dist/ 残留包 → 拒绝发布，不能当本版上传', () => {
  const base = makeProject('9.9.9', ['dsh-pocket-macos-arm64.dmg']);
  try {
    assert.throws(() => run(base), (err) => {
      assert.equal(err.status, 2);
      assert.match(String(err.stderr), /dsh-pocket-macos-arm64\.dmg/);
      assert.match(String(err.stderr), /无法确认|版本/);
      return true;
    });
    assert.equal(existsSync(join(base, 'dist', 'update.json')), false, '拒绝发布时不能写清单');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('M-38：产物版本与清单一致 → 正常生成 update.json（回归保护）', () => {
  const base = makeProject('9.9.9');
  try {
    run(base);
    const manifest = JSON.parse(readFileSync(join(base, 'dist', 'update.json'), 'utf8'));
    assert.equal(manifest.version, '9.9.9');
    assert.ok(manifest.files.android, 'android 条目应存在');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
