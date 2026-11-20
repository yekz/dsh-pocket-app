import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHistoryAgent } from '../app/src/history-agent.js';

// CopilotKit core 在首次 connectAgent 时无条件 agent.setMessages([])
// （node_modules/@copilotkit/core/dist/index.mjs 约 4430 行，isFreshRestore 分支）。
// 挂载前的 fire-and-forget 历史注入会被这一清空覆盖——这正是「历史不渲染」的真凶。
// createHistoryAgent 覆盖 connectAgent，在 super 返回后（清空已发生）再注入历史。
//
// 两段式（提速）：super 后先同步注入缓存（0 网络，首屏立刻有内容），
// 网络刷新放后台，返回后整体覆盖。不清空、不 await，避免首屏等一次网络往返。

function fakeAgentClass(calls) {
  return class FakeAgent {
    constructor(options) { this.options = options; }
    setMessages(messages) { calls.push(messages); this.messages = messages; }
    async connectAgent() { return { result: 'ok', newMessages: [] }; }
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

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
  await tick(); // 后台刷新是 fire-and-forget，等它跑完

  assert.equal(result.result, 'ok', 'super.connectAgent 的返回值要原样透传');
  assert.deepEqual(
    calls[calls.length - 1],
    history,
    '最后一次 setMessages 必须是历史——即清空之后才注入',
  );
});

test('缓存先同步注入，网络刷新后台覆盖', async () => {
  const calls = [];
  const cached = [{ id: 'c', role: 'user', content: '缓存' }];
  const fresh = [{ id: 'f', role: 'user', content: '刷新' }];
  let resolveLoad;
  const agent = createHistoryAgent({
    AgentClass: fakeAgentClass(calls),
    url: 'http://x/agui/run',
    fetchImpl: () => {},
    getCached: () => cached,
    loadHistory: () => new Promise((r) => { resolveLoad = r; }),
  });

  agent.setMessages([]); // CopilotKit 清空
  await agent.connectAgent({}, {});
  // connectAgent 返回时缓存已注入，网络还没回来。
  assert.deepEqual(calls[calls.length - 1], cached, '首屏立刻显示缓存，不等网络');
  assert.equal(calls.length, 2, '清空 + 缓存注入，共两次');

  resolveLoad(fresh);
  await tick();
  assert.deepEqual(calls[calls.length - 1], fresh, '网络回来后整体覆盖缓存');
});

test('fresh 失败保留缓存，不影响 connectAgent', async () => {
  const calls = [];
  const cached = [{ id: 'c', role: 'user', content: '缓存' }];
  const saved = [];
  const agent = createHistoryAgent({
    AgentClass: fakeAgentClass(calls),
    url: 'http://x/agui/run',
    fetchImpl: () => {},
    getCached: () => cached,
    saveCached: (m) => saved.push(m),
    loadHistory: async () => { throw new Error('网络挂了'); },
  });

  const result = await agent.connectAgent({}, {});
  await tick();
  assert.equal(result.result, 'ok', '历史失败不能让连接失败');
  assert.deepEqual(calls[calls.length - 1], cached, '刷新失败仍保留缓存');
  assert.equal(saved.length, 0, '刷新失败不写缓存');
});

test('fresh 成功后回写缓存', async () => {
  const calls = [];
  const fresh = [{ id: 'f', role: 'user', content: '刷新' }];
  const saved = [];
  const agent = createHistoryAgent({
    AgentClass: fakeAgentClass(calls),
    url: 'http://x/agui/run',
    fetchImpl: () => {},
    loadHistory: async () => fresh,
    saveCached: (m) => saved.push(m),
  });

  await agent.connectAgent({}, {});
  await tick();
  assert.deepEqual(saved[0], fresh, '刷新成功要回写缓存，下次进会话能秒开');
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
  await tick();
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
  assert.match(chat, /getCached:/, '要接缓存种子');
  assert.match(chat, /saveCached:/, '刷新成功要回写缓存');
  // 不能再有挂载期直接 setMessages 的 fire-and-forget 注入（会被 CopilotKit 清空覆盖）。
  assert.doesNotMatch(
    chat,
    /if\s*\(messages\.length\)\s*agent\.setMessages\(/,
    '不许在挂载期直接 setMessages——注入必须由 createHistoryAgent 在 connect 后做',
  );
});

test('历史刷新失败后按退避重试，恢复时注入历史', async () => {
  const calls = [];
  let attempt = 0;
  const fresh = [{ id: 'f', role: 'user', content: '重试后恢复的历史' }];
  const agent = createHistoryAgent({
    AgentClass: fakeAgentClass(calls),
    url: 'http://x/agui/run',
    fetchImpl: () => {},
    loadHistory: async () => {
      attempt += 1;
      // 前两次模拟隧道抖动时 remote.mux 流被 terminate。
      if (attempt < 3) throw new Error('Remote stream WebSocket closed');
      return fresh;
    },
    retryDelays: [0, 0],
  });

  await agent.connectAgent({}, {});
  // 重试是 fire-and-forget，给几个 tick 让退避重试跑完。
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(attempt, 3, '失败后要重试到成功，不能一次失败就放弃');
  assert.deepEqual(calls[calls.length - 1], fresh, '重试成功后要注入历史');
});
