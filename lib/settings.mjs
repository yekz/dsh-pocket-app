// dsh-pocket 设置持久化（$DSH_HOME/dsh-pocket/settings.json）
//
// 当前项：
//   - lanEnabled        局域网访问总开关（默认开启）：关闭后局域网扫码/链接直接失效（代理拒绝局域网 Host）
//   - lanAuthEnabled    局域网访问密码开关（issue #24），默认开启
//   - mobileRightbarEnabled 手机端右边栏入口（默认开启）
//   - notifyEnabled     任务通知（默认开启）：任务完成 / 任务失败终止 / Agent 等你回答 / 待审批 / 计划评审
//   - notifyKinds       逐类型开关（对象，缺项=开启）：{ ask, plan, approval, done, error }
//   - publicPinCustom   公网密码是否用户自定义（issue #33），自定义后不自动轮换
//   - lanPinCustom      局域网密码是否用户自定义（issue #33）
//   - tunnelMode        公网隧道模式：'quick'（默认，随机 trycloudflare.com）| 'named'（Cloudflare 固定域名）
//                       | 'self'（自建中转：本机出站 WSS 连自己的服务器，见 docs/方案/2026-11-12-自建中转.md）
//   - tunnelToken       Cloudflare 命名隧道 Token（issue #66，秘密；文件 0o600，RPC 不回显）
//   - tunnelHostname    命名隧道绑定的固定域名（issue #66，如 pocket.example.com）
//   - relayUrl          自建中转控制口地址（'self' 模式，如 wss://pocket.example.com/_relay/connect）
//   - relaySecret       自建中转注册密钥（'self' 模式，秘密；文件 0o600，RPC 只回 secretSet）
//   - relayInstanceId   自建中转实例标识（首次使用时生成并固化，重连不变）
// 默认**开启**（安全优先）：局域网扫码也要输 8 位密码；
// 用户可关闭——关闭后局域网扫码直连（仅同一网络内的设备能访问），公网不受影响（永远要密码）。

import { readFileSync, writeFileSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { isValidIpv4 } from './ip.mjs';

const settingsRel = join('dsh-pocket', 'settings.json');

// settingsPath() 也要缓存：它做 join + homedir()/env 读取，实测 2.9µs，而它被
// 上面每一个 getter 调用（在代理请求热路径上）。DSH_HOME 在进程生命周期内不变，
// 但测试/嵌入式场景可能改它——所以按 DSH_HOME 的值记忆，值变了就重算。
let cachedPathHome;
let cachedPath;
export function settingsPath() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  if (cachedPath !== undefined && cachedPathHome === home) return cachedPath;
  cachedPathHome = home;
  cachedPath = join(home, settingsRel);
  return cachedPath;
}

// ---------- 读缓存 ----------
// 为什么要有缓存：本模块的每个 getter 都独立调 readSettings()，而调用点在**每个
// HTTP 请求的热路径**上——代理每次请求都要走 auth.isProtected → lanAuthEnabled()
// 和 auth.getToken → isLanOverrideHost() → lanIpOverride()，即每条请求至少 2 次
// 同步磁盘读 + JSON.parse（实测 settings.json 仅 169B 时 readFileSync+parse 要
// 53.7µs，是纯内存取值的 2700 倍）。status RPC 一次会触发 6-8 次。
//
// 失效判据用「文件 mtime + size」而不是时间窗口：settings.json 是**唯一写者**
// （本模块），改完立刻 stat 就能看到新 mtime；用户手改文件同样命中。这样既不
// 引过期窗口，也不必依赖 fs.watch（Windows 下 watch 有延迟且占句柄）。
// stat 本身约 2-3µs，仍比读+parse 便宜一个数量级。
let cacheValue = null;   // 已解析的设置对象（缓存命中时直接返回同一个引用）
let cacheMtime = -1;     // 对应文件的 mtimeMs
let cacheSize = -1;      // 对应文件的字节数（mtime 精度不足时兜底）

