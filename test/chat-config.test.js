// chat 视图的可测纯逻辑：模式持久化、AG-UI Agent URL、CopilotKit thread 拼接。
// JSX 组件本身靠 vite build 验证；这里只测能脱离浏览器直接跑的契约。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VIEW_MODE_KEY,
  AGUI_RUN_PATH,
  AGENT_ID,
  readViewMode,
  writeViewMode,
  aguiAgentUrl,
  threadIdOf,
} from '../app/src/chat-config.js';

function storage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

test('视图模式缺省为网页，保持既有网页版行为不被悄悄改写', () => {
  assert.equal(readViewMode(storage()), 'web');
  assert.equal(readViewMode(storage({ [VIEW_MODE_KEY]: 'garbage' })), 'web');
});

test('视图模式只认 native / web 两个值', () => {
  assert.equal(readViewMode(storage({ [VIEW_MODE_KEY]: 'native' })), 'native');
  assert.equal(readViewMode(storage({ [VIEW_MODE_KEY]: 'web' })), 'web');
});

test('写模式后读回一致，非法值归一为 web', () => {
  const s = storage();
  assert.equal(writeViewMode('native', s), 'native');
  assert.equal(readViewMode(s), 'native');
  assert.equal(writeViewMode('web', s), 'web');
  assert.equal(readViewMode(s), 'web');
  assert.equal(writeViewMode('nonsense', s), 'web');
});

test('存储读写抛错时模式函数不崩，回落到 web', () => {
  const broken = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
  };
  assert.equal(readViewMode(broken), 'web');
  assert.equal(writeViewMode('native', broken), 'native');
});

test('AG-UI Agent URL 是可解析的 http URL，路径落在插件端点', () => {
  const url = aguiAgentUrl();
  const parsed = new URL(url);
  assert.equal(parsed.protocol, 'http:');
  assert.equal(parsed.pathname, AGUI_RUN_PATH);
  assert.equal(AGUI_RUN_PATH, '/__dsh-pocket/agui/run');
});

test('threadId 由机器与会话拼接，稳定且能区分不同会话', () => {
  const a = threadIdOf('mac', 'sess-1');
  const b = threadIdOf('mac', 'sess-2');
  assert.equal(a, 'mac::sess-1');
  assert.notEqual(a, b);
  assert.equal(threadIdOf('mac', 'sess-1'), a);
});

test('Agent id 固定，供 selfManagedAgents 按名注入', () => {
  assert.equal(AGENT_ID, 'default');
});
