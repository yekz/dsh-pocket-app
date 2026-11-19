// 本地聊天页：CopilotKit v2（讲 AG-UI 协议）+ 自管 HttpAgent。
// HttpAgent 不直连插件端点（跨站无 CORS），而是注入 ipc-fetch.js 造的 fetch，
// 经 Rust pocket_fetch_stream 转发 POST /__dsh-pocket/agui/run，SSE 逐块回流。
// 会话 id 由 fetch 注入 body；CopilotKit 只认 threadId，两者分开。
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { CopilotKit, CopilotChat, useInterrupt, HttpAgent } from '@copilotkit/react-core/v2';
import '@copilotkit/react-core/v2/styles.css';
import { createIpcFetch } from './ipc-fetch.js';
import { createAttachmentFetch } from './attachment-fetch.js';
import { createCapabilities } from './capabilities.js';
import { parseHistoryPage } from './history.js';
import { createHistoryCache } from './history-cache.js';
import { createHistoryAgent } from './history-agent.js';
import { createRunStatus } from './run-status.js';
import {
  findScrollEl,
  isNearBottom,
  scrollToBottom,
  mergeOlderMessages,
  attachScroll,
} from './chat-scroll.js';
import {
  AGENT_ID,
  aguiAgentUrl,
  threadIdOf,
  readViewMode,
} from './chat-config.js';

/** 首屏消息条数。移动端一屏约 6~10 条，16 条约 1~2 屏缓冲；上拉再补更早的。 */
const FIRST_PAGE_SIZE = 16;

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

/**
 * 滚动控制器：CopilotKit 内置 pin-to-bottom 管新消息追加，但异步注入历史时
 * threadId 没变，内置不会强制滚到底。这里补两件事：
 * ① 首次消息到达时强制贴底（之后交给内置，用户上滚的暂停语义不破坏）；
 * ② 上滚到顶触发 onLoadOlder，并按新增高度修正 scrollTop 保持位置不跳。
 */
function ScrollController({ rootRef, agent, onLoadOlder, stateRef, log }) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    let detach = () => {};
    let loopRaf = 0;
    let didInitialScroll = false;
    let didAttach = false;
    let disposed = false;
    let tries = 0;

    // 一条统一轮询同时做两件事（原来拆成 90 帧挂监听 + 120 帧贴底两条，
    // 长消息渲染慢时挂监听那条约 1.5s 就放弃了，消息还没画出来 → 上拉监听
    // 永远没挂上，这正是「贴底成功但上拉无反应」的根因）：
    //  ① 滚动容器一出现就挂上拉监听；
    //  ② 消息内容一渲染出来就强制贴底（不看 isNearBottom，首屏 scrollTop=0
    //     的长内容本就不在底部）。
    // 上限 240 帧（约 4s），覆盖超长消息；两件事都完成后停。
    const loop = () => {
      if (disposed || (didAttach && didInitialScroll)) return;
      const el = findScrollEl(root);
      if (el && !didAttach) {
        // 传 root 而不是 el：CopilotKit 历史刷新会重建滚动节点，挂在旧节点上的
        // onscroll 会作废；attachScroll 现在在稳定的 root 上用捕获阶段监听。
        detach = attachScroll(root, {
          onLoadOlder,
          isLoading: () => stateRef.loading,
          log,
        });
        didAttach = true;
        try { log?.('info', `chat-scroll: 上拉监听已挂载 h=${el.scrollHeight}/${el.clientHeight}`); } catch { /* 忽略 */ }
      }
      if (el && !didInitialScroll) {
        const content = root.querySelector?.('[data-testid="copilot-scroll-content"]');
        if (content && content.children.length > 0) {
          scrollToBottom(el, 'instant');
          didInitialScroll = true;
          try { log?.('info', 'chat-scroll: 首次贴底完成'); } catch { /* 忽略 */ }
        }
      }
      if (++tries > 240) {
        try { log?.('warn', `chat-scroll: 轮询超时 attach=${didAttach} stick=${didInitialScroll}`); } catch { /* 忽略 */ }
        return;
      }
      loopRaf = requestAnimationFrame(loop);
    };
    loopRaf = requestAnimationFrame(loop);

    // 订阅仅作兜底：若首屏缓存为空、网络刷新回来后第一次有内容，补贴一次。
    const sub = agent?.subscribe?.({
      onMessagesChanged: ({ messages }) => {
        if (didInitialScroll || !Array.isArray(messages) || !messages.length) return;
        loop();
      },
    });

    return () => {
      disposed = true;
      detach();
      if (loopRaf) cancelAnimationFrame(loopRaf);
      sub?.unsubscribe?.();
    };
  }, [rootRef, agent, onLoadOlder, stateRef, log]);
  return null;
}