/** 清缓存（写操作后调用，保证「写后读」立刻可见）。 */
function invalidateSettingsCache() {
  cacheValue = null;
  cacheMtime = -1;
  cacheSize = -1;
}

function readSettings() {
  const file = settingsPath();
  let stat = null;
  try {
    stat = statSync(file);
  } catch {
    // 文件不存在（或不可 stat）：视作空设置，并让缓存失效——否则用户刚删掉
    // settings.json（resetSettings）后会一直读到旧缓存。
    invalidateSettingsCache();
    return {};
  }
  if (cacheValue !== null && stat.mtimeMs === cacheMtime && stat.size === cacheSize) {
    return cacheValue;
  }
  try {
    // 注意：stat 与 readFile 之间文件可能被改写（TOCTOU）。这是可接受的：
    // 该文件只有本进程写，且写入是「整文件覆盖」的原子替换语义在多数情况下
    // 足够；最坏情况是本次读到上一版，下次 stat 变更后自然修正。
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const value = raw && typeof raw === 'object' ? raw : {};
    cacheValue = value;
    cacheMtime = stat.mtimeMs;
    cacheSize = stat.size;
    return value;
  } catch { /* 解析失败/读取失败 → 默认，不写缓存 */ }
  return {};
}

function writeSettings(s) {
  try {
    mkdirSync(dirname(settingsPath()), { recursive: true });
    writeFileSync(settingsPath(), JSON.stringify(s, null, 2), { mode: 0o600 });
    // 写成功就直接把内存缓存对齐到刚写的内容：比让下次读去 stat 更快，
    // 也避免 mtime 精度不足（某些文件系统 1s/2s 粒度）导致的「写后读旧值」。
    cacheValue = s;
    try {
      const st = statSync(settingsPath());
      cacheMtime = st.mtimeMs;
      cacheSize = st.size;
    } catch {
      invalidateSettingsCache();
    }
  } catch {
    // 写失败（只读挂载/权限）：缓存必须失效，否则调用方以为写成功却读旧值
    invalidateSettingsCache();
  }
  return s;
}

/** 局域网访问总开关：默认开启（文件缺失/损坏都视为开启）。 */
export function lanEnabled() {
  return readSettings().lanEnabled !== false;
}

/** 设置局域网访问总开关，返回新状态（持久化）。 */
export function setLanEnabled(on) {
  const s = readSettings();
  s.lanEnabled = !!on;
  writeSettings(s);
  return s.lanEnabled;
}

/** 局域网访问密码开关：默认开启（文件缺失/损坏都视为开启）。 */
export function lanAuthEnabled() {
  return readSettings().lanAuthEnabled !== false;
}

/** 设置局域网访问密码开关，返回新状态（持久化）。 */
export function setLanAuthEnabled(on) {
  const s = readSettings();
  s.lanAuthEnabled = !!on;
  writeSettings(s);
  return s.lanAuthEnabled;
}

/** 手机端右边栏入口：默认开启，可按需关闭以保持更紧凑的标题栏。 */
export function mobileRightbarEnabled() {
  return readSettings().mobileRightbarEnabled !== false;
}

/** 设置手机端右边栏入口，返回新状态（持久化）。 */
export function setMobileRightbarEnabled(on) {
  const s = readSettings();
  s.mobileRightbarEnabled = !!on;
  writeSettings(s);
  return s.mobileRightbarEnabled;
}

// ---------- 任务通知（任务完成 / 任务失败终止 / 等你回答时推送） ----------
// 默认**开启**：需要用户在页面上授权一次浏览器通知权限才会真正弹出；
// 关闭后页面脚本与服务端都不再生成/投递通知（服务端队列直接空转，不占内存）。
/** 任务通知开关（默认开启）。 */
export function notifyEnabled() {
  return readSettings().notifyEnabled !== false;
}

/** 设置任务通知开关，返回新状态（持久化）。 */
export function setNotifyEnabled(on) {
  const s = readSettings();
  s.notifyEnabled = !!on;
  writeSettings(s);
  return s.notifyEnabled;
}

