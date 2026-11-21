// 模型 chip 守卫：进会话自动拉取并显示当前真实模型，不是恒显示「模型」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const chat = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');
const bodyOf = (src, sig) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  const e = src.indexOf('\n  }', s);
  return e < 0 ? src.slice(s) : src.slice(s, e);
};

test('进会话自动拉当前模型', () => {
  assert.ok(/private fun loadCurrentModel\(/.test(chat), '要有 loadCurrentModel 方法');
  const c = bodyOf(chat, 'fun connect()');
  assert.ok(c.includes('loadCurrentModel('), 'connect 流程要触发模型加载');
});

test('loadCurrentModel 走 models.list 并取 current 写 chip', () => {
  const m = bodyOf(chat, 'private fun loadCurrentModel(');
  assert.ok(m.length > 0, 'loadCurrentModel 必须存在');
  assert.ok(m.includes('models.list'), '必须调 models.list');
  assert.ok(/optJSONObject\("current"\)/.test(m), '必须读 current');
  assert.ok(m.includes('applyModelLabel('), '必须用 current 写模型 chip');
});