/** 运行状态回显：CopilotKit 收到 RUN_ERROR 只触发重绘、不展示失败原因，
 *  这里订阅 agent 事件自己渲染一条可关闭的错误条。 */
function RunErrorBanner({ runStatus }) {
  const state = useSyncExternalStore(runStatus.subscribe, runStatus.getSnapshot, runStatus.getSnapshot);
  if (state.status !== 'error' || !state.message) return null;
  return (
    <div className="chat-run-error" role="alert">
      <span className="chat-run-error-msg">{String(state.message)}</span>
      <button type="button" className="chat-run-error-close" onClick={() => runStatus.reset()} aria-label="关闭错误提示">×</button>
    </div>
  );
}

/** 把 File 读成内联 base64（宿主 prompt 只收内联，不收 uploadId）。 */
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result); // 去掉 data:...;base64, 前缀
    };
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

/**
 * 工具条：模型下拉 / 加号命令菜单 / 图片·文件选择。
 * 能力调用走能力端点（capabilities），附件读成 base64 存进 pendingRef，
 * 下一次发消息时由 attachment-fetch 注入 run 请求体。
 */
function ChatToolbar({ capabilities, pendingRef, log }) {
  const [models, setModels] = useState([]);
  const [current, setCurrent] = useState('');
  const [commands, setCommands] = useState([]);
  const [menu, setMenu] = useState(null); // 'models' | 'commands' | null
  const [busy, setBusy] = useState(false);
  // 命令执行结果：宿主 commands.execute 会回一段文本（acp-cache 报告能到几 KB）。
  // 只写日志等于用户点了命令什么也看不到，所以留一个可关闭的结果面板。
  const [commandResult, setCommandResult] = useState(null);
  const imageInput = useRef(null);
  const fileInput = useRef(null);

  const refreshModels = async () => {
    try {
      const r = await capabilities.listModels();
      if (r.ok) {
        // 组的 id 就是宿主 provider 名（models.list 的 groups[].id），模型 id 自身
        // 不带前缀。漏了 provider 就会把模型 id 当 provider 传给 selectModel，
        // 宿主回 "Select an available model before sending a message"。
        setModels((r.groups ?? []).flatMap((g) => (g.models ?? []).map((m) => ({
          ...m,
          provider: g.id ?? '',
          group: g.name ?? g.id ?? '',
        }))));
        if (r.current) setCurrent(`${r.current.provider}/${r.current.model}`);
      }
    } catch { /* 静默 */ }
  };

  const toggle = async (which) => {
    if (menu === which) { setMenu(null); return; }
    setMenu(which);
    setBusy(true);
    try {
      if (which === 'models') await refreshModels();
      if (which === 'commands') {
        const r = await capabilities.listCommands();
        if (r.ok) setCommands(r.items ?? []);
      }
    } catch { /* 静默 */ } finally { setBusy(false); }
  };

  const pickModel = async (m) => {
    setMenu(null);
    setBusy(true);
    try {
      const provider = m.provider ?? (m.id ?? '').split('/')[0];
      const model = m.model ?? ((m.id ?? '').split('/').slice(1).join('/') || m.id);
      const r = await capabilities.selectModel(provider, model);
      if (r.ok) { setCurrent(`${provider}/${model}`); log?.('info', `已切换模型 ${provider}/${model}`); }
      else log?.('warn', `切换模型失败：${r.error?.message ?? '?'}`);
    } catch { /* 静默 */ } finally { setBusy(false); }
  };

  const runCommand = async (cmd) => {
    setMenu(null);
    setBusy(true);
    try {
      const hint = cmd.input?.hint ?? (cmd.name.startsWith('/') ? cmd.name : `/${cmd.name}`);
      const r = await capabilities.executeCommand(hint === cmd.name ? `/${cmd.name}` : hint);
      if (!r.ok) {
        log?.('warn', `命令 ${cmd.name} 失败：${r.error?.message ?? '?'}`);
        setCommandResult({ name: cmd.name, text: `执行失败：${r.error?.message ?? '?'}`, failed: true });
      } else {
        // 宿主回 {execution:{commandId,result:{kind,text}}}；text 是要给用户看的内容。
        const text = r.execution?.result?.text;
        setCommandResult({
          name: cmd.name,
          text: typeof text === 'string' && text.length > 0 ? text : '命令已执行（没有输出）',
          failed: r.execution?.result?.kind === 'error',
        });
      }
    } catch (err) {
      log?.('warn', `命令 ${cmd.name} 异常：${err?.message ?? err}`);
      setCommandResult({ name: cmd.name, text: `执行异常：${err?.message ?? err}`, failed: true });
    } finally { setBusy(false); }
  };

  const onFiles = async (e, type) => {
    const files = Array.from(e.target.files ?? []);
    for (const f of files) {
      try {
        const data = await fileToBase64(f);
        pendingRef.current.push({
          type,
          data,
          mediaType: f.type || (type === 'image' ? 'image/png' : 'application/octet-stream'),
          name: f.name,
        });
        log?.('info', `已选择附件 ${f.name}`);
      } catch (err) { log?.('warn', `读取附件失败：${err?.message ?? err}`); }
    }
    e.target.value = ''; // 允许重复选同一文件
  };

  return (
    <div className="chat-toolbar">
      {/* 提问卡浮在工具条上方：工具条是唯一贴着屏幕底的锚点，卡片绝对定位 bottom:100%
          才能稳定可见。放进消息流会被 CopilotKit 的滚动区挤到视口外（真机 rect.y=-2507）。 */}
      <QuestionCards capabilities={capabilities} log={log} />
      {commandResult && (
        <div className={`chat-command-result${commandResult.failed ? ' failed' : ''}`} role="status">
          <div className="chat-command-result-head">
            <span className="chat-command-result-name">/{commandResult.name}</span>
            <button
              type="button"
              className="chat-command-result-close"
              onClick={() => setCommandResult(null)}
              aria-label="关闭命令结果"
            >×</button>
          </div>
          <pre className="chat-command-result-body">{commandResult.text}</pre>
        </div>
      )}
      {menu === 'models' && (
        <div className="chat-toolbar-menu" role="listbox" aria-label="选择模型">
          {busy && <div className="chat-toolbar-hint">加载模型…</div>}
          {!busy && models.length === 0 && <div className="chat-toolbar-hint">没有可用模型</div>}
          {models.map((m, i) => {
            const key = `${m.id ?? m.name}-${i}`;
            return (
              <button key={key} type="button" role="option" className="chat-toolbar-item" onClick={() => pickModel(m)}>
                {m.name ?? m.id ?? m.model}
              </button>
            );
          })}
        </div>
      )}
      {menu === 'commands' && (
        <div className="chat-toolbar-menu" role="menu" aria-label="命令列表">
          {busy && <div className="chat-toolbar-hint">加载命令…</div>}
          {!busy && commands.length === 0 && <div className="chat-toolbar-hint">没有可用命令</div>}
          {commands.map((c, i) => (
            <button key={`${c.name}-${i}`} type="button" role="menuitem" className="chat-toolbar-item" onClick={() => runCommand(c)}>
              {c.name}{c.description ? ` · ${c.description}` : ''}
            </button>
          ))}
        </div>
      )}
      <div className="chat-toolbar-row">
        <button type="button" className="chat-toolbar-btn" onClick={() => toggle('models')} aria-label="选择模型">
          ⚙ {current || '模型'}
        </button>
        <button type="button" className="chat-toolbar-btn" onClick={() => toggle('commands')} aria-label="命令">
          ＋ 命令
        </button>
        <button type="button" className="chat-toolbar-btn" onClick={() => imageInput.current?.click()} aria-label="选图片">
          🖼 图片
        </button>
        <button type="button" className="chat-toolbar-btn" onClick={() => fileInput.current?.click()} aria-label="选文件">
          📎 文件
        </button>
        <input ref={imageInput} type="file" accept="image/*" multiple hidden onChange={(e) => onFiles(e, 'image')} />
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => onFiles(e, 'file')} />
      </div>
    </div>
  );
}

