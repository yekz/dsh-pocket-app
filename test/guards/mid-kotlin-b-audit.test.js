// 审计 M-29 / M-30 / M-31 / M-33 / M-34 / M-35 / M-36 的源码守卫。
// Kotlin 行为在模拟器里验收；这里钉住「判据确实写进了源码」，先红后绿。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = readNative('NativeChatView.kt');
const shell = readNative('NativeShell.kt');
const foot = readNative('FootBarView.kt');
const panel = readNative('NativeInlinePanel.kt');
const settings = readNative('SettingsView.kt');
const controller = readNative('PanelController.kt');

/** 按花括号配对取整段函数体，抗住内部嵌套块。 */
function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  assert.notEqual(open, -1, '找不到函数体：' + signature);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('M-29 停止回包必须复核会话归属才落 STOPPED', () => {
  const abort = bodyOf(chat, 'private fun abort()');
  assert.match(abort, /val sessionId = shell\.currentSessionId/, '发停止请求时捕获会话');
  assert.match(abort, /cancelRun\(sessionId\)/, '取消的是捕获到的会话');
  assert.match(abort, /if \(!session\.belongsTo\(sessionId\)\) return@cancelRun/, '回包判归属');
  assert.ok(
    abort.indexOf('belongsTo(sessionId)') < abort.indexOf('showEndStatus('),
    '守卫必须在画「已停止」之前',
  );
});

test('M-30 换会话清掉上一会话的统计与底栏固定读数', () => {
  const reset = bodyOf(chat, 'private fun resetForSession()');
  assert.match(reset, /stats = null/, '清掉上一会话的 /native/stats 投影');
  assert.match(reset, /metaBase = "等待统计"/, '底栏固定读数回到占位');
});

test('M-31 旧 shell.live 回包不得释放新会话的在途门与超时', () => {
  const refresh = bodyOf(shell, 'fun refreshLive()');
  assert.match(refresh, /if \(liveSessionId != sessionId\) return@whenComplete/, '先认这条回包属于哪次请求');
  const guard = refresh.indexOf('if (liveSessionId != sessionId) return@whenComplete');
  const release = refresh.indexOf('liveInFlight = false');
  assert.ok(release > -1 && guard < release, '身份判定必须在释放在途门之前');
  assert.equal((refresh.match(/liveInFlight = false/g) || []).length, 1, '释放点只能留一处');
  const callback = refresh.slice(refresh.indexOf('.whenComplete'));
  assert.equal((callback.match(/removeCallbacks\(liveTimeout\)/g) || []).length, 1, '回包里撤超时点只能留一处');
  assert.ok(
    callback.indexOf('if (liveSessionId != sessionId) return@whenComplete') < callback.indexOf('removeCallbacks(liveTimeout)'),
    '身份判定也要在撤超时之前',
  );
});

test('M-33 目标态切换时，时间线标题也算胶囊有内容', () => {
  const helper = bodyOf(foot, 'private fun applyCapsuleVisibility()');
  assert.match(helper, /lastTitleText\.isNotEmpty\(\)/, '标题参与可见性判定');
  assert.match(helper, /goalActive/, '目标态参与可见性判定');
  const renderGoal = bodyOf(foot, 'fun renderGoal(active: Boolean, rounds: String = "")');
  assert.match(renderGoal, /applyCapsuleVisibility\(\)/, 'renderGoal 走统一收口');
  const renderLive = bodyOf(foot, 'fun renderLive(');
  assert.match(renderLive, /lastTitleText = title/, '标题要记进上一拍读数');
  assert.match(renderLive, /applyCapsuleVisibility\(\)/, 'renderLive 也走统一收口');
});

test('M-34 横屏收起胶囊后，回竖屏必须按状态恢复', () => {
  const helper = bodyOf(foot, 'private fun applyCapsuleVisibility()');
  assert.match(helper, /landscape \|\|/, '横屏竖轨上不放胶囊');
  const applyLayout = bodyOf(foot, 'private fun applyLayout()');
  assert.equal(
    (applyLayout.match(/applyCapsuleVisibility\(\)/g) || []).length,
    2,
    '横屏收起与竖屏恢复各调一次',
  );
  assert.doesNotMatch(applyLayout, /capsule\.visibility = GONE/, '不能再写只收不恢复的硬编码');
});

test('M-35 行高按卡片真实内容宽度测量，不是外壳宽度', () => {
  const layout = bodyOf(panel, 'private fun layoutSheet()');
  assert.match(layout, /sheetWidth - Theme\.dp\(activity, DOCK_PAD_DP \* 2f\)/, '先扣掉卡片左右各 8dp 包围');
  assert.match(layout, /cardWidth - Theme\.dp\(activity, CARD_PAD_H_DP \* 2f\)/, '再扣掉卡片左右内边距');
  assert.match(layout, /val exact = View\.MeasureSpec\.makeMeasureSpec\(textWidth, View\.MeasureSpec\.EXACTLY\)/, '量的是内容宽度');
  assert.match(panel, /CARD_PAD_H_DP = 11f/, '卡片左右内边距要有具名常量');
  const buildCard = bodyOf(panel, 'private fun buildCard(');
  assert.match(buildCard, /setPadding\(\s*Theme\.dp\(activity, CARD_PAD_H_DP\)/, '常量与真实内边距同源');
});

test('M-36 状态推送未改变卡片读数时不重建设置页卡片', () => {
  assert.match(settings, /private var cardsSignature = ""/, '要记住上一次画出的指纹');
  const renderCards = bodyOf(settings, 'private fun renderCards(');
  assert.match(renderCards, /val signature = /, '先算当前指纹');
  assert.match(renderCards, /shell\.statuses/, '指纹含线路状态，状态变了仍要重建');
  assert.match(renderCards, /server\.name/, '指纹含机器列表，增删改仍要重建');
  assert.match(renderCards, /if \(!force && signature == cardsSignature\) return/, '读数没变就短路');
  assert.ok(
    renderCards.indexOf('signature == cardsSignature') < renderCards.indexOf('cardsBox.removeAllViews()'),
    '短路必须在 removeAllViews 之前',
  );
  const render = bodyOf(settings, 'fun render(');
  assert.match(render, /renderCards\(force\)/, 'force 要透传到卡片区');
  const open = bodyOf(controller, 'fun openSettings()');
  assert.match(open, /panel\.render\(force = true\)/, '打开设置页时强制重建，保住主题与布局是新的');
});
