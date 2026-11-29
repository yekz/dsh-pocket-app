// 历史派生纯函数：session/event 序列 → Kotlin 可渲染的轮次。
// 一轮 = 一条 user 消息 + 紧随其后的 assistant 思考/工具/正文。
// 纯函数部分给测试用；端点部分只做取数与序列化，不含业务判断。

import { normalizeStepKind } from './steps.mjs';
import { serviceOf } from './service.mjs';
import { unifiedDiff } from './diff.mjs';

/** 原生历史端点（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_HISTORY_PATH = '/__dsh-pocket/native/history';

/** 历史拉取上限：够手机首屏往回翻，又不至于把整段会话搬进内存。 */
const MAX_MESSAGES = 200;

/**
 * 首屏正文每轮预留的事件数。只按 limit 读尾部，避免为了回 3 轮先派生 200 条事件；
 * 尾部派生不足 limit 轮时再回退全窗，图片模式与向上翻页始终用完整窗口。
 */
const TAIL_EVENTS_PER_TURN = 40;

/**
 * 工具调用与结果落盘之间超过这个间隔，就算会话空档，不算执行时间。
 * 长会话里调用可能几小时前就记下，结果在恢复后才落盘。那段墙钟差不是工具在跑。
 */
export const MAX_TOOL_GAP_MS = 60_000;

/** 时长口径版本。改了 endMs 的算法就换这里，老缓存页据此失效重拉一次。 */
export const DURATION_VERSION = 3;

function stepKeyOf(data) {
  const turn = Number(data?.turn);
  const step = Number(data?.step);
  return Number.isInteger(turn) && Number.isInteger(step) && turn >= 0 && step >= 0
    ? `${turn}:${step}`
    : '';
}

/**
 * job/registered 与 job/settled 配出每次工具调用的真实执行毫秒，按 callId 索引。
 * step/start 到 step/end 包含模型推理，不是工具耗时，不能拿来画工具行。
 */
export function jobDurationByCallId(events = []) {
  const starts = new Map();
  const out = new Map();
  for (const event of Array.isArray(events) ? events : []) {
    const data = event?.data || {};
    const jobId = String(data.jobId || '');
    if (!jobId) continue;
    if (event?.type === 'job/registered') {
      const callId = String(data.toolCall?.callId || data.toolCall?.rootCallId || '');
      const startedAt = Number(data.startedAt ?? event.time);
      if (callId && Number.isFinite(startedAt)) starts.set(jobId, { callId, startedAt });
    } else if (event?.type === 'job/settled') {
      const reg = starts.get(jobId);
      if (!reg) continue;
      const finishedAt = Number(data.finishedAt ?? event.time);
      if (!Number.isFinite(finishedAt) || finishedAt < reg.startedAt) continue;
      out.set(reg.callId, finishedAt - reg.startedAt);
    }
  }
  return out;
}

/** 会话图片条：最多 30 张，与合并后的网页图片条同口径。 */
export const IMAGE_STRIP_LIMIT = 30;
const IMAGE_SCAN_ENTRY_VISITS = 4000;
const IMAGE_SCAN_TOTAL_VISITS = 40000;
const IMAGE_SCAN_MAX_DEPTH = 8;

/** seq 有效判据：非负整数。NaN、字符串、负数都不是宿主游标，0 只作「没有游标」的哨兵。 */
function isValidSeq(seq) {
  return Number.isInteger(seq) && seq >= 0;
}

/** 本窗口的 seq 水位：最大给手机侧续传起点，最小给下一页的 beforeSeq；无有效 seq 时两者为 0。 */
export function historySeqMeta(events = []) {
  let latestSeq = 0;
  let oldestSeq = 0;
  let seen = false;
  for (const event of Array.isArray(events) ? events : []) {
    const seq = event?.seq;
    if (!isValidSeq(seq)) continue;
    if (!seen) {
      latestSeq = seq;
      oldestSeq = seq;
      seen = true;
      continue;
    }
    if (seq > latestSeq) latestSeq = seq;
    if (seq < oldestSeq) oldestSeq = seq;
  }
  return { latestSeq, oldestSeq };
}