/**
 * 逐类型通知开关（按事件类型）。
 *
 * 返回的对象总是包含全部类型键：settings.json 里缺项视为**开启**，
 * 这样新增事件类型不必迁移旧配置文件。调用方直接拿去判断 `kinds[kind] !== false`。
 *
 * @param {readonly string[]} allKinds 全部类型（调用方从 lib/notify.mjs 的 NOTIFY_KINDS 传入，
 *   避免这里再抄一份清单）
 */
export function notifyKinds(allKinds = []) {
  const stored = readSettings().notifyKinds;
  const value = stored && typeof stored === 'object' ? stored : {};
  const out = {};
  for (const kind of allKinds) out[kind] = value[kind] !== false;
  return out;
}

/** 设置某一类事件的通知开关，返回该类新状态（持久化）。未知类型返回 undefined。 */
export function setNotifyKind(kind, on, allKinds = []) {
  const key = String(kind ?? '');
  if (!allKinds.includes(key)) return undefined;
  const s = readSettings();
  const current = s.notifyKinds && typeof s.notifyKinds === 'object' ? s.notifyKinds : {};
  s.notifyKinds = { ...current, [key]: !!on };
  writeSettings(s);
  return s.notifyKinds[key];
}

/** 局域网地址手动覆盖：默认空字符串 = 自动选择。 */
export function lanIpOverride() {
  return readSettings().lanIpOverride ?? '';
}

/** 设置局域网地址覆盖；空字符串清除覆盖，恢复自动选择。非法 IPv4 抛错。 */
export function setLanIpOverride(value) {
  const ip = String(value ?? '').trim();
  if (ip && !isValidIpv4(ip)) {
    throw new Error('局域网地址必须是 IPv4 地址 | LAN address must be an IPv4 address');
  }
  const s = readSettings();
  if (ip) s.lanIpOverride = ip;
  else delete s.lanIpOverride;
  writeSettings(s);
  return ip;
}

// ---------- 访问密码「自定义」标记（issue #33） ----------
// 用户可把公网/局域网密码设成自己固定的 8–64 位密码（英文字母大小写或数字；自定义后不再自动轮换）。
// 标记存 settings.json：publicPinCustom / lanPinCustom。
const PIN_CUSTOM_KEYS = { public: 'publicPinCustom', lan: 'lanPinCustom' };

/** 该 PIN（public | lan）是否用户自定义过（自定义后不自动轮换）。 */
export function pinCustom(which) {
  const key = PIN_CUSTOM_KEYS[which];
  if (!key) return false;
  return readSettings()[key] === true;
}

/** 设置自定义标记，返回新状态。 */
export function setPinCustom(which, on) {
  const key = PIN_CUSTOM_KEYS[which];
  if (!key) return false;
  const s = readSettings();
  s[key] = !!on;
  writeSettings(s);
  return !!on;
}

// ---------- 恢复出厂设置 ----------
// 设置出问题时的临时兜底：删掉 settings.json 即回到出厂默认（文件缺失 = 默认开启，
// 于是局域网访问开、访问密码开、手机端右边栏开、局域网地址自动、公网模式随机）。
// DSH 自身的会话、模型、插件配置都在 $DSH_HOME 的其他目录，不受影响。

/** 删除本机设置文件（不存在也算成功）；返回 true 表示已清空。 */
export function resetSettings() {
  try {
    rmSync(settingsPath(), { force: true });
    // 必须显式失效：文件没了，stat 会抛 ENOENT 从而自然失效，但这里显式清
    // 更直观，也覆盖「rm 成功但 stat 缓存仍命中」的边界。
    invalidateSettingsCache();
    return true;
  } catch {
    return false;
  }
}

// ---------- 命名隧道配置（issue #66：固定公网域名） ----------
// 用户在 Cloudflare Zero Trust（Networks → Tunnels）创建命名隧道并复制 Tunnel Token，
// 把自己域名的 ingress Service 指向 http://127.0.0.1:<代理端口>；填到这里后，
// 开启公网改用 `cloudflared tunnel run`，公网地址固定为该域名（重启不再变化）。
// token 是长期凭据：只存本机 0o600 文件，RPC 只写不读（回显仅 tokenSet 布尔值）。

