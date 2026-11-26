// 会话总结卡片取数层：按 sessionId + 轮号把一轮 history 与产物折成壳能直接画的摘要。
//
// 为什么不另开 SSE：Top5 / 产物大小 / 轮号这三个字段没有现成投影，得从 events 与
// artifacts 现场折；摘要按需经本地端点拉即可，不碰流通道（守卫钉死单读者）。
//
// 口径一律复用 lib/round-summary.mjs 的 summarizeRound：null 是「没有这个数」，
// 0 是「测到了零」。上游读不到 events 时回 ok:false，不伪装成空会话让壳误判。
//
// 端点同时接 GET ?sessionId=&turn= 与 POST JSON body：Kotlin 与直连用 GET，
// 网页经 Tauri pocket_fetch_stream（app/src/ipc-fetch.js）只能 POST，sessionId 在 body 里。

import { stat } from 'node:fs/promises';
import { summarizeRound } from '../round-summary.mjs';
import { deriveTurns, historySeqMeta } from './history.mjs';
import { serviceOf } from './service.mjs';

/** 会话总结卡片端点（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_ROUND_SUMMARY_PATH = '/__dsh-pocket/native/round-summary';

/** 单页事件上限与 native/history.mjs 同口径。 */
const HISTORY_LIMIT = 200;
/** 摘要最多向前补 20 页：挡住超长轮次的无界翻页，补不齐时指标留 null。 */
const ROUND_SUMMARY_MAX_PAGES = 20;

/** 批量摘要的逐轮缓存上限：按 (sessionId, turn, latestSeq) 存，老的先淘汰。 */
const ROUND_CACHE_LIMIT = 200;

/** POST body 上限：这里只收 sessionId / turn / turns，给足余量即可；与 cancel.mjs 同档。 */
const MAX_BODY_BYTES = 64 * 1024;

/** 一页事件的统一形状，oldestSeq 是下一页 beforeSeq 游标。 */
function eventPage(events, hasMore = false) {
  const list = Array.isArray(events) ? events : [];
  return { ok: true, events: list, hasMore: hasMore === true, oldestSeq: historySeqMeta(list).oldestSeq };
}

/**
 * 优先复用注入的 nativeHistory 暴露的读取能力。
 * 返回 null 表示「没有暴露」，由调用方退回自己的 readEvents；暴露了却失败则回 ok:false。
 */
async function readViaNativeHistory(nativeHistory, sessionId, beforeSeq = 0) {
  const read = typeof nativeHistory?.readEvents === 'function' ? nativeHistory.readEvents
    : typeof nativeHistory?.getEvents === 'function' ? nativeHistory.getEvents
      : null;
  if (!read) return null;
  try {
    const got = await read.call(nativeHistory, sessionId, beforeSeq);
    if (Array.isArray(got)) return eventPage(got);
    if (got && typeof got === 'object') {
      if (got.ok === false) return { ok: false, events: [], hasMore: false, oldestSeq: 0 };
      return eventPage(got.events, got.hasMore);
    }
    return { ok: false, events: [], hasMore: false, oldestSeq: 0 };
  } catch {
    return { ok: false, events: [], hasMore: false, oldestSeq: 0 };
  }
}

/**
 * 没有注入读取能力时的兜底：照 native/history.mjs 的 readEvents 口径取 events。
 * apiProxy.sessions.history 优先，退回 sessionQuery.observeSession；都失败回 ok:false。
 * observeSession 的租约必须释放，否则会话被钉在宿主投影缓存。
 */
async function readEventsFallback(ctx, sessionId, log, beforeSeq = 0) {
  const svc = serviceOf(ctx);
  const failed = { ok: false, events: [], hasMore: false, oldestSeq: 0 };
  const apiProxy = svc('apiProxy');
  const history = apiProxy?.sessions?.history;
  if (typeof history === 'function') {
    try {
      const payload = { sessionId, maxMessages: HISTORY_LIMIT };
      if (Number.isInteger(beforeSeq) && beforeSeq > 0) payload.beforeSeq = beforeSeq;
      const resp = await history.call(apiProxy.sessions, {
        rpcId: `native-round-summary-${sessionId}`,
        method: 'session.history',
        payload,
      }, new AbortController().signal);
      if (resp?.result?.ok === false) return failed;
      const value = resp?.result?.value ?? resp;
      return eventPage(value?.events, value?.hasMore);
    } catch (err) {
      log?.warn?.(`dsh-pocket: round summary history failed | 摘要历史读取失败: ${err?.message ?? err}`);
      return failed;
    }
  }
  const query = svc('sessionQuery');
  if (typeof query?.observeSession !== 'function') return failed;
  let observation;
  try {
    observation = await query.observeSession(sessionId, { projectionMode: 'none' });
    const events = Array.isArray(observation?.events) ? observation.events : [];
    const page = beforeSeq > 0
      ? events.filter((event) => Number.isInteger(event?.seq) && event.seq < beforeSeq)
      : events;
    return eventPage(page);
  } catch (err) {
    log?.warn?.(`dsh-pocket: round summary observe failed | 摘要观察失败: ${err?.message ?? err}`);
    return failed;
  } finally {
    try { observation?.[Symbol.dispose]?.(); } catch { /* 已释放 */ }
  }
}

