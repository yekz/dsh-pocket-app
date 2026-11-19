import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const chat = readFileSync(new URL('../../app/src/chat.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../app/src/style.css', import.meta.url), 'utf8');

// 状态回显接线守卫：纯逻辑在 run-status.test.js 测过，这里钉住前端确实接了线，
// 防止合并时被回滚。

test('chat.jsx 引入 run-status 的 createRunStatus', () => {
  assert.match(chat, /from '\.\/run-status\.js'/, '要引入运行状态纯逻辑');
  assert.match(chat, /createRunStatus\(/, '要创建运行状态机');
});

test('chat.jsx 订阅 agent 的 onEvent/onRunErrorEvent 更新运行状态', () => {
  // RUN_ERROR 经 AG-UI onEvent 分发（也兼容专门的 onRunErrorEvent 钩子）。
  assert.match(chat, /agent\?\.subscribe\?\./, '要订阅 agent 事件');
  assert.match(chat, /onEvent\s*:/, '要在 onEvent 里读事件更新状态');
  assert.match(chat, /runStatus\.onEvent\(/, '把事件喂给状态机');
});

test('chat.jsx 用 useSyncExternalStore 渲染状态', () => {
  assert.match(chat, /useSyncExternalStore/, '用外部 store 订阅状态变化');
  assert.match(chat, /getSnapshot/, '要传 getSnapshot');
  assert.match(chat, /subscribe/, '要传 subscribe');
});

test('chat.jsx 渲染错误条，展示失败原因且可关闭', () => {
  assert.match(chat, /chat-run-error/, '要有错误条 UI');
  assert.match(chat, /RUN_ERROR|status\.message|state\.message/, '要展示错误文案');
  assert.match(chat, /reset/, '可关闭/清除错误');
});

test('style.css 定义了 chat-run-error 样式', () => {
  assert.match(css, /\.chat-run-error/, '错误条要有样式');
});
