// 暂停状态的任务前画双竖线图标，不是圆点。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

test('dot(status) 对 paused 画双竖线', () => {
  const src = readNative('LivePanelView.kt');
  const body = src.slice(src.indexOf('private fun dot('), src.indexOf('private fun phaseText('));
  assert.match(body, /"paused" ->/, 'dot 识别 paused 状态');
  assert.match(body, /LayerDrawable/, '双竖线用两层矩形画');
});
