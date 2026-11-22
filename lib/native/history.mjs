// 历史派生纯函数：session/event 序列 → Kotlin 可渲染的轮次。
// 一轮 = 一条 user 消息 + 紧随其后的 assistant 思考/工具/正文。
// 纯函数部分给测试用；端点部分只做取数与序列化，不含业务判断。

import { normalizeStepKind } from './steps.mjs';
import { serviceOf } from './service.mjs';

/** 原生历史端点（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_HISTORY_PATH = '/__dsh-pocket/native/history';

/** 历史拉取上限：够手机首屏往回翻，又不至于把整段会话搬进内存。 */
const MAX_MESSAGES = 200;

/** ContentBlock[] / string → 纯文本。历史里 assistant 的 content 是块数组，只认 string 会全空。 */
function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const part of content) {
    if (typeof part === 'string') { out += part; continue; }
    if (part?.type === 'text' && typeof part.text === 'string') out += part.text;
  }
  return out;
}

/** 工具参数可能是对象、字符串或空；统一成短字符串。 */
function textOfArgs(args) {
  if (args === undefined || args === null) return '';
  if (typeof args === 'string') return args;
  try { return JSON.stringify(args); } catch { return ''; }
}

/** 工具名 → 五类活动行之一；与 lib/native/steps.mjs 的归一规则一致。 */
function kindOfName(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('edit') || n.includes('write') || n.includes('patch') || n.includes('save')) return 'edit';
  if (n.includes('read') || n.includes('cat') || n.includes('open')) return 'read';
  if (n.includes('code') || n.includes('exec') || n.includes('shell')) return 'code';
  return normalizeStepKind(name || 'tool');
}

function emptyTurn(role, text, time = null) {
  return { role, text, time, blocks: [], thoughts: 0, tools: 0, usage: null };
}

/**
 * 从 edit / write 工具的 arguments 生成 diff。
 * edit: { file_path, old_string, new_string } → 逐行 diff
 * write: { file_path, content } → 没有 old_string，视为整文件新增（每行 +）
 * 返回空串表示生成不了 diff（参数不是这几种形状）。
 */
export function diffFromArgs(args) {
  let obj = args;
  if (typeof args === 'string') {
    try { obj = JSON.parse(args); } catch { return ''; }
  }
  if (!obj || typeof obj !== 'object') return '';
  if (typeof obj.old_string === 'string' && typeof obj.new_string === 'string') {
    return diffFromTexts(obj.old_string, obj.new_string);
  }
  // write 整文件新增：只在新内容较长时才生成，避免把空文件当成 diff。
  if (typeof obj.content === 'string' && obj.content.trim().length > 0) {
    return obj.content.split('\n').map((l) => '+' + l).join('\n');
  }
  return '';
}

/**
 * 从 edit 的 old_string/new_string 生成行级 unified diff（只标增删，够 Kotlin 上红绿）。
 * 用逐行集合近似：相同行跳过，旧有新无视为删除，新有旧无视为新增。
 * 送进来的文本通常只改几行，O(n·m) 的逐行比对足够，不做完整 LCS。
 */
export function diffFromTexts(oldText, newText) {
  if (typeof oldText !== 'string' || typeof newText !== 'string') return '';
  if (oldText === newText) return '';
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const out = [];
  // 逐行比对：位置对齐的相同行跳过；不同的一行各出 - 与 +。
  const max = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < max; i += 1) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n) continue;
    if (o !== undefined) out.push('-' + o);
    if (n !== undefined) out.push('+' + n);
  }
  return out.join('\n');
}

/**
 * 扁平块视图：session/event 序列 → 思考 / 正文 / 工具块。
 * 与 [deriveTurns] 同源数据，区别只在分组：这个按块铺平，给「只看明细」的场景。
 * @param {readonly object[]} events DSH SessionEvent[]
 * @returns {{kind:string, text?:string, name?:string, diff?:string|null}[]}
 */
export function deriveHistory(events = []) {
  const blocks = [];
  for (const event of events) {
    const type = event?.type;
    const data = event?.data || {};
    if (type === 'assistant/message') {
      for (const part of Array.isArray(data.stream) ? data.stream : []) {
        const deltaKind = part?.type;
        const text = String(part?.text ?? part?.delta ?? '');
        if (deltaKind === 'reasoning-delta' || deltaKind === 'reasoning') {
          blocks.push({ kind: 'thought', text });
        } else if (deltaKind === 'text-delta' || deltaKind === 'text' || deltaKind === 'content') {
          blocks.push({ kind: 'text', text });
        }
      }
    } else if (type === 'tool/result') {
      blocks.push({
        kind: 'tool',
        name: data.message?.name || '',
        diff: data.meta?.diff ?? null,
        output: textOfContent(data.message?.content),
        error: typeof data.error === 'string' ? data.error : '',
      });
    }
  }
  return blocks;
}

