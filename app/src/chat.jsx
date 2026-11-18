// 本地聊天页：CopilotKit v2（讲 AG-UI 协议）+ 自管 HttpAgent。
// HttpAgent 不直连插件端点（跨站无 CORS），而是注入 ipc-fetch.js 造的 fetch，
// 经 Rust pocket_fetch_stream 转发 POST /__dsh-pocket/agui/run，SSE 逐块回流。
// 会话 id 由 fetch 注入 body；CopilotKit 只认 threadId，两者分开。
import React, { useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { CopilotKit, CopilotChat, useInterrupt, HttpAgent } from '@copilotkit/react-core/v2';
import '@copilotkit/react-core/v2/styles.css';
import { createIpcFetch } from './ipc-fetch.js';
import { parseMessagesSnapshot } from './history.js';
import {
  AGENT_ID,
  aguiAgentUrl,
  threadIdOf,
  readViewMode,
} from './chat-config.js';

/** 提问卡：CopilotKit 的 useInterrupt 渲染器。DSH 侧发 standard interrupt 时显示。
 *  结构做防御性读取——AG-UI 1.0/1.1 draft 的 interrupt payload 字段可能不同。 */
function InterruptCard({ interrupt, event, resolve, cancel }) {
  const raw = interrupt ?? event?.value ?? {};
  const message = raw.message ?? raw.text ?? raw.prompt ?? raw.question ?? '需要你的确认';
  const options = raw.options ?? raw.choices ?? raw.actions ?? [];
  return (
    <div className="chat-interrupt" role="group" aria-label="Agent 提问">
      <p className="chat-interrupt-msg">{String(message)}</p>
      <div className="chat-interrupt-actions">
        {Array.isArray(options) && options.length > 0
          ? options.map((opt, i) => {
              const label = typeof opt === 'string' ? opt : (opt.label ?? opt.text ?? opt.title ?? `选项 ${i + 1}`);
              const value = typeof opt === 'string' ? opt : (opt.value ?? opt.id ?? label);
              return (
                <button key={i} type="button" className="btn" onClick={() => resolve(value)}>{label}</button>
              );
            })
          : <button type="button" className="btn primary" onClick={() => resolve({ approved: true })}>确认</button>}
        <button type="button" className="btn text" onClick={() => cancel()}>取消</button>
      </div>
    </div>
  );
}

function ChatInner() {
  // useInterrupt 必须在 CopilotKit provider 内调用。renderInChat 默认 true，
  // 元素会被发布进 CopilotChat 的消息流，不用手动放置。
  useInterrupt({
    agentId: AGENT_ID,
    render: (props) => <InterruptCard {...props} />,
  });
  return <CopilotChat agentId={AGENT_ID} className="chat-panel" />;
}

/**
 * 挂载本地聊天页。由 app/src/main.js 在 native 模式点开会话时调用。
 * 返回卸载函数，供切回网页模式时清理 React root。
 */
export function mountChat(mountEl, { serverId, sessionId }) {
  if (!mountEl) return () => {};
  const invoke = window.__TAURI__?.core?.invoke;
  const Channel = window.__TAURI__?.core?.Channel;
  const ipcFetch = createIpcFetch({
    invoke,
    Channel,
    machineId: serverId,
    sessionId,
  });

  const agent = new HttpAgent({
    url: aguiAgentUrl(),
    fetch: ipcFetch,
  });

  // 历史回放：挂载时先发一次 historyOnly 请求，把 DSH 已提交的消息灌进 agent。
  // 服务端回 MESSAGES_SNAPSHOT（不发消息、不占写锁），前端解析后用 setMessages 注入。
  // 失败/空历史静默忽略——不挡聊天页渲染。
  const threadId = threadIdOf(serverId, sessionId);
  (async () => {
    try {
      const res = await ipcFetch(aguiAgentUrl(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          threadId,
          runId: `history-${threadId}`,
          sessionId,
          historyOnly: true,
          messages: [],
        }),
      });
      const messages = parseMessagesSnapshot(await res.text());
      if (messages.length) agent.setMessages(messages);
    } catch { /* 历史加载失败不影响发消息 */ }
  })();

  const root = createRoot(mountEl);
  root.render(
    <CopilotKit
      agentId={AGENT_ID}
      threadId={threadId}
      selfManagedAgents={{ [AGENT_ID]: agent }}
    >
      <ChatInner />
    </CopilotKit>,
  );

  return () => {
    try { agent.abortRun?.(); } catch { /* 没有在跑就忽略 */ }
    root.unmount();
  };
}

/** 供 main.js 判定是否处于本地模式（读同一份持久化）。 */
export function isNativeMode() {
  return readViewMode() === 'native';
}
