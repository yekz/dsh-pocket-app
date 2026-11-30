// 右栏积分：Node 侧取数、折叠、缓存与本地端点。
//
// 为什么不在页面里取：网页插件 dsh-connect-credits 把结果写到 window.__DCC_CREDITS__，
// 多 WebView 常驻时最后推的那台覆盖前一台，桌面端看 Mac 会话却显示 Windows 积分。
// 这里把取数搬到插件宿主侧，由 Rust 按机器聚合后再下发，Kotlin 按当前机器取快照。
//
// 取数两条路：
//   1. 三个 usage 连接器与豆包 quota 是 handler 路由，readResource 读不到。用
//      dshLaunchTokenOf(ctx, dshPort) 换 dsh-auth-* cookie，再带 cookie 走本机 HTTP。
//   2. our-free-model 的 channel-pack 注册在连接服务的进程内 fetch 上，用
//      ctx.connection.createSharedFetchHandler('/api').fetch 调用，不走网络。
// 凭据只出现在请求里，永不进日志。

import { dshLaunchTokenOf } from './dsh-launch-token.mjs';

/** 积分快照端点（本地短路，已过 proxy 统一 authCheck）。SSOT：本文件唯一定义处。 */
export const CREDITS_PATH = '/__dsh-pocket/credits';
/** 缓存时长：与网页插件 POLL_MS 同档（120 秒）。 */
export const CREDITS_TTL_MS = 120_000;
/** 单次上游请求超时。 */
const FETCH_TIMEOUT_MS = 10_000;
/** 「即将过期」判定窗口：7 天。 */
const EXPIRING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** 三个区域连接器：同渠道的 cn / global 在折叠时合并成一个 group。 */
export const SOURCES = Object.freeze([
  { channel: 'workbuddy', channelLabel: 'WorkBuddy', entry: 'dsh-connect-workbuddy', region: 'cn' },
  { channel: 'workbuddy', channelLabel: 'WorkBuddy', entry: 'dsh-connect-workbuddy', region: 'global' },
  { channel: 'trae', channelLabel: 'Trae', entry: 'dsh-connect-trae', region: 'cn' },
  { channel: 'trae', channelLabel: 'Trae', entry: 'dsh-connect-trae', region: 'ai' },
  { channel: 'qoder', channelLabel: 'Qoder', entry: 'dsh-connect-qoder', region: 'cn' },
  { channel: 'qoder', channelLabel: 'Qoder', entry: 'dsh-connect-qoder', region: 'global' },
]);

/** our-free-model 的渠道：余额由 channel-pack 的 credits.balances 给。 */
export const OFM_CHANNELS = Object.freeze([
  { id: 'codearts', name: 'CodeArts' },
  { id: 'buddy', name: 'WorkBuddy 国内版' },
  { id: 'workbuddy', name: 'WorkBuddy 国际版' },
  { id: 'lobsterai', name: 'LobsterAI' },
  { id: 'qoder', name: 'Qoder' },
  { id: 'qodercn', name: 'Qoder 中国版' },
  { id: 'trae', name: 'Trae' },
  { id: 'cline', name: 'Cline' },
  { id: 'loomy', name: 'Loomy' },
  { id: 'raccoon', name: 'Raccoon' },
  { id: 'minimax', name: 'MiniMax Code' },
  { id: 'zcode', name: 'ZCode' },
  { id: 'gemini', name: 'Gemini' },
  { id: 'opencode', name: 'OpenCode' },
]);

/** 限流结论：probe.outcome / excludedBy → 展示文案。 */
const LIMIT_KINDS = Object.freeze({
  'rate-limited': { label: '限流' },
  'model-busy': { label: '拥堵' },
  queued: { label: '排队' },
  'out-of-credit': { label: '耗尽' },
  'credential-rejected': { label: '凭据被拒' },
  'account-restricted': { label: '账号受限' },
});

function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function textOrEmpty(value) {
  return typeof value === 'string' && value ? value : '';
}

