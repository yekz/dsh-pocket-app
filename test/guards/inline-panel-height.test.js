// 内联面板高度：按真实子视图算，别让没有标题 / 搜索框的面板空出一大块。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const panel = readFileSync(new URL('app/src-tauri/android/native/NativeInlinePanel.kt', root), 'utf8');

test('面板高度按真实子视图算，无标题无搜索的面板不空一大块', () => {
  const start = panel.indexOf('fun show(anchor: View, config: PanelConfig)');
  const body = panel.slice(start, panel.indexOf('\n  /** 构造面板卡片', start));
  assert.doesNotMatch(body, /66f/, '不再用固定 66dp 开销');
  assert.match(body, /childCount/, '遍历卡片子视图');
  assert.match(body, /child\.measure\(/, '逐个量真实高度');
  assert.match(body, /paddingTop|paddingBottom/, '计入卡片内边距');
});
