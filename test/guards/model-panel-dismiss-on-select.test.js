// 模型面板选中后收起：对齐网页版行为。
// 收起放在 models.select 成功回包后，失败保留面板让用户改选。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const chat = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

const start = chat.indexOf('private fun selectModel(');
const body = chat.slice(start, chat.indexOf('\n  private fun ', start + 1));

test('选中模型的函数存在，便于定位收起时机', () => {
  assert.ok(start > -1, 'NativeChatView.kt 应有 selectModel');
});

test('models.select 成功 → 收起模型面板', () => {
  const ok = body.indexOf('result.optBoolean("ok")');
  const dismiss = body.indexOf('inlinePanel.dismiss()');
  const otherwise = body.indexOf('} else {');
  assert.ok(ok > -1, '成功判定应读 ok 字段');
  assert.ok(dismiss > ok, '只有成功后才 dismiss');
  assert.ok(otherwise > dismiss, 'dismiss 应在成功分支内，不在失败分支');
});

test('models.select 失败 → 保留面板，不让用户丢失当前筛选', () => {
  const otherwise = body.indexOf('} else {');
  const tail = otherwise > -1 ? body.slice(otherwise) : '';
  assert.doesNotMatch(tail, /dismiss/, '失败分支不收起面板');
});

test('点行时不提前收起，等回包再决定', () => {
  const groupsStart = chat.indexOf('private fun buildModelGroups(');
  const groups = chat.slice(groupsStart, chat.indexOf('\n  private fun ', groupsStart + 1));
  assert.match(groups, /\{ selectModel\(sessionId, provider, id, name\) \}/, '行点击只发切换请求');
  assert.doesNotMatch(groups, /dismiss/, '行点击不直接关面板');
});

test('后台刷新回包 → 不把已收起的面板重新弹开', () => {
  const openStart = chat.indexOf('private fun openModelSheet(');
  const openBody = chat.slice(openStart, chat.indexOf('\n  private fun ', openStart + 1));
  assert.match(openBody, /if \(cached == null\) showModelPanel\(\)/, '只有无缓存首次拉取才弹面板');
  assert.match(openBody, /inlinePanel\.isOpen\(\)/, '有缓存时只刷新仍开着的面板');
  assert.doesNotMatch(openBody, /else showModelPanel\(\)/, '用户已关面板时不再重新打开');
});