/**
 * 事件序列 → 轮次数组。
 * @param {readonly object[]} events DSH SessionEvent[]
 * @returns {{role:'user'|'assistant', text:string, blocks:object[], thoughts:number, tools:number, usage:object|null}[]}
 */
export function deriveTurns(events = []) {
  const turns = [];
  // 一轮里所有 reasoning 段合成一块、每个 callId 的调用与结果合成一块。
  // 弱键按 turn 存，不污染返回给 Kotlin 的 turn 结构。
  const thoughtBlockOf = new WeakMap();
  const toolBlockOf = new WeakMap();
  let current = null;
  const ensureAssistant = () => {
    if (current) return current;
    current = emptyTurn('assistant', '');
    turns.push(current);
    return current;
  };
  const appendThought = (turn, text) => {
    let block = thoughtBlockOf.get(turn);
    if (!block) {
      block = { kind: 'thought', text: '' };
      turn.blocks.push(block);
      thoughtBlockOf.set(turn, block);
    }
    block.text += text;
  };
  const toolBlocks = (turn) => {
    let map = toolBlockOf.get(turn);
    if (!map) {
      map = new Map();
      toolBlockOf.set(turn, map);
    }
    return map;
  };
  // 建工具块：edit/write 的 diff 直接从 arguments 的 old_string/new_string/content 生成。
  const makeToolBlock = (name, argsStr, callId) => ({
    kind: kindOfName(name),
    name,
    text: argsStr,
    diff: diffFromArgs(argsStr) || null,
    output: '',
    error: '',
    callId,
  });
  for (const event of events) {
    const type = event?.type;
    const data = event?.data || {};
    if (type === 'user/message') {
      // runtime-context：上下文注入，网页版会渲染成「上下文注入」折叠行，历史回放也要带出。
      if (data.source?.kind === 'runtime-context') {
        const turn = ensureAssistant();
        const sections = Array.isArray(data.source?.sections) ? data.source.sections : [];
        turn.blocks.push({
          kind: 'context',
          name: String(sections[0]?.name || '系统上下文'),
          text: sections.map((s) => (s?.name ? `· ${s.name}\n${s?.text || ''}` : String(s?.text || ''))).join('\n\n'),
        });
        continue;
      }
      // 只有 source.kind === 'user' 才是真人输入；其它注入 / retry 不画。
      if (data.source?.kind !== 'user') continue;
      const text = textOfContent(data.content);
      if (!text) continue;
      current = null;
      turns.push(emptyTurn('user', text, Number.isFinite(event?.time) ? event.time : null));
      continue;
    }
    if (type === 'tool/call') {
      // 独立的工具调用事件（与 assistant/message.content 的 tool-call part 并存）。
      // 用 callId 建块并记进 toolBlocks，ptc-dispatch 的结果/diff 才能按 parentCallId 回填。
      const turn = ensureAssistant();
      const name = String(data.name || '');
      const callId = String(data.callId || '');
      if (callId && toolBlocks(turn).has(callId)) continue; // 已有同 callId 的块（来自 part），不重复
      const block = makeToolBlock(name, textOfArgs(data.arguments), callId);
      turn.tools += 1;
      turn.blocks.push(block);
      if (callId) toolBlocks(turn).set(callId, block);
      continue;
    }
    if (type === 'assistant/message') {
      const turn = ensureAssistant();
      const parts = Array.isArray(data.message?.content) ? data.message.content : [];
      for (const part of parts) {
        if (part?.type === 'text' && part.text) {
          turn.text += part.text;
          turn.blocks.push({ kind: 'text', text: part.text });
        } else if (part?.type === 'reasoning' && part.text) {
          turn.thoughts += 1;
          appendThought(turn, part.text);
        } else if (part?.type === 'tool-call') {
          turn.tools += 1;
          const name = String(part.name || '');
          const callId = String(part.id || '');
          const block = makeToolBlock(name, textOfArgs(part.arguments), callId);
          turn.blocks.push(block);
          if (callId) toolBlocks(turn).set(callId, block);
        }
      }
      if (data.usage) turn.usage = data.usage;
      continue;
    }
    if (type === 'tool/ptc-dispatch-start') {
      // 子调用：run_code 内部的 edit / get_goal 等，嵌在父工具行的详情里。
      // edit 的 arguments 就是 {file_path, old_string, new_string}，diff 从这里生成。
      const turn = ensureAssistant();
      const name = String(data.name || '');
      const argsStr = textOfArgs(data.arguments);
      const sub = {
        kind: name === 'edit' || name === 'write' ? 'edit' : 'sub',
        name,
        text: argsStr,
        diff: diffFromArgs(argsStr) || null,
        callId: String(data.subCallId || ''),
        parentCallId: String(data.parentCallId || data.rootCallId || ''),
      };
      turn.blocks.push(sub);
      if (sub.callId) toolBlocks(turn).set(sub.callId, sub);
      continue;
    }
    if (type === 'tool/ptc-dispatch') {
      // edit/write 的 diff 藏在 meta.diffs[]（复数），回填到父工具卡的 diff 字段。
      const diffs = Array.isArray(data.meta?.diffs) ? data.meta.diffs : [];
      const parentId = String(data.parentCallId || data.rootCallId || '');
      const parentBlock = parentId ? toolBlocks(ensureAssistant()).get(parentId) : null;
      if (parentBlock && diffs.length) {
        const pieces = diffs
          .map((d) => diffFromTexts(d?.oldText, d?.newText))
          .filter(Boolean);
        if (pieces.length) parentBlock.diff = pieces.join('\n');
      }
      continue;
    }
    if (type === 'tool/result') {
      const turn = ensureAssistant();
      const name = String(data.message?.name || '');
      const callId = String(data.message?.toolCallId || '');
      const output = textOfContent(data.message?.content);
      const diff = typeof data.meta?.diff === 'string' ? data.meta.diff : null;
      const error = typeof data.error === 'string' ? data.error : '';
      const existing = callId ? toolBlocks(turn).get(callId) : null;
      if (existing) {
        // 同一 callId 的调用行已存在：回填输出，不新建卡。
        existing.output = output;
        if (diff) existing.diff = diff;
        if (error) existing.error = error;
      } else {
        // 落盘晚于调用事件、或只有结果没有调用：仍造一张可渲染的卡。
        const block = {
          kind: kindOfName(name),
          name,
          text: '',
          diff,
          output,
          error,
        };
        turn.blocks.push(block);
        if (callId) toolBlocks(turn).set(callId, block);
      }
    }
  }
  return turns;
}

