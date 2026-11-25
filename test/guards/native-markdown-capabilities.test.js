// 原生 Markdown 能力守卫：链接可点、水平线、代码卡片、引用、斜体、删除线、任务列表，
// 以及 span 视觉改进（标题衬线、列表层级、思考衬线、图片占位、语言 chip、diff、行号栏）。
// 本仓无 JVM，Kotlin 行为靠真机验证；这里钉住结构与契约不被改回去。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const md = read('app/src-tauri/android/native/Markdown.kt');
const renderer = read('app/src-tauri/android/native/ChatTurnRenderer.kt');
const view = read('app/src-tauri/android/native/NativeChatView.kt');
const toolText = read('app/src-tauri/android/native/ChatToolText.kt');
const diff = read('app/src-tauri/android/native/DiffRender.kt');
const readRender = read('app/src-tauri/android/native/ReadRender.kt');
const theme = read('app/src-tauri/android/native/Theme.kt');

function bodyOf(src, signature) {
  const start = src.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  // 参数表里可能有 `= {}` 默认值，先找到参数表的右括号，再找函数体。
  const parenOpen = src.indexOf('(', start + signature.length - 1);
  let parenDepth = 0;
  let parenClose = -1;
  for (let i = parenOpen; i < src.length; i += 1) {
    if (src[i] === '(') parenDepth += 1;
    else if (src[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) { parenClose = i; break; }
    }
  }
  assert.notEqual(parenClose, -1, '参数表没有闭合：' + signature);
  const open = src.indexOf('{', parenClose);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('两条渲染入口都接受链接回调', () => {
  assert.match(md, /fun renderInto\([\s\S]*?onLink: \(String\) -> Unit = \{\}/, 'renderInto 要有 onLink');
  assert.match(md, /fun render\([\s\S]*?onLink: \(String\) -> Unit = \{\}/, 'render 要有 onLink');
});

test('链接点击真的调用 onLink，且 TextView 挂 LinkMovementMethod', () => {
  assert.match(md, /override fun onClick\(widget: View\) \{ onLink\(url\) \}/, 'ClickableSpan 要把 URL 交出去');
  assert.match(md, /LinkMovementMethod\.getInstance\(\)/, '含链接的 TextView 要挂 movement method');
  assert.match(md, /fun enableLinks\(/ , '要有统一的 enableLinks 入口');
});

test('水平线在两条路径都有实现', () => {
  assert.match(md, /HR_RE = Regex/, '要有具名水平线正则');
  assert.match(md, /class RuleSpan/, 'render 路径用 span 画横线');
  const into = bodyOf(md, 'fun renderInto(');
  const legacy = bodyOf(md, 'fun render(');
  assert.match(into, /HR_RE/, 'renderInto 要识别水平线');
  assert.match(legacy, /HR_RE/, 'render 要识别水平线');
});

test('代码块在 renderInto 出圆角卡片，在 render 出 span 卡片', () => {
  assert.match(md, /CODE_RADIUS_DP/, '圆角半径要有具名常量');
  assert.match(md, /fun buildCodeCard\(/, 'renderInto 用独立 View 做卡片');
  assert.match(md, /buildCodeCard\(/, 'renderInto 必须调用卡片构建');
  assert.match(md, /class CodeCardSpan/, 'render 路径用 span 卡片');
  assert.match(md, /drawRoundRect/, 'span 卡片要画圆角矩形');
  const into = bodyOf(md, 'fun renderInto(');
  assert.doesNotMatch(into, /BackgroundColorSpan\(palette\.current\)/, '不许再用半透明底色冒充卡片');
  const legacy = bodyOf(md, 'fun render(');
  assert.doesNotMatch(legacy, /BackgroundColorSpan\(palette\.current\)/, '思考路径同样不许将就');
});

test('引用块、斜体、删除线、任务列表都进 inline 解析', () => {
  assert.match(md, /class QuoteBar/, '引用竖线要有自定义 LeadingMarginSpan');
  assert.match(md, /StrikethroughSpan/, '删除线 span');
  assert.match(md, /Typeface\.ITALIC/, '斜体样式');
  assert.match(md, /TaskItem_RE|TaskItemRe|TASK_RE/, '任务列表正则要有具名常量');
  const inline = bodyOf(md, 'private fun inline(');
  assert.match(md, /INLINE_PATTERN = Regex/, '行内解析要有统一正则');
  assert.match(inline, /INLINE_PATTERN/, '行内解析要走统一正则');
});

test('标题用衬线字面，列表按层级缩进', () => {
  assert.equal((md.match(/FaceSpan\(Theme\.Face\.SERIF\)/g) ?? []).length >= 2, true, '两条路径的标题都要衬线');
  assert.match(md, /class ListMarkerSpan/, '无序列表圆点由单一标记 span 画出来');
  assert.match(md, /depth/, '列表缩进要按层级算');
});

test('图片不再只显示方括号占位', () => {
  assert.match(md, /class ImagePlaceholderSpan/, '图片占位要是带圆角框的 span');
  const inline = bodyOf(md, 'private fun inline(');
  assert.match(inline, /ImagePlaceholderSpan/, '行内解析要走占位 span');
});

test('思考与正文共用块渲染器，只有字面与色阶不同', () => {
  const thought = bodyOf(renderer, 'fun renderThought(');
  assert.match(thought, /Markdown\.renderInto\(activity, palette, container, full, thinking = true/,
    '思考整段重渲染与正文同一个入口');
  assert.match(md, /val face = if \(compact\) Theme\.Face\.MONO else if \(thinking\) Theme\.Face\.SERIF else Theme\.Face\.SANS/,
    'compact 用等宽小字，思考用衬线，正文用无衬线');
  assert.match(md, /tv\.setTextColor\(if \(compact \|\| thinking\) palette\.ink2 else palette\.ink\)/,
    'compact 与思考都用次级色阶');
  assert.equal((view.match(/bodyContainer/g) ?? []).length >= 3, true, '历史与实时思考都挂容器');
  assert.match(thought, /Markdown\.applyLineHeight\(activity, appended, appendStart, thinking = true\)/,
    '增量追加的文字与整段共用固定行高');
  assert.match(thought, /Markdown\.hasBlock\(/, '出现块语法时整段重渲染，卡片才跟得上');
  assert.match(md, /fun hasBlock\(/, 'Markdown 要有块语法探测入口');
});

test('链接回调接到 shell.openExternal', () => {
  assert.match(renderer, /onLink: \(String\) -> Unit/, '渲染器要接回调');
  assert.match(renderer, /thinking = true, onLink = onLink/, '整段重渲染要传回调');
  assert.match(view, /shell\.openExternal/, '回调最终落到宿主外链');
});

test('工具输入的语言标签是 chip，不是文本行', () => {
  assert.match(toolText, /class ChipSpan/, '语言标签用 chip span');
  assert.match(toolText, /drawRoundRect/, 'chip 要画圆角底');
  assert.doesNotMatch(toolText, /append\("typescript\\n"\)/, '不许再写裸标签行');
});

test('diff hunk 头有底色，词级高亮用具名色', () => {
  const hunkStart = diff.indexOf('line.startsWith("@@")');
  const hunk = diff.slice(hunkStart, diff.indexOf('isDel(line) ->', hunkStart));
  assert.match(hunk, /BackgroundColorSpan\(palette\.surface2\)/, 'hunk 头要有浅底');
  assert.match(diff, /diffWordAddBg/, '新增词级高亮用具名色');
  assert.match(diff, /diffWordDelBg/, '删除词级高亮用具名色');
  assert.doesNotMatch(diff, /withAlpha/, '不许再用半透明叠加猜颜色');
  for (const field of ['diffWordAddBg', 'diffWordDelBg']) {
    assert.match(theme, new RegExp('val ' + field + ': Int'), 'Palette 缺字段 ' + field);
    assert.equal((theme.match(new RegExp(field + ' = ', 'g')) ?? []).length, 2,
      field + ' 必须在 light / dark 两套里各赋值一次');
  }
});

test('列表首行与续行同缩进，圆点画在缩进槽里', () => {
  assert.match(md, /LIST_INDENT_DP = 16f/, '每层列表 16dp');
  assert.match(md, /BULLET_RADIUS_DP = 2f/, '圆点半径具名');
  assert.match(md, /fun appendListContinuations\(/, '惰性续行要并入当前列表项');
  assert.match(md, /class ListMarkerSpan/, '首行与续行由同一个标记 span 控制，缩进同宽');
  assert.doesNotMatch(md, /class ListIndent/, '不许再叠加第二个 margin span');
  for (const sig of ['fun renderInto(', 'fun render(']) {
    const body = bodyOf(md, sig);
    assert.match(body, /appendListContinuations\(/, sig + ' 要把续行并入列表项');
  }
});

test('代码围栏的语言标签在两条路径都渲染', () => {
  assert.match(md, /class CodeLabelSpan/, '思考路径用 chip span 画语言标签');
  assert.ok(md.includes('removePrefix("```")'), '两条路径都要解析围栏语言');
  const into = bodyOf(md, 'fun renderInto(');
  assert.match(into, /buildCodeCard\(context, palette, body\.toString\(\), thinking, language\)/,
    '回答路径把语言传给代码卡片');
  const legacy = bodyOf(md, 'fun render(');
  assert.match(legacy, /CodeLabelSpan\(language/, '思考路径写语言标签');
});

test('H5/H6 标题被识别，引用内解析标题与列表', () => {
  assert.ok(md.includes('^#{1,6}'), '标题正则必须覆盖 H1–H6');
  assert.ok(md.includes('5 -> 1.02f'), 'H5 要有独立字号档');
  assert.match(md, /fun isBlockStart\(/, '惰性续行要有块起点判定');
  assert.match(md, /fun appendQuoteLines\(/, '引用内部块要有统一解析入口');
  for (const sig of ['fun renderInto(', 'fun render(']) {
    const body = bodyOf(md, sig);
    assert.match(body, /appendQuoteLines\(/, sig + ' 引用内要解析块语法');
    assert.match(body, /isBlockStart\(lines\[j\]\)/, sig + ' 引用要收惰性续行');
  }
});

test('ReadRender 行号是固定列并带竖线', () => {
  assert.match(readRender, /class LineNumberSpan/, '行号用自定义 span');
  assert.match(readRender, /drawLine/, '行号列要有竖线分隔');
  assert.doesNotMatch(readRender, /%4d/, '不许再用空格凑列宽');
});
