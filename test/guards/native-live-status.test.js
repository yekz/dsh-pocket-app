// 进行中状态：去掉「正在思考」行，绿点移到顶栏标题左侧，时长融入统计栏。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = () => readNative('NativeChatView.kt');
const top = () => readNative('TopBarView.kt');
const shellActions = () => readNative('ShellActions.kt');

test('ShellActions 暴露进行中状态与会话时长', () => {
  const src = shellActions();
  assert.match(src, /var chatBusy: Boolean/, '进行中状态给顶栏读');
  assert.match(src, /var chatElapsed: String/, '会话时长给统计栏读');
});

test('顶栏标题左侧有呼吸点', () => {
  const src = top();
  assert.match(src, /Glyphs\.Pulse/, '用呼吸点，不用静态圆');
  assert.match(src, /addView\(livePulse/, '挂在标题组里');
  assert.match(src, /chatBusy/, '随进行中状态显隐');
});

test('消息区不再显示「正在思考」行', () => {
  const src = chat();
  assert.doesNotMatch(src, /live\(turn, "正在思考"\)|live\(liveTurn/, '旧的 live() 调用已删');
  assert.doesNotMatch(src, /turn\.liveRow\.visibility = View\.VISIBLE/, 'liveRow 永不显示');
  assert.match(src, /markLive\(/, '改由 markLive 只更新顶栏与统计栏');
});

test('会话时长只在总结条显示，统计栏不再重复', () => {
  const src = chat();
  const at = src.indexOf('private fun renderMeta(');
  const meta = src.slice(at, src.indexOf('private val metaTick', at));
  assert.doesNotMatch(meta, /parts\.add\(elapsed\)/, '统计行不再拼时长');
  assert.match(src, /elapsedText\(\)/, '时长仍由统一入口算给总结条');
});
