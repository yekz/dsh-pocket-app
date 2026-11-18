// 历史注入的时机修复。
//
// 背景：CopilotKit core 在首次 connectAgent 时无条件 `agent.setMessages([])`
// （node_modules/@copilotkit/core/dist/index.mjs 约 4430 行，isFreshRestore 分支）。
// chat.jsx 原来在挂载 React 之前发 historyOnly 请求、拿到就 setMessages——
// 这一次注入必然被随后的清空覆盖，所以「历史会话流不渲染」。
//
// 修复：继承底层 agent，覆盖 connectAgent。super 返回时清空已经发生，
// 这时再 setMessages(历史)，历史就是最后一次写入，不会被覆盖。
// 加载失败静默忽略——不挡连接，也不挡发消息。
//
// AgentClass 由调用方显式传入（chat.jsx 传 HttpAgent，单测传假类），
// 这样本模块不 import React/CopilotKit，node:test 可以直接跑。

export function createHistoryAgent({ AgentClass, url, fetchImpl, loadHistory }) {
  if (typeof AgentClass !== 'function') {
    throw new Error('history-agent: 需要底层 Agent 构造器');
  }

  class HistoryAgent extends AgentClass {
    async connectAgent(input, subscriber) {
      const result = await super.connectAgent(input, subscriber);
      try {
        const messages = await loadHistory();
        if (Array.isArray(messages) && messages.length) this.setMessages(messages);
      } catch {
        /* 历史加载失败不影响连接与发消息 */
      }
      return result;
    }
  }

  return new HistoryAgent({ url, fetch: fetchImpl });
}
