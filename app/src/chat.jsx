// 本地聊天页：CopilotKit v2（讲 AG-UI 协议）+ 自管 HttpAgent。
// HttpAgent 不直连插件端点（跨站无 CORS），而是注入 ipc-fetch.js 造的 fetch，
// 经 Rust pocket_fetch_stream 转发 POST /__dsh-pocket/agui/run，SSE 逐块回流。
// 会话 id 由 fetch 注入 body；CopilotKit 只认 threadId，两者分开。
// 输入区用 CopilotKit v2 原生 slot（CopilotChatInput），不再自造工具条：
// 加号菜单（命令/图片/文件）、附件队列、性能条都走框架，见 test/guards/chat-input-v2.test.js。
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import {
  CopilotKit, CopilotChat, CopilotChatInput, useInterrupt, HttpAgent,
} from '@copilotkit/react-core/v2';
import '@copilotkit/react-core/v2/styles.css';
import { createIpcFetch } from './ipc-fetch.js';
import { NATIVE_ROUND_SUMMARY_PATH } from './ipc-fetch.js';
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

/**
 * 本轮总结取数端点。URL 不带 query：Rust 桥会自己追加 ?token=<PIN>，
 * 多带一个 query 会拼坏鉴权。sessionId 走 ipc-fetch 注入的 JSON body。
 */
const ROUND_SUMMARY_URL = `http://localhost${NATIVE_ROUND_SUMMARY_PATH}`;
/** 与 lib/artifacts.mjs 的 ARTIFACT_PREVIEW_PATH / FILE_DOWNLOAD_PATH 同值。 */
const ARTIFACT_PREVIEW_PATH = '/__dsh-pocket/preview';
const FILE_DOWNLOAD_PATH = '/__dsh-pocket/file';

/** 毫秒 → m:ss（超过一小时补 h:）。缺省显示 —，不编造 0。 */
function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

