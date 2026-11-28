// 产物预览扩展名契约：JS 生成物、JS 判定函数与 Kotlin 原生抽屉的
// PREVIEW_EXTENSIONS 必须逐项相等。任一侧漂移都会让同一文件两端行为不同。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const jsSrc = read('lib/artifacts.mjs');
const ktSrc = read('app/src-tauri/android/native/RightDrawerView.kt');
const genSrc = read('app/src-tauri/android/native/GeneratedContracts.kt');
const { PREVIEW_EXTENSIONS } = await import(new URL('../../lib/generated/contracts.mjs', import.meta.url).href);
const { isPreviewable } = await import(new URL('../../lib/artifacts.mjs', import.meta.url).href);

function quoted(src, re, label) {
  const m = src.match(re);
  assert.ok(m, `找不到 ${label} 集合`);
  return [...m[1].matchAll(/['"]([a-z0-9]+)['"]/g)].map((x) => x[1]);
}

const jsExt = [...PREVIEW_EXTENSIONS];
const ktExt = quoted(genSrc, /val PREVIEW_EXTENSIONS = listOf\(([\s\S]*?)\)/, 'Kotlin PREVIEW_EXTENSIONS');

test('JS 生成契约与 Kotlin 生成契约的 PREVIEW_EXTENSIONS 逐项相等', () => {
  const missing = jsExt.filter((e) => !ktExt.includes(e));
  const extra = ktExt.filter((e) => !jsExt.includes(e));
  assert.deepEqual(
    [...ktExt].sort(), [...jsExt].sort(),
    `Kotlin 缺：${missing.join(', ') || '无'}；Kotlin 多：${extra.join(', ') || '无'}`,
  );
});

test('JS 判定函数从契约生成物取集合，lib 不反向依赖 client', () => {
  assert.match(jsSrc, /import \{ PREVIEW_EXTENSIONS \} from '\.\/generated\/contracts\.mjs'/,
    'lib 侧只读生成物，不跨层 import client');
  assert.doesNotMatch(jsSrc, /from '\.\.\/client\//, 'lib 不能依赖 client');
  assert.match(jsSrc, /new Set\(PREVIEW_EXTENSIONS\)/, '判定集合与契约同源');
  assert.match(ktSrc, /GeneratedContracts\.PREVIEW_EXTENSIONS/, 'RightDrawerView 必须引用生成常量');
});

test('两侧集合都不含重复项，判定函数逐项放行契约里的扩展名', () => {
  assert.equal(new Set(jsExt).size, jsExt.length, 'JS PREVIEW_EXTENSIONS 有重复项');
  assert.equal(new Set(ktExt).size, ktExt.length, 'Kotlin PREVIEW_EXTENSIONS 有重复项');
  for (const ext of jsExt) {
    assert.equal(isPreviewable('sample.' + ext), true, `契约里的 ${ext} 必须可预览`);
  }
  for (const ext of ['exe', 'bin', 'zip', 'png', 'apk']) {
    assert.ok(!jsExt.includes(ext), `测试样本 ${ext} 不能在契约里`);
    assert.equal(isPreviewable('sample.' + ext), false, `${ext} 不应可预览`);
  }
});

test('无点文件名注释列出的三项都在 Kotlin 集合里，JS 判定也认', () => {
  const note = ktSrc.match(/\/\*\*[^\n]*Dockerfile \/ Makefile \/ \.gitignore[^\n]*\*\//);
  assert.ok(note, 'Kotlin 侧要保留「Dockerfile / Makefile / .gitignore 也算文本」这句注释');
  for (const ext of ['dockerfile', 'makefile', 'gitignore']) {
    assert.ok(ktExt.includes(ext), `${ext} 要在 Kotlin PREVIEW_EXTENSIONS 里，注释才有依据`);
    assert.equal(isPreviewable(ext.toUpperCase()), true);
  }
});