/**
 * 提问卡：轮询能力端点的 question.cards，渲染按钮让用户回答。
 * 宿主是否发 user-questions/request 事件由真机决定；没有卡时组件不渲染任何东西。
 */
function QuestionCards({ capabilities, log }) {
  const [cards, setCards] = useState([]);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await capabilities.listCards();
        if (alive && r.ok) setCards(r.cards ?? []);
      } catch { /* 静默 */ }
    };
    void tick();
    const timer = setInterval(tick, 2000);
    return () => { alive = false; clearInterval(timer); };
  }, [capabilities]);

  const answer = async (card, question, selected) => {
    try {
      const answers = [{ id: question.id, selected: Array.isArray(selected) ? selected : [selected] }];
      const r = await capabilities.answerQuestion(card.rpcId, { answers });
      if (r.ok) {
        setCards((prev) => prev.filter((c) => c.rpcId !== card.rpcId));
        log?.('info', '已回答问题');
      } else log?.('warn', `回答失败：${r.error?.message ?? '?'}`);
    } catch { /* 静默 */ }
  };

  if (cards.length === 0) return null;
  return (
    <div className="chat-question-cards" ref={diagRef}>
      {cards.map((card) => (
        <div key={card.rpcId} className="chat-question-card" role="group" aria-label="Agent 提问">
          {card.questions.map((q, i) => {
            const key = q.id ?? `q-${i}`;
            const opts = q.options ?? [];
            return (
              <div key={key} className="chat-question">
                {q.header && <div className="chat-question-header">{q.header}</div>}
                {q.question && <div className="chat-question-text">{q.question}</div>}
                <div className="chat-question-options">
                  {opts.length > 0
                    ? opts.map((opt, j) => {
                        const label = typeof opt === 'string' ? opt : (opt.label ?? opt.text ?? opt.id ?? `选项 ${j + 1}`);
                        const value = typeof opt === 'string' ? opt : (opt.value ?? opt.id ?? label);
                        return (
                          <button key={j} type="button" className="btn" onClick={() => answer(card, q, value)}>{label}</button>
                        );
                      })
                    : <button type="button" className="btn primary" onClick={() => answer(card, q, 'ok')}>确认</button>}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function ChatInner({ agent, rootRef, onLoadOlder, stateRef, log, runStatus, capabilities, pendingRef }) {
  // useInterrupt 必须在 CopilotKit provider 内调用。renderInChat 默认 true，
  // 元素会被发布进 CopilotChat 的消息流，不用手动放置。
  useInterrupt({
    agentId: AGENT_ID,
    render: (props) => <InterruptCard {...props} />,
  });
  // 订阅 AG-UI 事件喂给运行状态机。onEvent 覆盖所有事件（RUN_* 在其中），
  // 比单独 onRunErrorEvent 更全，还能记录 running→done 的迁移。
  useEffect(() => {
    const sub = agent?.subscribe?.({
      onEvent: ({ event }) => {
        try { runStatus.onEvent(event); } catch { /* 忽略 */ }
      },
    });
    return () => sub?.unsubscribe?.();
  }, [agent, runStatus]);
  return (
    <>
      <RunErrorBanner runStatus={runStatus} />
      <ScrollController
        rootRef={rootRef}
        agent={agent}
        onLoadOlder={onLoadOlder}
        stateRef={stateRef}
        log={log}
      />
      <CopilotChat agentId={AGENT_ID} className="chat-panel" />
      <ChatToolbar capabilities={capabilities} pendingRef={pendingRef} log={log} />
    </>
  );
}

/**
 * 挂载本地聊天页。由 app/src/main.js 在 native 模式点开会话时调用。
 * 返回卸载函数，供切回网页模式时清理 React root。
 */
export function mountChat(mountEl, { serverId, sessionId }) {
  try { window.PocketUI?.logWrite?.('info', `mountChat 进入 el=${!!mountEl} server=${serverId} session=${sessionId}`); } catch { /* 忽略 */ }
  if (!mountEl) return () => {};
  const invoke = window.__TAURI__?.core?.invoke;
  const Channel = window.__TAURI__?.core?.Channel;
  // release WebView 吞 console，把 ipc-fetch 的分级日志经 PocketUI 桥写到
  // Rust native_log（App 内「诊断日志」页可见）。没有桥时 createIpcFetch
  // 自动降级到 console.info/warn/error，开发环境照样看得到。
  const logToNative = (level, message) => {
    try { window.PocketUI?.logWrite?.(level, String(message)); } catch { /* 没有原生桥时忽略 */ }
  };
  const baseFetch = createIpcFetch({
    invoke,
    Channel,
    machineId: serverId,
    sessionId,
    log: logToNative,
  });
  // 待发附件（工具栏选的图片/文件），发消息时由 attachmentFetch 一次性注入 run 请求。
  const pendingRef = { current: [] };
  const ipcFetch = createAttachmentFetch(
    baseFetch,
    () => pendingRef.current,
    () => { pendingRef.current = []; },
  );
  // 能力端点客户端：模型/命令/提问卡，复用同一 fetch 桥。
  const capabilities = createCapabilities(ipcFetch, {
    sessionId: () => sessionId,
    log: logToNative,
  });

  const threadId = threadIdOf(serverId, sessionId);
  // 运行状态机：每个会话实例独立；订阅 agent 事件驱动错误条渲染。
  const runStatus = createRunStatus();
  // 历史缓存种子：上次看过的内容同步注入首屏，网络刷新后台覆盖。
  // 模块级单例，跨多次 mountChat 复用；热路径读内存不读 localStorage。
  const historyCache = createHistoryCache();
  const rootRef = { current: mountEl };
  // 分页游标与加载锁放在一个可变对象里，ScrollController 与 loadHistory 共享。
  const stateRef = { oldestSeq: null, hasMore: false, loading: false };

  // historyOnly 拉一页：不占写锁、不发消息。beforeSeq 游标走真分页；
  // 解析出的 hasMore/oldestSeq 存进 stateRef 供上拉加载。返回 messages 数组
  // 给 createHistoryAgent（它在 connect 清空后 setMessages）。
  const fetchHistoryPage = async ({ beforeSeq } = {}) => {
    const body = {
      threadId,
      runId: `history-${threadId}-${beforeSeq ?? 'first'}`,
      sessionId,
      historyOnly: true,
      messages: [],
      maxMessages: FIRST_PAGE_SIZE,
    };
    if (beforeSeq != null) body.beforeSeq = beforeSeq;
    const res = await ipcFetch(aguiAgentUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return parseHistoryPage(await res.text());
  };

  const loadHistory = async () => {
    const page = await fetchHistoryPage();
    stateRef.oldestSeq = page.oldestSeq;
    stateRef.hasMore = page.hasMore;
    return page.messages;
  };

  // CopilotKit core 首次 connectAgent 会无条件 setMessages([]) 清空
  // （core/dist/index.mjs 约 4430 行，isFreshRestore 分支）。挂载前注入必被
  // 覆盖。createHistoryAgent 覆盖 connectAgent，在 super 返回后（清空已发生）
  // 再 setMessages(历史)，确保最后一次写入是历史。
  const agent = createHistoryAgent({
    AgentClass: HttpAgent,
    url: aguiAgentUrl(),
    fetchImpl: ipcFetch,
    loadHistory,
    // 缓存命中时同步带出分页游标，让上拉加载不等网络刷新就能用。
    getCached: () => {
      const entry = historyCache.get(threadId);
      if (!entry) return null;
      if (Number.isSafeInteger(entry.oldestSeq)) stateRef.oldestSeq = entry.oldestSeq;
      stateRef.hasMore = entry.hasMore === true;
      return entry.messages;
    },
    saveCached: (messages) => historyCache.set(threadId, {
      messages,
      oldestSeq: stateRef.oldestSeq,
      hasMore: stateRef.hasMore,
    }),
  });

  // 上拉到顶加载更早一页：beforeSeq 用首页回传的 oldestSeq，拉到后按 id 去重
  // prepend 合并；保持滚动位置不跳（补上新内容增加的高度）。
  const onLoadOlder = async () => {
    if (stateRef.loading || !stateRef.hasMore || stateRef.oldestSeq == null) return;
    const el = findScrollEl(mountEl);
    const beforeHeight = el?.scrollHeight ?? 0;
    const beforeTop = el?.scrollTop ?? 0;
    stateRef.loading = true;
    try {
      const page = await fetchHistoryPage({ beforeSeq: stateRef.oldestSeq });
      stateRef.hasMore = page.hasMore;
      if (page.oldestSeq != null) stateRef.oldestSeq = page.oldestSeq;
      if (page.messages.length) {
        const current = Array.isArray(agent.messages) ? agent.messages : [];
        agent.setMessages(mergeOlderMessages(page.messages, current));
        logToNative('info', `chat-scroll: 上拉加载 ${page.messages.length} 条更早消息`);
        // 内容在顶部变高，把 scrollTop 补上高度差，视觉停在同一条消息。
        rafScroll(() => {
          const el2 = findScrollEl(mountEl);
          if (el2) el2.scrollTop = beforeTop + (el2.scrollHeight - beforeHeight);
        });
      }
    } catch (err) {
      logToNative('error', `chat-scroll: 加载更早消息失败：${err?.message ?? err}`);
    } finally {
      stateRef.loading = false;
    }
  };

  // 移除首屏骨架（CopilotKit 尚未加载时由 index.html 的静态骨架占位）。
  const skeleton = mountEl.querySelector?.('.chat-skeleton');
  skeleton?.remove?.();

  try { window.PocketUI?.logWrite?.('info', `mountChat 构造 agent 完成，准备 root.render thread=${threadId}`); } catch { /* 忽略 */ }
  const root = createRoot(mountEl);
  root.render(
    <CopilotKit
      agentId={AGENT_ID}
      threadId={threadId}
      selfManagedAgents={{ [AGENT_ID]: agent }}
    >
      <ChatInner
        agent={agent}
        rootRef={rootRef}
        onLoadOlder={onLoadOlder}
        stateRef={stateRef}
        log={logToNative}
        runStatus={runStatus}
        capabilities={capabilities}
        pendingRef={pendingRef}
      />
    </CopilotKit>,
  );

  return () => {
    try { agent.abortRun?.(); } catch { /* 没有在跑就忽略 */ }
    root.unmount();
  };
}

/** 一次动画帧后执行，用于等 React 把新消息画进 DOM 再修正滚动。 */
function rafScroll(fn) {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn);
  else setTimeout(fn, 16);
}

/** 供 main.js 判定是否处于本地模式（读同一份持久化）。 */
export function isNativeMode() {
  return readViewMode() === 'native';
}
