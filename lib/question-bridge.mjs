// 提问桥：把宿主的 `user-questions/request` waterfall 钩子接到本地聊天页。
//
// 为什么必须有这一层：宿主这个钩子是 waterfall —— 订阅者要么返回答案，要么调 next()
// 把请求交下游。返回 undefined 会被当成「答案就是这个」，宿主工具随即读
// `undefined.answers` 崩掉（真机报错：Cannot read properties of undefined (reading
// 'answers')），模型那一轮直接废。所以订阅者必须返回一个 Promise 挂住请求。
//
// 语义照 dsh-mobile-plugin v0.5.73 的 lib/mobile/questions.js：
// - prepend 钩子自己铸 rpcId（宿主 0.2.x 不再给可作答的帧级 id），建挂起项；
// - 「本地页作答」与「下游作答」同时进行，谁先答用谁（Promise.race）；
// - 下游报 NO_PROVIDER 不算结论（桌面没开 / 桌面把请求 delegate 回来），继续等；
// - 宿主取消（signal abort）按原原因抛出，别假装成空回答；
// - 手机先答时撤掉宿主转发给桌面窗口的那一发（cancelForwarded），否则桌面卡留在回复里。
//   桌面卡挂在转发 waterfall 上，宿主只在限时提问路径上替它收尾，阻塞式提问没人收。

import { randomUUID } from 'node:crypto';

/** 宿主「这一趟没有任何答案方」的失败码。 */
function noAnswerer(error) {
  return Boolean(error) && typeof error === 'object' && error.code === 'NO_PROVIDER';
}

/** 从请求里取会话 id：0.2.x 的请求对象把会话挂在 agent.session 上。 */
function sessionIdOf(request) {
  const direct = request?.sessionId;
  if (typeof direct === 'string' && direct) return direct;
  const session = request?.agent?.session ?? request?.session;
  if (session && typeof session === 'object') {
    if (typeof session.id === 'string' && session.id) return session.id;
    const header = session.header;
    if (header && typeof header.id === 'string' && header.id) return header.id;
  }
  return null;
}

/** 卡的 intent 只留 kind 与 approve，宿主内部键（callId 等）不外泄。 */
function intentOf(question) {
  const intent = question?.intent;
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) return undefined;
  const kind = typeof intent.kind === 'string' ? intent.kind.trim() : '';
  if (!kind) return undefined;
  const approve = typeof intent.approve === 'string' ? intent.approve.trim() : '';
  return { kind, ...(approve ? { approve } : {}) };
}

/** 宿主卡的 callId：0.2.x 放在 wait.callId，老请求可能直接挂在 callId 上。 */
function hostCallIdOf(request) {
  const direct = request?.wait?.callId ?? request?.callId;
  return direct === undefined || direct === null ? '' : String(direct);
}

/** 只转前端认得的字段，问题缺 id 时补一个稳定序号。 */
function questionsOf(request) {
  const list = Array.isArray(request?.questions) ? request.questions : [];
  return list.map((q, i) => {
    const intent = intentOf(q);
    return {
      id: q?.id !== undefined && q.id !== null ? String(q.id) : `q${i + 1}`,
      ...(typeof q?.question === 'string' ? { question: q.question } : {}),
      ...(typeof q?.header === 'string' ? { header: q.header } : {}),
      ...(typeof q?.detail === 'string' ? { detail: q.detail } : {}),
      ...(Array.isArray(q?.options) ? { options: q.options } : {}),
      ...(typeof q?.multiSelect === 'boolean' ? { multiSelect: q.multiSelect } : {}),
      ...(intent ? { intent } : {}),
    };
  });
}

/**
 * 把回答批次校验成宿主 `AskUserQuestionAnswer` 的形状：每题恰好一条、id 合法、
 * selected 是字符串数组。不合法的批次不能放行，否则宿主工具又会在内部崩。
 */
function normalizeAnswers(questions, answers) {
  if (!Array.isArray(answers) || answers.length !== questions.length) return null;
  const byId = new Map();
  for (const answer of answers) {
    if (!answer || typeof answer.id !== 'string' || byId.has(answer.id)) return null;
    if (!Array.isArray(answer.selected) || !answer.selected.every((s) => typeof s === 'string')) return null;
    if (answer.custom !== undefined && typeof answer.custom !== 'string') return null;
    byId.set(answer.id, {
      id: answer.id,
      selected: [...answer.selected],
      ...(answer.custom === undefined ? {} : { custom: answer.custom }),
    });
  }
  if (!questions.every((q) => byId.has(q.id))) return null;
  return questions.map((q) => byId.get(q.id));
}

/**
 * @param {object} [options]
 * @param {(requestRef: object, reason: Error) => number} [options.cancelForwarded]
 *   撤掉网关按请求对象登记的那一发转发；返回撤掉的数量。由装配层注入，本桥不认识宿主服务。
 * @param {{warn?: Function}} [options.log]
 */
