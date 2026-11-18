import test from 'node:test';
import assert from 'node:assert/strict';
import { runErrorMessage, isRunErrorEvent, createRunStatus } from '../app/src/run-status.js';

// 状态回显：后端 AG-UI RUN_ERROR 事件带 message，但 CopilotKit 只用它触发重绘，
// 不把失败原因展示给用户。这里把「事件→用户可见状态」抽成纯逻辑，node:test 直测，
// 浏览器侧只做订阅与渲染。

test('runErrorMessage 优先取 event.message', () => {
  assert.equal(runErrorMessage({ type: 'RUN_ERROR', message: '写锁被占用' }), '写锁被占用');
});

test('runErrorMessage 兼容 event.error.message 与字符串 error', () => {
  assert.equal(runErrorMessage({ type: 'RUN_ERROR', error: { message: '模型无响应' } }), '模型无响应');
  assert.equal(runErrorMessage({ type: 'RUN_ERROR', error: '连接超时' }), '连接超时');
});

test('runErrorMessage 容忍非字符串并给兜底文案', () => {
  assert.equal(runErrorMessage({ type: 'RUN_ERROR', message: 500 }), '500');
  assert.equal(runErrorMessage({ type: 'RUN_ERROR' }), '运行失败（无详细信息）');
  assert.equal(runErrorMessage(null), '运行失败（无详细信息）');
});

test('isRunErrorEvent 只认 RUN_ERROR', () => {
  assert.equal(isRunErrorEvent({ type: 'RUN_ERROR' }), true);
  assert.equal(isRunErrorEvent({ type: 'RUN_FINISHED' }), false);
  assert.equal(isRunErrorEvent(null), false);
});

test('createRunStatus 初始 idle，无 message', () => {
  assert.deepEqual(createRunStatus().getSnapshot(), { status: 'idle', message: null });
});

test('createRunStatus 跟随 RUN_STARTED/RUN_ERROR/RUN_FINISHED 迁移', () => {
  const s = createRunStatus();
  s.onEvent({ type: 'RUN_STARTED' });
  assert.deepEqual(s.getSnapshot(), { status: 'running', message: null });
  s.onEvent({ type: 'RUN_ERROR', message: '写锁被占用' });
  assert.deepEqual(s.getSnapshot(), { status: 'error', message: '写锁被占用' });
  s.onEvent({ type: 'RUN_FINISHED' });
  assert.deepEqual(s.getSnapshot(), { status: 'done', message: null });
});

test('createRunStatus 忽略无关事件', () => {
  const s = createRunStatus();
  s.onEvent({ type: 'RUN_STARTED' });
  s.onEvent({ type: 'TEXT_MESSAGE_START' });
  assert.equal(s.getSnapshot().status, 'running', '文本事件不改变运行状态');
});

test('createRunStatus 的 subscribe 通知变更，unsubscribe 生效', () => {
  const s = createRunStatus();
  let notified = 0;
  const un = s.subscribe(() => { notified += 1; });
  s.onEvent({ type: 'RUN_ERROR', message: '失败' });
  assert.equal(notified, 1, '状态变化要通知订阅者');
  un();
  s.onEvent({ type: 'RUN_STARTED' });
  assert.equal(notified, 1, '退订后不再通知');
});

test('createRunStatus 的 reset 回到 idle', () => {
  const s = createRunStatus();
  s.onEvent({ type: 'RUN_ERROR', message: '失败' });
  s.reset();
  assert.deepEqual(s.getSnapshot(), { status: 'idle', message: null });
});

test('createRunStatus 保留同一 snapshot 引用（useSyncExternalStore 要求未变时引用稳定）', () => {
  const s = createRunStatus();
  const a = s.getSnapshot();
  assert.equal(s.getSnapshot(), a, '无变化时返回同一对象');
  s.onEvent({ type: 'TEXT_MESSAGE_START' });
  assert.equal(s.getSnapshot(), a, '无关事件不产生新对象');
});
