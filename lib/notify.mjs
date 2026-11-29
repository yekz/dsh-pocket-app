// dsh-pocket 任务通知（三类事件：任务完成 / 任务失败终止 / 需要你回答问题）
//
// 为什么不用 Web Push：浏览器推送依赖 Google FCM（Chrome）/ Mozilla autopush，国内直连被墙，
// 普通用户收不到（历史实现见 commit 3d59941 的移除）。这里改成本机两条零依赖通道：
//
//   ① 页面内通知（Web Notification API）：插件向经代理的页面注入一小段脚本，脚本每 4 秒向
//      代理拉一次「本地」通知队列（/__dsh-pocket/notify，不转发上游、和页面同源、走同一套
//      访问密码），有新的就调 Notification 弹系统通知。手机锁屏/切后台也能收到。
//   ② 本机系统通知（macOS osascript / Linux notify-send）：没有任何页面在轮询时（电脑上
//      没开浏览器、手机也没连着），直接由 Node 进程弹系统通知，不依赖浏览器。
//
// 两条通道互斥，避免同一条消息弹两遍：
//   - 用户正看着页面（15 秒内有 focus 心跳）→ 一个都不弹（看着屏幕时通知只是噪音）
//   - 有**能弹通知**的页面（20 秒内有页面自报权限 granted）→ 只交给页面弹
//   - 都没有 → 走本机系统通知
//
// 「能弹通知」这个判据不能简化成「有页面在轮询」：局域网 http 是非安全上下文，
// Chrome/Safari 根本不给 Notification，那种页面会一直轮询却永远弹不出来，
// 按「有轮询就让给页面」处理会把通知整体吞掉。
//
// 事件源是宿主 session/event，五类事件各走一个通知类型（kind）：
//   - turn/end 的 reason.kind：completed → done，error → error
//   - tool/call 里 name === 'ask_user_question' → ask（Agent 等你回答）
//   - tool/call 里 name === 'exit_plan_mode' → plan（Agent 提交计划等你批准）
//   - approval/asked → approval（工具要批准才能跑），approval/decided 释放去重
// 计划评审没有独立事件：dsh-plan-mode 的 exit_plan_mode 内部走 userQuestions.ask，
// 所以它在事件流里与 ask_user_question 同形，只能按工具名区分。

import { spawn } from 'node:child_process';

/** 页面侧轮询/心跳端点（代理本地短路，不转发上游）。 */
export const NOTIFY_PATH = '/__dsh-pocket/notify';
/** 页面侧脚本的判重标记（写在 <script> 属性上，代理注入判重也认它）。 */
const SCRIPT_MARK = 'data-dsh-pocket-notify="1"';

/** 通知队列上限（页面连续拉不到时只保留最近这些）。 */
const MAX_ITEMS = 50;
/** focus 心跳有效期：这段时间内认为用户正看着页面。 */
const FOCUS_TTL_MS = 15000;
/** 有效页面有效期：这段时间内认为有页面真能弹通知（权限 granted），通知交给页面弹。 */
const PAGE_ALIVE_TTL_MS = 20000;
/** 正文最大长度（系统通知里过长会被截断，先自己截）。 */
const MAX_BODY = 160;
/** 标题最大长度。 */
const MAX_TITLE = 80;

/**
 * 通知类型清单（SSOT）：顺序即设置页展示顺序。
 * 新增类型只需在这里加一项，并在 onSessionEvent 里产出对应 kind。
 */
export const NOTIFY_KINDS = ['ask', 'plan', 'approval', 'done', 'error'];

/**
 * 计划评审的工具名（宿主 dsh-plan-mode 的 EXIT_PLAN_MODE 常量）。
 * 计划评审没有独立事件，只能按这个工具名从 tool/call 里认出来。
 */
export const EXIT_PLAN_MODE_TOOL = 'exit_plan_mode';

