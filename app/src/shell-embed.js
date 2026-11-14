// App 已退役嵌入模式（跨站 iframe 带不上登录凭据）：此模块不再被 main.js 引用，
// 仅供测试与未来插件注入方案参考，纯函数保持可单测。
//
// 嵌入模式（iframe 池）的纯逻辑：算该留哪个页面、该建哪个、该扔哪个。
//
// 为什么需要它：手机只有一个 WebView，`open_view` 只能 `navigate`，切机器等于整页重载，
// 会话页里的滚动位置、输入框草稿、SSE 连接全丢。改成壳页面里每台机器一个 iframe 之后，
// 切机器只是 show/hide，页面活着。Tauri 的 `add_child` 在移动端不编译，这是唯一可行路。
//
// 这里只放能单测的部分；碰 DOM 的控制器原本在 main.js 里。

/** 一台机器在 iframe 池里的键：优先用地址簿的稳定 id。 */
export function embedKey(server) {
  const id = String(server?.id ?? '').trim();
  if (id) return id;
  return String(server?.lanUrl ?? server?.wanUrl ?? '').trim();
}

/** 现在该用哪条线。内网优先，内网不通才走公网；两条都不通返回 null（不建 iframe）。 */
export function pickEmbedUrl(server, status) {
  const lan = String(server?.lanUrl ?? '').trim();
  const wan = String(server?.wanUrl ?? '').trim();
  if (status?.lanOk && lan) return lan;
  if (status?.wanOk && wan) return wan;
  return null;
}

/**
 * 选中这条线要用的地址与**它自己的**密码。
 *
 * 不能拿 `lanOk` 去挑密码：`lanOk` 为真但 `lanUrl` 空、或者实际走的是公网时，
 * 密码会配错线，`?token=` 带了个别的密码 → iframe 里停在登录页。
 */
export function pickEmbed(server, status) {
  const lan = String(server?.lanUrl ?? '').trim();
  const wan = String(server?.wanUrl ?? '').trim();
  if (status?.lanOk && lan) return { url: lan, pin: String(server?.lanPin ?? '') };
  if (status?.wanOk && wan) return { url: wan, pin: String(server?.wanPin ?? '') };
  return null;
}

/**
 * 拼 iframe 的地址：带上 PIN 换 cookie。
 *
 * 壳不知道 sessionKey，只能用 `?token=<PIN>` 一次过鉴权（服务端会种下 cookie 并 302 掉 token）。
 * 已经在 URL 上带了 token 就不重复加。
 */
export function embedSrc(url, pin) {
  const base = String(url ?? '').trim();
  if (!base) return '';
  if (/[?&]token=/.test(base)) return base;
  const key = String(pin ?? '').trim();
  if (!key) return base;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}token=${encodeURIComponent(key)}`;
}

/**
 * 本机反代的 iframe 地址：面板与所有机器都从 127.0.0.1 打开（IP 做 site 时端口
 * 不算），`SameSite=Lax` 的登录 cookie 才带得进 iframe。端口 0 / 越界表示这台
 * 机器还没分配（没有内网 http 线路），返回空串让调用方跳过。
 */
export function embedProxySrc(port) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return '';
  return `http://127.0.0.1:${n}/`;
}

/**
 * 这一轮该建哪些反代 iframe：只收拿到端口的机器（公网 https 线路没法字节级转发）。
 * `ports` 来自 Rust 的 `embed_proxy_state`，键是机器 id。
 */
export function proxyEmbedTargets(servers, ports) {
  const out = [];
  const table = ports && typeof ports === 'object' ? ports : {};
  for (const server of Array.isArray(servers) ? servers : []) {
    const id = embedKey(server);
    if (!id) continue;
    const port = Number(table[server?.id ?? '']);
    const src = embedProxySrc(port);
    if (!src) continue;
    out.push({ id, src, port, pin: String(server?.lanPin ?? '') });
  }
  return out;
}