export const TUNNEL_MODES = ['quick', 'named', 'self'];

/** 隧道模式：只走 'self'（自建中转）。
 *  Cloudflare 那条通路（quick 随机域名 / named 固定域名）已经关掉：公网访问只经
 *  自建中转服务器，不再下载、也不拉起 cloudflared。旧设置里写的是 quick/named 的，
 *  读出来一律按 self 处理，升级后行为直接切过去、不需要用户手动改。 */
export function tunnelMode() {
  const m = readSettings().tunnelMode;
  return m === 'named' || m === 'quick' || m === undefined ? 'self' : 'self';
}

/** 设置隧道模式（持久化）；非法值抛错。 */
export function setTunnelMode(mode) {
  if (!TUNNEL_MODES.includes(mode)) {
    throw new Error('隧道模式必须是 quick、named 或 self | tunnel mode must be quick, named or self');
  }
  const s = readSettings();
  // Cloudflare 通路已关闭：任何模式都落成 self
  s.tunnelMode = 'self';
  writeSettings(s);
  return 'self';
}

/** 命名隧道 Token（未配置返回空字符串）。 */
export function tunnelToken() {
  const v = readSettings().tunnelToken;
  return typeof v === 'string' ? v : '';
}

/**
 * 设置命名隧道 Token（持久化）。空字符串清除；非空要求至少 20 个
 * base64url 字符（Cloudflare Token 是长 base64 串，过短/含空白视为无效）。
 */
export function setTunnelToken(value) {
  const v = String(value ?? '').trim();
  if (v) {
    if (v.length < 20 || !/^[A-Za-z0-9+/_=-]+$/.test(v)) {
      throw new Error('Tunnel Token 格式不对（应为 Cloudflare 后台复制的完整 Token） | invalid tunnel token');
    }
  }
  const s = readSettings();
  if (v) s.tunnelToken = v;
  else delete s.tunnelToken;
  writeSettings(s);
  return v;
}

/** 命名隧道绑定的固定域名（未配置返回空字符串）。 */
export function tunnelHostname() {
  const v = readSettings().tunnelHostname;
  return typeof v === 'string' ? v : '';
}

/**
 * 设置固定域名（持久化）。接受 `https://host/path` 粘贴并归一化为裸域名；
 * 空字符串清除。要求是带点的合法公网域名（局域网主机名/裸 IP 不允许——
 * 那不该走公网密码边界之外的东西）。
 */
export function setTunnelHostname(value) {
  let v = String(value ?? '').trim().toLowerCase();
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#\s]/)[0].replace(/:\d+$/, '').replace(/\.$/, '');
  if (v) {
    const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
    const IS_IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
    if (IS_IPV4.test(v) || !v.includes('.') || !HOSTNAME_RE.test(v)) {
      throw new Error('固定域名格式不对（如 pocket.example.com） | invalid tunnel hostname');
    }
  }
  const s = readSettings();
  if (v) s.tunnelHostname = v;
  else delete s.tunnelHostname;
  writeSettings(s);
  return v;
}

// ---------- 自建中转（'self' 模式） ----------
// 思路：不起 cloudflared，插件作为**客户端**主动出站连自己的服务器（WSS），服务器把
// 公网流量沿这条长连接推回来。因此这台机器不需要任何入站端口、不需要公网 IP、也不用
// 把域名挂到 Cloudflare。协议与 dsh-mobile-plugin 的 v2 二进制帧一致。
// 三个配置项：控制口地址、注册密钥（与服务端 TUNNEL_REGISTER_SECRET 同值）、实例标识。

/** 自建中转控制口地址（未配置返回空字符串）。 */
export function relayUrl() {
  const v = readSettings().relayUrl;
  return typeof v === 'string' ? v : '';
}

