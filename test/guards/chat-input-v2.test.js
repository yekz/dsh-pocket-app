import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const exists = (rel) => existsSync(new URL(`../../${rel}`, import.meta.url));
const css = () => readFileSync(new URL('../../app/src/style.css', import.meta.url), 'utf8');

/**
 * 守卫：CopilotKit / 自管 React 输入区随聊天页整段退役。
 * 原先 8 条用户可见的 UI 约束不再有承载页面，改为钉住页面与私有样式已删除，
 * 防止死代码被无人接回。原生输入区由 Kotlin NativeInlinePanel 负责。
 */

test('聊天页输入区文件已删除', () => {
  assert.equal(exists('app/src/chat.jsx'), false, 'chat.jsx 不应存在');
  assert.equal(exists('app/src/attachment-fetch.js'), false, 'attachment-fetch.js 不应存在');
});

test('输入区与模型/命令/提问卡私有样式已删除', () => {
  const s = css();
  for (const cls of [
    '.chat-composer',
    '.chat-toolbar-menu',
    '.chat-model-menu',
    '.chat-command-result',
    '.chat-question-card',
    '.chat-input-anchor',
  ]) {
    assert.doesNotMatch(s, new RegExp(cls.replace('.', '\\.')), `${cls} 样式应随聊天页一起删除`);
  }
});
