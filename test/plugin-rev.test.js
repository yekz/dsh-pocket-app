import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { collectVersions, hashOfVersions, resetPluginSetHash, pluginSetHash } from '../lib/plugin-rev.mjs';

/** 造一个假的 node_modules：包里只放 package.json。 */
function makeModules(pkgs) {
  const dir = mkdtempSync(join(tmpdir(), 'pocket-rev-'));
  for (const [name, version] of Object.entries(pkgs)) {
    const target = join(dir, name);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'package.json'), JSON.stringify({ name, version }));
  }
  return dir;
}

test('版本相同就是同一个哈希：本地重新打包不该让手机清缓存', () => {
  const a = hashOfVersions([['dsh-pocket', '0.3.154'], ['dsh-image-gen', '1.2.0']]);
  const b = hashOfVersions([['dsh-image-gen', '1.2.0'], ['dsh-pocket', '0.3.154']]);
  assert.equal(a, b, '与磁盘顺序无关');
  assert.match(a, /^[0-9a-f]{16}$/);
});

test('版本变了哈希就变：这才是「插件换代」', () => {
  const before = hashOfVersions([['dsh-pocket', '0.3.154']]);
  const after = hashOfVersions([['dsh-pocket', '0.3.155']]);
  assert.notEqual(before, after);
});

test('装上或卸掉一个插件也算换代', () => {
  const before = hashOfVersions([['dsh-pocket', '0.3.154']]);
  const after = hashOfVersions([['dsh-pocket', '0.3.154'], ['dsh-market', '0.1.0']]);
  assert.notEqual(before, after);
});

test('读盘：跳过坏包与点目录，不因一个坏包算不出整机哈希', () => {
  const dir = makeModules({ 'dsh-pocket': '0.3.154', '@scope/plug': '2.0.0' });
  mkdirSync(join(dir, 'broken'), { recursive: true });
  writeFileSync(join(dir, 'broken', 'package.json'), '{ not json');
  mkdirSync(join(dir, '.cache'), { recursive: true });
  const pairs = collectVersions(dir);
  assert.deepEqual(pairs.sort(), [['@scope/plug', '2.0.0'], ['dsh-pocket', '0.3.154']]);
});

test('记忆 10 秒：同一目录连续调用不重复读盘，换目录立刻重算', () => {
  resetPluginSetHash();
  const one = makeModules({ 'a': '1.0.0' });
  const two = makeModules({ 'a': '2.0.0' });
  const first = pluginSetHash(one);
  assert.equal(pluginSetHash(one), first);
  assert.notEqual(pluginSetHash(two), first);
});

test('空目录给空串：手机端见到空串不动缓存', () => {
  resetPluginSetHash();
  const empty = mkdtempSync(join(tmpdir(), 'pocket-rev-empty-'));
  assert.equal(pluginSetHash(empty), hashOfVersions([]));
  assert.equal(hashOfVersions([]), hashOfVersions([[null, null]]));
});
