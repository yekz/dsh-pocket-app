// 原生聊天底栏四项统计的取数层：读宿主投影（tokenUsage / sessionStats /
// contextPressure），折成壳能直接画的一份数。
//
// 为什么不从 SSE 帧里累加：帧里的 usage 只有单轮 input/output/total 与 cacheRead，
// 没有 contextWindow，也没有 decodeMs/turns/steps。底栏要的是会话累计值，
// 唯一权威是宿主的完整投影（observeProjectionValues）。
//
// 口径与宿主 UI 保持一致（同一个数在两个界面不能有两种算法）：
//   tok/s      = sessionStats.decodeTokens / (sessionStats.decodeMs / 1000)
//   缓存命中%  = cacheReadTokens / (uncachedInputTokens + cacheReadTokens + cacheWriteTokens)
//   上下文%    = min(100, usedTokens / contextWindow)，usedTokens 取 projectedTokens，缺省退 pressureTokens
//   轮 / 步    = sessionStats.turns / sessionStats.steps
//   首 token 平均 = sessionStats.ttftMs / sessionStats.ttftSteps
//
// 缺省一律给 null 而不是 0：0 是「测到了零」，null 是「没有这个数」。
// 壳按 null 隐藏对应那一格，把 0 画出来会让用户以为真的零命中 / 零上下文。

import { observeProjectionValues } from '../live.mjs';
import { serviceOf } from './service.mjs';

/** 原生聊天四项统计端点：GET ?sessionId=… → {ok, stats}。 */
export const NATIVE_STATS_PATH = '/__dsh-pocket/native/stats';

/**
 * 有限数字才算数：null/undefined、字符串、NaN、Infinity 一律按缺省处理。
 *
 * 必须先挡 null：Number(null) 是 0，不挡就会把「没有这个数」折成「测到了零」，
 * 而这两件事在底栏是两种画法（隐藏 vs 画 0）。
 */