/** afterSeq 只在插件侧过滤正文，宿主不认这个游标；非法游标原样返回全部事件。 */
export function eventsAfterSeq(events, afterSeq) {
  const list = Array.isArray(events) ? events : [];
  if (!isValidSeq(afterSeq)) return list;
  return list.filter((event) => {
    const seq = event?.seq;
    return isValidSeq(seq) && seq > afterSeq;
  });
}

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

/**
 * 会话图片条取数：只认正文块里的图片引用。
 * 网页版按会话事件窗口折清单，字节另取；原生侧照同一口径从 history 已取到的 events 折。
 */
export function isImageAttachment(attachment) {
  if (!attachment || typeof attachment !== 'object') return false;
  return typeof attachment.mediaType === 'string' && attachment.mediaType.indexOf('image/') === 0;
}

/**
 * 深搜一个事件里的图片块。认 {type:'image', attachment} 与 image/* 的 {type:'file', attachment}。
 * 递归跳过名为 attachment 的键：工具入参里同名对象不是正文图。
 */
export function collectImageAttachments(value, depth, state, sink) {
  if (!value || typeof value !== 'object' || state.visits >= state.max || depth > IMAGE_SCAN_MAX_DEPTH) return;
  state.visits += 1;
  if (state.seen.has(value)) return;
  state.seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectImageAttachments(item, depth + 1, state, sink);
    return;
  }
  if (value.type === 'image' && value.attachment && typeof value.attachment === 'object') {
    if (value.attachment.attachmentId) sink.push(value.attachment);
    return;
  }
  if (value.type === 'file' && isImageAttachment(value.attachment)) {
    sink.push(value.attachment);
    return;
  }
  for (const key of Object.keys(value)) {
    if (key === 'attachment') continue;
    collectImageAttachments(value[key], depth + 1, state, sink);
  }
}

/** 事件序列 → 图片引用清单：按 attachmentId 去重、最新在前、上限 30。 */
export function imageAttachmentsFromEvents(events) {
  const list = Array.isArray(events) ? events : [];
  const seen = new Set();
  const known = new Set();
  const out = [];
  let spent = 0;
  for (let index = list.length - 1; index >= 0 && out.length < IMAGE_STRIP_LIMIT; index -= 1) {
    if (spent >= IMAGE_SCAN_TOTAL_VISITS) break;
    const sink = [];
    const state = { visits: 0, max: IMAGE_SCAN_ENTRY_VISITS, seen };
    const entry = list[index];
    collectImageAttachments(entry?.event ?? entry, 0, state, sink);
    spent += state.visits;
    for (let i = sink.length - 1; i >= 0 && out.length < IMAGE_STRIP_LIMIT; i -= 1) {
      const attachment = sink[i];
      const id = String(attachment.attachmentId);
      if (known.has(id)) continue;
      known.add(id);
      out.push(attachment);
    }
  }
  return out;
}

/**
 * 工具结果内容里的图片引用：与图片条同一套判据（type=image，以及 image/* 的 type=file）。
 * read_image 这类工具把图放在 message.content 里，文本信封之外的那一条就是图。
 * 只取引用，字节走 attachment 端点；没有图片回空数组，调用方决定要不要带这个字段。
 */
export function imageAttachmentsOfContent(content) {
  if (!Array.isArray(content)) return [];
  const sink = [];
  collectImageAttachments(
    content, 0, { visits: 0, max: IMAGE_SCAN_ENTRY_VISITS, seen: new Set() }, sink,
  );
  return sink;
}

/** 工具参数可能是对象、字符串或空；统一成短字符串。 */
function textOfArgs(args) {
  if (args === undefined || args === null) return '';
  if (typeof args === 'string') return args;
  try { return JSON.stringify(args); } catch { return ''; }
}

/**
 * 网页版把每条非 user 来源的 user/message 渲染成独立上下文行。
 * 原生历史照同一口径投影：标题取 source.kind，正文优先用 sections，退回模型可见文本。
 * @param {object} data user/message 的 data
 * @returns {{kind:'context', name:string, text:string}|null} 空正文不画空行
 */
function contextBlockOf(data) {
  const source = data?.source || {};
  const kind = String(source.kind || '上下文注入');
  const sections = Array.isArray(source.sections) ? source.sections : [];
  const text = sections.length > 0
    ? sections.map((s) => (s?.name ? `· ${s.name}\n${s?.text || ''}` : String(s?.text || ''))).join('\n\n')
    : textOfContent(data?.content);
  if (!text) return null;
  return { kind: 'context', name: kind, text };
}

