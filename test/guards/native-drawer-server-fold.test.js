// 抽屉里的电脑行可点折叠/展开它下面的全部内容（离线横幅 + 工作区 + 会话）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const drawer = () => readNative('DrawerView.kt');

test('电脑行有独立折叠状态，key 按机器 id 隔离', () => {
  const src = drawer();
  assert.match(src, /foldedServerKey\(/, '机器折叠 key 有专门构造函数');
  assert.match(src, /KEY_FOLDED_SERVER/, '机器折叠状态单独持久化，不与工作区混用');
});

test('点电脑头切换整台机器的内容可见性', () => {
  const src = drawer();
  assert.match(src, /val head = LinearLayout\(context\)\.apply \{[\s\S]{0,600}?setOnClickListener/,
    '机器头可点');
  assert.match(src, /bodyHost\.visibility = if \(nowFolded\) View\.GONE else View\.VISIBLE/,
    '折叠时隐藏承载全部子内容的容器');
  assert.match(src, /saveFoldedServers\(\)/, '机器折叠状态单独落盘，重开还在');
});

test('机器内容包进一个容器，折叠一次全收起', () => {
  const src = drawer();
  assert.match(src, /val bodyHost = LinearLayout\(context\)/, '机器下面所有内容挂同一个容器');
  assert.match(src, /bodyHost\.addView\(/, '内容进容器，不直接进 group');
});