export function createQuestionBridge({ cancelForwarded = null, log = null } = {}) {
  const entries = new Map(); // rpcId → entry
  const bySession = new Map(); // sessionId → entry[]（保序）

  /**
   * 撤掉桌面那张卡。网关成员名属于宿主运行时，老宿主可能完全没有；
   * 撤失败也必须让作答照常返回，卡留在桌面比回答失败好查。
   */
  function cancelForwardedCard(entry) {
    if (typeof cancelForwarded !== 'function' || !entry.requestRef) return 0;
    try {
      return cancelForwarded(entry.requestRef, new Error('手机已经回答了这条提问')) ?? 0;
    } catch (err) {
      try { log?.warn?.(`[dsh-pocket] 撤桌面提问卡失败：${err?.message ?? err}`); } catch { /* 日志也不能弄挂作答 */ }
      return 0;
    }
  }

  function removeEntry(entry) {
    entries.delete(entry.rpcId);
    const list = bySession.get(entry.sessionId);
    if (!list) return;
    const index = list.indexOf(entry);
    if (index >= 0) list.splice(index, 1);
    if (list.length === 0) bySession.delete(entry.sessionId);
  }

  /** 结算一条挂起项：answers 有值 = 有人答了；null = 这条路没结论。 */
  function settle(entry, answers) {
    if (entry.settled) return false;
    entry.settled = true;
    removeEntry(entry);
    entry.release({ answers });
    return true;
  }

  function entryFor(sessionId, request) {
    const questions = questionsOf(request);
    const entry = {
      // rpcId 由本桥铸：宿主 0.2.x 不再提供可作答的帧级 id。
      rpcId: `q-${randomUUID()}`,
      sessionId,
      // 宿主工具调用的 id：有它就让抽屉按 callId 精确清问号。
      callId: hostCallIdOf(request),
      // 网关按请求对象本身登记转发，答完要按它认回那一发并撤回。
      requestRef: request,
      questions,
      settled: false,
      signalReason: null,
      wait: null,
      release: null,
    };
    entry.wait = new Promise((resolve) => { entry.release = resolve; });
    entries.set(entry.rpcId, entry);
    let list = bySession.get(sessionId);
    if (!list) { list = []; bySession.set(sessionId, list); }
    list.push(entry);
    return entry;
  }

  /** 接上宿主的取消信号：这一轮被中止时按原因收尾。 */
  function bindSignal(entry, signal) {
    if (!signal || typeof signal.addEventListener !== 'function') return;
    const onAbort = () => {
      entry.signalReason = signal.reason;
      settle(entry, null);
    };
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    const release = entry.release;
    entry.release = (result) => {
      signal.removeEventListener('abort', onAbort);
      release(result);
    };
  }

  /**
   * 挂住这条请求直到有人回答。下游（桌面窗口）与本地页同时进行，谁先答用谁的。
   * 下游 NO_PROVIDER 不是结论：一直等到本地页答或宿主取消。
   */
  function hold(entry, next) {
    const downstream = Promise.resolve().then(() => next()).then(
      (answer) => { settle(entry, null); return answer; },
      (error) => {
        if (noAnswerer(error)) return new Promise(() => {});
        settle(entry, null);
        throw error;
      },
    );
    const fromLocal = entry.wait.then((result) => {
      if (result?.answers) return { answers: result.answers };
      const reason = entry.signalReason;
      throw reason instanceof Error ? reason : new Error('ask_user_question aborted');
    });
    return Promise.race([fromLocal, downstream]);
  }

  return {
    /**
     * 宿主钩子回调。必须返回 Promise —— 返回 undefined 会让宿主工具崩。
     * 没有会话 id 的请求无从建卡，直接交下游。
     */
    onRequest(request, next) {
      const sessionId = sessionIdOf(request);
      if (!sessionId) return next();
      const entry = entryFor(sessionId, request);
      bindSignal(entry, request?.signal);
      return hold(entry, next);
    },

    /**
     * 本地页作答。同步返回 {ok:true}，回答交回挂着的钩子；形状不合法抛错且卡不撤。
     * rpcId 对不上报 code='not-pending'（前端据此当作卡已失效）。
     */
    answer(sessionId, rpcId, payload) {
      const entry = entries.get(String(rpcId));
      if (!entry || (sessionId && entry.sessionId !== String(sessionId))) {
        throw Object.assign(new Error('这条提问已经不在了'), { code: 'not-pending' });
      }
      const answers = normalizeAnswers(entry.questions, payload?.answers);
      if (!answers) throw Object.assign(new Error('答案形状不对：每题恰好一条 {id, selected[]}'), { code: 'invalid-answer' });
      const callId = entry.callId;
      settle(entry, answers);
      // 手机先答时桌面那发转发还挂着；不撤掉，桌面卡会一直留在回复里。
      cancelForwardedCard(entry);
      return { ok: true, rpcId: entry.rpcId, callId };
    },

    /** 当前挂起的卡。不带 sessionId 返回全部。 */
    list(sessionId) {
      const out = [];
      for (const entry of entries.values()) {
        if (!sessionId || entry.sessionId === String(sessionId)) out.push(entry);
      }
      return out.map((entry) => ({
        id: entry.rpcId,
        rpcId: entry.rpcId,
        sessionId: entry.sessionId,
        questions: entry.questions,
      }));
    },

    /** 有没有这条卡（前端 409 之类用得上）。 */
    has(rpcId) {
      return entries.has(String(rpcId));
    },

    clear() {
      for (const entry of [...entries.values()]) settle(entry, null);
      entries.clear();
      bySession.clear();
    },
  };
}