function countdown(ms) {
  if (!(ms > 0)) return '';
  const minutes = Math.ceil(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest === 0 ? `${hours}h` : `${hours}h${rest}`;
  return `${Math.ceil(hours / 24)}d`;
}

function untilText(untilMs, nowMs) {
  const at = new Date(untilMs);
  const now = new Date(nowMs);
  const clock = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  if (at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate()) return clock;
  return `${at.getMonth() + 1}-${at.getDate()} ${clock}`;
}

/** 账号当前限流：冷却已过或没结论返回 null（不把「曾经限流」画成现在限流）。 */
function limitOfAccount(account, nowMs) {
  const probe = account?.probe && typeof account.probe === 'object' ? account.probe : null;
  const outcome = textOrEmpty(probe?.outcome);
  const excludedBy = textOrEmpty(account?.excludedBy);
  const kind = (LIMIT_KINDS[outcome] ?? null) ?? (LIMIT_KINDS[excludedBy] ? LIMIT_KINDS[excludedBy] : null);
  if (!kind) return null;
  const until = probe ? numberOrNull(probe.retryAtMs) : null;
  if (until !== null && until <= nowMs) return null;
  const queue = probe?.queue && typeof probe.queue === 'object' ? probe.queue : null;
  const queueCount = queue ? numberOrNull(queue.queueCount) : null;
  const modelId = textOrEmpty(probe?.modelId);
  const message = textOrEmpty(probe?.message);
  const humanMatch = /"msg"\s*:\s*"([^"]+)"/.exec(message);
  const human = humanMatch ? humanMatch[1] : (message && !message.startsWith('{') ? message : '');
  const lines = [kind.label + (modelId ? ` · 这台模型：${modelId}` : '')];
  if (until !== null) lines.push(`${untilText(until, nowMs)} 重置（${countdown(until - nowMs)}后）`);
  if (queueCount !== null && queueCount > 0) lines.push(`队列 ${queueCount}`);
  if (human) lines.push(human);
  return {
    short: kind.label + (until !== null ? ` ${countdown(until - nowMs)}` : ''),
    title: lines.join('\n'),
  };
}

function limitText(account, nowMs) {
  const lim = limitOfAccount(account, nowMs);
  return lim?.title || lim?.short || null;
}

/** 连接器 /usage 的账号归一化。pool 缺位时退回顶层 credits.total。 */
function readAccounts(source, data, nowMs) {
  const accounts = [];
  const pool = data?.pool?.accounts;
  if (Array.isArray(pool)) {
    for (const a of pool) {
      if (!a || typeof a !== 'object') continue;
      accounts.push({
        name: textOrEmpty(a.accountName) || textOrEmpty(a.accountId) || '未命名账号',
        credits: numberOrNull(a.credits),
        expiringSoon: numberOrNull(a.expiringSoon),
        current: a.current === true,
        limit: limitText(a, nowMs),
      });
    }
  }
  if (accounts.length === 0) {
    const total = numberOrNull(data?.credits?.total);
    if (total !== null) {
      accounts.push({
        name: textOrEmpty(data?.accountName) || '当前账号',
        credits: total,
        expiringSoon: numberOrNull(data?.credits?.expiringSoon),
        current: true,
        limit: null,
      });
    }
  }
  return accounts;
}

/** ofm 的 balance 可能是数字，也可能是 {total, packages[]}。缺值给 null，不写 0。 */
function ofmBalanceTotal(balance) {
  if (balance === null || balance === undefined) return null;
  const direct = numberOrNull(balance);
  if (direct !== null) return direct;
  if (typeof balance !== 'object') return null;
  const total = numberOrNull(balance.total);
  if (total !== null) return total;
  const packages = Array.isArray(balance.packages) ? balance.packages : [];
  let sum = 0;
  let seen = false;
  for (const pack of packages) {
    const remaining = numberOrNull(pack?.remaining);
    if (remaining === null) continue;
    sum += remaining;
    seen = true;
  }
  return seen ? sum : null;
}

/** ofm 只给 packages 时，把 7 天内仍有效的包剩余量求和。 */
function ofmExpiring(balance, nowMs) {
  if (!balance || typeof balance !== 'object') return null;
  const direct = numberOrNull(balance.expiringSoon) ?? numberOrNull(balance.expiring) ?? numberOrNull(balance.expiringBalance);
  if (direct !== null) return direct;
  const packages = Array.isArray(balance.packages) ? balance.packages : [];
  let sum = 0;
  let seen = false;
  for (const pack of packages) {
    if (pack?.active === false) continue;
    const when = pack?.expiredTime || pack?.expiresAt || pack?.expireTime;
    if (!when) continue;
    const ms = Date.parse(String(when).replace(' ', 'T'));
    if (Number.isNaN(ms)) continue;
    const left = ms - nowMs;
    if (left <= 0 || left > EXPIRING_WINDOW_MS) continue;
    const remaining = numberOrNull(pack.remaining);
    if (remaining === null || remaining <= 0) continue;
    sum += remaining;
    seen = true;
  }
  return seen ? sum : null;
}