/**
 * 设置自建中转地址（持久化）。接受 `https://host/_relay/connect` 这类粘贴。
 * 公网地址一律落成 wss://（密钥在首帧明文发送，链路必须加密）；
 * http:// 粘贴升级为 wss://，显式 ws:// 仅本机联调保留；空字符串清除。
 */
export function setRelayUrl(value) {
  let v = String(value ?? '').trim();
  if (v) {
    const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#\s]+)([^?#\s]*)$/i.exec(v);
    if (!m) throw new Error('中转地址格式不对（如 wss://pocket.example.com/_relay/connect） | invalid relay url');
    const scheme = m[1].toLowerCase();
    const hostPart = m[2];
    const path = m[3] || '/_relay/connect';
    const host = hostPart.replace(/:\d+$/, '').toLowerCase();
    const IS_IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
    const LOCAL = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (!LOCAL && (IS_IPV4.test(host) || !host.includes('.'))) {
      throw new Error('中转地址的主机名必须是公网域名（本机联调可用 localhost） | relay host must be a domain');
    }
    if (scheme !== 'https' && scheme !== 'wss' && scheme !== 'http' && scheme !== 'ws') {
      throw new Error('中转地址只支持 wss:// 或 https:// | relay url must be ws(s)');
    }
    // 公网一律 wss；只有本机联调地址才允许明文 ws/http。
    const mapped = LOCAL ? (scheme === 'https' || scheme === 'wss' ? 'wss' : 'ws') : 'wss';
    if (!LOCAL && scheme === 'ws') {
      throw new Error('公网自建中转必须使用 wss://（密钥在首帧明文发送）| public relay requires wss://');
    }
    v = `${mapped}://${hostPart}${path}`;
  }
  const s = readSettings();
  if (v) s.relayUrl = v;
  else delete s.relayUrl;
  writeSettings(s);
  return v;
}

/** 自建中转注册密钥（未配置返回空字符串）。 */
export function relaySecret() {
  const v = readSettings().relaySecret;
  return typeof v === 'string' ? v : '';
}

/** 设置自建中转注册密钥（持久化）。空字符串清除；非空要求 ≥32 个非空白字符。 */
export function setRelaySecret(value) {
  const v = String(value ?? '').trim();
  if (v && (v.length < 32 || /\s/.test(v))) {
    throw new Error('中转密钥至少 32 个字符且不能含空白 | relay secret must be at least 32 characters');
  }
  const s = readSettings();
  if (v) s.relaySecret = v;
  else delete s.relaySecret;
  writeSettings(s);
  return v;
}

/** 自建中转实例标识：首次调用生成并固化，之后每次重连都用同一个。 */
export function relayInstanceId() {
  const s = readSettings();
  const cur = s.relayInstanceId;
  if (typeof cur === 'string' && cur) return cur;
  const id = randomUUID().replace(/-/g, '').slice(0, 24);
  s.relayInstanceId = id;
  writeSettings(s);
  return id;
}

// ---------- 代理端口（issue #70） ----------
// 局域网代理的监听端口（默认 3081）。插件模式下唯一改法就是写 settings.json 的
// proxyPort 字段（CLI 模式可用 dsh-pocket --port）。允许范围 1-65535；
// 端口已被占用时 dsh web 启动会直接抛 EADDRINUSE（保持原行为），不必在 setter 校验。
/** 当前代理端口（0 = 用默认 3081）。 */
export function proxyPort() {
  const v = Number(readSettings().proxyPort);
  return Number.isInteger(v) && v >= 1 && v <= 65535 ? v : 0;
}

/** 设置代理端口（持久化）。空/0/非法值清除，回退默认 3081。 */
export function setProxyPort(value) {
  const n = Number(value);
  const s = readSettings();
  if (Number.isInteger(n) && n >= 1 && n <= 65535) s.proxyPort = n;
  else delete s.proxyPort;
  writeSettings(s);
  return proxyPort();
}

