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
  const hasAny = list.some((u) => ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']
    .some((k) => finite(u[k]) !== null && finite(u[k]) > 0));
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

/**
 * 聚合成一份 RoundSummary。
 * @param {{turn?:object, artifacts?:array, turnNo?:number, sessionId?:string}} input
 */
export function summarizeRound(input = {}) {
  const turn = input.turn && typeof input.turn === 'object' ? input.turn : {};
  const usages = (Array.isArray(turn.usages) ? turn.usages : [turn.usage]).filter(Boolean);
  const { startedAt, endedAt, durationMs } = aggregateDuration(turn, usages);
  const turnNo = finite(input.turnNo ?? turn.turn ?? turn.round);

  return {
    ok: true,
    summary: {
      round: turnNo === null ? null : Math.floor(turnNo),
      sessionId: String(input.sessionId || ''),
      startedAt,
      endedAt,
      durationMs,
      thoughts: count(turn.thoughts ?? turn.thoughtCount),
      tools: count(turn.tools ?? turn.toolCount),
      tokens: aggregateTokens(usages),
      top: topTools(turn.blocks),
      artifacts: roundArtifacts(input.artifacts, turnNo),
    },
  };
}