/** 豆包 profile 形如 /Users/me/豆包 (via x)，只取末段人名。 */
function doubaoProfileName(profile) {
  if (typeof profile !== 'string' || !profile) return '当前账号';
  const parts = profile.split(/[\\/]/);
  return (parts[parts.length - 1] || '').replace(/\s*\(via[^)]*\)/i, '').trim() || '当前账号';
}

/**
 * 把一条 Set-Cookie 头拆成 {name, value}。
 * Node 22 的 Headers 有 getSetCookie()；注入的 fetch 也可能给裸对象数组或
 * 逗号拼接的单条头。只认 dsh-auth-*，其余 cookie 不带给上游。
 */
export function parseAuthCookies(headers) {
  if (!headers) return [];
  let raw = [];
  if (typeof headers.getSetCookie === 'function') {
    try { raw = headers.getSetCookie() ?? []; } catch { raw = []; }
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    const value = typeof headers.get === 'function' ? headers.get('set-cookie') : headers['set-cookie'];
    if (!value) return [];
    raw = Array.isArray(value) ? value : [value];
  }
  const out = [];
  const seen = new Set();
  for (const entry of raw) {
    // Expires=Wed, 21 Oct 2015 里的逗号不是分隔：只在「逗号 + 名字=」处切。
    for (const piece of String(entry).split(/,\s*(?=[^;,\s=]+=)/)) {
      const pair = piece.trim().split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!/^dsh-auth-/i.test(name) || !value || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, value });
    }
  }
  return out;
}

/**
 * 构造 our-free-model 的 channel-pack 进程内调用器。
 * 服务可能在 apply 之后才挂到 ctx 上，所以每次调用都重新解析连接，取不到返回 null。
 */
export function createOfmCaller(ctx) {
  let rpcId = 0;
  return async function ofmCaller(method, payload) {
    let connection = null;
    try {
      connection = ctx?.connection
        ?? (typeof ctx?.get === 'function' ? ctx.get('connection') : null);
    } catch { /* 宿主还没挂好 */ }
    const handler = connection?.createSharedFetchHandler?.('/api');
    if (typeof handler?.fetch !== 'function') return { ok: false, reason: '宿主未提供 channel-pack' };
    const id = `dsh-pocket-credits-${Date.now()}-${++rpcId}`;
    const request = new Request('http://localhost/api/channel-pack', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'client-request',
        rpcId: id,
        method: 'channel-pack',
        payload: { method, payload: payload ?? {} },
      }),
    });
    try {
      const response = await handler.fetch(request, connection.browserPeer);
      const message = await response.json();
      const result = message?.result;
      if (result?.ok === false) {
        const reason = result?.error?.message ?? result?.error?.code ?? '调用被拒绝';
        return { ok: false, reason: String(reason) };
      }
      return { ok: true, value: result?.value ?? null };
    } catch (err) {
      return { ok: false, reason: err?.name === 'AbortError' ? '读取超时' : '读取失败' };
    }
  };
}

function emptyTotals() {
  return { credits: 0, expiringSoon: 0, hasCredits: false, limited: 0 };
}

/** 把各来源归一化成契约里的 groups + totals。 */
function fold(sourceResults, ofm, doubao, nowMs) {
  const groups = [];
  const byChannel = new Map();
  for (let i = 0; i < SOURCES.length; i++) {
    const source = SOURCES[i];
    const result = sourceResults[i];
    let group = byChannel.get(source.channel);
    if (!group) {
      group = { name: source.channelLabel, accounts: [] };
      byChannel.set(source.channel, group);
      groups.push(group);
    }
    if (result?.ok && Array.isArray(result.accounts)) {
      for (const account of result.accounts) group.accounts.push(account);
    }
  }
  if (ofm.ok) groups.push(...ofm.groups);
  if (doubao.ok) groups.push(...doubao.groups);

  const visible = groups.filter((g) => g.accounts.length > 0);
  const totals = emptyTotals();
  for (const group of visible) {
    for (const account of group.accounts) {
      if (typeof account.credits === 'number') {
        totals.credits += account.credits;
        totals.hasCredits = true;
      }
      if (typeof account.expiringSoon === 'number') totals.expiringSoon += account.expiringSoon;
      if (account.limit) totals.limited += 1;
    }
  }
  return { groups: visible, totals };
}

