// run_code 代码块高亮守卫：语言白名单、关键字表、截断上限、颜色来源、参数取值。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住「结构与契约不被改回去」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};

const PATH = 'app/src-tauri/android/native/CodeHighlight.kt';
const src = read(PATH);
// 注释里出现 0xFF 不算硬编码色值，先去掉行注释与块注释再判。
const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

test('CodeHighlight.kt 存在且包名与原生壳一致', () => {
  assert.ok(src.length > 0, `${PATH} 必须存在`);
  assert.match(src, /^package com\.yekz\.dshpocket\.native$/m, '包名必须是 com.yekz.dshpocket.native');
});

test('导出 object CodeHighlight 与 render / extractCode', () => {
  assert.match(src, /object CodeHighlight/, '要有一个 CodeHighlight 单例');
  assert.match(src, /fun render\(/, '要有 render 入口');
  assert.match(src, /fun extractCode\(rawArgs: String\): String\?/, '要有从参数 JSON 取 code 的入口');
});

test('render 签名带默认语言 typescript', () => {
  assert.match(
    src,
    /fun render\(\s*context: Context,\s*palette: Theme\.Palette,\s*code: String,\s*language: String = "typescript",?\s*\): CharSequence/,
    'render 收 context / palette / code / language，默认 typescript，返回 CharSequence',
  );
});

test('截断上限是具名常量 20000', () => {
  // 一次 run_code 可能贴进整份文件，逐 token setSpan 会卡住聊天页。
  assert.match(src, /const val MAX_CODE_CHARS = 20000/, '要有 MAX_CODE_CHARS = 20000');
  assert.match(src, /code\.length > MAX_CODE_CHARS/, '超限判定要用这个常量，不写裸数字');
});

test('整体字体是 monospace', () => {
  assert.match(src, /FaceSpan\(Theme\.Face\.MONO\)/, '代码靠缩进对齐，必须整体等宽');
});

test('关键字表覆盖 TS/JS 常用词', () => {
  const i = src.indexOf('private val KEYWORDS_SCRIPT');
  assert.ok(i > 0, '关键字要有一份具名清单');
  const body = src.slice(i, src.indexOf(')', i));
  for (const kw of ['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while',
    'class', 'interface', 'import', 'export', 'async', 'await', 'new', 'this', 'throw',
    'try', 'catch', 'switch', 'typeof', 'extends', 'enum', 'as']) {
    assert.ok(body.includes('"' + kw + '"'), `关键字表缺 ${kw}`);
  }
});

test('四种 token 各有颜色：关键字、字符串、数字、注释', () => {
  const i = src.indexOf('private fun highlight(');
  assert.ok(i > 0, '要有 token 扫描');
  // 取到下一个私有函数之前：注释分支在扫描循环里，固定长度会切掉末尾。
  const body = src.slice(i, src.indexOf('private fun', i + 10));
  assert.match(body, /word in keywords -> palette\.clayText/, '关键字用 clayText');
  assert.match(body, /span\(out, palette\.lan, code, i, end\)/, '字符串用 lan');
  assert.match(body, /span\(out, palette\.blue, code, i, j\)/, '数字用 blue');
  // 行注释与块注释两处都要落 muted。
  assert.equal((body.match(/span\(out, palette\.muted, code, i, end\)/g) ?? []).length, 2,
    '行注释与块注释都用 muted');
});

test('颜色只从 palette 取，不出现硬编码色值', () => {
  assert.doesNotMatch(code, /0x[0-9A-Fa-f]{8}/, '禁止 0xFF 开头的硬编码色值');
  assert.doesNotMatch(code, /Color\.parseColor/, '禁止 Color.parseColor');
  assert.doesNotMatch(code, /Color\.(BLACK|WHITE|RED|GREEN|BLUE|GRAY|LTGRAY|DKGRAY|CYAN|MAGENTA|YELLOW)/,
    '禁止直接用 Color 常量');
  const fields = [...code.matchAll(/palette\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  for (const need of ['clayText', 'lan', 'blue', 'muted', 'clayDeep', 'ink2']) {
    assert.ok(fields.includes(need), `缺 palette.${need}：各 token 要各自有颜色`);
  }
});

test('多语言按关键字集高亮，bash 走命令高亮', () => {
  const i = src.indexOf('private fun keywordsFor(');
  assert.ok(i > 0, '语言 → 关键字集要单独成函数');
  const body = src.slice(i, i + 500);
  for (const l of ['python', 'go', 'rust', 'java', 'kotlin', 'sql']) {
    assert.ok(body.includes('"' + l + '"'), `缺语言 ${l} 的关键字集映射`);
  }
  assert.match(src, /highlight\(palette, body, keywordsFor\(language\)\)/, '通用高亮按语言取关键字集');
  assert.match(src, /"bash", "sh", "shell", "zsh"/, 'bash 系列走命令高亮');
});

test('代码不重排：保留原始换行与缩进', () => {
  // 重排会改变行号，对着报错看代码时错位。
  assert.doesNotMatch(src, /split\('\\n'\)|lines\(\)/, '不许按行拆开再拼回去');
  assert.doesNotMatch(src, /trimIndent|trimMargin/, '不许吃掉作者写的缩进');
});

test('extractCode 只认真正的字符串，取不到返回 null', () => {
  const i = src.indexOf('fun extractCode(');
  assert.ok(i > 0, '要有 extractCode');
  const body = src.slice(i, i + 400);
  assert.match(body, /JSONObject\(rawArgs\)\.opt\("code"\)/, '读 code 字段');
  assert.match(body, /v is String && v\.isNotEmpty\(\)/, '非字符串或空串返回 null');
  assert.match(body, /catch \(e: Throwable\)/, '解析失败兜住，不抛到 UI 线程');
  assert.match(body, /isBlank\(\)/, '空参数直接返回 null');
});