/** 取 markdown 计划的第一个标题（宿主 exit_plan_mode 要求 plan 以 # 开头）。 */
function firstHeading(text) {
  const m = /^#{1,6}[ \t]+(.+?)[ \t]*$/m.exec(String(text ?? ''));
  return m ? m[1].trim() : '';
}

/** 从 exit_plan_mode 的 arguments（JSON 字符串）里取计划标题。 */
function planTextOf(rawArgs) {
  try {
    const parsed = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs;
    const plan = typeof parsed?.plan === 'string' ? parsed.plan : '';
    if (!plan) return '';
    return firstHeading(plan) || clamp(plan.replace(/^#{1,6}[ \t]*/gm, ''), MAX_BODY);
  } catch {
    return '';
  }
}

const clamp = (text, max) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

const sessionIdOf = (session) => {
  const id = session?.id ?? session?.header?.id;
  return id === undefined || id === null ? null : String(id);
};

/** 子代理会话不通知（它们的 turn 结束会刷屏，用户关心的是主会话）。 */
const isSubagentSession = (session) => {
  if (!session) return false;
  if (session.header?.parentSession) return true;
  return session.header?.origin === 'subagent';
};

/** 从 ask_user_question 的 arguments（JSON 字符串）里取一句人话。 */
function questionTextOf(rawArgs) {
  try {
    const parsed = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs;
    const list = Array.isArray(parsed?.questions) ? parsed.questions : [];
    const first = list[0];
    if (!first) return '';
    const header = typeof first.header === 'string' ? first.header.trim() : '';
    const question = typeof first.question === 'string' ? first.question.trim() : '';
    const text = header && question ? `${header}：${question}` : (question || header);
    if (list.length > 1) return `${text}（共 ${list.length} 个问题）`;
    return text;
  } catch {
    return '';
  }
}

/** AppleScript 字符串转义：反斜杠与双引号，其余控制字符直接去掉。 */
const escapeAppleScript = (text) => String(text ?? '')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/\\/g, '\\\\')
  .replace(/"/g, '\\"');

/**
 * 本机系统通知发送器（不依赖浏览器）。
 * macOS 用 osascript（系统自带、无需授权弹框），Linux 用 notify-send（有就发、没有就静默），
 * Windows 暂不支持（PowerShell toast 需要额外模块，留着以后再说）。
 * 失败一律静默：通知发不出去不该影响 DSH 本身。
 */
function defaultNativeSender({ log = console } = {}) {
  const platform = process.platform;
  if (platform !== 'darwin' && platform !== 'linux') return () => {};
  return (item) => {
    try {
      const title = clamp(item?.title, MAX_TITLE);
      const body = clamp(item?.body, MAX_BODY);
      let child;
      if (platform === 'darwin') {
        const script = `display notification "${escapeAppleScript(body)}" with title "${escapeAppleScript(title)}"`;
        child = spawn('osascript', ['-e', script], { stdio: 'ignore', detached: true });
      } else {
        child = spawn('notify-send', [title, body], { stdio: 'ignore', detached: true });
      }
      child?.on?.('error', () => { /* 没有 osascript/notify-send：静默 */ });
      child?.unref?.();
    } catch (err) {
      log?.debug?.('dsh-pocket: notify native failed | 系统通知发送失败: %s', err?.message ?? err);
    }
  };
}

/**
 * 通知中枢：订阅 session/event 产出通知，同时给页面提供队列。
 *
 * @param {object} [opts]
 * @param {() => boolean} [opts.getEnabled] 通知总开关（settings.notifyEnabled）
 * @param {() => (object|null)} [opts.getKinds] 逐类型开关（settings.notifyKinds）；返回 null = 全开
 * @param {object} [opts.log] 日志
 * @param {(item: object) => void} [opts.sendNative] 本机系统通知发送器（测试可替换）
 * @param {() => number} [opts.clock] 时间源（测试可替换）
 */
export function createNotifyHub({ getEnabled = () => true, getKinds = () => null, log = console, sendNative = null, clock = () => Date.now() } = {}) {
  /** @type {{id:number,seq:number,kind:string,title:string,body:string,url:string,at:number}[]} */
  const items = [];
  /** sessionId → 会话标题（来自 session/title 事件） */
  const titles = new Map();
  /** 正在等回答的 callId → true（避免同一问重复通知） */
  const pendingAsks = new Set();
  /** 已通知过的审批 id → true（同一审批只通知一次，decided 后释放） */
  const pendingApprovals = new Set();
  /**
   * 抽屉要的「当前这一刻卡在哪」：sessionId → {waiting, error}。
   * 通知队列是发过就消费的，这里另折一份可查询的常驻状态，供 /sessions 快照读取。
   * 事件流是唯一权威：宿主 userQuestions 投影只认带 timeout 的 ask_user_question，
   * 审批 approval/asked 与计划评审 exit_plan_mode 都不进那份投影，只能靠这里补。
   */
  /** @type {Map<string,{waiting:string,kind:string,error:string,askCallId:string}>} */
  const signals = new Map();
  /** callId → sessionId：tool/result 只带 callId，靠它找回要清哪条会话的 waiting */
  const askSessionByCall = new Map();
  /** approval id → sessionId：approval/decided 同理 */
  const approvalSessionById = new Map();
  let seq = 0;
  let lastFocusAt = 0;
  /** 最近一次「有页面能真正弹通知」的时间（权限 granted）；只有它才值得把通知让给页面 */
  let lastPageOkAt = 0;

  const native = sendNative ?? defaultNativeSender({ log });

  const enabled = () => {
    try { return getEnabled() !== false; } catch { return true; }
  };

  /** 某一类事件是否要通知（总开关之外的第二层；缺省 = 全开）。 */
  const kindEnabled = (kind) => {
    let kinds;
    try { kinds = getKinds?.(); } catch { kinds = null; }
    if (!kinds || typeof kinds !== 'object') return true;
    return kinds[kind] !== false;
  };

  const titleOf = (session) => {
    const id = sessionIdOf(session);
    const t = id ? titles.get(id) : null;
    return t ? clamp(t, MAX_TITLE) : '';
  };

  /** 取（必要时建）一条会话的信号记录。 */
  const signalOf = (sid) => {
    if (!sid) return null;
    let s = signals.get(sid);
    if (!s) { s = { waiting: '', kind: '', error: '', askCallId: '', turnAt: 0 }; signals.set(sid, s); }
    return s;
  };
  /**
   * 写一条会话的等待信号。
   *
   * 文本、类型与 callId 必须同进同退：只清文本不清类型，下一条事件就会读到上一次的 kind，
   * 壳按它选错渠道（比如把「任务完成」发到「等你回答」）。
   */
  const setWaiting = (sig, waiting, kind, callId = '') => {
    if (!sig) return;
    sig.waiting = waiting || '';
    sig.kind = sig.waiting ? kind : '';
    sig.askCallId = sig.waiting ? callId : '';
  };
  /**
   * 作答成功后的即时清号。宿主 tool/result 晚到、丢事件或走晚答路径时，
   * 抽屉不该一直亮问号。带 callId 时只清正在挂着的那一问；
   * 老宿主没给 id，就清本会话当前这一问。
   */
  const clearWaiting = (sessionId, callId = '') => {
    const sid = sessionId === undefined || sessionId === null ? '' : String(sessionId);
    const sig = sid ? signals.get(sid) : null;
    if (!sig || !sig.waiting) return false;
    const key = callId === undefined || callId === null ? '' : String(callId);
    if (key && sig.askCallId && sig.askCallId !== key) return false;
    const ownerId = key || sig.askCallId;
    setWaiting(sig, '', '');
    if (ownerId) {
      pendingAsks.delete(ownerId);
      if (askSessionByCall.get(ownerId) === sid) askSessionByCall.delete(ownerId);
    }
    return true;
  };
  /** 读取全部会话信号的浅拷贝（避免调用方改到内部对象）。 */
  const listSignals = () => {
    const out = {};
    for (const [id, s] of signals) {
      out[id] = { waiting: s.waiting, kind: s.kind, error: s.error, turnAt: s.turnAt };
    }
    return out;
  };

  /**
   * 没有「能弹通知的页面」在轮询、且用户没在看页面时，才走本机系统通知。
   *
   * 注意判据是 lastPageOkAt（页面自报权限 granted）而不是「有请求过来」：
   * 局域网 http 是**非安全上下文**，Chrome/Safari 都不给 Notification，
   * 这种页面在轮询但永远弹不出来——若按「有轮询就让给页面」处理，通知会被吞掉。
   */
  const maybeNative = (item) => {
    try {
      const now = clock();
      if (now - lastFocusAt < FOCUS_TTL_MS) return;
      if (now - lastPageOkAt < PAGE_ALIVE_TTL_MS) return;
      native(item);
    } catch { /* 通知失败不影响主流程 */ }
  };

  /** 推一条通知进队列；返回通知项（开关关闭时返回 null）。 */
  const push = ({ kind, title, body, url }) => {
    if (!enabled()) return null;
    if (!kindEnabled(kind)) return null;
    seq += 1;
    const item = {
      id: seq,
      seq,
      kind,
      title: clamp(title, MAX_TITLE),
      body: clamp(body, MAX_BODY),
      url: typeof url === 'string' && url ? url : '/',
      at: clock(),
    };
    items.push(item);
    if (items.length > MAX_ITEMS) items.splice(0, items.length - MAX_ITEMS);
    maybeNative(item);
    return item;
  };

  /** 宿主 session/event 观察者（session, event）。 */
  const onSessionEvent = (session, event) => {
    try {
      const type = event?.type;
      if (typeof type !== 'string') return;
      const sid = sessionIdOf(session);

      if (type === 'session/title') {
        const title = event?.data?.title;
        if (sid && typeof title === 'string' && title) titles.set(sid, title);
        return;
      }
      if (isSubagentSession(session)) return;

      // 新一轮开始：上一轮留下的失败/等待都在这一刻作废，
      // 同时记下本轮的起点——抽屉与聊天页的「进行中」时长都以它为准。
      if (type === 'turn/start') {
        const sig = signalOf(sid);
        if (sig) {
          sig.error = '';
          setWaiting(sig, '', '');
          sig.turnAt = Number.isFinite(event?.time) ? event.time : clock();
        }
        return;
      }

      if (type === 'tool/call') {
        const data = event?.data;
        const name = data?.name;
        const isAsk = name === 'ask_user_question';
        // 计划评审在事件流里与 ask_user_question 同形（exit_plan_mode 内部走 userQuestions.ask），
        // 只能按工具名区分：归 plan 类，不再重复发一条「需要你回答」。
        const isPlan = name === EXIT_PLAN_MODE_TOOL;
        if (!isAsk && !isPlan) return;
        const callId = data?.callId === undefined || data?.callId === null ? '' : String(data.callId);
        if (callId && pendingAsks.has(callId)) return;
        if (callId) pendingAsks.add(callId);
        if (pendingAsks.size > 200) pendingAsks.clear();
        // 事件流信号：无论通知是否发出（开关关掉时 push 返回 null），抽屉都要亮问号。
        const sig = signalOf(sid);
        setWaiting(
          sig,
          isPlan ? planTextOf(data?.arguments) || '计划评审' : questionTextOf(data?.arguments) || '需要你的回答',
          isPlan ? 'plan' : 'ask',
          callId,
        );
        if (sig && callId) askSessionByCall.set(callId, sid);
        const sessionLabel = titleOf(session);
        if (isPlan) {
          const plan = planTextOf(data?.arguments);
          push({
            kind: 'plan',
            title: '📋 计划评审 | Plan review',
            body: plan
              ? `${sessionLabel ? `${sessionLabel} · ` : ''}${plan}`
              : (sessionLabel ? `${sessionLabel} · Agent 提交了计划，等你批准` : 'Agent 提交了计划，等你批准 | approve the plan to continue'),
            url: '/',
          });
          return;
        }
        const question = questionTextOf(data?.arguments);
        push({
          kind: 'ask',
          title: '🙋 需要你的回答 | Waiting for your answer',
          body: question || (sessionLabel ? `${sessionLabel} · Agent 正在等你回答` : 'Agent 正在等你回答 | an answer is required'),
          url: '/',
        });
        return;
      }

      if (type === 'approval/asked') {
        // 工具要用户批准才能执行（dsh-user-approval）：payload = { id, toolName, callId?, reason? }
        const data = event?.data;
        const id = data?.id === undefined || data?.id === null ? '' : String(data.id);
        if (id && pendingApprovals.has(id)) return;
        if (id) pendingApprovals.add(id);
        if (pendingApprovals.size > 200) pendingApprovals.clear();
        const sig = signalOf(sid);
        setWaiting(
          sig,
          typeof data?.reason === 'string' && data.reason.trim()
            ? data.reason.trim()
            : (typeof data?.toolName === 'string' && data.toolName ? `工具 ${data.toolName} 要你批准` : '有操作要你批准'),
          'approval',
        );
        if (sig && id) approvalSessionById.set(id, sid);
        const tool = typeof data?.toolName === 'string' ? data.toolName : '';
        const reason = typeof data?.reason === 'string' ? data.reason.trim() : '';
        const sessionLabel = titleOf(session);
        const head = sessionLabel ? `${sessionLabel} · ` : '';
        const what = tool ? `工具 ${tool} 要你批准` : '有操作要你批准';
        push({
          kind: 'approval',
          title: '🔐 待审批 | Approval required',
          body: `${head}${reason ? `${what}：${reason}` : what}`,
          url: '/',
        });
        return;
      }

      if (type === 'approval/decided') {
        const id = event?.data?.id;
        if (id !== undefined && id !== null) {
          const key = String(id);
          pendingApprovals.delete(key);
          const owner = approvalSessionById.get(key);
          if (owner) { setWaiting(signals.get(owner), '', ''); approvalSessionById.delete(key); }
        }
        return;
      }

      if (type === 'user/message') {
        // 限时提问超时后，补答走 user/message 而不是 tool/result。
        // 宿主投影也认 source.callId 结算这一问，这里同步灭掉抽屉的问号。
        const source = event?.data?.source;
        if (source?.kind === 'user-question-reply') clearWaiting(sid, source.callId);
        return;
      }

      if (type === 'tool/result') {
        // ToolResultMessage 的字段名是 toolCallId（dsh-llm/src/message.ts:177），
        // 不是 callId——写错会让 pendingAsks 永不释放，同一问再问一次就不通知了。
        const data = event?.data;
        const callId = data?.callId ?? data?.message?.callId ?? data?.message?.toolCallId;
        if (callId !== undefined && callId !== null) clearWaiting(sid, String(callId));
        return;
      }

      if (type === 'turn/end') {
        const reason = event?.data?.reason ?? event?.reason;
        const kind = reason?.kind;
        const sig = signalOf(sid);
        // 一轮结束：等待与本轮起点都在这一刻作废（还挂着的 ask/审批也被这一轮收走了）。
        setWaiting(sig, '', '');
        if (sig) sig.turnAt = 0;
        if (kind === 'completed') {
          const sessionLabel = titleOf(session);
          push({
            kind: 'done',
            title: '✅ 任务完成 | Task done',
            body: sessionLabel ? `${sessionLabel} · Agent 已完成任务，点开查看结果` : 'Agent 已完成任务，点开查看结果 | task finished',
            url: '/',
          });
          return;
        }
        if (kind === 'error') {
          const detail = reason?.error?.message ?? reason?.error?.code ?? '';
          if (sig) sig.error = String(detail || '任务异常终止');
          const sessionLabel = titleOf(session);
          const head = sessionLabel ? `${sessionLabel} · ` : '';
          push({
            kind: 'error',
            title: '❌ 任务失败 | Task failed',
            body: `${head}${clamp(detail, MAX_BODY) || '任务异常终止 | turn ended with an error'}`,
            url: '/',
          });
        }
        return;
      }
    } catch (err) {
      log?.debug?.('dsh-pocket: notify event handler failed | 通知事件处理失败: %s', err?.message ?? err);
    }
  };

  /** 代理本地端点（GET，不转发上游）：?since=N 拉新通知，?focus=1 报「用户正看着」。 */
  const handleRequest = (req, res) => {
    const sendJson = (code, obj) => {
      try {
        const body = JSON.stringify(obj);
        res.writeHead(code, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body),
        });
        res.end(body);
      } catch { try { res.destroy(); } catch { /* 忽略 */ } }
    };

    let url;
    try { url = new URL(req.url ?? '/', 'http://dsh.invalid'); } catch { return sendJson(400, { ok: false }); }
    const pathname = url.pathname;

    // 页面内通知用的 Service Worker（Android Chrome 不支持 new Notification，必须走 SW）
    if (pathname === `${NOTIFY_PATH}/sw.js`) {
      const body = NOTIFY_SW;
      try {
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
          'service-worker-allowed': '/',
          'content-length': Buffer.byteLength(body),
        });
        res.end(body);
      } catch { /* 忽略 */ }
      return undefined;
    }

    if (pathname !== NOTIFY_PATH) return sendJson(404, { ok: false });

    // 开关关掉期间不积累通知：关掉时把队列清空，重新打开也不会补弹一堆旧的
    const on = enabled();
    if (!on && items.length) { items.length = 0; }

    const now = clock();
    if (url.searchParams.get('focus') === '1') lastFocusAt = now;
    // 页面自报通知权限：只有 granted 的页面才算「能把通知弹出来」
    if (url.searchParams.get('perm') === 'granted') lastPageOkAt = now;

    // 不带 since = 页面首帧「对齐基线」：只回当前 seq，不回历史，避免一开页就弹一堆旧通知
    const raw = url.searchParams.get('since');
    const since = Number(raw);
    const hasSince = raw !== null && Number.isFinite(since) && since >= 0;
    const list = hasSince ? items.filter((item) => item.seq > since).slice(-MAX_ITEMS) : [];
    return sendJson(200, {
      ok: true,
      enabled: on,
      seq,
      items: list,
    });
  };

  return {
    push,
    onSessionEvent,
    handleRequest,
    /** 抽屉读的常驻会话状态：sessionId → {waiting, error}。 */
    listSignals,
    /** 作答成功后即时清号；带 callId 时只清正在挂的那一问。 */
    clearWaiting,
    /** 测试/联调用：当前队列长度。 */
    size: () => items.length,
    dispose: () => {
      items.length = 0;
      titles.clear();
      pendingAsks.clear();
      pendingApprovals.clear();
      signals.clear();
      askSessionByCall.clear();
      approvalSessionById.clear();
    },
  };
}

