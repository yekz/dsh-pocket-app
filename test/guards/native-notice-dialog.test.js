import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const NOTICE = 'app/src-tauri/android/native/SessionNoticeDialog.kt';
const LEDGER = 'app/src-tauri/android/native/SessionLedger.kt';
const DOCS = 'design/app-design/enum-panels.md';

// 会话提醒弹窗改成「决策卡」：问题原文先被人看见，状态与会话只负责定位。
// 原生 UI 不好单测，这里钉住源码里的用户可见结构与文案；像素级效果走模拟器实测。

test('提醒弹窗按五种明确类型分流，不再用 asking 布尔值', () => {
  const src = read(NOTICE);
  assert.match(src, /internal enum class NoticeKind/, '要有明确的提醒类型枚举');
  for (const kind of ['ASK', 'PLAN', 'APPROVAL', 'DONE', 'ERROR']) {
    assert.match(src, new RegExp(`\\b${kind}\\b`), `枚举要覆盖 ${kind}`);
  }
  assert.doesNotMatch(src, /private val asking: Boolean/, '弹窗不再接收 asking:Boolean');
  assert.doesNotMatch(src, /if \(asking\)/, '不再用 asking 二分状态');
});

test('问题原文是视觉焦点：16sp 粗体、独立容器、卡内滚动', () => {
  const src = read(NOTICE);
  assert.match(src, /Theme\.text\(activity, 16f[^)]*bold = true\)/, '问题原文用 16sp 粗体');
  assert.match(src, /movementMethod = ScrollingMovementMethod/, '长问题在 TextView 内滚动');
  assert.match(src, /maxHeight = dp\(/, '问题区限高，按钮不被挤出屏幕');
  assert.match(src, /background = Theme\.rounded\(p\.inset, dp\(12f\)\.toFloat\(\)\)/, '问题区用次级表面色与卡片分层');
});

test('弹窗带机器、工作区与相对时间，用户不点进去也能定位会话', () => {
  const src = read(NOTICE);
  assert.match(src, /serverLabel: String/, '构造参数带机器名');
  assert.match(src, /workspaceLabel: String/, '构造参数带工作区名');
  assert.match(src, /relativeTime\(/, '显示相对时间');
  assert.match(src, /分钟前/, '相对时间有分钟档');
  assert.match(src, /刚刚/, '相对时间有刚刚档');
});

test('主按钮按类型给出明确动作，忽略按钮保留', () => {
  const src = read(NOTICE);
  for (const label of ['去回答', '去确认', '去处理', '看结果', '查看详情']) {
    assert.ok(src.includes(`"${label}"`), `主按钮文案要包含 ${label}`);
  }
  assert.ok(src.includes('"忽略"'), '忽略按钮保留');
  assert.match(src, /minimumHeight = dp\(48f\)/, '两个按钮点击区至少 48dp');
});

test('弹窗两层背景 + 窗口内缩：左右留出屏幕间距', () => {
  const src = read(NOTICE);
  assert.match(src, /FrameLayout\(activity\)/, '外层用 FrameLayout 包住卡片');
  assert.match(src, /setPadding\(dp\(12f\), dp\(12f\), dp\(12f\), dp\(12f\)\)/, '四边留 12dp 边框');
  assert.match(src, /Theme\.rounded\(p\.inset, dp\(20f\)\.toFloat\(\), p\.lineStrong, 1f\)/, '外层用 inset 加描边');
  assert.match(src, /addView\(\s*box/, '内层卡片挂在外壳里');
  assert.match(src, /setContentView\(outer\)/, '弹窗内容换成外壳');
  assert.match(src, /widthPixels \* 0\.92f\)\.toInt\(\)/, '窗口取屏宽 92%，外壳两侧露出屏幕');
  assert.doesNotMatch(src, /w\.setLayout\(ViewGroup\.LayoutParams\.MATCH_PARENT/, '窗口不再满宽贴住屏幕边');
});

test('弹窗没有忽略后果说明行', () => {
  const src = read(NOTICE);
  assert.doesNotMatch(src, /忽略后/, '删掉「忽略后……」那行');
  assert.doesNotMatch(src, /留在「进行中」/, '不再解释忽略后果');
});

test('状态文案与错误文案分开，失败不再显示成跑完', () => {
  const src = read(NOTICE);
  for (const label of ['需要你回答', '计划待确认', '等待审批', '任务已完成', '任务失败']) {
    assert.ok(src.includes(`"${label}"`), `状态文案要包含 ${label}`);
  }
  assert.ok(src.includes('"跑完了，结果还没看过。"'), '完成态仍用回落正文');
  assert.ok(src.includes('session.error'), '失败态用 error 原文');
});

test('调用链把类型、机器名、工作区名传进弹窗', () => {
  const src = read(LEDGER);
  assert.match(src, /fun dialogKindOf\(/, '账本要明确类型的判定入口');
  assert.match(src, /dialogKindOf\(session, server\.id\)/, 'maybeAlert 调用类型判定，带机器维度');
  assert.match(src, /server\.name/, '机器名取自服务器快照');
  assert.match(src, /ws\.title/, '工作区名取自工作区快照');
  assert.match(
    src,
    /SessionNoticeDialog\([\s\S]{0,400}dialogKindOf\(session, server\.id\)/,
    '弹窗构造参数要传明确类型',
  );
  assert.doesNotMatch(src, /val asking = stateOf\(session\)/, '不再把状态压成 asking 布尔值');
});

test('弹窗枚举同步到设计文档', () => {
  const docs = read(DOCS);
  assert.match(docs, /需要你回答/, '文档要写新状态');
  assert.match(docs, /去回答/, '文档要写新主按钮');
  assert.doesNotMatch(docs, /忽略后，会话仍会留在/, '文档同步删除忽略说明');
});
