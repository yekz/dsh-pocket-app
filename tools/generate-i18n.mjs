// 生成物，禁手改。事实源：app/shell/i18n/{zh,en,ja,ko,ru}.json
// 生成命令：node tools/generate-i18n.mjs
// 新鲜度守卫：test/guards/i18n-generated.test.js
// 同 GeneratedContracts.kt 纪律：只改 JSON 再重新生成，不手改生成物。
//
// 生成三个运行时门面：
//   app/src/i18n/generated.js                        桌面 JS
//   app/src-tauri/android/native/GeneratedStrings.kt  Android Kotlin
//   app/src-tauri/src/generated/i18n.rs               Rust
// 每个门面导出 t(key, params)、setLang(lang)、currentLang()、fromSystemLang(tag)。
// 缺失 key 回退中文源串（key 即中文），保证迁移期可读。

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LANGS = ['zh','en','ja','ko','ru','hi','es','fr','ar','bn','pt','ur','id','de','tr'];
const I18N_DIR = resolve(ROOT, 'app/shell/i18n');
const OUT_JS = resolve(ROOT, 'app/src/i18n/generated.js');
const OUT_KT = resolve(ROOT, 'app/src-tauri/android/native/GeneratedStrings.kt');
const OUT_KT_CAT_DIR = resolve(ROOT, 'app/src-tauri/android/native/i18ncatalog');
const OUT_RS = resolve(ROOT, 'app/src-tauri/src/generated/i18n.rs');
const OUT_RS_MOD = resolve(ROOT, 'app/src-tauri/src/generated/mod.rs');

const HEADER = [
  '生成物，禁手改。事实源：app/shell/i18n/{zh,en,ja,ko,ru}.json',
  '生成命令：node tools/generate-i18n.mjs',
  '新鲜度守卫：test/guards/i18n-generated.test.js',
  '同 GeneratedContracts.kt 纪律：只改 JSON 再重新生成，不手改生成物。'
];

const catalogs = {};
for (const lang of LANGS) {
  catalogs[lang] = JSON.parse(readFileSync(resolve(I18N_DIR, lang + '.json'), 'utf8'));
}
const keys = Object.keys(catalogs.zh).sort();
for (const lang of LANGS) {
  const missing = keys.filter(k => !(k in catalogs[lang]));
  if (missing.length) throw new Error(lang + '.json 缺 ' + missing.length + ' 个 key：' + missing.slice(0, 3).join(' / '));
}

function ktStr(v) {
  // Kotlin 字符串把 $ 当模板起始，必须转义，否则 key 里的 $safe 被当变量。
  return '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\n/g, '\\n') + '"';
}
function rsStr(v) {
  return '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"';
}
function labels() { return { zh:'简体中文', en:'English', ja:'日本語', ko:'한국어', ru:'Русский', hi:'हिन्दी', es:'Español', fr:'Français', ar:'العربية', bn:'বাংলা', pt:'Português', ur:'اردو', id:'Bahasa Indonesia', de:'Deutsch', tr:'Türkçe' }; }

function genJS() {
  const out = HEADER.map(l => '// ' + l);
  out.push('', 'const LANGS = ' + JSON.stringify(LANGS) + ';');
  out.push('const CATALOGS = ' + JSON.stringify(catalogs, null, 1) + ';', '');
  out.push('export const SUPPORTED_LANGS = LANGS;');
  out.push('export const LANG_LABELS = ' + JSON.stringify(labels()) + ';');
  out.push('let _lang = ' + JSON.stringify('zh') + ';');
  out.push('export function currentLang() { return _lang; }');
  out.push('export function setLang(lang) { _lang = LANGS.includes(lang) ? lang : ' + JSON.stringify('zh') + '; }');
  out.push('export function fromSystemLang(tag) {');
  out.push('  if (!tag) return null;');
  out.push("  const s = String(tag).toLowerCase().replace(/_/g, '-');");
  out.push('  for (const lang of LANGS) if (s.startsWith(lang)) return lang;');
  out.push('  return null;');
  out.push('}', '');
  out.push('export function t(key, params) {');
  out.push('  let s = (CATALOGS[_lang] || CATALOGS.zh)[key];');
  out.push("  if (s === undefined || s === '') s = key;");
  out.push("  if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll('{' + k + '}', String(v));");
  out.push('  return s;');
  out.push('}');
  return out.join('\n') + '\n';
}

