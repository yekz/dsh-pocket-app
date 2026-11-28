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
//   - relayUrl          自建中转控制口地址（如 wss://pocket.example.com/_relay/connect）
//   - relaySecret       自建中转注册密钥（'self' 模式，秘密；文件 0o600，RPC 只回 secretSet）
//   - relayInstanceId   自建中转实例标识（首次使用时生成并固化，重连不变）
// 默认**开启**（安全优先）：局域网扫码也要输密码（长度见 lib/pin.mjs 的 PIN_LENGTH）；
// 用户可关闭——关闭后局域网扫码直连（仅同一网络内的设备能访问），公网不受影响（永远要密码）。

import { readFileSync, writeFileSync, mkdirSync, rmSync, statSync, renameSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { isValidIpv4 } from './ip.mjs';

/** 状态目录的相对段：所有持久状态路径都由这里派生。 */
const STATE_REL = 'dsh-pocket';
const SETTINGS_FILE = 'settings.json';

/** 写失败文案：setter 一律抛错，绝不把没落盘的新值当成功返回。 */
const WRITE_FAILED = '设置写入失败，原设置仍然有效 | settings write failed, previous value kept';

/**
 * pocket 的状态目录。显式传 home 时用它，否则取 DSH_HOME（缺省 ~/.dsh）。
 * 调用方只读本函数的结果，不另拼 'dsh-pocket'。
 */
export function stateDir(home = process.env.DSH_HOME ?? join(homedir(), '.dsh')) {
  return join(home, STATE_REL);
}

// settingsPath() 也要缓存：它做 join + homedir()/env 读取，实测 2.9µs，而它被
// 上面每一个 getter 调用（在代理请求热路径上）。DSH_HOME 在进程生命周期内不变，
// 但测试/嵌入式场景可能改它——所以按 DSH_HOME 的值记忆，值变了就重算。
let cachedPathHome;
let cachedPath;
export function settingsPath() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  if (cachedPath !== undefined && cachedPathHome === home) return cachedPath;
  cachedPathHome = home;
  cachedPath = join(stateDir(home), SETTINGS_FILE);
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

/** 写设置文件；返回是否落盘。失败时缓存失效，磁盘旧值保持权威。 */
function writeSettings(s) {
  const file = settingsPath();
  // 临时文件必须和目标同目录：跨文件系统的 rename 不是原子操作。
  const temp = join(dirname(file), `.${SETTINGS_FILE}.${process.pid}.${randomUUID()}.tmp`);
  try {
    mkdirSync(dirname(file), { recursive: true });
    // 用户手改权限把文件设为只读时尊重它。rename 能盖掉只读文件，但那样会
    // 绕过「写失败＝旧设置仍权威」的语义，也会让只读用例失去判据。
    try {
      const st = statSync(file);
      if ((st.mode & 0o200) === 0) throw new Error('settings file is read-only');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    // 同目录临时文件 + rename：读者只会看到旧文件或完整的新文件。
    // 原地 writeFileSync 是「截断再写」，中途崩溃或读并发会读到半份 JSON。
    writeFileSync(temp, JSON.stringify(s, null, 2), { mode: 0o600 });
    // mode 只在文件创建时生效，显式 chmod 保证落盘 inode 就是 0600；
    // rename 用这个 inode 覆盖旧文件，既有文件的宽松权限也一并收敛。
    chmodSync(temp, 0o600);
    renameSync(temp, file);
    // 落盘 inode 已经是 0600，再 chmod 目标一次只是显式确认；某些文件系统
    // 不支持 chmod，不能因此把一次成功的写入报成失败。
    try { chmodSync(file, 0o600); } catch { /* 临时文件权限已经是权威 */ }
    // 写成功就直接把内存缓存对齐到刚写的内容：比让下次读去 stat 更快，
    // 也避免 mtime 精度不足（某些文件系统 1s/2s 粒度）导致的「写后读旧值」。
    cacheValue = s;
    try {
      const st = statSync(file);
      cacheMtime = st.mtimeMs;
      cacheSize = st.size;
    } catch {
      invalidateSettingsCache();
    }
    return true;
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* 没建出来就没什么可清 */ }
    invalidateSettingsCache();
    return false;
  }
}

/** setter 统一出口：没有落盘就抛错，调用方不能报出新值。 */
function savedOrThrow(ok) {
  if (!ok) throw new Error(WRITE_FAILED);
}

/** 局域网访问总开关：默认开启（文件缺失/损坏都视为开启）。 */
export function lanEnabled() {
  return readSettings().lanEnabled !== false;
}

/** 设置局域网访问总开关，返回新状态（持久化）。 */
export function setLanEnabled(on) {
  const s = readSettings();
  s.lanEnabled = !!on;
  savedOrThrow(writeSettings(s));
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
  savedOrThrow(writeSettings(s));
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
  savedOrThrow(writeSettings(s));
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
  savedOrThrow(writeSettings(s));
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
  savedOrThrow(writeSettings(s));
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
  savedOrThrow(writeSettings(s));
  return ip;
}

// ---------- 访问密码「自定义」标记（issue #33） ----------
// 用户可把公网/局域网密码设成自己固定的密码（长度边界见契约 pin.json 的 minLength/maxLength；英文字母大小写或数字；自定义后不再自动轮换）。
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
  savedOrThrow(writeSettings(s));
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

// ---------- 自建中转 ----------
// 插件作为**客户端**主动出站连自己的服务器（WSS），服务器把公网流量沿这条长连接推回来。
// 这台机器不需要入站端口、不需要公网 IP。协议与 dsh-mobile-plugin 的 v2 二进制帧一致。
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
  savedOrThrow(writeSettings(s));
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
  savedOrThrow(writeSettings(s));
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
// 端口被占用时代理会从该端口起自动顺延最多 10 个端口（见 lib/service.mjs），setter 不校验占用。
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
  savedOrThrow(writeSettings(s));
  return proxyPort();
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
  savedOrThrow(writeSettings(s));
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
  // 会话层调用点不接异常；写失败返回 null，调用方按未落盘处理。
  return writeSettings(s) ? s : null;
}
