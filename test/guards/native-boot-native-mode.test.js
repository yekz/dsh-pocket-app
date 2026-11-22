// 启动模式守卫：每次冷启动强制原生；只有本次会话点过切换才跟随 Rust 的 viewMode。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeShell.kt', root), 'utf8');
const chat = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

test('有本次会话切换标志', () => {
  assert.match(view, /viewModeToggledThisSession/, '必须有本次会话切换标志');
});

test('onViewState 未切换时强制原生', () => {
  const fn = view.slice(view.indexOf('private fun onViewState('), view.indexOf('\n  }', view.indexOf('private fun onViewState(')));
  assert.match(fn, /viewModeToggledThisSession/, 'onViewState 要检查切换标志');
  assert.match(fn, /"native"/, '未切换时强制 native');
});

test('writeViewMode 成功后标记已切换', () => {
  const fn = view.slice(view.indexOf('private fun writeViewMode('), view.indexOf('\n  }', view.indexOf('\n  }', view.indexOf('private fun writeViewMode(')) + 4));
  assert.match(fn, /viewModeToggledThisSession = true/, '切换成功后要标记');
});

test('发送后收键盘', () => {
  const fn = chat.slice(chat.indexOf('private fun send()'), chat.indexOf('\n  }', chat.indexOf('private fun send()')));
  assert.match(fn, /clearFocus\(\)/, '发送后输入框失焦');
  assert.match(fn, /hideSoftInputFromWindow/, '发送后收键盘');
});

test('code 语言标签提亮到 ink2 并加粗', () => {
  const fn = chat.slice(chat.indexOf('private fun renderToolInput('), chat.indexOf('\n  }', chat.indexOf('private fun renderToolInput(')));
  assert.match(fn, /ForegroundColorSpan\(palette\.ink2\)/, '标签用更亮的 ink2');
  assert.match(fn, /StyleSpan\(android\.graphics\.Typeface\.BOLD\)/, '标签加粗');
});