/** Service Worker 脚本：只负责点击通知时拉起页面，不拦截任何请求。 */
const NOTIFY_SW = `self.addEventListener('notificationclick', function (event) {
  try { event.notification.close(); } catch (e) {}
  event.waitUntil((async function () {
    try {
      var all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (var i = 0; i < all.length; i++) {
        var c = all[i];
        if (c.url && c.url.indexOf('http') === 0) { try { await c.focus(); return; } catch (e) {} }
      }
      await self.clients.openWindow('/');
    } catch (e) {}
  })());
});
`;

/**
 * 注入到页面的通知脚本（代理注入到 HTML <head> 里）。
 *
 * 职责：定时拉本地通知队列 → 有新的就弹系统通知；把「用户正看着页面」的 focus 心跳
 * 带给服务端（服务端据此避免重复弹）；并把权限状态上报给服务端。
 *
 * 投递顺序：Android App 的原生桥（window.PocketNotify，WebView 里唯一能弹的通道）
 * → 页面 new Notification（桌面/移动浏览器）→ Service Worker（Android Chrome 必须走它）。
 * 同时暴露 window.__dshPocketNotify 给设置页，让「任务通知」开关能同步申请权限。
 */
export function notifyScript() {
  return `<script ${SCRIPT_MARK}>!function(){try{
if(self.__dshPocketNotifyShim)return;self.__dshPocketNotifyShim=1;
var EP=${JSON.stringify(NOTIFY_PATH)};
var seq=0,enabled=true,primed=false,shown={},shownCount=0;
// Android App 的 WebView 根本没有 Web Notification API（new Notification 抛异常、
// ServiceWorker 也不弹系统通知），所以原生侧另开了一条桥：window.PocketNotify。
// 由 MainActivity 的 NotifyBridge 注入，permission()/requestPermission()/post() 三个方法。
// 有桥就一律走桥——它才是 App 内唯一真能弹通知的地方。
function bridge(){try{var b=self.PocketNotify;return b&&typeof b.post==='function'?b:null;}catch(e){return null;}}
function focused(){try{return document.visibilityState==='visible'&&document.hasFocus();}catch(e){return false;}}
function supported(){try{return !!bridge()||!!(self.Notification||(navigator&&navigator.serviceWorker));}catch(e){return false;}}
function permission(){
  var b=bridge();
  if(b){try{var v=b.permission();return typeof v==='string'?v:'unsupported';}catch(e){return 'unsupported';}}
  try{return self.Notification?self.Notification.permission:'unsupported';}catch(e){return 'unsupported';}
}
// Android Chrome 不给页面 new Notification（抛 Illegal constructor），只能走 Service Worker，
// 而 navigator.serviceWorker.ready 在没注册过 SW 时永远不 resolve——所以授权之后必须补注册，
// 否则「点了允许通知、却一条都弹不出来」。
function ensureSw(){
  try{
    if(bridge())return;
    if(!navigator.serviceWorker)return;
    if(self.__dshPocketNotifySw)return;
    self.__dshPocketNotifySw=1;
    navigator.serviceWorker.register(EP+'/sw.js',{scope:'/'}).catch(function(){self.__dshPocketNotifySw=0;});
  }catch(e){}
}
function requestPermission(){
  var b=bridge();
  if(b){
    // Android 的权限框是异步的、JS 拿不到回调：先请一次，再轮询桥的 permission()
    // （设置页那个「允许通知」按钮据此从 default 翻成 granted/denied）。
    try{b.requestPermission();}catch(e){return Promise.resolve('error');}
    return new Promise(function(resolve){
      var n=0;
      var timer=setInterval(function(){
        n++;
        var v=permission();
        if(v!=='default'||n>=20){clearInterval(timer);resolve(v);}
      },500);
    });
  }
  try{
    if(!self.Notification)return Promise.resolve('unsupported');
    if(self.Notification.permission!=='default'){if(self.Notification.permission==='granted')ensureSw();return Promise.resolve(self.Notification.permission);}
    var p=self.Notification.requestPermission();
    if(p&&typeof p.then==='function')return p.then(function(v){if(v==='granted')ensureSw();return v;},function(){return 'denied';});
  }catch(e){}
  return Promise.resolve('error');
}
function onClick(){try{self.focus();}catch(e){}try{if(location.pathname!=='/')location.href='/';}catch(e){}}
function showViaPage(it){
  try{
    var n=new self.Notification(it.title||'DSH Pocket',{body:it.body||'',tag:'dsh-pocket-'+it.seq,renotify:false});
    n.onclick=function(){try{n.close();}catch(e){}onClick();};
    setTimeout(function(){try{n.close();}catch(e){}},25000);
    return true;
  }catch(e){return false;}
}
function show(it){
  if(!enabled)return;
  if(focused())return;
  if(permission()!=='granted')return;
  var b=bridge();
  if(b){
    // 原生桥自己处理点击回 App，不需要页面再做什么。
    // kind 一起传过去：原生按事件类型分渠道投递，系统设置里才能逐类静音。
    try{if(b.post(it.title||'DSH Pocket',it.body||'',String(it.kind||'done'))===true)return;}catch(e){}
  }
  if(showViaPage(it))return;
  try{
    if(!navigator.serviceWorker)return;
    navigator.serviceWorker.ready.then(function(reg){
      try{reg.showNotification(it.title||'DSH Pocket',{body:it.body||'',tag:'dsh-pocket-'+it.seq,data:{url:'/'}});}catch(e){}
    }).catch(function(){});
  }catch(e){}
}
function tick(sig){
  try{
    // 首帧不带 since：只跟服务端对齐到「此刻」，不把开页前积压的通知一次全弹出来
    var q='?perm='+permission();
    if(primed)q='?since='+seq+(focused()?'&focus=1':'')+'&perm='+permission();
    fetch(EP+q,{credentials:'include',cache:'no-store',signal:sig}).then(function(r){
      if(!r.ok)return null;
      return r.json();
    }).then(function(d){
      if(!d||d.ok!==true)return;
      enabled=d.enabled!==false;
      if(!primed){primed=true;if(typeof d.seq==='number')seq=d.seq;return;}
      var list=d.items||[];
      for(var i=0;i<list.length;i++){
        var it=list[i];
        if(!it||typeof it.seq!=='number')continue;
        if(it.seq<=seq)continue;
        seq=it.seq;
        var key=String(it.id);
        if(shown[key])continue;
        shown[key]=1;shownCount++;
        if(shownCount>120){shown={};shownCount=0;shown[key]=1;}
        show(it);
      }
    }).catch(function(){});
  }catch(e){}
}
if(permission()==='granted')ensureSw();
self.__dshPocketNotify={requestPermission:requestPermission,permission:permission,supported:supported};
// Android App 里一打开就请求通知权限。
// 原生侧的权限框没有「拒了就永久拒」的副作用（再点一次只是被送到系统通知设置页），
// 而任务通知是 App 的核心功能 —— 让用户自己去设置页里找那个按钮，等于把授权藏起来。
// 只在 permission()==='default'（从没问过）时触发：问过之后原生返回 denied/granted，
// 所以不会每次启动都弹框；同一次页面加载也只请求一次。
function autoAskInApp(){
  try{
    if(!bridge())return;
    if(permission()!=='default')return;
    if(self.__dshPocketNotifyAsked)return;
    self.__dshPocketNotifyAsked=1;
    requestPermission();
  }catch(e){}
}
// 浏览器仍然不自动申请：Chrome 的弹框一旦被拒就永久拒，用户连第二次机会都没有。
// 网页端的申请入口只放在设置页那个写着「允许通知」的按钮上（有用户手势，也讲得清要发生什么）；
// 没授权时通知由电脑弹系统通知兜底。
autoAskInApp();
try{document.addEventListener('visibilitychange',function(){if(!document.hidden)tick();});}catch(e){}
// 启动先立刻探一次：开页时要马上把权限状态与首帧对齐。
// 之后交给共用调度器（lib/poller.mjs）：一页只有一条定时器、上一轮没回来就跳过、
// 超时自动 abort 释放、页面隐藏时降频。调度器不存在时就只有这一次探测——宁可不轮询，
// 也不能再起一条没有 in-flight 保护与超时的定时器（那正是手机发烫/卡死的来源）。
tick();
var poll=self.__dshPocketPoll;
if(typeof poll==='function'){poll(4000,tick);}
}catch(e){}}();</script>`;
}
