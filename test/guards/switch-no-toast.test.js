// 切换成功不弹 Toast，失败保留提示：模型切换与权限切换同口径。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');
const bodyOf = (sig) => {
  const start = view.indexOf(sig);
  assert.ok(start > -1, `找不到 ${sig}`);
  return view.slice(start, view.indexOf('\n  private fun ', start + 1));
};

const select = bodyOf('private fun selectModel(');
const permission = bodyOf('private fun applyPermission(');

test('models.select 成功 → 不弹「已切换」Toast', () => {
  assert.doesNotMatch(select, /"已切换 " \+ label/, '不再弹成功 Toast');
});

test('models.select 失败 → 保留失败 Toast', () => {
  assert.match(select, /Toast\.makeText\(context, if \(msg\.isEmpty\(\)\)/, '失败仍提示');
});

test('权限切换成功 → 不弹「权限已切换为」Toast', () => {
  assert.doesNotMatch(permission, /权限已切换为/, '不再弹成功 Toast');
});

test('权限切换失败 → 保留失败 Toast', () => {
  assert.match(permission, /Toast\.makeText\(context, "权限切换失败"/, '失败仍提示');
});