/**
 * turns → { picks, userCount }。
 * round = 真人 user 轮在 deriveTurns 结果里的 1-based 序号，与 artifacts.turn 同口径。
 * startedAt = 紧邻 user turn 的 time，用来补 assistant turn 缺失的耗时起点。
 * runtime-context 注入会在真人 user 之前先造一个 assistant turn，它没有 round（null）。
 */
function indexTurns(turns) {
  let userCount = 0;
  let currentRound = null;
  let startedAt = null;
  const picks = [];
  for (const turn of Array.isArray(turns) ? turns : []) {
    if (turn?.role === 'user') {
      userCount += 1;
      // 权威轮号来自宿主 data.turn，优先于窗口计数；没有才退回 1-based user 数。
      const authoritative = Number.isFinite(turn.turn) && turn.turn > 0 ? Math.floor(turn.turn) : null;
      currentRound = authoritative ?? userCount;
      startedAt = Number.isFinite(turn.time) ? turn.time : null;
      continue;
    }
    if (turn?.role === 'assistant') {
      // deriveTurns 的 assistant turn 用 emptyTurn('assistant','') 造，time 恒为 null；
      // 摘要起点必须是用户消息 time，这里按紧邻的 user turn 补 startedAt（不改 deriveTurns）。
      const authoritative = Number.isFinite(turn.turn) && turn.turn > 0 ? Math.floor(turn.turn) : null;
      picks.push({
        round: authoritative ?? currentRound,
        turn: startedAt === null ? turn : { ...turn, startedAt },
      });
    }
  }
  return { picks, userCount };
}

/**
 * 选轮：requested 为 null（缺省 / 非法 / <=0）取最后一个 assistant turn；
 * 正整数按 1-based 轮号精确取。找不到返回 null，由 handler 回 turn-not-found。
 */
function selectTurn(turns, requested) {
  const { picks } = indexTurns(turns);
  if (requested === null) return picks.length ? picks[picks.length - 1] : null;
  return picks.find((p) => p.round === requested) ?? null;
}

/** 合并向前补的页：旧页在前，按 seq 去重，避免宿主窗口重叠把步骤算两次。 */
function mergeEventPages(older, newer, beforeSeq) {
  const seen = new Set();
  const out = [];
  const append = (event, rejectOverlap) => {
    if (Number.isInteger(event?.seq)) {
      if (seen.has(event.seq) || (rejectOverlap && event.seq >= beforeSeq)) return;
      seen.add(event.seq);
    }
    out.push(event);
  };
  for (const event of older) append(event, true);
  for (const event of newer) append(event, false);
  return out;
}

/** 取到目标轮起点为止；补不齐也返回已有窗口，让指标保持 null 而不是报半窗数。 */
async function readRoundEvents(ctx, nativeHistory, sessionId, requested, log) {
  let page = (await readViaNativeHistory(nativeHistory, sessionId))
    ?? await readEventsFallback(ctx, sessionId, log);
  if (!page.ok) return { ok: false, events: [], picked: null };
  let events = page.events;
  let picked = selectTurn(deriveTurns(events), requested);
  for (let pages = 1; pages < ROUND_SUMMARY_MAX_PAGES; pages += 1) {
    const complete = picked && summarizeRound({ turn: picked.turn, turnNo: picked.round, events }).summary.steps !== null;
    if (complete || !page.hasMore || page.oldestSeq <= 0) break;
    const beforeSeq = page.oldestSeq;
    const older = (await readViaNativeHistory(nativeHistory, sessionId, beforeSeq))
      ?? await readEventsFallback(ctx, sessionId, log, beforeSeq);
    if (!older.ok) {
      log?.warn?.('dsh-pocket: round summary older page failed | 摘要历史续取失败');
      break;
    }
    events = mergeEventPages(older.events, events, beforeSeq);
    page = older;
    picked = selectTurn(deriveTurns(events), requested);
  }
  return { ok: true, events, picked };
}