/** token 数：千以上缩写到一位小数，其余原样；缺省 —。 */
function fmtTokens(n) {
  if (!Number.isFinite(n)) return '—';
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/** 文件大小：与产物抽屉同档，B / k / MB；缺省不显示。 */
function fmtSize(n) {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)}k`;
  return `${n} B`;
}

/** 产物查看/下载 URL：host 由 LineRelay 按当前线路补 token，这里只给路径与文件名。 */
function artifactUrl(path, name) {
  const q = new URLSearchParams({ path: String(path || ''), name: String(name || '') });
  return { preview: `${ARTIFACT_PREVIEW_PATH}?${q}`, download: `${FILE_DOWNLOAD_PATH}?${q}` };
}

/**
 * 摘要回包解析。端点契约为 JSON；旧插件走桥可能回 SSE，
 * 这里兼容任意 data: 行里的 JSON，拿不到就返回 null（不画卡，也不报错）。
 */
function parseRoundSummary(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { /* 试 SSE */ }
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    try {
      const parsed = JSON.parse(data);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch { /* 下一块 */ }
  }
  return null;
}

/**
 * 本轮总结卡片：照 design/round-summary-card/b-panel.html 的结构做网页版。
 * 耗时做主视觉；思考 / 工具 / token 三数并排；token 三段条；Top5 与产物分列。
 * 缺省 null 的字段整块隐藏，绝不把「没测到」画成 0。
 * 走正常文档流（不 absolute / fixed），挂在消息流末尾，不遮挡输入区。
 */
function RoundSummaryCard({ data, onClose }) {
  if (!data || typeof data !== 'object') return null;
  const { round, startedAt, durationMs, thoughts, tools, tokens = {}, top, artifacts } = data;
  const top5 = Array.isArray(top) ? top.slice(0, 5) : [];
  const arts = Array.isArray(artifacts) ? artifacts : [];
  const maxTop = Math.max(...top5.map((t) => (Number(t.durationMs) > 0 ? t.durationMs : 0)), 1);
  const tok = {
    input: Number(tokens.input) > 0 ? tokens.input : 0,
    output: Number(tokens.output) > 0 ? tokens.output : 0,
    cache: Number(tokens.cacheRead) > 0 ? tokens.cacheRead : 0,
  };
  const tokTotal = tok.input + tok.output + tok.cache || 1;
  const pct = (v) => Math.max(0, Math.min(100, v / tokTotal * 100));
  const hasTokens = tokens.input != null || tokens.output != null || tokens.cacheRead != null;
  const hasStats = thoughts != null || tools != null || tokens.total != null;
  const statCount = [thoughts, tools, tokens.total].filter((v) => v != null).length;
  const stamp = Number.isFinite(startedAt) ? new Date(startedAt).toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }) : '';

  return (
    <section className="chat-round-summary" role="group" aria-label="本轮总结">
      <header className="chat-round-summary-hero">
        <span className="chat-round-summary-badge" aria-hidden="true">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
        </span>
        <div className="chat-round-summary-heading">
          <h2>本轮总结</h2>
          <div className="chat-round-summary-sub">
            {round != null ? `ROUND ${round}` : 'ROUND —'}{stamp ? ` · ${stamp}` : ''}
          </div>
        </div>
        <div className="chat-round-summary-time">
          <div className="chat-round-summary-time-num">{fmtDuration(durationMs)}</div>
          <div className="chat-round-summary-cap">本轮耗时</div>
        </div>
        <button type="button" className="chat-round-summary-close" onClick={onClose} aria-label="关闭本轮总结">×</button>
      </header>

      {hasStats && (
        <div className="chat-round-summary-stats" style={{ gridTemplateColumns: `repeat(${statCount}, minmax(0, 1fr))` }}>
          {thoughts != null && (
            <div className="chat-round-summary-stat">
              <div className="chat-round-summary-k">思考次数</div>
              <div className="chat-round-summary-v">{String(thoughts)}<em>次</em></div>
            </div>
          )}
          {tools != null && (
            <div className="chat-round-summary-stat">
              <div className="chat-round-summary-k">工具调用</div>
              <div className="chat-round-summary-v">{String(tools)}<em>次</em></div>
            </div>
          )}
          {tokens.total != null && (
            <div className="chat-round-summary-stat">
              <div className="chat-round-summary-k">Token 消耗</div>
              <div className="chat-round-summary-v">{fmtTokens(tokens.total)}</div>
            </div>
          )}
        </div>
      )}

      {hasTokens && (
        <div className="chat-round-summary-tokens">
          <div className="chat-round-summary-token-top">
            <span className="chat-round-summary-cap">Token 明细</span>
            <span className="chat-round-summary-token-total">
              {fmtTokens(tokens.total)}
              {tokens.hitPercent != null && <em> · 命中 {Math.round(tokens.hitPercent)}%</em>}
            </span>
          </div>
          <div className="chat-round-summary-bar" role="img" aria-label="输入 / 输出 / 缓存命中占比">
            <i className="chat-round-summary-bar-in" style={{ width: `${pct(tok.input)}%` }} />
            <i className="chat-round-summary-bar-out" style={{ width: `${pct(tok.output)}%` }} />
            <i className="chat-round-summary-bar-cache" style={{ width: `${pct(tok.cache)}%` }} />
          </div>
          <div className="chat-round-summary-token-grid">
            {tokens.input != null && (
              <span className="chat-round-summary-token-item">
                <i className="chat-round-summary-dot-in" />输入<b>{fmtTokens(tokens.input)}</b>
              </span>
            )}
            {tokens.output != null && (
              <span className="chat-round-summary-token-item">
                <i className="chat-round-summary-dot-out" />输出<b>{fmtTokens(tokens.output)}</b>
              </span>
            )}
            {tokens.cacheRead != null && (
              <span className="chat-round-summary-token-item">
                <i className="chat-round-summary-dot-cache" />缓存命中<b>{fmtTokens(tokens.cacheRead)}</b>
              </span>
            )}
          </div>
        </div>
      )}

      {(top5.length > 0 || arts.length > 0) && (
        <div className="chat-round-summary-foot">
          {top5.length > 0 && (
            <div className="chat-round-summary-col">
              <div className="chat-round-summary-cap">耗时 Top 5</div>
              <ol className="chat-round-summary-top5">
                {top5.map((item, i) => (
                  <li key={`${item.name ?? 'tool'}-${i}`}>
                    <span className="chat-round-summary-n">{i + 1}</span>
                    <span className="chat-round-summary-nm">{String(item.name ?? item.kind ?? '工具')}</span>
                    <span className="chat-round-summary-tm">{fmtDuration(item.durationMs)}</span>
                    <span className="chat-round-summary-track">
                      <i style={{ width: `${Math.max(2, (item.durationMs || 0) / maxTop * 100)}%` }} />
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {arts.length > 0 && (
            <div className="chat-round-summary-col">
              <div className="chat-round-summary-cap">本轮产物 <span>{arts.length}</span></div>
              <ul className="chat-round-summary-arts">
                {arts.map((a, i) => {
                  const name = a.name || a.path || `产物 ${i + 1}`;
                  const url = artifactUrl(a.path, name);
                  return (
                    <li key={`${a.path ?? name}-${i}`}>
                      <span className="chat-round-summary-art-ic" aria-hidden="true">◇</span>
                      <span className="chat-round-summary-art-name" title={name}>{name}</span>
                      {a.size != null && <span className="chat-round-summary-art-size">{fmtSize(a.size)}</span>}
                      <span className="chat-round-summary-art-acts">
                        <a className="chat-round-summary-act" href={url.preview} aria-label={`查看 ${name}`} title="查看">
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" /><circle cx="12" cy="12" r="2.6" /></svg>
                        </a>
                        <button type="button" className="chat-round-summary-act" aria-label={`下载 ${name}`} title="下载"
                          onClick={() => { window.location.href = url.download; }}>
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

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

    const loop = () => {
      if (disposed || (didAttach && didInitialScroll)) return;
      const el = findScrollEl(root);
      if (el && !didAttach) {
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

/**
 * 性能条：替换 CopilotKit 的免责声明。显示速度 / 缓存命中 / 上下文占用。
 * 当前项目还没有 telemetry 端点，先显示占位"—"，接入数据源后再替换成真实读数。
 * 绝不显示编造的固定数字误导用户。
 */
function PerfBar() {
  return (
    <div className="chat-perf-wrap">
      <div className="chat-perf-bar" role="status" aria-label="会话性能指标">
        <span>— tok/s</span>
        <span aria-hidden="true">·</span>
        <span>缓存命中 —</span>
        <span aria-hidden="true">·</span>
        <span>上下文 —</span>
      </div>
    </div>
  );
}

/**
 * 模型 chip：显示当前模型，点击展开列表切换。用能力端点（capabilities）。
 * 挂在发送按钮左侧（CopilotKit sendButton slot），真机可见。
 */
function ModelChip({ capabilities, log }) {
  const [current, setCurrent] = useState('');
  const [models, setModels] = useState([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await capabilities.listModels();
        if (!alive || !r.ok) return;
        const flat = (r.groups ?? []).flatMap((g) => (g.models ?? []).map((m) => ({
          ...m,
          provider: g.id ?? '',
        })));
        setModels(flat);
        if (r.current) setCurrent(r.current.model ?? `${r.current.provider ?? ''}/${r.current.model ?? ''}`);
      } catch { /* 静默 */ }
    };
    void tick();
    return () => { alive = false; };
  }, [capabilities]);

  const pick = async (m) => {
    setOpen(false);
    setBusy(true);
    try {
      const provider = m.provider ?? (m.id ?? '').split('/')[0];
      const model = m.model ?? ((m.id ?? '').split('/').slice(1).join('/') || m.id);
      const r = await capabilities.selectModel(provider, model);
      if (r.ok) {
        setCurrent(model);
        log?.('info', `已切换模型 ${provider}/${model}`);
      } else log?.('warn', `切换模型失败：${r.error?.message ?? '?'}`);
    } catch { /* 静默 */ } finally { setBusy(false); }
  };

  return (
    <div className="chat-model-chip">
      {open && (
        <div className="chat-model-menu" role="listbox" aria-label="选择模型">
          {busy && <div className="chat-model-hint">切换中…</div>}
          {!busy && models.length === 0 && <div className="chat-model-hint">没有可用模型</div>}
          {models.map((m, i) => (
            <button
              key={`${m.id ?? m.name}-${i}`}
              type="button"
              role="option"
              className="chat-model-item"
              onClick={() => pick(m)}
            >
              {m.name ?? m.id ?? m.model}
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        className="chat-model-btn"
        aria-label="选择模型"
        onClick={() => setOpen((v) => !v)}
      >
        {current || '模型'}
      </button>
    </div>
  );
}

/**
 * 发送按钮 slot：模型 chip 在左、框架原生发送按钮在右。
 * CopilotKit 的 actions 容器是 flex（justify-end、gap-2），这里按 props 顺序
 * 先渲染 chip 再渲染默认按钮，就会得到「chip → 发送键」的排列。
 * capabilities / log 走闭包注入：renderSlot 只转发框架自己的 props。
 */
function SendButtonWithModel({ capabilities, log, ...buttonProps }) {
  return (
    <>
      <ModelChip capabilities={capabilities} log={log} />
      <CopilotChatInput.SendButton {...buttonProps} />
    </>
  );
}

/**
 * 命令结果面板：命令执行回文本（acp-cache 报告能到几 KB），要能读能滚能关。
 * 绝对定位浮在输入区上方，同提问卡。
 */
function CommandResult({ result, onClose }) {
  if (!result) return null;
  return (
    <div className={`chat-command-result${result.failed ? ' failed' : ''}`} role="status">
      <div className="chat-command-result-head">
        <span className="chat-command-result-name">/{result.name}</span>
        <button type="button" className="chat-command-result-close" onClick={onClose} aria-label="关闭命令结果">×</button>
      </div>
      <pre className="chat-command-result-body">{result.text}</pre>
    </div>
  );
}

/**
 * 框架原生输入区（input render function）：把命令/图片/文件放进加号菜单，
 * 性能条替换免责声明，附件走框架队列（选择后即显示在输入框，发送后在消息流渲染）。
 * 图片/文件入口通过触发框架隐藏的 file input 并动态设置 accept 实现，
 * 这样附件进的是 CopilotKit 自己的队列，而不是我们手写的 pending base64。
 */
function NativeInput(props) {
  const { capabilities, log, onCommandResult, ...inputProps } = props;
  const [commands, setCommands] = useState([]);

  const loadCommands = async () => {
    try {
      const r = await capabilities.listCommands();
      if (r.ok) setCommands(r.items ?? []);
      else log?.('warn', `加载命令失败：${r.error?.message ?? '?'}`);
    } catch { /* 静默 */ }
  };

  const runCommand = async (cmd) => {
    try {
      const hint = cmd.input?.hint ?? (cmd.name.startsWith('/') ? cmd.name : `/${cmd.name}`);
      const r = await capabilities.executeCommand(hint);
      if (!r.ok) {
        onCommandResult({ name: cmd.name, text: `执行失败：${r.error?.message ?? '?'}`, failed: true });
      } else {
        const text = r.execution?.result?.text;
        onCommandResult({
          name: cmd.name,
          text: typeof text === 'string' && text.length > 0 ? text : '命令已执行（没有输出）',
          failed: r.execution?.result?.kind === 'error',
        });
      }
    } catch (err) {
      onCommandResult({ name: cmd.name, text: `执行异常：${err?.message ?? err}`, failed: true });
    }
  };

  // 触发框架隐藏的 file input：先改 accept 再调 onAddFile（它内部 .click()）。
  // 框架的 file input 由 CopilotChatView 在 enabled 时渲染在 chat-panel 内。
  const pickFiles = (accept) => {
    const root = inputProps.containerRef?.current
      ?? (typeof document !== 'undefined' ? document.querySelector('.chat-panel') : null);
    const fileInput = root?.querySelector?.('input[type="file"]');
    if (fileInput) fileInput.setAttribute('accept', accept);
    if (typeof inputProps.onAddFile === 'function') inputProps.onAddFile();
  };

  const toolsMenu = [
    {
      label: '命令',
      items: commands.length > 0
        ? [...commands.map((c) => ({ label: c.name, action: () => runCommand(c) })), '-', { label: '刷新命令列表', action: loadCommands }]
        : [{ label: '加载命令…', action: loadCommands }],
    },
    '-',
    { label: '图片', action: () => pickFiles('image/*') },
    { label: '文件', action: () => pickFiles('*/*') },
  ];

  // 模型 chip 要在发送键左边：用 sendButton slot 一次渲染 chip + 框架默认按钮。
  // 不能只靠 CSS 把 disclaimer 里的 chip 挪过去——那会脱离 flex 的 actions 容器。
  const sendButton = (buttonProps) => (
    <SendButtonWithModel {...buttonProps} capabilities={capabilities} log={log} />
  );

  return (
    <CopilotChatInput
      {...inputProps}
      toolsMenu={toolsMenu}
      sendButton={sendButton}
      disclaimer={() => <PerfBar />}
      bottomAnchored
    />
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
    <div className="chat-question-cards">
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

function ChatInner({ agent, rootRef, onLoadOlder, stateRef, log, runStatus, capabilities, ipcFetch, sessionId }) {
  // useInterrupt 必须在 CopilotKit provider 内调用。renderInChat 默认 true，
  // 元素会被发布进 CopilotChat 的消息流，不用手动放置。
  useInterrupt({
    agentId: AGENT_ID,
    render: (props) => <InterruptCard {...props} />,
  });

  const [roundSummary, setRoundSummary] = useState(null);
  const aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; }, []);

  // RUN_FINISHED 是「一轮结束」的权威信号。取数走 ipc-fetch 的本地端点白名单，
  // sessionId 由 shim 注入 body；取不到会话也能取全机最近一轮，不做过滤。
  const loadRoundSummary = async () => {
    try {
      const body = sessionId ? { sessionId } : {};
      const res = await ipcFetch(ROUND_SUMMARY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = parseRoundSummary(await res.text());
      if (!aliveRef.current || !payload?.ok || !payload.summary) return;
      setRoundSummary(payload.summary);
    } catch (err) {
      log?.('warn', `本轮总结取数失败：${err?.message ?? err}`);
    }
  };

  // 订阅 AG-UI 事件喂给运行状态机。onEvent 覆盖所有事件（RUN_* 在其中）。
  useEffect(() => {
    const sub = agent?.subscribe?.({
      onEvent: ({ event }) => {
        try { runStatus.onEvent(event); } catch { /* 忽略 */ }
        if (event?.type === 'RUN_FINISHED') void loadRoundSummary();
      },
    });
    return () => sub?.unsubscribe?.();
  }, [agent, runStatus]);

  const [commandResult, setCommandResult] = useState(null);
  const inputHandler = (props) => (
    <NativeInput
      {...props}
      capabilities={capabilities}
      log={log}
      onCommandResult={setCommandResult}
    />
  );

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
      <CopilotChat
        agentId={AGENT_ID}
        className={`chat-panel${roundSummary ? ' with-summary' : ''}`}
        attachments={{ enabled: true }}
        input={inputHandler}
      />
      {/* 总结卡片走正常文档流，贴在消息流末尾；与旧悬浮卡并存，不互相替换。 */}
      {roundSummary && (
        <RoundSummaryCard data={roundSummary} onClose={() => setRoundSummary(null)} />
      )}
      {/* 绝对定位浮层都以这个锚点为参照：它贴在输入区下方，抽屉/提问卡浮在其上。
          不能加 aria-hidden：里面有模型切换、提问卡选项等可交互控件。 */}
      <div className="chat-input-anchor" role="group" aria-label="聊天输入辅助控件">
        <QuestionCards capabilities={capabilities} log={log} />
        <CommandResult result={commandResult} onClose={() => setCommandResult(null)} />
      </div>
    </>
  );
}

/** 夜间模式：CopilotKit v2 的样式只认 .dark class（不是 prefers-color-scheme），
 *  这里把系统偏好同步到 <html> 的 class，让它跟 app 自有主题一起切换。
 *  普通函数（非 hook）：mountChat 不是 React 组件，不能在里面调用 hook。
 *  返回清理函数，供卸载时摘监听。 */
function syncDarkClass() {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => document.documentElement.classList.toggle('dark', mq.matches);
  apply();
  mq.addEventListener('change', apply);
  return () => mq.removeEventListener('change', apply);
}

/**
 * 挂载本地聊天页。由 app/src/main.js 在 native 模式点开会话时调用。
 * 返回卸载函数，供切回网页模式时清理 React root。
 */
export function mountChat(mountEl, { serverId, sessionId }, { isCurrent } = {}) {
  try { window.PocketUI?.logWrite?.('info', `mountChat 进入 el=${!!mountEl} server=${serverId} session=${sessionId}`); } catch { /* 忽略 */ }
  if (!mountEl) return () => {};
  const unhookDark = syncDarkClass();
  const invoke = window.__TAURI__?.core?.invoke;
  const Channel = window.__TAURI__?.core?.Channel;
  // release WebView 吞 console，把 ipc-fetch 的分级日志经 PocketUI 桥写到
  // Rust native_log（App 内「诊断日志」页可见）。没有桥时 createIpcFetch
  // 自动降级到 console.info/warn/error，开发环境照样看得到。
  const logToNative = (level, message) => {
    try { window.PocketUI?.logWrite?.(level, String(message)); } catch { /* 没有原生桥时忽略 */ }
  };
  const ipcFetch = createIpcFetch({
    invoke,
    Channel,
    machineId: serverId,
    sessionId,
    log: logToNative,
  });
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
  // 解析出的 hasMore/oldestSeq 存进 stateRef 供上拉加载。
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
    // 落地代次令牌：过期落地（用户已切走）的后台历史刷新不许写进新会话。
    // main.js 把 openChatView 的 epoch 包成 isCurrent 传进来；不传时默认恒当前。
    isCurrent,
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
        ipcFetch={ipcFetch}
        sessionId={sessionId}
      />
    </CopilotKit>,
  );

  return () => {
    try { agent.abortRun?.(); } catch { /* 没有在跑就忽略 */ }
    unhookDark();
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