function finite(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 非负有限数字：token 计数与耗时为负没有意义，按缺省处理。 */
function nonNegative(value) {
  const n = finite(value);
  return n === null || n < 0 ? null : n;
}

/** 保留一位小数：tok/s 逐帧抖动，整数会把 183.4 与 183.6 画成同一个数。 */
function round1(value) {
  return Math.round(value * 10) / 10;
}

/** 空统计：读不到投影时的统一形状，每个数都是 null。 */
function emptyStats(ok = false) {
  return {
    ok,
    turns: null,
    steps: null,
    tokPerSecond: null,
    ttftAverageMs: null,
    cacheHitPercent: null,
    contextPercent: null,
    contextUsedTokens: null,
    contextWindow: null,
    updatedAt: null,
  };
}

/**
 * 把投影 values 折成底栏的四项统计（纯函数，不 await、不改入参）。
 *
 * @param {object|null} values 宿主投影值（observeProjectionValues 的返回）。
 * @param {{observedAt?:number|null}} [options] observedAt 在 values 自身不带时间戳时回填读数时刻。
 * @returns {object} 与 emptyStats 同形状；能读到的字段给具体数字，读不到给 null。
 */
export function foldSessionStats(values, { observedAt = null } = {}) {
  const stats = emptyStats(true);
  const source = values && typeof values === 'object' ? values : {};

  const usage = source.tokenUsage && typeof source.tokenUsage === 'object' ? source.tokenUsage : null;
  const session = source.sessionStats && typeof source.sessionStats === 'object' ? source.sessionStats : null;
  const pressure = source.contextPressure && typeof source.contextPressure === 'object' ? source.contextPressure : null;

  if (session) {
    stats.turns = nonNegative(session.turns);
    stats.steps = nonNegative(session.steps);
    const decodeTokens = nonNegative(session.decodeTokens);
    const decodeMs = nonNegative(session.decodeMs);
    // 解码耗时为 0 说明还没有解码样本，直接相除会得到 Infinity。
    if (decodeTokens !== null && decodeMs !== null && decodeMs > 0) {
      stats.tokPerSecond = round1((decodeTokens / decodeMs) * 1000);
    }
    const ttftMs = nonNegative(session.ttftMs);
    const ttftSteps = nonNegative(session.ttftSteps);
    // 没有带首 token 的步时不能相除：0 步除出 Infinity，负耗时除出负数。
    if (ttftMs !== null && ttftSteps !== null && ttftSteps > 0) {
      stats.ttftAverageMs = round1(ttftMs / ttftSteps);
    }
  }

  if (usage) {
    const read = nonNegative(usage.cacheReadTokens);
    const uncached = nonNegative(usage.uncachedInputTokens);
    const write = nonNegative(usage.cacheWriteTokens);
    if (read !== null && uncached !== null && write !== null) {
      const total = uncached + read + write;
      // 分母为 0 表示这条会话还没有任何输入 token：命中率无从谈起，
      // 给 0% 等于谎报一次「全未命中」，所以给 null。
      stats.cacheHitPercent = total > 0 ? Math.round((read / total) * 100) : null;
    }
  }

  if (pressure) {
    const window = nonNegative(pressure.contextWindow);
    // projectedTokens 是宿主对下一轮的预估，pressureTokens 是当前占用：
    // 底栏与宿主 UI 同口径，优先用预估，缺省才退当前。
    const used = nonNegative(pressure.projectedTokens) ?? nonNegative(pressure.pressureTokens);
    stats.contextWindow = window !== null && window > 0 ? window : null;
    stats.contextUsedTokens = used;
    if (used !== null && stats.contextWindow !== null) {
      stats.contextPercent = Math.max(0, Math.min(100, Math.round((used / stats.contextWindow) * 100)));
    }
  }

  const stamped = nonNegative(source.updatedAt);
  stats.updatedAt = stamped ?? nonNegative(observedAt);
  return stats;
}

/**
 * 读一条会话的四项统计。
 *
 * 服务缺失或宿主抛错都降级成 ok:false 的全 null 形状：底栏宁可少画一格，
 * 也不能把端点打成 500 让壳去处理网络错误。
 *
 * @param {object} ctx 插件上下文。
 * @param {string} sessionId 会话 id。
 * @returns {Promise<object>} 与 emptyStats 同形状。
 */
export async function readSessionStats(ctx, sessionId) {
  const id = String(sessionId ?? '').trim();
  if (!id) return emptyStats(false);
  // 先用吞异常的 serviceOf 预检：cordis 对未 inject 的服务名会抛，
  // 不能让它从 observeProjectionValues 里冒出来。
  const query = serviceOf(ctx)('sessionQuery');
  if (typeof query?.observeSession !== 'function') return emptyStats(false);
  try {
    const values = await observeProjectionValues(ctx, id);
    if (!values) return emptyStats(false);
    return foldSessionStats(values, { observedAt: Date.now() });
  } catch {
    return emptyStats(false);
  }
}

/**
 * 原生统计 handler：GET ?sessionId=… → {ok, stats}。
 * 外层 ok 表示端点调用成功，内层 stats.ok 表示宿主投影可读。
 * @param {{ctx?:object, log?:object}} [options]
 */
export function createNativeStats({ ctx = null, log = null } = {}) {
  async function handleRequest(req, res) {
    const url = new URL(String(req?.url ?? ''), 'http://127.0.0.1');
    if (url.pathname !== NATIVE_STATS_PATH) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'not-found' }));
      return;
    }
    const sessionId = String(url.searchParams.get('sessionId') || '').trim();
    if (!sessionId) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'sessionId 必须是非空字符串' }));
      return;
    }
    let stats;
    try {
      stats = await readSessionStats(ctx, sessionId);
    } catch (err) {
      log?.warn?.(`dsh-pocket: native stats failed | 原生统计读取失败: ${err?.message ?? err}`);
      stats = emptyStats(false);
    }
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify({ ok: true, stats }));
  }

  return { handleRequest };
}
