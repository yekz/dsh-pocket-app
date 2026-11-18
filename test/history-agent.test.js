import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHistoryAgent } from '../app/src/history-agent.js';

// CopilotKit core 在首次 connectAgent 时无条件 agent.setMessages([])
// （node_modules/@copilotkit/core/dist/index.mjs 约 4430 行，isFreshRestore 分支）。
// 挂载前的 fire-and-forget 历史注入会被这一清空覆盖——这正是「历史不渲染」的真凶。
// createHistoryAgent 覆盖 connectAgent，在 super 返回后（清空已发生）再注入历史。

function fakeAgentClass(calls) {
  return class FakeAgent {
    constructor(options) { this.options = options; }
    setMessages(messages) { calls.push(messages); this.messages = messages; }
    async connectAgent() { return { result: 'ok', newMessages: [] }; }
  };
}

test('connectAgent 返回后注入历史，且发生在 CopilotKit 清空之后', async () => {
  const calls = [];
  const history = [{ id: '1', role: 'user', content: '你好' }];
  const agent = createHistoryAgent({
    AgentClass: fakeAgentClass(calls),
    url: 'http://x/agui/run',
    fetchImpl: () => {},
    loadHistory: async () => history,
  });

  // 模拟 CopilotKit 首次连接前的清空。
  agent.setMessages([]);
  const result = await agent.connectAgent({}, {});

  assert.equal(result.result, 'ok', 'super.connectAgent 的返回值要原样透传');
  assert.deepEqual(
    calls[calls.length - 1],
    history,
    '最后一次 setMessages 必须是历史——即清空之后才注入',
  );
});

test('历史加载失败不影响 connectAgent 正常返回', async () => {
  const calls = [];
  const agent = createHistoryAgent({
    AgentClass: fakeAgentClass(calls),
    url: 'http://x/agui/run',
    fetchImpl: () => {},
    loadHistory: async () => { throw new Error('网络挂了'); },
  });

  const result = await agent.connectAgent({}, {});
  assert.equal(result.result, 'ok', '历史失败不能让连接失败');
});

test('空历史时不调用 setMessages', async () => {
  const calls = [];
  const agent = createHistoryAgent({
    AgentClass: fakeAgentClass(calls),
    url: 'http://x/agui/run',
    fetchImpl: () => {},
    loadHistory: async () => [],
  });

  await agent.connectAgent({}, {});
  assert.equal(calls.length, 0, '没有历史就别碰消息列表');
});

test('把 url 与 fetch 透传给底层 agent 构造器', () => {
  const calls = [];
  let seen;
  class CaptureAgent {
    constructor(options) { seen = options; }
    setMessages() {}
    async connectAgent() { return {}; }
  }
  const fetchImpl = () => {};
  createHistoryAgent({
    AgentClass: CaptureAgent,
    url: 'http://x/agui/run',
    fetchImpl,
    loadHistory: async () => [],
  });
  assert.equal(seen.url, 'http://x/agui/run', 'url 要传给 HttpAgent');
  assert.equal(seen.fetch, fetchImpl, '注入的 fetch 要传给 HttpAgent');
});

test('chat.jsx 用 createHistoryAgent 接线，不留 fire-and-forget 的 setMessages', () => {
  const chat = readFileSync(new URL('../app/src/chat.jsx', import.meta.url), 'utf8');
  assert.match(chat, /createHistoryAgent\(/, '必须用 createHistoryAgent 覆盖 connectAgent');
  assert.match(chat, /AgentClass:\s*HttpAgent/, '要把 HttpAgent 传进去');
  assert.match(chat, /loadHistory,/, '要把历史加载函数传进去');
  // 不能再有挂载期直接 setMessages 的 fire-and-forget 注入（会被 CopilotKit 清空覆盖）。
  assert.doesNotMatch(
    chat,
    /if\s*\(messages\.length\)\s*agent\.setMessages\(/,
    '不许在挂载期直接 setMessages——注入必须由 createHistoryAgent 在 connect 后做',
  );
});
