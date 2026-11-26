// 原生聊天页视觉与行为守卫：消息区留白、每轮独立块、折叠三态、单行自动收起、发送键尺寸。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住「结构不被改回去」。
// 基准是 design/app-v3/chat.html 与 design/app-v3/pages/app.css；改动前先读这两份。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';
import { NATIVE_IMAGE_BASE64_MAX } from '../../lib/protocol-constants.mjs';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};

/** 取一个 Kotlin 函数体：从签名行到下一个同缩进的 '  }'。 */
const bodyOf = (source, signature) => {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const end = source.indexOf('\n  }', start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
};

const chatView = nativeSource();
const relay = read('app/src-tauri/android/native/LineRelay.kt');

test('思考正文不画流式光标', () => {
  // 设计稿的思考块没有方块光标；真机上看像输入框闪烁，用户已要求去掉。
  assert.doesNotMatch(chatView, /▌/, '思考正文不得再拼光标字符');
});

test('消息区左右各留 18dp、顶上留 10dp，气泡不贴屏幕边', () => {
  assert.match(chatView, /MSG_PAD_H_DP = 18f/, '消息区横向留白要有具名常量');
  assert.match(chatView, /MSG_PAD_TOP_DP = 10f/, '消息区顶部留白要有具名常量');
  // 左侧曾只留 2dp，真机上文字贴屏像被裁；设计稿 .msg-list 是左右同名 14px。
  // 顶部曾贴 0：首行正文紧挨顶栏，真机看起来像被裁掉，用户要求往下挪。
  assert.match(
    chatView,
    /msgRoot = LinearLayout[\s\S]{0,320}?setPadding\([\s\S]{0,160}?MSG_PAD_H_DP\)[\s\S]{0,80}?MSG_PAD_TOP_DP\)[\s\S]{0,120}?MSG_PAD_H_DP\)[\s\S]{0,80}?MSG_PAD_BOTTOM_DP\)/,
    'msgRoot 左右各 18dp、顶 10dp、底部留白用常量',
  );
});

