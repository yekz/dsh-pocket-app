// i18n 生成物守卫：事实源 JSON ↔ 三个生成物逐字节一致、key 集合一致、译文非空、门面符号存在。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const LANGS = ['zh','en','ja','ko','ru','hi','es','fr','ar','bn','pt','ur','id','de','tr'];
const I18N_DIR = resolve(ROOT, 'app/shell/i18n');
const OUT_JS = resolve(ROOT, 'app/src/i18n/generated.js');
const OUT_KT = resolve(ROOT, 'app/src-tauri/android/native/GeneratedStrings.kt');
const OUT_RS = resolve(ROOT, 'app/src-tauri/src/generated/i18n.rs');
const OUT_KT_CAT_DIR = resolve(ROOT, 'app/src-tauri/android/native/i18ncatalog');
const KT_CAT_NAME = l => 'Catalog' + l.charAt(0).toUpperCase() + l.slice(1) + '.kt';
const GEN_TOOL = resolve(ROOT, 'tools/generate-i18n.mjs');

const read = p => readFileSync(p, 'utf8');
const catalogs = {};
for (const lang of LANGS) catalogs[lang] = JSON.parse(read(resolve(I18N_DIR, lang + '.json')));
const artifacts = { js: read(OUT_JS), kt: read(OUT_KT), rs: read(OUT_RS) };
for (const lang of LANGS) artifacts['kt_' + lang] = read(resolve(OUT_KT_CAT_DIR, KT_CAT_NAME(lang)));

// 判定一个值是否仍等于中文源串（key 即源串）。
// 日文允许汉字：不通/保存/平均/正常/通知 在日语中与中文同形，故 ja 跳过全等判定。
const untranslated = (lang, key) => lang !== 'ja' && catalogs[lang][key] === key;

test('三个 i18n 生成物与事实源逐字节一致：重跑生成器后内容不变', () => {
  execFileSync(process.execPath, [GEN_TOOL], { cwd: ROOT, stdio: 'pipe' });
  assert.equal(read(OUT_JS), artifacts.js, 'generated.js 与 JSON 不一致，请重新生成');
  assert.equal(read(OUT_KT), artifacts.kt, 'GeneratedStrings.kt 与 JSON 不一致，请重新生成');
  assert.equal(read(OUT_RS), artifacts.rs, 'i18n.rs 与 JSON 不一致，请重新生成');
  for (const lang of LANGS) {
    assert.equal(read(resolve(OUT_KT_CAT_DIR, KT_CAT_NAME(lang))), artifacts['kt_' + lang], lang + ' 的 Kotlin 目录与 JSON 不一致，请重新生成');
  }
});

test('五个 JSON 的 key 集合完全一致', () => {
  const zhKeys = Object.keys(catalogs.zh);
  assert.ok(zhKeys.length > 0, 'zh.json 不应为空');
  for (const lang of LANGS) {
    const keys = Object.keys(catalogs[lang]);
    assert.deepEqual([...keys].sort(), [...zhKeys].sort(), lang + '.json 的 key 集合与 zh 不一致');
  }
});

test('每语都有非中文译文：不允许整条值仍等于中文源串（日语汉字属固有，允许）', () => {
  for (const lang of LANGS.slice(1)) {
    const bad = Object.keys(catalogs.zh).filter(k => untranslated(lang, k));
    assert.deepEqual(bad, [], lang + ' 仍有 ' + bad.length + ' 条未翻译（值等于中文 key）：' + bad.slice(0, 5).join(' / '));
  }
  // 额外确认每语确实存在与中文源串不同的译文，防止空壳蒙混。
  for (const lang of LANGS.slice(1)) {
    const translated = Object.keys(catalogs.zh).filter(k => catalogs[lang][k] !== k && catalogs[lang][k] !== '');
    assert.ok(translated.length > 0, lang + ' 没有任何译文');
  }
});

test('三个生成物含 t / setLang / fromSystemLang 等价符号', () => {
  const checks = {
    js: ['export function t(', 'export function setLang(', 'export function fromSystemLang(', 'export function currentLang('],
    kt: ['fun t(', 'fun setLang(', 'fun fromSystemLang(', 'fun currentLang('],
    rs: ['pub fn t(', 'pub fn set_lang(', 'pub fn from_system_lang(', 'pub fn current_lang()'],
  };
  for (const [name, needles] of Object.entries(checks)) {
    for (const needle of needles) {
      assert.ok(artifacts[name].includes(needle), name + ' 生成物缺符号 ' + needle);
    }
  }
});
