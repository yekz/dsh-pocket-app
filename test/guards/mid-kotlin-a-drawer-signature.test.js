// M-26: 抽屉列表签名把子代理行只编码成 id@startAt。
// waiting 文案或 label 标题变化时签名不变，render 早返回，画面停在旧文案。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(
  new URL('../../app/src-tauri/android/native/DrawerView.kt', import.meta.url),
  'utf8',
);

test('M-26 子代理签名要覆盖等待文案与标题，不只是 id 和起点', () => {
  const start = src.indexOf('private fun signature(');
  assert.notEqual(start, -1, '找不到 signature');
  const signature = src.slice(start, start + 3000);
  const at = signature.indexOf('session.agents');
  assert.notEqual(at, -1, '签名要包含子代理投影');
  const agents = signature.slice(at, at + 500);
  assert.match(agents, /it\.waiting/, '等待文案变了必须重画问号与提示');
  assert.match(agents, /it\.label/, '子代理标题变了必须重画树上的名字');
  assert.match(agents, /it\.startAt/, '计时起点仍要参与签名，时钟才会重挂');
});