/**
 * 积分中枢：取数 + 120 秒缓存 + 本地端点。
 *
 * @param {object} opts
 * @param {object} [opts.ctx] 宿主上下文，用于 dshLaunchTokenOf 与 channel-pack
 * @param {number} [opts.dshPort] dsh web 端口
 * @param {typeof fetch} [opts.fetch] 注入的取数函数（测试用）
 * @param {(method:string,payload:object)=>Promise<{ok:boolean,value?:any,reason?:string}>} [opts.ofmCaller]
 * @param {()=>string} [opts.launchToken] 启动 token（缺省从 ctx + dshPort 实时取）
 * @param {()=>number} [opts.now] 时钟（测试注入）
 * @param {number} [opts.ttlMs] 缓存时长
 * @param {object} [opts.log] 日志器；凭据永不写进这里
 */
export function createCreditsHub({
  ctx = null,
  dshPort = 0,
  fetch: fetchImpl = globalThis.fetch,
  ofmCaller = null,
  launchToken = null,
  now = () => Date.now(),
  ttlMs = CREDITS_TTL_MS,
  log = null,
  installed = null,
} = {}) {
  const base = `http://127.0.0.1:${dshPort}`;
  const getToken = typeof launchToken === 'function' ? launchToken : () => dshLaunchTokenOf(ctx, dshPort);
  const callOfm = typeof ofmCaller === 'function' ? ofmCaller : createOfmCaller(ctx);
  let cache = null; // { fetchedAt, payload }：fetchedAt 管 TTL，payload.at 是展示用的快照时刻
  let inflight = null;

  async function readJson(url, cookie) {
    const response = await fetchImpl(url, {
      headers: { accept: 'application/json', ...(cookie ? { cookie } : {}) },
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response?.ok) return { error: `HTTP ${response?.status ?? 0}` };
    return { data: await response.json() };
  }

  async function exchange() {
    const token = getToken();
    if (typeof token !== 'string' || !token) return { error: '启动凭据不可用' };
    let response;
    try {
      response = await fetchImpl(`${base}/?token=${encodeURIComponent(token)}`, {
        headers: { accept: 'text/html' },
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      return { error: err?.name === 'AbortError' ? '换取会话超时' : '换取会话失败' };
    }
    if (!response || response.status >= 400) return { error: `换取会话失败（HTTP ${response?.status ?? 0}）` };
    const cookies = parseAuthCookies(response.headers);
    if (cookies.length === 0) return { error: '换取会话未返回可用凭据' };
    return { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') };
  }

  async function collect() {
    const exchanged = await exchange();
    if (exchanged.error) return { error: exchanged.error };
    const cookie = exchanged.cookie;

    const sourceResults = await Promise.all(SOURCES.map(async (source) => {
      const url = `${base}/plugins/${source.entry}/usage?region=${encodeURIComponent(source.region)}`;
      try {
        const { error, data } = await readJson(url, cookie);
        if (error) return { ok: false, reason: error };
        if (data && typeof data.error === 'string') return { ok: false, reason: data.error };
        return { ok: true, accounts: readAccounts(source, data, now()) };
      } catch (err) {
        return { ok: false, reason: err?.name === 'AbortError' ? '读取超时' : '无法读取' };
      }
    }));

    let doubao = { ok: false, groups: [], reason: '' };
    try {
      const { error, data } = await readJson(`${base}/plugins/dsh-connect-doubao/quota`, cookie);
      if (error) doubao.reason = error;
      else if (!data || data.ok === false || typeof data.available !== 'number') doubao.reason = '额度不可用';
      else {
        doubao = {
          ok: true,
          groups: [{
            name: '豆包',
            accounts: [{
              name: doubaoProfileName(data.profile),
              credits: numberOrNull(data.available),
              expiringSoon: null,
              current: true,
              limit: null,
            }],
          }],
        };
      }
    } catch (err) {
      doubao.reason = err?.name === 'AbortError' ? '读取超时' : '无法读取';
    }

    let ofm = { ok: false, groups: [], reason: '' };
    try {
      const ids = OFM_CHANNELS.map((channel) => channel.id);
      const statuses = await callOfm('provider.status', { providers: ids });
      if (!statuses?.ok) {
        ofm.reason = statuses?.reason ?? '渠道状态读取失败';
      } else {
        const table = statuses.value?.statuses ?? {};
        const pending = OFM_CHANNELS.filter((channel) => (table[channel.id]?.accounts?.total ?? 0) !== 0);
        const balances = await Promise.all(pending.map((channel) => callOfm('credits.balances', { provider: channel.id })));
        const groups = [];
        for (let i = 0; i < pending.length; i++) {
          const channel = pending[i];
          const result = balances[i];
          if (!result?.ok) continue;
          const rows = result.value?.accounts;
          if (!Array.isArray(rows)) continue;
          const accounts = [];
          for (const row of rows) {
            if (!row || typeof row !== 'object') continue;
            accounts.push({
              name: textOrEmpty(row.nickname) || textOrEmpty(row.accountId) || '未命名账号',
              credits: ofmBalanceTotal(row.balance),
              expiringSoon: ofmExpiring(row.balance, now()),
              current: false,
              limit: null,
            });
          }
          if (accounts.length > 0) groups.push({ name: channel.name, accounts });
        }
        ofm = { ok: true, groups };
      }
    } catch (err) {
      ofm.reason = err?.name === 'AbortError' ? '读取超时' : 'free model 降级';
    }

    const { groups, totals } = fold(sourceResults, ofm, doubao, now());
    if (groups.length === 0) {
      const reasons = [
        ...sourceResults.filter((r) => r?.ok === false).map((r) => r.reason),
        doubao.reason,
        ofm.reason,
      ].filter(Boolean);
      return { error: reasons.length > 0 ? reasons.join('；') : '未取到任何积分数据' };
    }
    return { payload: { ok: true, at: now(), status: 'ready', totals, groups } };
  }

  async function load() {
    const stamp = now();
    // 积分插件没装时按「没有这个插件」处理：不取数、不显示空态，快照明确标记。
    if (typeof installed === 'function' && installed() === false) {
      return {
        fetchedAt: stamp,
        payload: {
          ok: false, at: stamp, status: 'not-installed', pluginInstalled: false,
          error: '未安装 dsh-connect-credits 插件', totals: emptyTotals(), groups: [],
        },
      };
    }
    let result;
    try {
      result = await collect();
    } catch (err) {
      // 兜底：任何未预料的取数异常都降级，不把错误抛穿到端点。
      result = { error: err?.name === 'AbortError' ? '读取超时' : '积分取数失败' };
    }
    if (result.error) {
      log?.warn?.(`dsh-pocket: credits degraded | 积分取数降级：${result.error}`);
      const previous = cache?.payload;
      return {
        fetchedAt: stamp,
        payload: {
          ok: false,
          at: previous?.at ?? stamp,
          status: 'unavailable',
          error: result.error,
          totals: previous?.totals ?? emptyTotals(),
          groups: previous?.groups ?? [],
        },
      };
    }
    return { fetchedAt: stamp, payload: result.payload };
  }

  /** 当前快照：TTL 内直接回，过期后重取；并发共用一次取数。 */
  function snapshot() {
    const stamp = now();
    if (cache && stamp - cache.fetchedAt < ttlMs) return Promise.resolve(cache.payload);
    if (inflight) return inflight;
    inflight = load().then((entry) => {
      cache = entry;
      return entry.payload;
    }).finally(() => { inflight = null; });
    return inflight;
  }

  async function handleRequest(req, res) {
    let pathname;
    try { pathname = new URL(req.url ?? '/', 'http://localhost').pathname; } catch {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"error":"bad-request"}');
      return;
    }
    if (pathname !== CREDITS_PATH) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"error":"not-found"}');
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"error":"method-not-allowed"}');
      return;
    }
    const payload = await snapshot();
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(payload));
  }

  return { handleRequest, snapshot };
}