/**
 * 子智能体完成与来信在网页版是独立任务卡，原生照同一口径投影成 notice 块。
 * 只认固定的 kind + form 组合：后台作业等其它 notice 仍是普通上下文注入。
 */
const NOTICE_META = new Map([
  ['subagent-settled|notice', { title: '子智能体已完成任务', subtitle: '已完成' }],
  ['agent-message|relay', { title: '收到任务消息', subtitle: '子智能体来信' }],
]);

function noticeBlockOf(data) {
  const source = data?.source || {};
  const kind = String(source.kind || '');
  const form = String(source.form || '');
  if (form !== 'notice' && form !== 'relay') return null;
  const meta = NOTICE_META.get(`${kind}|${form}`);
  if (!meta) return null;
  const parts = Array.isArray(data?.content) ? data.content : [];
  const texts = parts.map((part) => String(part?.text || '')).filter(Boolean);
  // 宿主把英文摘要与转发前缀放在正文前几段；卡片只留真正的回报正文。
  let body = texts;
  if (kind === 'subagent-settled') {
    const marker = texts.findIndex((text) => /^Its closing message:\s*$/i.test(text));
    body = marker >= 0 ? texts.slice(marker + 1) : texts.slice(1);
  } else {
    body = texts.filter((text) => !/^Agent\s+.+\s+sent a message:\s*$/i.test(text));
  }
  const text = body.join('\n').trim() || textOfContent(data?.content);
  if (!text) return null;
  return {
    kind: 'notice',
    name: meta.title,
    subtitle: meta.subtitle,
    text,
    noticeKind: kind,
    senderSessionId: String(source.senderSessionId || ''),
  };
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
/** 只有 edit/write 类工具的参数才算 diff；run_code 的 content 是代码，不是文件内容。 */
const isDiffTool = (name) => /edit|write|patch|save/i.test(String(name || ''));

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
    return unifiedDiff('', obj.content);
  }
  return '';
}

/**
 * 从 edit 的 old_string/new_string 生成带 hunk 的 unified diff。
 * 算法在 diff.mjs：LCS 行对齐 + 上下文，Kotlin 据此画行底色与词级高亮。
 */