function genKT() {
  const out = HEADER.map(l => '// ' + l);
  out.push('package com.yekz.dshpocket.native', '');
  out.push('import com.yekz.dshpocket.native.i18ncatalog.*', '');
  out.push('object GeneratedStrings {');
  out.push('  @JvmField val LANGS = arrayOf(' + LANGS.map(ktStr).join(', ') + ')');
  out.push('  @JvmField val LANG_LABELS = mapOf(' + LANGS.map(l => ktStr(l) + ' to ' + ktStr(labels()[l])).join(', ') + ')');
  // 目录拆到独立 object，避免单类 <clinit> 超过 64KB（15 语 × 900 key）。
  out.push('  @Volatile private var lang = ' + JSON.stringify('zh'));
  out.push('  fun currentLang(): String = lang');
  out.push('  fun setLang(value: String) { lang = if (LANGS.contains(value)) value else ' + JSON.stringify('zh') + ' }');
  out.push('  fun fromSystemLang(tag: String?): String? {');
  out.push('    if (tag == null) return null');
  out.push("    val s = tag.lowercase().replace('_', '-')");
  out.push('    return LANGS.firstOrNull { s.startsWith(it) }');
  out.push('  }');
  out.push('  @JvmStatic fun t(key: String, params: Map<String, String> = emptyMap()): String {');
  out.push('    val catalog = when (lang) {');
  for (const lang of LANGS) if (lang !== 'zh') out.push('      ' + JSON.stringify(lang) + ' -> Catalog' + lang.charAt(0).toUpperCase() + lang.slice(1) + '.DATA');
  out.push('      else -> CatalogZh.DATA');
  out.push('    }');
  out.push('    var s: String = catalog[key] ?: key');
  out.push('    for ((k, v) in params) s = s.replace("{" + k + "}", v)');
  out.push('    return s');
  out.push('  }');
  out.push('}');
  return out.join('\n') + '\n';
}

function genRS() {
  const out = HEADER.map(l => '// ' + l);
  out.push('', 'use std::collections::HashMap;', 'use std::sync::RwLock;', '');
  out.push('pub const LANGS: &[&str] = &[' + LANGS.map(rsStr).join(', ') + '];');
  out.push('pub const LANG_LABELS: &[(&str, &str)] = &[' + LANGS.map(l => '(' + rsStr(l) + ', ' + rsStr(labels()[l]) + ')').join(', ') + '];');
  for (const lang of LANGS) {
    out.push("fn catalog_" + lang + "() -> HashMap<&'static str, &'static str> {");
    out.push('  let mut m = HashMap::new();');
    for (const k of keys) out.push('  m.insert(' + rsStr(k) + ', ' + rsStr(catalogs[lang][k]) + ');');
    out.push('  m', '}');
  }
  out.push('static LANG: RwLock<&str> = RwLock::new(' + JSON.stringify('zh') + ');');
  out.push('pub fn current_lang() -> String { LANG.read().unwrap().to_string() }');
  out.push('pub fn set_lang(lang: &str) {');
  out.push('  let mut g = LANG.write().unwrap();');
  out.push('  *g = if LANGS.contains(&lang) { LANGS.iter().find(|l| *l == &lang).copied().unwrap_or(' + JSON.stringify('zh') + ') } else { ' + JSON.stringify('zh') + ' };');
  out.push('}');
  out.push('pub fn from_system_lang(tag: &str) -> Option<String> {');
  out.push("  let s = tag.to_lowercase().replace('_', \"-\");");
  out.push('  LANGS.iter().find(|l| s.starts_with(**l)).map(|l| l.to_string())');
  out.push('}');
  out.push('pub fn t(key: &str, params: &[(&str, &str)]) -> String {');
  out.push('  let m = match current_lang().as_str() {');
  for (const lang of LANGS) if (lang !== 'zh') out.push('    ' + JSON.stringify(lang) + ' => catalog_' + lang + '(),');
  out.push('    _ => catalog_zh()');
  out.push('  };');
  out.push('  let mut s = m.get(key).copied().unwrap_or(key).to_string();');
  out.push('  for (k, v) in params { s = s.replace(&format!("{{{}}}", k), v); }');
  out.push('  s');
  out.push('}');
  return out.join('\n') + '\n';
}

// 每语一个顶层 object，各自的 map 在自己的 <clinit> 里，规避 JVM 64KB 方法上限。
import { mkdirSync } from 'node:fs';
mkdirSync(OUT_KT_CAT_DIR, { recursive: true });
for (const lang of LANGS) {
  const name = 'Catalog' + lang.charAt(0).toUpperCase() + lang.slice(1);
  const L = ['// 生成物，禁手改。事实源：app/shell/i18n/' + lang + '.json', ...HEADER.map(x => '// ' + x)];
  L.push('package com.yekz.dshpocket.native.i18ncatalog', '');
  L.push('object ' + name + ' {');
  L.push('  val DATA: Map<String, String> = mapOf(');
  for (const k of keys) L.push('    ' + ktStr(k) + ' to ' + ktStr(catalogs[lang][k]) + ',');
  L.push('  )');
  L.push('}');
  writeFileSync(resolve(OUT_KT_CAT_DIR, name + '.kt'), L.join('\n') + '\n');
}

writeFileSync(OUT_JS, genJS());
writeFileSync(OUT_KT, genKT());
writeFileSync(OUT_RS, genRS());
writeFileSync(OUT_RS_MOD, 'pub mod i18n;\n');
console.log('Generated:', OUT_JS, OUT_KT, OUT_RS, 'keys=' + keys.length);