/**
 * 决定这一轮 iframe 池的增删。
 *
 * - `activeId` 永不回收：正在看的页面被回收等于当着用户的面闪一下白屏。
 * - 超过容量时按 `usedAt` 从旧到新回收，直到回到容量以内。
 * - 同一个 id 不会同时出现在 create 和 keep 里。
 *
 * @param {{id: string, usedAt: number}[]} entries 当前池里已有的页面
 * @param {string|null} activeId 当前正在显示的页面
 * @param {number} capacity 池容量上限（含 active）
 * @param {{id: string, usedAt: number}[]} [wanted] 这一轮应该有的页面（默认同 entries）
 */
export function planEmbeds(entries, activeId, capacity, wanted = entries) {
  const limit = Math.max(1, Number(capacity) || 1);
  const pool = Array.isArray(entries) ? entries.slice() : [];
  const want = Array.isArray(wanted) ? wanted : [];
  const have = new Set(pool.map((e) => e.id));

  const create = [];
  for (const w of want) {
    if (!w?.id) continue;
    if (have.has(w.id)) continue;
    have.add(w.id);
    create.push({ id: w.id, usedAt: Number(w.usedAt) || 0 });
  }

  // 新建的先入池，再一起按容量裁剪——先裁再建会让「建 1 个就必须扔 1 个」误伤旧页面。
  const merged = pool.concat(create);
  const destroy = [];
  let alive = merged;
  while (alive.length > limit) {
    const victims = alive
      .filter((e) => e.id !== activeId)
      .sort((a, b) => (Number(a.usedAt) || 0) - (Number(b.usedAt) || 0));
    if (!victims.length) break;
    const victim = victims[0];
    destroy.push(victim.id);
    alive = alive.filter((e) => e.id !== victim.id);
  }

  const destroyed = new Set(destroy);
  return {
    keep: alive.filter((e) => have.has(e.id) && !create.some((c) => c.id === e.id)).map((e) => e.id),
    create: create.filter((c) => !destroyed.has(c.id)).map((c) => c.id),
    destroy,
  };
}

const OPEN_SESSION = 'pocket-open-session';
const SWITCH_MACHINE = 'pocket-switch-machine';

/**
 * 解析 iframe 里页面发来的消息（页面侧的底栏用它请求父页切机器/开会话）。
 *
 * `allowedOrigins` 是这台机器允许的来源列表（内网、公网各一个）。**必须**校验来源：
 * iframe 里是第三方内容，不校验等于把「切机器」这个动作交给任何被嵌入的页面。
 * 来源为空列表时一律拒绝（默认关闭，宁可功能不生效）。
 */
export function parseEmbedMessage(data, allowedOrigins = []) {
  const allowed = new Set(
    (Array.isArray(allowedOrigins) ? allowedOrigins : [])
      .map((o) => String(o ?? '').trim())
      .filter(Boolean),
  );
  if (!data || typeof data !== 'object') return null;

  const origin = String(data.origin ?? '').trim();
  if (!origin || !allowed.has(origin)) return null;

  const payload = data.payload ?? {};
  if (!payload || typeof payload !== 'object') return null;

  if (payload.type === OPEN_SESSION) {
    const sessionId = String(payload.sessionId ?? '').trim();
    if (!sessionId) return null;
    return { type: 'open-session', sessionId, origin };
  }
  if (payload.type === SWITCH_MACHINE) {
    const machineId = String(payload.machineId ?? '').trim();
    if (!machineId) return null;
    return { type: 'switch-machine', machineId, origin };
  }
  return null;
}

/**
 * 允许的来源：反代来源（iframe 实际所在的 127.0.0.1）排最前，再加这台机器配的线。
 * 反代页里的消息来自 127.0.0.1:<port>，不放行它，页面里的「打开会话」就被拒。
 */
export function allowedOriginsOf(server, ...extraOrigins) {
  const out = [];
  for (const raw of extraOrigins) {
    const value = String(raw ?? '').trim();
    if (!value) continue;
    try {
      const u = new URL(value);
      if (u.origin && u.origin !== 'null') out.push(u.origin);
    } catch {
      // 忽略填歪的来源
    }
  }
  for (const raw of [server?.lanUrl, server?.wanUrl]) {
    const value = String(raw ?? '').trim();
    if (!value) continue;
    try {
      const u = new URL(value);
      if (u.origin && u.origin !== 'null') out.push(u.origin);
    } catch {
      // 地址簿允许手填，填歪了就当没配，不抛错
    }
  }
  return [...new Set(out)];
}
