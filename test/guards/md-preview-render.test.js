// MD 预览渲染守卫：md 走 Markdown.renderInto，非 md 仍源码高亮，链接回 Shell 安全路由。
//
// 用户选方案 A：md 预览渲染富文本。此守卫钉住分支、双容器切换与链接分流，
// 防止后续把查看器退回「只显示源码」或把任意链接直接丢给系统。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const VIEW = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/CodeViewerView.kt'), 'utf8');
const SHELL = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/NativeShell.kt'), 'utf8');

test('md 扩展名走 Markdown.renderInto 渲染富文本', () => {
  assert.ok(/isMarkdown\(/.test(VIEW), '查看器必须识别 md / markdown / mdx 扩展名');
  assert.ok(/Markdown\.renderInto\(/.test(VIEW), 'md 预览必须调用 Markdown.renderInto');
});

test('非 md 预览与 diff 态保持源码高亮渲染', () => {
  assert.ok(/CodeHighlight\.render\(/.test(VIEW), '非 md 文件仍走 CodeHighlight');
  assert.ok(/JsonHighlight\.render\(/.test(VIEW), 'JSON 文件仍走 JsonHighlight');
  assert.ok(/DiffRender\.render\(/.test(VIEW), 'diff 态仍走 DiffRender');
});

test('预览态切换渲染树与源码树的可见性', () => {
  assert.ok(/rendered\.visibility\s*=\s*if.*View\.VISIBLE/.test(VIEW), '必须切渲染容器可见性');
  assert.ok(/content\.visibility\s*=\s*if.*View\./.test(VIEW), '必须切源码 TextView 可见性');
  assert.ok(/addView\(stack, LinearLayout\.LayoutParams/.test(VIEW),
    'ScrollView 只能挂一个直接子 View，源码树与渲染树必须都装在 stack 里');
});

test('壳把查看器链接接进 openExternal 安全路由', () => {
  const at = SHELL.indexOf('CodeViewerView(activity');
  assert.ok(at !== -1, 'Shell 必须构造 CodeViewerView');
  const tail = SHELL.slice(at, at + 700);
  assert.ok(/openExternal/.test(tail), '查看器链接必须交 Shell 的 openExternal 分流');
});