// ---------- cloudflared 路径（issue #45：远程 Linux 服务器下载源不可达时手动指定） ----------
// Linux 服务器在国内/部分企业网下，所有 CDN 源（GitHub / ghproxy / gh.ddlc / gh-proxy）
// 都连不上时，下载 cloudflared 二进制始终失败。允许用户在 settings.json 里**写死
// 一个已经存在 / 自己上传的 cloudflared 路径**，跳过下载。`lib/tunnel.mjs` 的
// `resolveCloudflared` 启动时会优先读 `process.env.DSH_POCKET_CLOUDFLARED`，
// 找不到再回退到 PATH 探测和下载。`lib/index.js` 在插件 apply 时把 settings
// 的这个值写入 env，确保 service 走自定义路径。
// 空字符串 = 清除，回退到默认行为（PATH 探测 + 下载）。
/** 当前 cloudflared 自定义路径（空 = 用默认）。 */
export function cloudflaredPath() {
  return readSettings().cloudflaredPath ?? '';
}

/** 设置 cloudflared 自定义路径。空字符串清除（回退到 PATH 探测 + 下载）。 */
export function setCloudflaredPath(value) {
  const v = String(value ?? '').trim();
  const s = readSettings();
  if (v) s.cloudflaredPath = v;
  else delete s.cloudflaredPath;
  writeSettings(s);
  return v;
}

// ---------- 直连隧道（tailcat） ----------
// 直连隧道靠一个本机助手进程把手机与本机拉成点对点（打洞失败才退中继）。
// 这里的三个值都是助手自己的东西，不是我们的：
//   tailcatState            助手身份串（节点私钥 + PSK + 区域）。助手自己不落盘，
//                           所以插件是唯一真相源——丢了就要重新配对全部手机。
//   tailcatAllowedClients   已配对的手机公钥白名单。吊销就是从这里删。
//   tailcatEnabled          开关。关掉停进程但保留白名单，再打开不用重新配对。
// 这些值只在本机 settings.json（0o600）里，RPC 只回布尔与计数，不回显身份串。
export const TAILCAT_ENABLED_KEY = 'tailcatEnabled';
export const TAILCAT_STATE_KEY = 'tailcatState';
export const TAILCAT_ALLOWED_KEY = 'tailcatAllowedClients';

/** 直连隧道开关：默认关闭（没装助手的环境不该被它拖慢启动）。 */
export function tailcatEnabled() {
  return readSettings()[TAILCAT_ENABLED_KEY] === true;
}

/** 设置直连隧道开关，返回新状态。 */
export function setTailcatEnabled(on) {
  const s = readSettings();
  s[TAILCAT_ENABLED_KEY] = !!on;
  writeSettings(s);
  return s[TAILCAT_ENABLED_KEY];
}

/** 助手身份串（未配对过返回空字符串）。只在电脑端内部用，绝不经 RPC 回显。 */
export function tailcatState() {
  const v = readSettings()[TAILCAT_STATE_KEY];
  return typeof v === 'string' ? v : '';
}

/** 已配对的手机公钥白名单（只保留 nodekey: 形态）。 */
export function tailcatAllowedClients() {
  const list = readSettings()[TAILCAT_ALLOWED_KEY];
  return Array.isArray(list) ? list.filter((item) => typeof item === 'string' && item.startsWith('nodekey:')) : [];
}

/** 写直连隧道状态（会话层用它落盘身份与白名单）。 */
export function writeTailcatState(patch) {
  const s = readSettings();
  if (patch && typeof patch === 'object') {
    for (const [key, value] of Object.entries(patch)) {
      if (key === TAILCAT_STATE_KEY && typeof value === 'string') s[TAILCAT_STATE_KEY] = value;
      else if (key === TAILCAT_ALLOWED_KEY && Array.isArray(value)) {
        s[TAILCAT_ALLOWED_KEY] = value.filter((item) => typeof item === 'string' && item.startsWith('nodekey:'));
      } else if (key === TAILCAT_ENABLED_KEY && typeof value === 'boolean') s[TAILCAT_ENABLED_KEY] = value;
    }
  }
  writeSettings(s);
  return s;
}
