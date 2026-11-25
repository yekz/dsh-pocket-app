// 产物预览扩展名契约：JS 预览器与 Kotlin 原生抽屉的 PREVIEW_EXT 必须逐项相等。
// 原生侧按这份集合分流「App 内预览」与「系统下载」，任一侧漂移都会让同一文件两端行为不同。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const jsSrc = read('lib/artifact-preview.mjs');
const ktSrc = read('app/src-tauri/android/native/RightDrawerView.kt');
const genSrc = read('app/src-tauri/android/native/GeneratedContracts.kt');

function quoted(src, re, label) {
  const m = src.match(re);
  assert.ok(m, `找不到 ${label} 集合`);
  return [...m[1].matchAll(/['"]([a-z0-9]+)['"]/g)].map((x) => x[1]);
}

const jsExt = quoted(jsSrc, /const PREVIEW_EXT = new Set\(\[([\s\S]*?)\]\);/, 'JS PREVIEW_EXT');
const ktExt = quoted(genSrc, /val PREVIEW_EXTENSIONS = listOf\(([\s\S]*?)\)/, 'Kotlin PREVIEW_EXTENSIONS');
assert.match(ktSrc, /GeneratedContracts\.PREVIEW_EXTENSIONS/, 'RightDrawerView 必须引用生成常量');

test('JS 与 Kotlin 的 PREVIEW_EXT 逐项相等', () => {
  const missing = jsExt.filter((e) => !ktExt.includes(e));
  const extra = ktExt.filter((e) => !jsExt.includes(e));
  assert.deepEqual(
    [...ktExt].sort(), [...jsExt].sort(),
    `Kotlin 缺：${missing.join(', ') || '无'}；Kotlin 多：${extra.join(', ') || '无'}`,
  );
});

test('两侧集合都不含重复项', () => {
  assert.equal(new Set(jsExt).size, jsExt.length, 'JS PREVIEW_EXT 有重复项');
  assert.equal(new Set(ktExt).size, ktExt.length, 'Kotlin PREVIEW_EXT 有重复项');
});

test('无点文件名注释列出的三项都在 Kotlin 集合里', () => {
  const note = ktSrc.match(/\/\*\*[^\n]*Dockerfile \/ Makefile \/ \.gitignore[^\n]*\*\//);
  assert.ok(note, 'Kotlin 侧要保留「Dockerfile / Makefile / .gitignore 也算文本」这句注释');
  for (const ext of ['dockerfile', 'makefile', 'gitignore']) {
    assert.ok(ktExt.includes(ext), `${ext} 要在 Kotlin PREVIEW_EXT 里，注释才有依据`);
  }
});
