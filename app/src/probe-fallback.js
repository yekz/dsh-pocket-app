// WebView 侧线路复核：macOS「本地网络」权限可能只拦 App 主进程里的 Rust 裸 socket，
// 而 WKWebView 的网络子进程不受影响（点「打开」能进页面，卡片却判离线）。
// 这里借 WebView 的 no-cors fetch 复核一次，把结果叠加到 Rust 的 LineStatus 上。
// 抽成纯函数是为了能脱离 Tauri / WebView 用 node:test 单测。

import { t } from './i18n/generated.js';

/** 复核结果的有效期：过期就重新问，免得网络变了还挂着旧的「通」。 */
export const FALLBACK_TTL_MS = 60_000;

/**
 * 把 WebView 复核结果叠加到 Rust 给的 LineStatus。
 * - 只在 Rust 判「不通」的那条线上补判「通」，不改写本来就通的结果；
 * - 不改入参，返回新对象；
 * - 两条都通时内网优先，与 Rust 侧 probe_server 的决策一致。
 */
export function effectiveStatus(st, probes, now = Date.now()) {
  if (!st) return st;
  const out = { ...st };
  const live = (kind) => {
    const p = probes?.[kind];
    if (!p || !p.ok) return false;
    const age = now - p.at;
    return age >= 0 && age <= FALLBACK_TTL_MS;
  };
  if (!st.lanOk && live('lan')) {
    out.lanOk = true;
    out.lanMs = probes.lan.ms;
    out.lanNote = t('WebView 可达');
  }
  if (!st.wanOk && live('wan')) {
    out.wanOk = true;
    out.wanMs = probes.wan.ms;
    out.wanNote = t('WebView 可达');
  }
  // 线路名统一走三称呼：lan / relay / tailcat（`wan` 只是中转的老线上名，
  // 这里不再产出它——下游按 LineId 解析，写旧名会被当成另一条线）。
  if (out.lanOk) {
    out.channel = 'lan'; out.reachable = true; out.ms = out.lanMs;
  } else if (out.tailcatOk) {
    out.channel = 'tailcat'; out.reachable = true; out.ms = out.tailcatMs;
  } else if (out.wanOk) {
    out.channel = 'relay'; out.reachable = true; out.ms = out.wanMs;
  } else {
    out.channel = 'offline'; out.reachable = false;
  }
  return out;
}

/**
 * 用 WebView 的网络栈探一条 URL。no-cors 下拿不到状态码（opaque response），
 * 所以「fetch 成功 resolve」就是能连上，「reject / 超时」就是连不上。
 */
export async function webviewProbe(url, {
  fetchImpl = (...args) => fetch(...args),
  timeoutMs = 3000,
  now = Date.now(),
} = {}) {
  if (!url) return { ok: false, ms: 0, at: now };
  const started = now;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = 0;
  try {
    const opts = { mode: 'no-cors', cache: 'no-store', redirect: 'follow' };
    if (ctrl) opts.signal = ctrl.signal;
    const settled = Promise.resolve().then(() => fetchImpl(url, opts)).then(
      () => true,
      () => false,
    );
    const ok = await Promise.race([
      settled,
      new Promise((resolve) => {
        timer = setTimeout(() => { ctrl?.abort(); resolve(false); }, timeoutMs);
      }),
    ]);
    return { ok, ms: Date.now() - started, at: Date.now() };
  } catch {
    return { ok: false, ms: Date.now() - started, at: Date.now() };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
