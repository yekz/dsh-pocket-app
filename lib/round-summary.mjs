// 会话总结卡片的纯聚合层：把一轮 history turn + 本轮产物折成壳能直接画的一份数。
//
// 为什么独立成模块：口径必须与旧悬浮卡一致（token 四项和、思考/工具计数），
// 又要新增 Top5 / 产物大小 / 轮号三个后端补的字段。放纯函数里，网页与原生共用一份，
// 守卫和单测都能直接测，不用起宿主。
//
// 缺省一律 null 而非 0：0 是「测到了零」，null 是「没有这个数」。
// 壳按 null 隐藏该格，沿用 lib/native/session-stats.mjs 的口径。

/** 有限数字才算数；null/undefined/NaN/Infinity 按缺省处理。 */
function finite(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 非负有限数字：token 与耗时为负没有意义。 */
function nonNegative(value) {
  const n = finite(value);
  return n === null || n < 0 ? null : n;
}

/** 计数：0 是合法值（真的零次），只有缺省才 null。 */
function count(value) {
  const n = finite(value);
  return n === null || n < 0 ? null : Math.floor(n);
}

/**
 * 把 usage（可能多份，多 step 各带一份）累加成 token 四项。
 * DSH 的 inputTokens 只算未缓存输入，缓存读写另报——三项加起来才是真正吃的输入。
 * 与 lib/live.mjs tokenTotalOf / NativeChatView.noteLastPromptUsage 同口径。
 */
function aggregateTokens(usages) {
  const list = (Array.isArray(usages) ? usages : [usages]).filter((u) => u && typeof u === 'object');
  const single = list.length === 1 ? list[0] : null;
  const pick = (key) => list.reduce((sum, u) => sum + Math.max(0, finite(u[key]) ?? 0), 0);
  // 「字段出现过」才算测到：四项都是 0 是真实读数，不能因为都不大于 0 就塌成全 null。
  // 缺失（finite 为 null）仍按缺省处理；hitPercent 靠 inputTotal > 0 兜住除零。
  const hasAny = list.some((u) => ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']
    .some((k) => finite(u[k]) !== null));
  if (!hasAny) return { input: null, cacheRead: null, cacheWrite: null, output: null, total: null, hitPercent: null };

  // 只有一份且来自单个 usage 字段时保留「哪项没测到就是 null」；多份累加只能给合计。
  const input = single && finite(single.inputTokens) === null ? null : pick('inputTokens');
  const cacheRead = single && finite(single.cacheReadTokens) === null ? null : pick('cacheReadTokens');
  const cacheWrite = single && finite(single.cacheWriteTokens) === null ? null : pick('cacheWriteTokens');
  const output = single && finite(single.outputTokens) === null ? null : pick('outputTokens');
  const total = (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0) + (output ?? 0);
  const inputTotal = (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
  const hitPercent = inputTotal > 0 ? (cacheRead ?? 0) / inputTotal * 100 : null;
  return { input, cacheRead, cacheWrite, output, total, hitPercent };
}

/**
 * 本轮耗时：优先最后一份 usage 的时间戳，退回最后一个有 endMs 的工具块。
 * 起点是用户消息 time（deriveTurns 里 user turn 的 time，毫秒）。
 */
function aggregateDuration(turn, usages) {
  const startedAt = finite(turn.startedAt ?? turn.time);
  const usagesWithTime = usages
    .filter((u) => u && typeof u === 'object' && finite(u.at ?? u.time) !== null)
    .map((u) => finite(u.at ?? u.time));
  const blockEnds = (Array.isArray(turn.blocks) ? turn.blocks : [])
    .map((b) => nonNegative(b?.endMs))
    .filter((v) => v !== null && v > 0);
  const candidates = [...usagesWithTime, ...blockEnds];
  if (startedAt === null || candidates.length === 0) {
    return { startedAt, endedAt: null, durationMs: null };
  }
  const endedAt = Math.max(...candidates);
  const durationMs = endedAt > startedAt ? endedAt - startedAt : null;
  return { startedAt, endedAt, durationMs };
}

/**
 * 耗时 Top5：工具块的 endMs - startMs，降序取前五。
 * endMs 未回填（=0）或 startMs 缺失的块不进榜——没有耗时就不编造。
 */
function topTools(blocks) {
  return (Array.isArray(blocks) ? blocks : [])
    .filter((b) => b && typeof b === 'object' && nonNegative(b.endMs) > 0 && finite(b.startMs) !== null)
    .map((b) => ({
      name: String(b.name || b.kind || '工具'),
      kind: String(b.kind || 'tool'),
      durationMs: b.endMs - b.startMs,
      // 原始调用详情：原生与网页的 Top5 点击后要用同一份数据渲染工具详情弹窗。
      args: typeof b.text === 'string' ? b.text : '',
      output: String(b.output || ''),
      error: String(b.error || ''),
      callId: String(b.callId || ''),
    }))
    .filter((x) => x.durationMs > 0)
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 5);
}

/**
 * 本轮产物：按 turn 过滤；size / 查看下载路径原样带出，缺失 size 为 null。
 * 不做路径白名单——下载端点自己有鉴权与白名单，这里只传递。
 */
function roundArtifacts(artifacts, turnNo) {
  if (!Array.isArray(artifacts) || turnNo === null || turnNo === undefined) return [];
  return artifacts
    .filter((a) => a && typeof a === 'object' && finite(a.turn) === Number(turnNo))
    .map((a) => ({
      name: String(a.name || ''),
      path: String(a.path || ''),
      size: nonNegative(a.size),
      source: String(a.source || ''),
      turn: finite(a.turn),
    }));
}

/** 首个非空 token delta 的绝对时间，口径与宿主 assistantStreamFirstTokenTime 一致。 */
function firstTokenTime(stream) {
  for (const record of Array.isArray(stream) ? stream : []) {
    if (record?.type === 'chunk') {
      const chunk = record.chunk;
      const token = chunk?.type === 'text-delta' || chunk?.type === 'reasoning-delta'
        ? chunk.text !== ''
        : chunk?.type === 'tool-call-delta' && (chunk.argumentsDelta !== '' || chunk.name !== undefined);
      if (token && finite(record.time) !== null) return finite(record.time);
      continue;
    }
    if (!['text-chunks', 'reasoning-chunks', 'tool-call-chunks'].includes(record?.type)) continue;
    if (record.type === 'tool-call-chunks' && record.name !== undefined && finite(record.time0) !== null) {
      return finite(record.time0);
    }
    const fragments = record.type === 'tool-call-chunks' ? record.args : record.texts;
    if (!Array.isArray(fragments) || finite(record.time0) === null) continue;
    let time = finite(record.time0);
    for (let index = 0; index < fragments.length; index += 1) {
      if (index > 0) time += finite(record.dt?.[index - 1]) ?? 0;
      if (typeof fragments[index] === 'string' && fragments[index] !== '') return time;
    }
  }
  return null;
}

/**
 * user/message 正文：与 deriveTurns 的 textOfContent 同口径（字符串或 text part）。
 * 空正文的真人消息在 deriveTurns 里被跳过，不建 user turn，聚合也不能把它算成一轮。
 */
function userTextOf(data) {
  const content = data?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const part of content) {
    if (typeof part === 'string') { out += part; continue; }
    if (part?.type === 'text' && typeof part.text === 'string') out += part.text;
  }
  return out;
}