export function diffFromTexts(oldText, newText) {
  return unifiedDiff(oldText, newText);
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
      const images = imageAttachmentsOfContent(data.message?.content);
      blocks.push({
        kind: 'tool',
        name: data.message?.name || '',
        diff: data.meta?.diff ?? null,
        output: textOfContent(data.message?.content),
        error: typeof data.error === 'string' ? data.error : '',
        ...(images.length ? { images } : {}),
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
  const toolBlockOf = new WeakMap();
  const stepOfBlock = new WeakMap();
  const jobDurations = jobDurationByCallId(events);
  const rememberStep = (block, data) => {
    const key = stepKeyOf(data);
    if (key) stepOfBlock.set(block, key);
  };
  // endMs 是「用于显示耗时的终点」。job 事件给了真实执行时长就优先用；
  // 没有 job 时用调用到结果的墙钟差，但结果落到别的 step 或隔太久就清零，不画会话空档。
  const endMsFor = (block, resultTime, data) => {
    const startMs = Number(block?.startMs) || 0;
    if (startMs <= 0) return resultTime;
    const callId = String(block?.callId || '');
    const jobMs = callId ? jobDurations.get(callId) : undefined;
    if (typeof jobMs === 'number' && jobMs >= 0) return startMs + jobMs;
    const callStep = stepOfBlock.get(block);
    const resultStep = stepKeyOf(data);
    if (callStep && resultStep && callStep !== resultStep) return 0;
    if (resultTime - startMs > MAX_TOOL_GAP_MS) return 0;
    return resultTime;
  };
  let current = null;
  /** 宿主事件的 data.turn 是权威轮号；带上它，摘要卡才不会把每个取数窗口都数成第 1 轮。 */
  const authoritativeTurn = (data) => (
    Number.isFinite(data?.turn) && data.turn > 0 ? Math.floor(data.turn) : null
  );
  const ensureAssistant = (turnNo = null) => {
    if (current) {
      // 先由上下文工具事件建出的 turn 可能不带轮号，后到的带 turn 事件补齐它。
      if (turnNo !== null && current.turn == null) current.turn = turnNo;
      return current;
    }
    current = emptyTurn('assistant', '');
    if (turnNo !== null) current.turn = turnNo;
    turns.push(current);
    return current;
  };
  // 每段 reasoning 一个独立的 thought 块（对齐网页版：每段思考是一行）。
  // 之前按 turn 合并成一块，导致 116 段 reasoning 只剩 7 块、满屏「0次思考」。
  const appendThought = (turn, text) => {
    turn.thoughts += 1;
    turn.blocks.push({ kind: 'thought', text });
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
  const makeToolBlock = (name, argsStr, callId, startMs = 0) => ({
    kind: kindOfName(name),
    name,
    text: argsStr,
    diff: isDiffTool(name) ? (diffFromArgs(argsStr) || null) : null,
    output: '',
    error: '',
    callId,
    startMs,
    endMs: 0,
  });
  for (const event of events) {
    const type = event?.type;
    const data = event?.data || {};
    // 真实会话里 user/message 不带 data.turn，但工具 / 步骤 / turn/end 都带。
    // 已建的 assistant turn 缺轮号就补齐；不在这里新建 turn，免得给注入消息凭空造一轮。
    const authoritative = authoritativeTurn(data);
    if (current?.role === 'assistant' && current.turn == null && authoritative !== null) current.turn = authoritative;
    if (type === 'user/message') {
      // 所有非 user 来源都是注入，网页版逐条渲染，历史回放也要逐条带出。
      if (data.source?.kind !== 'user') {
        const notice = noticeBlockOf(data);
        if (notice) {
          ensureAssistant(authoritative).blocks.push(notice);
          continue;
        }
        const block = contextBlockOf(data);
        if (block) {
          const turn = ensureAssistant(authoritative);
          turn.blocks.push(block);
        }
        continue;
      }
      const text = textOfContent(data.content);
      if (!text) continue;
      current = null;
      const userTurn = emptyTurn('user', text, Number.isFinite(event?.time) ? event.time : null);
      const turnNo = authoritativeTurn(data);
      if (turnNo !== null) userTurn.turn = turnNo;
      turns.push(userTurn);
      continue;
    }
    if (type === 'tool/call') {
      // 独立的工具调用事件（与 assistant/message.content 的 tool-call part 并存）。
      // 用 callId 建块并记进 toolBlocks，ptc-dispatch 的结果/diff 才能按 parentCallId 回填。
      const turn = ensureAssistant(authoritative);
      const name = String(data.name || '');
      const callId = String(data.callId || '');
      if (callId && toolBlocks(turn).has(callId)) continue; // 已有同 callId 的块（来自 part），不重复
      const block = makeToolBlock(name, textOfArgs(data.arguments), callId, Number(event?.time) || 0);
      rememberStep(block, data);
      turn.tools += 1;
      turn.blocks.push(block);
      if (callId) toolBlocks(turn).set(callId, block);
      continue;
    }
    if (type === 'assistant/message') {
      const turn = ensureAssistant(authoritative);
      const parts = Array.isArray(data.message?.content) ? data.message.content : [];
      for (const part of parts) {
        if (part?.type === 'text' && part.text) {
          turn.text += part.text;
          turn.blocks.push({ kind: 'text', text: part.text });
        } else if (part?.type === 'reasoning' && part.text) {
          appendThought(turn, part.text); // 内部已 turn.thoughts += 1，不要重复计数
        } else if (part?.type === 'tool-call') {
          // 宿主可能先落 tool/call 事件、再落 assistant/message 的 tool-call part。
          // 两者是同一次调用，按 callId 去重，免得父工具行画两遍、标题串成「代码 代码」。
          const callId = String(part.id || '');
          if (callId && toolBlocks(turn).has(callId)) continue;
          turn.tools += 1;
          const name = String(part.name || '');
          const block = makeToolBlock(name, textOfArgs(part.arguments), callId, Number(event?.time) || 0);
          rememberStep(block, data);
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
      const turn = ensureAssistant(authoritative);
      const name = String(data.name || '');
      const argsStr = textOfArgs(data.arguments);
      const sub = {
        kind: name === 'edit' || name === 'write' ? 'edit' : 'sub',
        name,
        text: argsStr,
        diff: isDiffTool(name) ? (diffFromArgs(argsStr) || null) : null,
        callId: String(data.subCallId || ''),
        parentCallId: String(data.parentCallId || data.rootCallId || ''),
        startMs: Number(event?.time) || 0,
        endMs: 0,
      };
      rememberStep(sub, data);
      turn.blocks.push(sub);
      if (sub.callId) toolBlocks(turn).set(sub.callId, sub);
      continue;
    }
    if (type === 'tool/ptc-dispatch') {
      // 子调用的结果（输出 / 错误 / diff）必须回填到子块自身，否则子命令只画一行空壳。
      const turn = ensureAssistant(authoritative);
      const subId = String(data.subCallId || '');
      const sub = subId ? toolBlocks(turn).get(subId) : null;
      const diffs = Array.isArray(data.meta?.diffs) ? data.meta.diffs : [];
      const pieces = diffs.map((d) => diffFromTexts(d?.oldText, d?.newText)).filter(Boolean);
      const parentId = String(data.parentCallId || data.rootCallId || '');
      const parent = parentId ? toolBlocks(ensureAssistant(authoritative)).get(parentId) : null;
      if (sub) {
        sub.endMs = endMsFor(sub, Number(event?.time) || 0, data);
        sub.output = textOfContent(data.content);
        // read_image 这类子调用把图放在自己的结果里：图归子行，不留给父行摘要。
        const subImages = imageAttachmentsOfContent(data.content);
        if (subImages.length) sub.images = subImages;
        if (data.isError === true) sub.error = textOfContent(data.content);
        // diff 优先取 meta.diffs[]（复数，宿主真实改动）；子调用 start 的 args diff 作兜底。
        if (pieces.length) sub.diff = pieces.join('\n');
      }
      // 顶层 edit/write 工具的 diff 也藏在 meta.diffs[]：回填到父块，保持编辑卡能显示 diff。
      if (parent && isDiffTool(parent.name) && pieces.length) parent.diff = pieces.join('\n');
      continue;
    }
    if (type === 'tool/result') {
      const turn = ensureAssistant(authoritative);
      const name = String(data.message?.name || '');
      const callId = String(data.message?.toolCallId || '');
      const output = textOfContent(data.message?.content);
      // 父工具摘要里常带着子调用的结果（同一张图会出现两次）。
      // 已被子块认领的图不再挂到父行，免得父子两行各画一遍。
      const claimed = new Set();
      for (const block of turn.blocks) {
        if (!Array.isArray(block.images)) continue;
        for (const image of block.images) claimed.add(String(image.attachmentId));
      }
      const images = imageAttachmentsOfContent(data.message?.content)
        .filter((image) => !claimed.has(String(image.attachmentId)));
      // 只有编辑类工具的结果才带 diff；run_code 等代码工具不显示 diff。
      const diff = isDiffTool(name) && typeof data.meta?.diff === 'string' ? data.meta.diff : null;
      const error = typeof data.error === 'string' ? data.error : '';
      const existing = callId ? toolBlocks(turn).get(callId) : null;
      if (existing) {
        // 同一 callId 的调用行已存在：回填输出，不新建卡。
        existing.output = output;
        if (diff) existing.diff = diff;
        if (error) existing.error = error;
        if (images.length) existing.images = images;
        existing.endMs = endMsFor(existing, Number(event?.time) || 0, data);
      } else {
        // 落盘晚于调用事件、或只有结果没有调用：仍造一张可渲染的卡。
        const block = {
          kind: kindOfName(name),
          name,
          text: '',
          diff,
          output,
          error,
          startMs: 0,
          endMs: Number(event?.time) || 0,
        };
        if (images.length) block.images = images;
        turn.blocks.push(block);
        if (callId) toolBlocks(turn).set(callId, block);
      }
    }
  }
  return turns;
}

/**
 * 原生历史 handler：GET ?sessionId=… 或 POST JSON body → {ok, turns}。
 * GET 给 Kotlin 原生端；POST 给只发 POST 的网页桥，参数语义完全相同。
 * 取数优先 apiProxy.sessions.history，退回 sessionQuery.observeSession；都失败回空数组，不报错。
 * @param {{ctx?:object, log?:object}} [options]
 */
export function createNativeHistory({ ctx = null, log = null } = {}) {
  const svc = serviceOf(ctx);
  // 取数结果与「真的没有历史」必须分开：上游失败回 ok:false，让原生端回滚并重拉；
  // 空会话回 ok:true + 空轮次。两者都回 ok:true 时，原生端会把失败当成空会话，首屏永不补。
  const failed = { ok: false, events: [] };
  const ok = (events, hasMore = false) => ({
    ok: true,
    events: Array.isArray(events) ? events : [],
    hasMore: hasMore === true,
  });
  async function readEvents(sessionId, beforeSeq = 0, maxMessages = MAX_MESSAGES) {
    const apiProxy = svc('apiProxy');
    const history = apiProxy?.sessions?.history;
    if (typeof history === 'function') {
      try {
        const payload = { sessionId, maxMessages };
        // beforeSeq 是宿主唯一认的翻页游标；afterSeq 只在本插件内过滤正文。
        if (isValidSeq(beforeSeq) && beforeSeq > 0) payload.beforeSeq = beforeSeq;
        const resp = await history.call(apiProxy.sessions, {
          rpcId: `native-history-${sessionId}`,
          method: 'session.history',
          payload,
        }, new AbortController().signal);
        if (resp?.result?.ok === false) return failed;
        const value = resp?.result?.value ?? resp;
        return ok(value?.events, value?.hasMore === true);
      } catch (err) {
        log?.warn?.(`dsh-pocket: native history failed | 原生历史读取失败: ${err?.message ?? err}`);
        return failed;
      }
    }
    const query = svc('sessionQuery');
    if (typeof query?.observeSession !== 'function') return failed;
    let observation;
    try {
      observation = await query.observeSession(sessionId, { projectionMode: 'none' });
      return ok(observation?.events);
    } catch {
      return failed;
    } finally {
      // 租约必须释放，否则会话被钉在宿主投影缓存（lib/index.js 同款教训）。
      try { observation?.[Symbol.dispose]?.(); } catch { /* 已释放 */ }
    }
  }

  /** POST 的 JSON body 与 GET 的 query 同名同义；body 只服务不能发 GET 的网页桥。 */
  async function requestParams(req, url) {
    let body = {};
    if (req?.method === 'POST') {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2 * 1024 * 1024) throw new Error('body too large | 请求体过大');
      }
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed;
      }
    }
    const param = (key) => {
      const v = body[key];
      return v === undefined || v === null ? url.searchParams.get(key) : v;
    };
    return {
      sessionId: String(param('sessionId') ?? '').trim(),
      mode: String(param('mode') ?? ''),
      afterSeq: param('afterSeq'),
      beforeSeq: param('beforeSeq'),
      limit: param('limit'),
      before: param('before'),
    };
  }

  async function handleRequest(req, res) {
    const url = new URL(String(req?.url ?? ''), 'http://127.0.0.1');
    if (url.pathname !== NATIVE_HISTORY_PATH) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'not-found' }));
      return;
    }
    let params;
    try {
      params = await requestParams(req, url);
    } catch (err) {
      log?.warn?.(`dsh-pocket: native history bad request | 原生历史请求体无效: ${err?.message ?? err}`);
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: '请求体必须是 JSON 对象' }));
      return;
    }
    const { sessionId } = params;
    if (!sessionId) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'sessionId 必须是非空字符串' }));
      return;
    }
    // 图片条刷新走轻量模式：图片清单来自已取到的 events，与正文分页无关。
    // 不带 mode 时照旧派生轮次返回正文；带 mode=images 时跳过 deriveTurns 和整段 turns
    // 序列化——那正是「只为取一个 images 字段重算 200 条历史」的重复开销。
    const onlyImages = params.mode === 'images';
    const afterSeq = params.afterSeq === null || params.afterSeq === undefined || params.afterSeq === ''
      ? null
      : Number(params.afterSeq);
    const beforeSeq = Number(params.beforeSeq ?? 0);
    // 分页只回最近 limit 轮，避免一次把整段会话几千个 block 灌给原生 inflate 成上千 View。
    // 上滑到顶再用 before 拉更早的；limit 同时决定首屏尾部的读取量。
    const limit = Math.max(1, Math.min(50, Number(params.limit) || 3));
    const before = Number(params.before) || 0;
    // 首屏正文按 limit 收窄宿主事件窗口：派生量跟着返回量走，不再为 3 轮读 200 条。
    // images 与向上翻页仍读全窗——图散在更早事件里，翻页游标也来自完整窗口。
    const tailLimit = !onlyImages && beforeSeq <= 0 && afterSeq === null
      ? Math.min(MAX_MESSAGES, limit * TAIL_EVENTS_PER_TURN)
      : MAX_MESSAGES;
    let fetched = await readEvents(sessionId, beforeSeq, tailLimit);
    if (!fetched.ok) {
      // 上游失败不能伪装成空会话。不抛异常（会杀宿主），用 ok:false 让原生端能重试。
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify({ ok: false, turns: [], total: 0, nextBefore: 0, images: [] }));
      return;
    }
    let events = fetched.events;
    // 水位按本窗口算：afterSeq 过滤只收窄正文，下一页仍从本窗口最早的宿主 seq 接着拉。
    let meta = historySeqMeta(events);
    let hasMore = fetched.hasMore === true;
    // 图片清单在分页之前折：Kotlin 只拉最近 8 轮正文，但图可能散在更早的事件里。
    // 这里只下 Ref（不带字节），字节走 /__dsh-pocket/native/attachment 按引用现取。
    let images = imageAttachmentsFromEvents(events);
    if (onlyImages) {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify({
        ok: true, turns: [], total: 0, nextBefore: 0, images,
        latestSeq: meta.latestSeq, oldestSeq: meta.oldestSeq, hasMore,
        durationVersion: DURATION_VERSION,
      }));
      return;
    }
    let turns = deriveTurns(eventsAfterSeq(events, afterSeq));
    // 尾部窗口派生不足 limit 轮就回退全窗：省读取不能让首屏少轮，wire 形状保持原样。
    if (tailLimit < MAX_MESSAGES && before <= 0 && events.length > 0 && turns.length < limit) {
      const full = await readEvents(sessionId, beforeSeq, MAX_MESSAGES);
      if (full.ok) {
        events = full.events;
        meta = historySeqMeta(events);
        hasMore = full.hasMore === true;
        images = imageAttachmentsFromEvents(events);
        turns = deriveTurns(eventsAfterSeq(events, afterSeq));
      }
    }
    const total = turns.length;
    // 带 beforeSeq 时宿主已经把窗口切到「更早那一页」，直接取离当前页最近的 limit 轮。
    // 不带 beforeSeq 的老客户端仍按轮序号切片，wire 形状不变。
    if (isValidSeq(beforeSeq) && beforeSeq > 0) turns = turns.slice(Math.max(0, total - limit), total);
    else if (before > 0) turns = turns.slice(Math.max(0, before - limit), before);
    else turns = turns.slice(Math.max(0, total - limit), total);
    // 尾部窗口只派生出 limit 轮时，轮序号游标会算成 0；但宿主还有更早事件。
    // 新客户端按 nextBeforeSeq 翻页，nextBefore 只保留「还有更早」的布尔语义。
    const byTurn = before > 0 ? before - limit : total - limit;
    const nextBefore = hasMore && byTurn <= 0 ? Math.max(1, total) : Math.max(0, byTurn);
    const body = JSON.stringify({
      ok: true,
      turns,
      total,                                   // 本窗口轮数，Kotlin 不用它判到顶
      nextBefore,
      images,                                  // 会话图片条：附件引用，不含字节
      latestSeq: meta.latestSeq,               // 本窗口最大宿主 seq，手机侧落盘水位
      oldestSeq: meta.oldestSeq,               // 本窗口最小宿主 seq
      hasMore,                                 // 宿主还有更早的事件
      nextBeforeSeq: meta.oldestSeq,           // 下一页翻页游标；0 表示到最早
      durationVersion: DURATION_VERSION,       // 时长口径变了就换版本，老页失效重拉
    });
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(body);
  }

  return { handleRequest };
}
