// 临时目录收口守卫：测试产生的临时文件不得长期留在系统 TMPDIR。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  WRAPPER_TEMP_PREFIX,
  cleanupForPlatform,
  cleanStaleTestTempDirs,
  isStaleTestTempDir,
} from '../../tools/clean-temp-dirs.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const HOUR = 60 * 60 * 1000;
const now = Date.now();

test('已知前缀且超过一小时才算陈旧', () => {
  assert.ok(isStaleTestTempDir('hubtest-abc123', now - HOUR - 1, now), 'hubtest 超一小时应命中');
  assert.ok(isStaleTestTempDir('dltest-abc123', now - HOUR - 1, now), 'dltest 超一小时应命中');
  assert.ok(!isStaleTestTempDir('hubtest-abc123', now - HOUR + 1000, now), '不满一小时不能删');
  assert.ok(!isStaleTestTempDir('WeType', now - 10 * HOUR, now), '非本仓前缀不能删');
  assert.ok(!isStaleTestTempDir(`${WRAPPER_TEMP_PREFIX}abc123`, now - 10 * HOUR, now), '包装器自己的根目录不能删');
});

test('清理只删陈旧的已知前缀目录，dry-run 不动文件', () => {
  const fake = mkdtempSync(join(tmpdir(), 'temp-cleanup-guard-'));
  try {
    const old = join(fake, 'hubtest-OLD123');
    mkdirSync(old);
    writeFileSync(join(old, 'big.bin'), Buffer.alloc(4096));
    const young = join(fake, 'dltest-NEW123');
    mkdirSync(young);
    writeFileSync(join(young, 'a.txt'), 'a');
    const unrelated = join(fake, 'WeTypeOLD');
    mkdirSync(unrelated);
    const wrapper = join(fake, `${WRAPPER_TEMP_PREFIX}abc123`);
    mkdirSync(wrapper);
    const stamp = now - 2 * HOUR;
    for (const p of [old, unrelated, wrapper]) utimesSync(p, new Date(stamp), new Date(stamp));

    const dry = cleanStaleTestTempDirs({ tmpRoot: fake, now, dryRun: true });
    assert.equal(dry.removed, 0, 'dry-run 不能删任何目录');
    assert.ok(existsSync(old), 'dry-run 后陈旧目录仍在');

    const result = cleanStaleTestTempDirs({ tmpRoot: fake, now });
    assert.equal(result.removed, 1, '只删到一个陈旧的本仓目录');
    assert.equal(result.bytes, 4096, '释放字节数等于被删目录的实际大小');
    assert.ok(!existsSync(old), '陈旧 hubtest 目录应被删掉');
    assert.ok(existsSync(young), '一小时内的目录不能删');
    assert.ok(existsSync(unrelated), '非本仓前缀不能删');
    assert.ok(existsSync(wrapper), '包装器根目录不能被遗留清理删掉');
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
});

test('非 macOS 跳过清理，连陈旧目录也不动', () => {
  const fake = mkdtempSync(join(tmpdir(), 'temp-cleanup-nonmac-'));
  try {
    const old = join(fake, 'hubtest-OLD123');
    mkdirSync(old);
    utimesSync(old, new Date(now - 2 * HOUR), new Date(now - 2 * HOUR));
    const result = cleanupForPlatform({ tmpRoot: fake, now, platform: 'win32' });
    assert.equal(result.removed, 0, '非 macOS 不删任何目录');
    assert.equal(result.skipped, true, '非 macOS 应回报跳过');
    assert.ok(existsSync(old), '非 macOS 下陈旧目录仍在');
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
});

test('run-tests 把 TMPDIR 收进专用根，进程退出前删掉', { skip: process.platform !== 'darwin' }, () => {
  const marker = mkdtempSync(join(tmpdir(), 'run-tests-guard-'));
  const out = join(marker, 'root.txt');
  try {
    const script = [
      "const fs = require('node:fs');",
      "const os = require('node:os');",
      "const path = require('node:path');",
      "const dir = os.tmpdir();",
      `fs.writeFileSync(${JSON.stringify(out)}, dir);`,
      "fs.writeFileSync(path.join(dir, 'probe.txt'), 'x');",
    ].join('\n');
    const r = spawnSync(process.execPath, [join(root, 'tools/run-tests.mjs'), '-e', script], { encoding: 'utf8' });
    assert.equal(r.status, 0, `包装器应透传退出码：${r.stderr}`);
    const tempRoot = readFileSync(out, 'utf8');
    assert.ok(tempRoot.includes(WRAPPER_TEMP_PREFIX), `os.tmpdir() 应指向专用根，实际 ${tempRoot}`);
    assert.equal(existsSync(tempRoot), false, '退出后专用根应被删掉');
  } finally {
    rmSync(marker, { recursive: true, force: true });
  }
});

test('测试脚本走包装器，打包脚本调用遗留清理', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.test, /tools\/run-tests\.mjs/, 'npm test 必须走临时目录包装器');
  assert.match(pkg.scripts['test:cov'], /tools\/run-tests\.mjs/, '覆盖率脚本也要走包装器');
  const flow = read('tools/clean-build.mjs');
  assert.match(flow, /cleanupForPlatform/, '唯一清理流程要调用平台分派');
  assert.match(flow, /process\.platform === 'darwin'/, '清理流程要先看平台');
  assert.match(read('tools/run-tests.mjs'), /process\.platform !== 'darwin'/, '临时根收口必须只认 macOS');
});