test('历史轮次折叠态不建活动行，点开才建', () => {
  // 158 轮累计上千行活动行，冷启动同步建完会 ANR（真机实测 19 s 无响应）。
  assert.match(chatView, /private fun addCollapsibleGroup\(/, '历史折叠组要有单一入口');
  assert.match(chatView, /private fun buildActivityRows\(/, '点开折叠组才建活动行');
  assert.doesNotMatch(chatView, /private fun materialize\(/, '死代码 materialize 必须删除');
  assert.doesNotMatch(
    chatView,
    /"thought" -> \{\n\s*val row = addRow\(block, "thought"/,
    '历史渲染不许直接建行',
  );
});

test('每轮独立成块：新消息不覆盖上一轮', () => {
  assert.match(chatView, /class Turn\(/, '一轮的统计页眉 / 活动行 / 正文要收成一个对象（已抽到 ChatTurnModel.kt）');
  assert.match(chatView, /fun newTurn\(step: Boolean = false, insertIndex: Int = -1\): Turn/, '发消息要新建一轮，不能复用同一个容器');
  assert.doesNotMatch(chatView, /actsBox\.removeAllViews\(\)/, '旧实现清空活动区，会把上一轮吃掉');
});

test('历史折叠组页眉默认收起，点击展开；实时无页眉活动行常展开', () => {
  assert.match(chatView, /private fun addCollapsibleGroup\(/, '折叠组要有单一入口');
  assert.match(chatView, /visibility = View\.GONE[\s\S]{0,120}?header\.setOnClickListener/, '折叠组默认收起，点击展开');
  assert.doesNotMatch(chatView, /foldRow/, '实时轮级页眉已删除');
  assert.doesNotMatch(chatView, /private fun setFold\(/, 'setFold 三态已删除');
});

test('单条活动行完成后自动收起明细', () => {
  // 用户原话：工具调用完成后就应该自动收起来。
  assert.match(chatView, /private fun finishRow\(row: Row\)/, '行收束要有单一入口');
  assert.match(chatView, /finishRow\(row: Row\)[\s\S]{0,240}?detail\.visibility = View\.GONE/, '收束时明细收起');
});

test('信息优先：34dp 点击区不变，发送键淡底中性箭头，运行状态才上陶土色', () => {
  // 陶土实底圆钮是输入区唯一的大块饱和色，视线先落在控件上，与信息优先相反。
  // 淡底与加号同族；陶土色只留给运行中的旋转图标，那是在传达状态而不是招揽点击。
  assert.match(chatView, /SEND_BTN_DP = 34f/, '点击区仍是 34dp，弱化外观不缩触控面积');
  assert.match(chatView, /sendIcon = Glyphs\.Send\(activity, palette\.ink, 17f\)/, '箭头用中性主文字色');
  assert.match(chatView, /stopIcon = Glyphs\.Spinner\(activity, palette\.clayText, 15f\)/, '旋转图标用陶土色表示运行');
  assert.match(
    chatView,
    /sendBtn = FrameLayout\(activity\)\.apply \{\n\s*background = Theme\.rounded\(palette\.current/,
    '圆钮淡底，与加号同族',
  );
  assert.doesNotMatch(
    chatView,
    /sendBtn = FrameLayout\(activity\)\.apply \{\n\s*background = Theme\.rounded\(palette\.clay/,
    '不得回到陶土实底',
  );
  const css = read('design/app-v3/pages/app.css');
  const send = css.slice(css.indexOf('.send-btn {'), css.indexOf('@keyframes spin'));
  assert.match(send, /background: var\(--hl-current\)/, '设计源同样用淡底');
  assert.match(send, /\bcolor: var\(--fg\);/, '设计源箭头用中性主文字色');
  assert.match(send, /border: 2px solid var\(--accent-text\)/, '设计源旋转图标用陶土色');
  assert.match(chatView, /modelChip/, '输入区要保留模型 chip');
  assert.match(chatView, /composerMeta/, '统计行单独一条，不塞进连接状态');
});

test('附件走 image content part，上限与 lib 对齐', () => {
  // 宿主发送端点只收内联 base64 图片（lib/native/send.mjs）；超上限会被 lib 回 413，
  // 所以 Kotlin 侧常量必须与 lib/native/send.mjs 的 MAX_IMAGES / MAX_IMAGE_BASE64_CHARS 同值。
  const send = read('lib/native/send.mjs');
  const libMaxImages = Number((send.match(/MAX_IMAGES = (\d+)/) ?? [])[1]);
  assert.equal(libMaxImages, 4, 'lib 一条消息最多 4 张图');
  assert.match(chatView, /MAX_ATTACHMENTS = 4/, 'Kotlin 侧同值');
  assert.match(chatView, /MAX_IMAGE_BASE64_CHARS = 4 \* 1024 \* 1024/, 'Kotlin 侧同值');
  assert.equal(NATIVE_IMAGE_BASE64_MAX, 4 * 1024 * 1024, '共享单图上限必须是 4 MB');
  assert.match(send, /MAX_IMAGE_BASE64_CHARS = NATIVE_IMAGE_BASE64_MAX/, 'lib 引用共享上限');
  assert.match(chatView, /\.put\("type", "image"\)[\s\S]{0,200}?\.put\("data", a\.base64\)/, '发送要带 image part 的裸 base64');
  assert.match(chatView, /val sessionId = shell\.currentSessionId[\s\S]{0,160}?streamClient\.sendMessage\(sessionId, text, requestId, parts\)/,
    'parts 与 requestId 必须传给传输层，且回包守卫用捕获的会话 id（审计 K5）');
  assert.match(chatView, /private fun addUser\([\s\S]{0,160}?timeMs: Long\? = null,[\s\S]{0,40}?insertIndex: Int = -1/,
    '用户气泡要能带图片、接收历史时间戳，并支持上滑分页插到顶部');
});

test('用户气泡右对齐且按文字自适应宽度', () => {
  // LinearLayout 竖向的 generateDefaultLayoutParams 是 MATCH_PARENT 宽：
  // addView 不给 LayoutParams，气泡就被撑满整行；子视图测量模式变 EXACTLY，
  // TextView.maxWidth 随之失效（真机实测气泡 1356px 占满内容宽）。
  assert.match(chatView, /MSG_BUBBLE_MAX_W = 0\.74f/, '气泡最大宽度要有具名常量');
  assert.match(
    chatView,
    /wrap\.addView\(\s*bubble,\s*LinearLayout\.LayoutParams\(\s*ViewGroup\.LayoutParams\.WRAP_CONTENT,\s*ViewGroup\.LayoutParams\.WRAP_CONTENT,?\s*\)/,
    '气泡必须显式 WRAP_CONTENT，不能吃 MATCH_PARENT 默认值',
  );
  assert.match(chatView, /gravity = Gravity\.END/, '用户气泡容器右对齐');
});


test('工具折叠行显示语义摘要，不是原始 JSON 前 16 字符', () => {
  // 宿主 SUMMARY_KEYS 按工具类型取语义字段首行；截 JSON 头部只会露出 {"path":"…
  assert.match(chatView, /private fun toolPreview\(name: String, args: String\): String/, '摘要要有单一入口');
  assert.match(chatView, /private fun oneLine\(raw: String\): String/, '压成一行要单独成函数');
  const preview = bodyOf(chatView, 'fun toolPreview(');
  assert.match(preview, /"description"/, 'run_code 一类取 description');
  assert.match(preview, /"path"/, '读写一类取 path');
  assert.match(preview, /"query"/, '搜索一类取 query');
  // 工具行摘要渲染抽到 ChatTurnRenderer.refreshToolRows。
  const rows = bodyOf(chatView, 'fun refreshToolRows(');
  assert.match(rows, /row\.prev\.text = toolPreview\(/, '流式落盘时摘要走 toolPreview');
  assert.doesNotMatch(rows, /args\.take\(16\)/, '不再截原始 JSON 前 16 字符');
  const result2 = bodyOf(chatView, 'private fun applyToolResult(');
  assert.match(result2, /row\.prev\.text = toolPreview\(/, '工具结果落地时同样刷摘要（统一入口）');
});

test('中继空闲看门狗认写活动：SSE 长响应不被判空闲', () => {
  // 真机每 65 秒断一次：45 秒无新请求头就断，而 SSE 只有服务端往下写。
  assert.match(relay, /CountingOut\(cout\) \{ n -> responseBytes \+= n; link\.lastReadAt = nowMs\(\) \}/,
    '响应体写出时要续空闲时刻');
});