/**
 * 原生历史 handler：GET ?sessionId=… → {ok, turns}。
 * 取数优先 apiProxy.sessions.history，退回 sessionQuery.observeSession；都失败回空数组，不报错。
 * @param {{ctx?:object, log?:object}} [options]
 */
export function createNativeHistory({ ctx = null, log = null } = {}) {
  const svc = serviceOf(ctx);
  async function readEvents(sessionId) {
    const apiProxy = svc('apiProxy');
    const history = apiProxy?.sessions?.history;
    if (typeof history === 'function') {
      try {
        const resp = await history.call(apiProxy.sessions, {
          rpcId: `native-history-${sessionId}`,
          method: 'session.history',
          payload: { sessionId, maxMessages: MAX_MESSAGES },
        }, new AbortController().signal);
        if (resp?.result?.ok === false) return [];
        const value = resp?.result?.value ?? resp;
        return Array.isArray(value?.events) ? value.events : [];
      } catch (err) {
        log?.warn?.(`dsh-pocket: native history failed | 原生历史读取失败: ${err?.message ?? err}`);
        return [];
      }
    }
    const query = svc('sessionQuery');
    if (typeof query?.observeSession !== 'function') return [];
    let observation;
    try {
      observation = await query.observeSession(sessionId, { projectionMode: 'none' });
      return Array.isArray(observation?.events) ? observation.events : [];
    } catch {
      return [];
    } finally {
      // 租约必须释放，否则会话被钉在宿主投影缓存（lib/index.js 同款教训）。
      try { observation?.[Symbol.dispose]?.(); } catch { /* 已释放 */ }
    }
  }

  async function handleRequest(req, res) {
    const url = new URL(String(req?.url ?? ''), 'http://127.0.0.1');
    if (url.pathname !== NATIVE_HISTORY_PATH) {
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
    const events = await readEvents(sessionId);
    let turns = deriveTurns(events);
    // 分页：只回最近 limit 轮，避免一次把整段会话几千个 block 灌给原生 inflate 成上千 View
    // （真机实测历史太多时打开会话卡死、甚至被系统杀进程）。上滑到顶再用 before 拉更早的。
    const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit')) || 8));
    const before = Number(url.searchParams.get('before')) || 0; // 只要 seq < before 的轮（预留）
    const total = turns.length;
    if (before > 0) turns = turns.slice(Math.max(0, before - limit), before);
    else turns = turns.slice(Math.max(0, total - limit), total);
    const body = JSON.stringify({
      ok: true,
      turns,
      total,                                   // 总轮数，Kotlin 判断还有没有更早的
      nextBefore: Math.max(0, before > 0 ? before - limit : total - limit),
    });
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(body);
  }

  return { handleRequest };
}
