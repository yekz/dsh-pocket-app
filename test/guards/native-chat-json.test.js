// 工具区块 JSON 语法高亮守卫：两个入口的判定、缩进重排、截断上限、颜色来源。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住「结构与契约不被改回去」。
// 判定逻辑本身在真机上才跑得到，所以断言写的是可静态核对的形状。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};

const PATH = 'app/src-tauri/android/native/JsonHighlight.kt';
const src = read(PATH);
// 注释里出现 0xFF 不算硬编码色值，先去掉行注释与块注释再判。
const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

test('JsonHighlight.kt 存在且包名与原生壳一致', () => {
  assert.ok(src.length > 0, `${PATH} 必须存在`);
  assert.match(src, /^package com\.yekz\.dshpocket\.native$/m, '包名必须是 com.yekz.dshpocket.native');
});

test('导出 object JsonHighlight 与三个入口', () => {
  assert.match(src, /object JsonHighlight/, '要有一个 JsonHighlight 单例');
  assert.match(src, /fun render\(/, '要有 render 入口');
  assert.match(src, /fun renderAuto\(/, '要有 renderAuto 入口（先判定再决定）');
  assert.match(src, /fun looksLikeJson\(/, '判定逻辑要单独导出，便于测试与复用');
  assert.match(src, /fun oneLine\(/, '要有 oneLine 供工具行右侧预览');
});

test('render / renderAuto 的签名与 Markdown.render 同形', () => {
  assert.match(
    src,
    /fun render\(\s*context: Context,\s*palette: Theme\.Palette,\s*raw: String,?\s*\): CharSequence/,
    'render 收 context / palette / raw，返回 CharSequence',
  );
  assert.match(
    src,
    /fun renderAuto\(\s*context: Context,\s*palette: Theme\.Palette,\s*raw: String,?\s*\): CharSequence/,
    'renderAuto 签名与 render 一致',
  );
  assert.match(
    src,
    /fun oneLine\(raw: String, maxChars: Int = 120\): String/,
    'oneLine 默认 120 字符',
  );
});

test('截断上限是具名常量 20000', () => {
  // 超长工具参数在主线程逐 token setSpan 会卡住聊天页，上限必须是可核的常量。
  assert.match(src, /const val MAX_HIGHLIGHT_CHARS = 20000/, '要有 MAX_HIGHLIGHT_CHARS = 20000');
  assert.match(src, /raw\.length > MAX_HIGHLIGHT_CHARS/, '超限判定要用这个常量，不写裸数字');
});

test('颜色只从 palette 取，不出现硬编码色值', () => {
  assert.doesNotMatch(code, /0x[0-9A-Fa-f]{8}/, '禁止 0xFF 开头的硬编码色值');
  assert.doesNotMatch(code, /Color\.parseColor/, '禁止 Color.parseColor');
  assert.doesNotMatch(code, /Color\.(BLACK|WHITE|RED|GREEN|BLUE|GRAY|LTGRAY|DKGRAY|CYAN|MAGENTA|YELLOW)/,
    '禁止直接用 Color 常量');
  // 上色必须真的落到调色板字段上。
  const fields = [...code.matchAll(/palette\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  assert.ok(fields.length > 0, 'render 路径必须从 palette 取色');
  for (const need of ['clayText', 'lan', 'blue', 'clayDeep', 'muted']) {
    assert.ok(fields.includes(need), `缺 palette.${need}：五种 token 要各自有颜色`);
  }
});

test('整体字体是 monospace', () => {
  assert.match(src, /FaceSpan\(Theme\.Face\.MONO\)/, 'JSON 靠缩进对齐，必须整体等宽');
});

test('解析失败退回不缩进：pretty 返回 null 时用原文', () => {
  // 流式半截抛 JSONException 是常态，不能让它冒泡到 UI 线程。
  assert.match(src, /catch \(e: Throwable\)/, '解析失败要兜住');
  assert.match(src, /pretty \?: body|\?: body/, '解析失败时用未重排的原文');
  assert.match(src, /JSONObject\(s\)\.toString\(INDENT_SPACES\)/, '合法 JSON 走 org.json 的缩进重排');
  assert.match(src, /const val INDENT_SPACES = 2/, '缩进宽度是具名常量 2');
});

test('looksLikeJson 只认 { 与 [ 开头', () => {
  const i = src.indexOf('fun looksLikeJson(');
  assert.ok(i > 0, '要有 looksLikeJson');
  const body = src.slice(i, i + 400);
  assert.match(body, /trim\(\)/, '先去掉首尾空白');
  assert.match(body, /'\{'/, '认对象开头');
  assert.match(body, /'\['/, '认数组开头');
  assert.match(body, /isEmpty\(\)/, '空串不算 JSON');
});

test('renderAuto 对非 JSON 原样返回，不做高亮', () => {
  const i = src.indexOf('fun renderAuto(');
  assert.ok(i > 0, '要有 renderAuto');
  const body = src.slice(i, i + 400);
  assert.match(body, /if \(!looksLikeJson\(raw\)\) return plain\(palette, raw\)/, '不像 JSON 就直接返回原文');
  assert.match(body, /renderJson\(palette, raw\)/, '像 JSON 才走高亮');
});

test('键名与字符串值分两种颜色，靠冒号判定', () => {
  const i = src.indexOf('private fun highlight(');
  assert.ok(i > 0, '要有 token 扫描');
  const body = src.slice(i, src.indexOf('private fun', i + 10));
  assert.match(body, /nextSignificant\(text, end\) == ':'/, '字符串后面是冒号就是键名');
  assert.match(body, /palette\.clayText else palette\.lan/, '键名与字符串值必须不同色');
});

test('标点用 muted，数字与字面量各有颜色', () => {
  const i = src.indexOf('private fun highlight(');
  // 取到下一个私有函数之前：标点分支在扫描循环末尾，固定长度会切掉它。
  const body = src.slice(i, src.indexOf('private fun', i + 10));
  assert.match(body, /c == '\{' \|\| c == '\}'/, '标点分支要列全括号');
  assert.match(body, /palette\.muted/, '标点用 muted');
  assert.match(body, /palette\.blue/, '数字用 blue');
  assert.match(body, /word == "true" \|\| word == "false" \|\| word == "null"/, '三种字面量要认出');
});

test('oneLine 丢掉字符串外的空白，字符串内保留', () => {
  const i = src.indexOf('fun oneLine(');
  assert.ok(i > 0, '要有 oneLine');
  const flat = src.indexOf('private fun flatten(');
  assert.ok(flat > 0, '压行要单独抽函数');
  const body = src.slice(flat, flat + 700);
  assert.match(body, /isWhitespace\(\)/, '字符串外的空白丢掉');
  assert.match(body, /c == '"'/, '字符串要整段保留，里面的空格是内容');
  assert.match(src.slice(i, i + 400), /substring\(0, maxChars - 1\)/, '超长截断留出省略号的位置');
});