/** 被 deriveTurns 跳过的真人消息：正文为空，不建 turn。 */
function skippedUserEvent(event) {
  return event?.type === 'user/message'
    && event?.data?.source?.kind === 'user'
    && userTextOf(event.data) === '';
}

/** 事件窗口是否带宿主权威轮号；被跳过的空消息上的 turn 不算。 */
function hasAuthoritativeTurn(events) {
  return events.some((event) => {
    if (skippedUserEvent(event)) return false;
    const turn = Number(event?.data?.turn);
    return Number.isInteger(turn) && turn > 0;
  });
}

/** 本轮起点是否在窗口里：权威轮号优先，完全没有轮号的旧日志退回真人消息序号。 */
function hasRoundStart(events, round) {
  const authoritative = hasAuthoritativeTurn(events);
  const userRounds = new Set();
  let awaitingTurn = false;
  let userOrdinal = 0;
  for (const event of events) {
    if (skippedUserEvent(event)) continue;
    const data = event?.data || {};
    if (event.type === 'user/message' && data.source?.kind === 'user') {
      userOrdinal += 1;
      if (!authoritative && userOrdinal === round) return true;
      if (finite(data.turn) === round) return true;
      awaitingTurn = true;
      continue;
    }
    const turn = finite(data.turn);
    if (!Number.isInteger(turn) || turn <= 0) continue;
    if (awaitingTurn) {
      userRounds.add(turn);
      awaitingTurn = false;
    }
    if (event.type === 'turn/start' && turn === round) return true;
  }
  return userRounds.has(round);
}

