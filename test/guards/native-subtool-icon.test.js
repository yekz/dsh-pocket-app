// 子工具图标守卫：子工具画正常图标，唯一区别是缩进。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';
const root = new URL('../../', import.meta.url);
const view = nativeSource();

test('工具行统一画图标，子工具不特殊关图标', () => {
  assert.match(view, /Glyphs\.Tool\(/, '普通工具画扳手');
  // 守卫只拦「拿子工具判定去关图标」这个被删掉的特例。
  // `isSubagentTool` 是工具卡的数据分类（判断走哪张浮窗卡），与画不画图标无关，不算回归。
  assert.doesNotMatch(
    view,
    /isSub\w*\s*.*showIcon\s*=|showIcon\s*=\s*!?isSub|isSub\w*\s*\)?\s*&&/,
    '不能再出现「子工具判定关掉图标」的特例',
  );
});

test('子工具只有缩进差异', () => {
  assert.doesNotMatch(view, /↳/, '无 ↳ 前缀');
  assert.match(view, /if \(indent\) \{[\s\S]{0,120}?rowView\.setPadding/, '子工具缩进只在建行处');
});