/**
 * deriveTurns 把一轮里每份 usage 覆盖写进 turn.usage（history.mjs 的 `if (data.usage) turn.usage = ...`），
 * 多 step 一轮会丢掉前面的 token。这里从原始 events 补齐每轮的全部 usage。
 * assistant/message 的 data.turn 是权威轮号，旧日志才退回窗口内真人 user 计数。
 */
function usagesByRound(events) {
  const byRound = new Map();
  let fallbackRound = 0;
  for (const event of Array.isArray(events) ? events : []) {
    const type = event?.type;
    const data = event?.data && typeof event.data === 'object' ? event.data : {};
    if (type === 'user/message') {
      if (data.source?.kind !== 'user') continue;
      const parts = Array.isArray(data.content) ? data.content : [data.content];
      const text = parts.map((p) => (typeof p === 'string' ? p : (p?.type === 'text' ? String(p.text ?? '') : ''))).join('');
      if (text) fallbackRound += 1;
      continue;
    }
    if (type === 'assistant/message' && data.usage) {
      const turn = Number(data.turn);
      const round = Number.isInteger(turn) && turn > 0 ? turn : fallbackRound;
      if (round <= 0) continue;
      if (!byRound.has(round)) byRound.set(round, []);
      byRound.get(round).push(data.usage);
    }
  }
  return byRound;
}

/** 轮号参数：只有正整数才算指定；缺省、0、负数、非数字都按「未指定」回退到最新一轮。 */
function requestedTurn(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/** 批量轮号：GET 用逗号分隔，POST 用数组；去重并设上限，挡住一次请求扫整个会话。 */
function requestedTurns(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const round = requestedTurn(item);
    if (round === null || seen.has(round)) continue;
    seen.add(round);
    out.push(round);
    if (out.length >= 50) break;
  }
  return out;
}

/**
 * 给产物件补可选 size：stat(path).size，失败给 null。
 * 只产新对象不改 hub 内部结构，旧快照的形状保持兼容。
 */
async function withArtifactSizes(artifacts) {
  const list = Array.isArray(artifacts) ? artifacts : [];
  return Promise.all(list.map(async (item) => {
    const base = item && typeof item === 'object' && !Array.isArray(item) ? item : {};
    if (typeof base.path !== 'string' || !base.path) return { ...base, size: null };
    try {
      const info = await stat(base.path);
      return { ...base, size: Number.isFinite(info.size) ? info.size : null };
    } catch {
      return { ...base, size: null };
    }
  }));
}

/** POST 的 JSON body：query 有同名参数时优先，body 只作兼容兜底。 */
async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  if (typeof req?.[Symbol.asyncIterator] === 'function') {
    for await (const chunk of req) {
      // 按字节封顶再解码：中文的 UTF-8 字节会被 TCP 拆到两个 chunk，逐 chunk 转字符串会烂尾。
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        throw Object.assign(new Error('body too large | 请求体过大'), { code: 'body-too-large' });
      }
      chunks.push(buf);
    }
  }
  const text = Buffer.concat(chunks, totalBytes).toString('utf8');
  if (!text) return {};
  const parsed = JSON.parse(text);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

/** 失败统一形状：外层 ok:false 让壳能区分「取数失败」与「这一轮真的没数据」。 */
function failed(error) {
  return { ok: false, summary: null, error };
}

/**
 * 原生 / 网页共用的摘要端点 handler。
 * @param {{ctx?:object, log?:object, nativeHistory?:object, artifactsHub?:object}} [options]
 */