/** 本轮步骤与耗时：只折目标轮，速度按 token 总量加权。 */
function aggregateRoundMetrics(events, round) {
  if (!Array.isArray(events) || round === null || !hasRoundStart(events, round)) {
    return { steps: null, tokPerSecond: null, firstTokenAvgMs: null, modelMs: null, toolMs: null };
  }
  const openSteps = new Map();
  const pendingCalls = new Map();
  const authoritative = hasAuthoritativeTurn(events);
  let fallbackRound = 0;
  let steps = 0;
  let toolMs = 0;
  let toolSamples = 0;
  let modelMs = 0;
  let modelSamples = 0;
  let ttftMs = 0;
  let ttftSteps = 0;
  let decodeMs = 0;
  let decodeTokens = 0;
  for (const event of events) {
    if (skippedUserEvent(event)) continue;
    const data = event?.data || {};
    if (event.type === 'user/message' && data.source?.kind === 'user') fallbackRound += 1;
    const eventRound = authoritative ? finite(data.turn) : fallbackRound;
    if (eventRound !== round) continue;
    const key = `${round}:${finite(data.step)}`;
    if (event.type === 'tool/call') {
      const callId = String(data.callId || '');
      const startedAt = finite(event.time);
      if (callId && startedAt !== null) pendingCalls.set(callId, startedAt);
    } else if (event.type === 'tool/result') {
      const callId = String(data.message?.source?.callId || data.message?.toolCallId || '');
      const startedAt = pendingCalls.get(callId);
      const endedAt = finite(event.time);
      if (startedAt !== undefined && endedAt !== null) {
        toolMs += Math.max(0, endedAt - startedAt);
        toolSamples += 1;
      }
      pendingCalls.delete(callId);
    } else if (event.type === 'turn/end') {
      pendingCalls.clear();
    } else if (event.type === 'step/start') {
      openSteps.set(key, { startTime: finite(event.time), firstTokenTime: null });
    } else if (event.type === 'assistant/attempt') {
      const open = openSteps.get(key);
      const first = firstTokenTime(data.stream);
      if (open && open.firstTokenTime === null && first !== null) open.firstTokenTime = first;
    } else if (event.type === 'assistant/message') {
      const open = openSteps.get(key);
      const first = open?.firstTokenTime ?? firstTokenTime(data.stream);
      const completedAt = finite(event.time);
      const output = nonNegative(data.usage?.outputTokens);
      if (open && open.startTime !== null && completedAt !== null) {
        modelMs += Math.max(0, completedAt - open.startTime);
        modelSamples += 1;
      }
      if (open && open.startTime !== null && first !== null) {
        ttftMs += Math.max(0, first - open.startTime);
        ttftSteps += 1;
      }
      if (open && first !== null && completedAt !== null && output !== null) {
        decodeMs += Math.max(0, completedAt - first);
        decodeTokens += output;
      }
      openSteps.delete(key);
    } else if (event.type === 'step/end') {
      steps += 1;
      openSteps.delete(key);
    }
  }
  return {
    steps,
    tokPerSecond: decodeMs > 0 ? decodeTokens / (decodeMs / 1000) : null,
    firstTokenAvgMs: ttftSteps > 0 ? ttftMs / ttftSteps : null,
    modelMs: modelSamples > 0 ? modelMs : null,
    toolMs: toolSamples > 0 ? toolMs : null,
  };
}

/**
 * 聚合成一份 RoundSummary。
 * @param {{turn?:object, artifacts?:array, turnNo?:number, sessionId?:string, events?:array}} input
 */
export function summarizeRound(input = {}) {
  const turn = input.turn && typeof input.turn === 'object' ? input.turn : {};
  const usages = (Array.isArray(turn.usages) ? turn.usages : [turn.usage]).filter(Boolean);
  const { startedAt, endedAt, durationMs } = aggregateDuration(turn, usages);
  const turnNo = finite(input.turnNo ?? turn.turn ?? turn.round);
  const metrics = aggregateRoundMetrics(input.events, turnNo);
  const round = turnNo !== null && !(Array.isArray(input.events) && metrics.steps === null)
    ? Math.floor(turnNo)
    : null;

  return {
    ok: true,
    summary: {
      round,
      sessionId: String(input.sessionId || ''),
      startedAt,
      endedAt,
      durationMs,
      thoughts: count(turn.thoughts ?? turn.thoughtCount),
      tools: count(turn.tools ?? turn.toolCount),
      ...metrics,
      tokens: aggregateTokens(usages),
      top: topTools(turn.blocks),
      artifacts: roundArtifacts(input.artifacts, turnNo),
    },
  };
}