export function createNativeRoundSummary({ ctx = null, log = null, nativeHistory = null, artifactsHub = null } = {}) {
  // 只按本窗口水位缓存：同一轮在新事件落盘后必须重算，否则摘要停在旧读数。
  const roundCache = new Map();
  const cacheKey = (sessionId, round, latestSeq) => `${sessionId}\u0000${round}\u0000${latestSeq}`;
  function cacheRound(key, summary) {
    if (roundCache.size >= ROUND_CACHE_LIMIT) roundCache.delete(roundCache.keys().next().value);
    roundCache.set(key, summary);
  }

  /**
   * 批量入口：一次读历史，用同一份派生轮次算完所有可见轮。
   * 与单轮路径不同，这里不补页——目标轮就在首屏窗口里，翻页由调用方上滑时自己发起。
   */
  async function handleBatch(sessionId, turns) {
    const page = (await readViaNativeHistory(nativeHistory, sessionId))
      ?? await readEventsFallback(ctx, sessionId, log);
    if (!page.ok) return failed('history-unavailable');
    const events = page.events;
    const latestSeq = historySeqMeta(events).latestSeq;
    const byRound = usagesByRound(events);
    const { picks } = indexTurns(deriveTurns(events));
    const summaries = {};
    const pending = [];
    for (const round of turns) {
      const hit = roundCache.get(cacheKey(sessionId, round, latestSeq));
      if (hit) {
        summaries[String(round)] = hit;
        continue;
      }
      const picked = picks.find((p) => p.round === round);
      if (picked) pending.push({ round, picked });
    }
    if (pending.length > 0) {
      let artifacts;
      try {
        const snapshot = await artifactsHub?.snapshot?.(sessionId);
        artifacts = await withArtifactSizes(snapshot?.artifacts);
      } catch (err) {
        log?.warn?.(`dsh-pocket: round summary artifacts failed | 摘要产物读取失败: ${err?.message ?? err}`);
        return failed('artifacts-unavailable');
      }
      for (const { round, picked } of pending) {
        const usages = byRound.get(round) ?? [];
        const turn = usages.length > 1 ? { ...picked.turn, usages } : picked.turn;
        const summary = summarizeRound({ turn, artifacts, turnNo: round, sessionId, events }).summary;
        summaries[String(round)] = summary;
        cacheRound(cacheKey(sessionId, round, latestSeq), summary);
      }
    }
    return { ok: true, summaries, latestSeq };
  }

  async function handleRequest(req, res) {
    const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
    const url = new URL(String(req?.url ?? ''), 'http://127.0.0.1');
    if (url.pathname !== NATIVE_ROUND_SUMMARY_PATH) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'not-found' }));
      return;
    }
    const method = String(req?.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
      return;
    }
    let body = {};
    if (method === 'POST') {
      try {
        body = await readJsonBody(req);
      } catch (err) {
        // 超限与坏 JSON 分开回：客户端要能区分「请求太大」和「请求写错了」。
        const tooLarge = err?.code === 'body-too-large';
        res.writeHead(tooLarge ? 413 : 400, jsonHeaders);
        res.end(JSON.stringify({ ok: false, error: tooLarge ? 'body-too-large' : 'body 必须是 JSON 对象' }));
        return;
      }
    }
    const sessionId = String(url.searchParams.get('sessionId') ?? body.sessionId ?? '').trim();
    if (!sessionId) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'sessionId 必须是非空字符串' }));
      return;
    }
    const requested = requestedTurn(url.searchParams.get('turn') ?? body.turn);
    const turns = requestedTurns(url.searchParams.get('turns') ?? body.turns);
    if (turns.length > 0) {
      const batch = await handleBatch(sessionId, turns);
      res.writeHead(200, jsonHeaders);
      res.end(JSON.stringify(batch));
      return;
    }

    const fetched = await readRoundEvents(ctx, nativeHistory, sessionId, requested, log);
    if (!fetched.ok) {
      res.writeHead(200, jsonHeaders);
      res.end(JSON.stringify(failed('history-unavailable')));
      return;
    }
    const picked = fetched.picked;
    if (!picked) {
      res.writeHead(200, jsonHeaders);
      res.end(JSON.stringify(failed('turn-not-found')));
      return;
    }
    // 多 step 一轮里 deriveTurns 只留最后一份 usage：把全部 usage 补进 turn.usages 再折。
    const usages = usagesByRound(fetched.events).get(picked.round) ?? [];
    const turn = usages.length > 1 ? { ...picked.turn, usages } : picked.turn;
    let artifacts;
    try {
      const snapshot = await artifactsHub?.snapshot?.(sessionId);
      artifacts = await withArtifactSizes(snapshot?.artifacts);
    } catch (err) {
      log?.warn?.(`dsh-pocket: round summary artifacts failed | 摘要产物读取失败: ${err?.message ?? err}`);
      res.writeHead(200, jsonHeaders);
      res.end(JSON.stringify(failed('artifacts-unavailable')));
      return;
    }
    const result = summarizeRound({
      turn,
      artifacts,
      turnNo: picked.round,
      sessionId,
      events: fetched.events,
    });
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify(result));
  }

  return { handleRequest };
}
