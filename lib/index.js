// dsh-pocket 插件入口（单包单插件：手机扫码访问 DSH，全在这一个包里）
//
// 设置一级入口「手机访问」：
//   - 局域网二维码：自动显示（代理随插件启动）
//   - 公网二维码：点「开启公网」→ 自建中转或 tailcat 直连 → 扫码即用
//   - 更新提示：有新版本时显示一键更新按钮（dsh plugin update --latest）
// 手机看到的界面 = 电脑上的 dsh web，实时同步（WebSocket 透传）。
//
// 注：Web Push 已移除——浏览器推送依赖 Google FCM（Chrome）等境外服务，
// 国内直连被墙，普通用户用不了，且排障成本高。专注扫码同屏这一件事。
//
// 任务通知（lib/notify.mjs）：不开公网、不依赖 FCM。宿主 session/event 判定
// 「任务完成 / 任务失败终止 / Agent 等你回答」，页面侧（代理注入的小脚本）轮询本地端点
// 弹 Web Notification；没有任何页面在轮询时，退回本机系统通知（macOS osascript）。

import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { homedir, hostname } from 'node:os';
import { randomBytes } from 'node:crypto';

import { createPocketService } from './service.mjs';
import { dshLaunchTokenOf } from './dsh-launch-token.mjs';
import { generatePin, PIN_LENGTH, MIN_LENGTH, MAX_LENGTH } from './pin.mjs';
import { installPocketRpc, isFileReadAllowed, fileReadRoots } from './web-rpc.js';
import { restartHost } from './restart.js';
import { advancedNoticeScript, DEFAULT_INJECT, DEFAULT_PROXY_PORT, classifyHost } from './proxy.mjs';
import { createNotifyHub, notifyScript, NOTIFY_KINDS } from './notify.mjs';
import { createSessionsHub, hostSessionsSource, workspaceTitleOf as workspaceTitleFromPath } from './sessions.mjs';
import { createArchiveHandler } from './archive.mjs';
import { createNewSessionHandler } from './native-new-session.mjs';
import { createSyncBus } from './sync-bus.mjs';
import { createArtifactsHub, createFileDownloadHandler } from './artifacts.mjs';
import { createProjectSource } from './project.mjs';
import { createCreditsHub } from './credits.mjs';
import { createChangesDiffEndpoint } from './artifacts-diff.mjs';
import { createGitDiffEndpoint, createGitDiffSource } from './git-diff.mjs';
import { createLiveHub, hostLiveSource, observeProjectionValues } from './live.mjs';
import { createCapabilitiesHandler, readKeywords } from './native/capabilities.mjs';
import { mountCreditsRoutes } from './credits-routes.mjs';
import { createNativeStream } from './native/stream.mjs';
import { createNativeSend } from './native/send.mjs';
import { createNativeHistory } from './native/history.mjs';
import { createNativeCancel } from './native/cancel.mjs';
import { createNativeStats } from './native/session-stats.mjs';
import { createNativeRoundSummary } from './native/round-summary.mjs';
import { createNativeQueue } from './native/queue.mjs';
import { createNativeAttachment } from './native/attachment.mjs';
import { createQuestionBridge } from './question-bridge.mjs';
import { serviceOf } from './native/service.mjs';
import { mountTailcat } from './tailcat-wiring.mjs';
import { createTailcatEnrollEndpoint } from './tailcat-enroll-endpoint.mjs';
import { lanEnabled, setLanEnabled, lanAuthEnabled, setLanAuthEnabled, mobileRightbarEnabled, setMobileRightbarEnabled, notifyEnabled, setNotifyEnabled, notifyKinds, setNotifyKind, lanIpOverride, setLanIpOverride, pinCustom, setPinCustom, relayUrl, setRelayUrl, relaySecret, setRelaySecret, relayInstanceId, resetSettings, stateDir, proxyPort, setProxyPort, tailcatEnabled, setTailcatEnabled, tailcatAllowedClients, tailcatState, writeTailcatState } from './settings.mjs';

const inject = ['connection', 'webServer'];

const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));

/**
 * 插件名取 package.json 的 name：bundle patch 行的 name 与 client loader id 都跟着它，
 * 三处必须一致，所以只在这一处读，不另写字面量。
 * 状态目录仍是 $DSH_HOME/dsh-pocket（见 lib/settings.mjs 的 STATE_REL），改名不影响老用户数据。
 */
function readPkgName() {
  try {
    return JSON.parse(readFileSync(pkgPath, 'utf8')).name || 'dsh-pocket-plugin';
  } catch {
    return 'dsh-pocket-plugin';
  }
}
const name = readPkgName();

/**
 * 本插件磁盘上的已安装版本。注意：**不能用 require 缓存**（进程内永远不变），
 * 必须实时读文件——一键更新会改写 package.json，「已更新未重启」靠它识别。
 */
function currentVersion() {
  try {
    return JSON.parse(readFileSync(pkgPath, 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}

/** 进程启动时加载的版本（模块加载瞬间固化；用于识别「磁盘已更新但进程还是旧代码」）。 */
const loadedVersion = currentVersion();

// ---------- 访问密码（issue #13 + #18 + #33） ----------
// 公网与局域网**分开**：自动密码长度取 PIN_LENGTH，存本机 stateDir() 下。
// 公网密码（token）：不自动轮换，地址按实例标识固定；用户可自定义固定密码。
// 局域网密码（token-lan）：默认手动刷新（设置页按钮）；自定义后刷新会换回随机值。
// 会话保持（issue #33）：登录 cookie 绑定进程级 sessionKey（见 apply）——
// dsh web 重启/更新后 sessionKey 变化 → 手机需重新输入。
// 自动密码规则见 lib/pin.mjs；自定义 PIN 的长度边界见 MIN_LENGTH / MAX_LENGTH，字符为英文字母（大小写）或数字。
const PIN_RE = new RegExp('^[a-zA-Z0-9]{' + MIN_LENGTH + ',' + MAX_LENGTH + '}$');
const PIN_WRITE_FAILED = '密码写入失败，旧密码仍然有效 | PIN write failed, previous PIN kept';
const RESET_FAILED = '设置清空失败，旧密码已恢复 | reset failed, previous PINs kept';

/** 写 PIN 文件；返回是否落盘。失败时磁盘旧值不动，调用方不能报出新密码。 */
function writePinToFile(p, fresh) {
  try {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, fresh, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** 写入失败即抛错：报成功的调用点必须先过这一关。 */
function mustWritePin(p, fresh) {
  if (!writePinToFile(p, fresh)) throw new Error(PIN_WRITE_FAILED);
  return fresh;
}

/** 回滚用：旧值不存在就删文件，存在则写回旧值（尽力而为）。 */
function restorePin(p, old) {
  try {
    if (old === null) rmSync(p, { force: true });
    else writePinToFile(p, old);
  } catch { /* 回滚失败也不掩盖原始写入错误 */ }
}

function readPin(p) {
  try {
    const existing = readFileSync(p, 'utf8').trim();
    if (PIN_RE.test(existing)) return existing;
  } catch { /* 无文件 */ }
  return null;
}
/**
 * 生成访问 PIN（issue #90 + 强化）。
 * 必须用 CSPRNG。语言内置的非加密随机数（V8 的 xorshift128+）是可预测的：拿到少量
 * 输出即可还原内部状态并推算后续值。
 * 自动密码用 lib/pin.mjs 的 PIN_LENGTH / PIN_ALPHABET，长度与字符表都由那里定义。
 * test/auth-routing.test.js 有源码守卫，禁止这里再出现非加密随机数调用。
 */
function newPin() {
  return generatePin();
}

// --- 公网密码 ---
function tokenPath() {
  return join(stateDir(), 'token');
}
/** 当前公网访问密码；文件不存在时生成一个，落盘失败返回 null（不谎报有密码）。 */
export function getAccessToken() {
  const existing = readPin(tokenPath());
  if (existing) return existing;
  const fresh = newPin();
  return writePinToFile(tokenPath(), fresh) ? fresh : null;
}
/** 显式轮换公网密码。用户自定义后不改自定义值；写入失败抛错。 */
export function rotateAccessToken() {
  if (pinCustom('public')) return getAccessToken();
  return mustWritePin(tokenPath(), newPin());
}

// --- 局域网密码（issue #18：局域网与公网分开，手动刷新） ---
function lanTokenPath() {
  return join(stateDir(), 'token-lan');
}
/** 当前局域网访问密码；文件不存在时生成一个，落盘失败返回 null。 */
function getLanToken() {
  const existing = readPin(lanTokenPath());
  if (existing) return existing;
  const fresh = newPin();
  return writePinToFile(lanTokenPath(), fresh) ? fresh : null;
}
/** 刷新局域网密码（设置页按钮触发，旧密码立即作废）；换新后清除自定义标记。 */
function refreshLanToken() {
  const wasCustom = pinCustom('lan');
  setPinCustom('lan', false);
  try {
    return mustWritePin(lanTokenPath(), newPin());
  } catch (err) {
    // PIN 没落盘，标记恢复到旧值；旧 PIN 仍生效。
    try { setPinCustom('lan', wasCustom); } catch { /* 恢复失败也不掩盖原始错误 */ }
    throw err;
  }
}
/**
 * 按 Host 分发的访问密码（issue #66：fail closed）。
 * 公网 = classifyHost 判为 public 的任意 Host（fail closed），一律校验公网密码；
 * loopback/局域网（私网 IP、.local 等）才走局域网密码——
 * 自建隧道 + 关闭局域网密码不再出现公网裸奔。
 */
export function tokenForHost(host) {
  if (isLanOverrideHost(host)) return getLanToken();
  return classifyHost(host) === 'public' ? getAccessToken() : getLanToken();
}

/**
 * 登录页凭据语义：长期有效的 PIN 允许密码管理器保存。
 * 公网访问只有自建中转（地址按 instanceId 固定），所以所有凭据都可以长期保存。
 */
export function credentialKindForHost(_host) {
  // 参数保留给调用方按 Host 传参；局域网与公网当前都用长期凭据。
  return 'persistent';
}
/** 去掉 Host 的端口（与 classifyHost 一致），用于和手动设置的局域网地址比较。 */
function hostNameOnly(host) {
  let name = String(host ?? '').trim().toLowerCase();
  if (name.startsWith('[')) {
    const end = name.indexOf(']');
    if (end >= 0) name = name.slice(1, end);
  } else {
    name = name.replace(/:\d+$/, '');
  }
  return name;
}
/**
 * 用户手动指定的「局域网地址」覆盖（issue #79）：无论什么网段（含 Radmin 26.x 等任意 overlay），
 * 一律按局域网密码/开关裁决。优先级高于 classifyHost——避免某 overlay 地址落在公网判定里、
 * 导致局域网入口被错判成公网、比对成公网密码而永远「密码错误」。
 */
export function isLanOverrideHost(host) {
  const override = lanIpOverride().trim().toLowerCase();
  return override.length > 0 && hostNameOnly(host) === override;
}
/**
 * 用户自定义访问密码（issue #33）：公网/局域网各自设置固定的密码（长度边界见 MIN_LENGTH / MAX_LENGTH，英文字母大小写或数字）。
 * 自定义后显式刷新也不改自定义值（rotateAccessToken 见上）。
 * 非法输入（超出长度边界或含字母数字以外字符）抛错，由 RPC 层转成错误响应。
 */
export function setCustomPin(which, value) {
  const v = String(value ?? '').trim();
  if (v === '') {
    const wasCustom = pinCustom(which);
    setPinCustom(which, false);
    try {
      if (which === 'public') return mustWritePin(tokenPath(), newPin());
      if (which === 'lan') return mustWritePin(lanTokenPath(), newPin());
    } catch (err) {
      try { setPinCustom(which, wasCustom); } catch { /* 原错误优先上报 */ }
      throw err;
    }
  }
  if (!PIN_RE.test(v)) throw new Error('密码必须是 ' + MIN_LENGTH + '–' + MAX_LENGTH + ' 位英文字母或数字 | PIN must be ' + MIN_LENGTH + '–' + MAX_LENGTH + ' characters (letters and digits only)');
  if (which === 'public' || which === 'lan') {
    const wasCustom = pinCustom(which);
    const p = which === 'public' ? tokenPath() : lanTokenPath();
    setPinCustom(which, true);
    try {
      return mustWritePin(p, v);
    } catch (err) {
      try { setPinCustom(which, wasCustom); } catch { /* 原错误优先上报 */ }
      throw err;
    }
  }
  throw new Error('未知密码类型 | unknown PIN kind');
}

/**
 * 恢复出厂设置（设置页底部按钮）：清空本机设置 + 重设随机访问密码。
 *
 * 删除 settings.json → 所有开关回到默认（局域网访问开、访问密码开、局域网地址自动、
 * 自建中转地址/密钥清空）；公网与局域网密码都换新随机值（长度见 PIN_LENGTH）
 * （旧密码立即作废，手机需重新输入）。只动 stateDir() 下的文件，
 * DSH 自身的会话、模型、插件配置不受影响。
 *
 * 注意：调用方应先停掉正在运行的公网隧道（RPC 层已处理），避免重置后仍按旧模式连接。
 * @returns {{accessToken:string, lanToken:string}} 重置后的新密码（任一步失败抛错并恢复旧密码）
 */
export function resetPocketState() {
  const pub = tokenPath();
  const lan = lanTokenPath();
  const oldPublic = readPin(pub);
  const oldLan = readPin(lan);
  const freshPublic = newPin();
  const freshLan = newPin();
  try {
    mustWritePin(pub, freshPublic);
    mustWritePin(lan, freshLan);
  } catch (err) {
    restorePin(pub, oldPublic);
    restorePin(lan, oldLan);
    throw err;
  }
  if (!resetSettings()) {
    restorePin(pub, oldPublic);
    restorePin(lan, oldLan);
    throw new Error(RESET_FAILED);
  }
  return { accessToken: freshPublic, lanToken: freshLan };
}

function restartNoticePath() {
  return join(stateDir(), 'restarted.json');
}
async function readRestartNotice() {
  try {
    const raw = JSON.parse(await readFile(restartNoticePath(), 'utf8'));
    if (!raw?.at) return null;
    if (Date.now() - raw.at > 30 * 60 * 1000) return null; // 30 分钟后过期
    return raw;
  } catch { return null; }
}
function writeRestartNotice() {
  return mkdir(dirname(restartNoticePath()), { recursive: true })
    .then(() => writeFile(restartNoticePath(), JSON.stringify({ at: Date.now(), pid: process.pid }), 'utf8'));
}
/**
 * 读重启标记并**删除**（一次性消费）：重启后首次打开设置页显示一次「已重启」横幅，
 * 之后不再出现——否则残留文件会让「已重启」一直显示（用户没点重启也误报）。
 */
async function consumeRestartNotice() {
  const notice = await readRestartNotice();
  if (notice) {
    await rm(restartNoticePath(), { force: true }).catch(() => {});
  }
  return notice;
}
/**
 * 自重启。
 * 顺序很重要：先拉起 helper（失败就如实返回，不写标记、不停隧道）→ 停公网隧道
 * （否则旧出站连接还活着，新进程起来后会有两条隧道抢同一个入口）→
 * 写重启标记（新进程据此显示一次「已重启」横幅）。
 */
function pocketRestart(service) {
  const result = restartHost();
  if (!result || result.helperPid == null) return result; // helper 都没 spawn 出来 → 失败
  // 停隧道是为了断掉旧出站连接；保留自动恢复标记——重启后隧道要自动拉起（issue #11）
  try { service?.stopTunnel({ keepAutoMarker: true }); } catch { /* 忽略 */ }
  writeRestartNotice().catch(() => {});
  return result;
}

/** 执行更新：dsh plugin --profile <p> update <本包名> --latest -w（超时保护）。 */
function performUpdate(profile, { timeoutMs = 180_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn('dsh', ['plugin', '--profile', profile, 'update', name, '--latest', '-w'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      // Windows 上裸 spawn('dsh') 解析到无扩展名 POSIX shim → ENOENT；
      // Node 22+ 直接 spawn .cmd 会 EINVAL（CVE-2024-27980），必须走 shell（PR #54）
      shell: process.platform === 'win32',
    });
    let out = '';
    const onData = (c) => { out += String(c); if (out.length > 4000) out = out.slice(-4000); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, output: out.slice(-800) });
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });
  });
}

/**
 * 产物中枢的宿主取数适配层。与 lib/native/history.mjs 的 readEvents 同款：
 * 事件首选 apiProxy.sessions.history（回执 {result:{ok,value:{events}}}），
 * 退回 sessionQuery.observeSession（projectionMode:'none'，租约必须 [Symbol.dispose]()）；
 * changes.summary 首选 workspaceChanges.summary(sessionId, seq) 同步方法，
 * 退回经 dsh web 的 HTTP GET /api/changes.summary?sessionId=&seq=。
 * 服务按需解析（apply 时宿主未必挂好），缺服务/坏数据一律回空，不打挂端点。
 */
export function hostArtifactsSource(ctx) {
  const svc = serviceOf(ctx);

  // 「当前会话」的权威来源：页面会经 PocketUI.noteSession 报当前查看的会话
  // （与 pocket://live 同一套），session/event 也会带来；都缺时退回 sessionController.list
  // 最近更新的那条。Rust 壳按机器拉 SSE 时带不出 sessionId，必须靠这里解析，
  // 否则 hub 把空 sessionId 缓存成空产物，抽屉恒空。
  let currentSessionId = '';
  let lastSessionAt = 0;
  function setCurrentSession(id, at = Date.now()) {
    if (typeof id !== 'string' || !id) return;
    if (at < lastSessionAt) return; // 乱序事件不许把当前会话倒退到旧的
    currentSessionId = id;
    lastSessionAt = at;
  }
  async function resolveCurrentSession(signal) {
    if (currentSessionId) return currentSessionId;
    const controller = svc('sessionController');
    if (typeof controller?.list === 'function') {
      try {
        const value = await controller.list({}, signal ?? new AbortController().signal);
        const items = Array.isArray(value?.items) ? value.items : [];
        let best = null;
        for (const item of items) {
          const id = item?.sessionId ?? item?.id;
          if (typeof id !== 'string' || !id) continue;
          const at = Number(item?.updatedAt ?? 0);
          if (!best || at > best.at) best = { id, at };
        }
        if (best) {
          setCurrentSession(best.id, best.at);
          return best.id;
        }
      } catch { /* 缺服务/坏数据回空，不打挂 SSE */ }
    }
    return currentSessionId;
  }

  async function loadEvents(rawSessionId, signal, options = null) {
    const sessionId = rawSessionId || await resolveCurrentSession(signal);
    if (!sessionId) return [];
    // session.history 只回可见事件，log-only 的 deliverables/presented 会被滤掉，
    // 所以优先 readSession 读日志。调用方给的窗口参数透传给宿主：maxMessages 数消息数，
    // turnWindow 要求跨三轮；history 回退路径用同一份窗口，不再写死另一套数字。
    const window = options && typeof options === 'object' ? options : {
      maxMessages: 2000,
      turnWindow: { minMessages: 50, minTurns: 3 },
    };
    const query = svc('sessionQuery');
    if (typeof query?.readSession === 'function') {
      try {
        const snapshot = await query.readSession(sessionId, window);
        const events = snapshot?.events ?? snapshot?.log?.events;
        if (Array.isArray(events)) return events;
      } catch { /* 活会话可能回放校验失败，继续回退 */ }
    }
    if (typeof query?.listEvents === 'function') {
      try {
        const events = await query.listEvents(sessionId);
        if (Array.isArray(events)) return events;
      } catch { /* 回退到历史 */ }
    }
    const apiProxy = svc('apiProxy');
    const history = apiProxy?.sessions?.history;
    if (typeof history === 'function') {
      try {
        const resp = await history.call(apiProxy.sessions, {
          rpcId: `artifacts-${sessionId}`,
          method: 'session.history',
          // 右栏要显示前三轮的产物。maxMessages 数的是 user/assistant 消息，
          // 长会话里 500 条可能只覆盖最近一轮，上一轮的 present 事件就在窗外。
          // turnWindow 指定至少跨三轮，取数上界同步放宽。
          payload: {
            sessionId,
            ...window,
          },
        }, signal);
        if (resp?.result?.ok === false) return [];
        const value = resp?.result?.value ?? resp;
        return Array.isArray(value?.events) ? value.events : [];
      } catch {
        return [];
      }
    }
    if (typeof query?.observeSession !== 'function') return [];
    let observation;
    try {
      observation = await query.observeSession(sessionId, { projectionMode: 'none' });
      return Array.isArray(observation?.events) ? observation.events : [];
    } catch {
      return [];
    } finally {
      try { observation?.[Symbol.dispose]?.(); } catch { /* 已释放 */ }
    }
  }

  async function loadChangesSummary(rawSessionId, seq) {
    const sessionId = rawSessionId || currentSessionId;
    if (!sessionId || typeof seq !== 'number') return null;
    const changes = svc('workspaceChanges');
    if (changes && typeof changes.summary === 'function') {
      try {
        const value = changes.summary(sessionId, seq);
        if (value && typeof value.then === 'function') return await value;
        return value ?? null;
      } catch {
        return null;
      }
    }
    // 退回 HTTP：dsh web 的 /api/changes.summary 需要浏览器 cookie 栅栏，
    // 但插件内部走 localhost 直连 dshPort，与 lib/web-rpc 的取数同一网络位。
    const port = ctx?.webServer?.port;
    if (!port) return null;
    try {
      const url = `http://127.0.0.1:${port}/api/changes.summary?${new URLSearchParams({ sessionId, seq: String(seq) })}`;
      const resp = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!resp.ok) return null;
      return await resp.json();
    } catch {
      return null;
    }
  }

  return { loadEvents, loadChangesSummary, setCurrentSession, resolveCurrentSession };
}

/**
 * 代理端口优先级：运行中的服务 > 测试注入 > 宿主配置 > 设置页 > 默认值。
 * tailcat 落脚点与 service 监听点共用这一条链，避免两处各写一遍后漂移。
 */
function resolveProxyPort({ fromService = null, internals = {}, config = {} } = {}) {
  return fromService ?? internals.port ?? config.port ?? (proxyPort() || DEFAULT_PROXY_PORT);
}

export function apply(ctx, config = {}, internals = {}) {
  const logger = ctx.logger?.(name) ?? console;
  const dshPort = internals.dshPort ?? ctx.webServer?.port;
  if (!dshPort) {
    logger.error('dsh-pocket: webServer port unavailable — cannot start proxy | 拿不到 dsh web 端口，无法启动代理');
    return () => {};
  }

  // 桌面端环境识别（官方兼容模式，见 desktop 的 plugin-development.md）：
  // 旧判定只认 desktopProfiles / desktopPnpm 两个 ctx 服务，但 dsh-desktop-host
  // 0.2.0-rc.2 起不再提供（改名/移除），导致桌面版被误判为非桌面 → 重启/更新拦截失效
  // （issue #177 / #167：pocketRestart 杀宿主、拉孤儿进程抢端口 EADDRINUSE）。
  // 现改为优先用 Electron 运行时特征（process.versions.electron / ELECTRON_RUN_AS_NODE），
  // 再回退到旧的 ctx 服务名；宿主仍可用 internals.isDesktop 显式下发。
  const isDesktop = internals.isDesktop !== undefined
    ? internals.isDesktop === true
    : Boolean(process.versions.electron)
      || process.env.ELECTRON_RUN_AS_NODE !== undefined
      || serviceOf(ctx)('desktopProfiles') !== null
      || serviceOf(ctx)('desktopPnpm') !== null;
  if (isDesktop) {
    logger.info('dsh-pocket: DSH Desktop detected — update/restart disabled here | 检测到桌面端环境，更新/重启已关闭');
  }

  // 桌面端 advanced 模式检测（issue #19）：dsh-plugin-desktop 的 mode 配置存在
  // $DSH_HOME/settings.yaml 的 dsh-plugin-desktop 命名空间下。advanced 组合禁用网页版
  // ui-layout、手机页面又拿不到桌面 layout → 手机访问白屏，这里注入覆盖层提示用户切回。
  const desktopAdvanced = isDesktop && (() => {
    try {
      const raw = readFileSync(join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'settings.yaml'), 'utf8');
      return /dsh-plugin-desktop\s*:\s*[\s\S]{0,300}?mode\s*:\s*advanced/i.test(raw);
    } catch { return false; }
  })();
  if (desktopAdvanced) {
    logger.warn('dsh-pocket: DSH Desktop advanced mode — phone access unsupported, injecting notice | 桌面端 advanced 模式：手机访问暂不支持，已注入提示');
  }

  // 进程 epoch（断线/重启恢复，issue：关掉或重启 dsh web 后 pocket 静默死亡）：
  // 每次 dsh web 启动生成一次。代理把它注入页面、并在 /__dsh-pocket/health 端点回显；
  // 重启后 epoch 变 → 页面脚本探到就自动 reload 重新认证（LAN PIN 稳定时即无感恢复）。
  // 注意这是会话保持（issue #33）之外的另一层：sessionKey 变了本来就要求重新输入，
  // 这里做的是「让用户明确知道、并给出重试入口」，而不是悄悄把会话丢掉。
  const processEpoch = randomBytes(8).toString('hex');

  // 任务通知中枢：订阅 session/event（任务完成 / 失败终止 / 等你回答），
  // 页面经代理本地端点轮询；无页面在轮询时退回本机系统通知。
  const notify = internals.notify ?? createNotifyHub({
    getEnabled: () => notifyEnabled(),
    // 逐类型开关：设置页可按事件类型单独关掉某一类（缺项视为开启）
    getKinds: () => notifyKinds(NOTIFY_KINDS),
    log: logger,
  });

  // 工作区抽屉的会话快照：把宿主的两份真相（会话列表 + 工作区注册表）在进程内合成，
  // 经代理本地端点 /__dsh-pocket/sessions 与 /stream 交给 App；壳不从页面 DOM 里抓数据。
  // 宿主没挂对应服务时（老版本 / 精简组合）取数抛错，中枢降级为空列表而不是打挂端点。
  const sessionsSource = internals.sessionsSource ?? hostSessionsSource(ctx);
  const sessionsHub = internals.sessions ?? createSessionsHub({
    log: logger,
    // 抽屉读的常驻会话状态（waiting/error），来自 notify 中枢折出的事件流信号。
    // 审批 approval/asked、计划评审 exit_plan_mode 和不带 timeout 的提问都不进
    // 宿主 userQuestions 投影，只有这条事件流能读到，所以要从 notify 里取。
    listSignals: () => notify.listSignals(),
    ...sessionsSource,
  });

  // 统一同步总线在各 hub 建好后赋值。下面的更新请求回调在调用时才读它。
  let syncBus = null;

  // 右滑归档：原生模式下 DSH 网页不加载，归档必须走插件侧调宿主注册表。
  // 写成功后让会话中枢重画，抽屉里那一行才会真消失而不是靠本地乐观隐藏。
  const archive = internals.archive ?? createArchiveHandler({
    ctx,
    touch: () => syncBus.request({ kind: 'sessions', reason: 'archive' }),
    log: logger,
  });

  // 原生加号建会话：原生模式没有 DSH 页面钩子，建会话要写宿主 sessionController。
  // 与 archive 一样走代理本地端点，鉴权在统一层完成。
  const nativeNewSession = internals.nativeNewSession ?? createNewSessionHandler({
    ctx,
    // 新建会话是新行，走总线 immediate：取消合并窗口，立刻重建并通知各端。
    touch: () => syncBus.request({ kind: 'sessions', reason: 'new-session', priority: 'immediate' }),
    log: logger,
    workspaceTitleOf: async (workspaceId) => {
      const rows = await sessionsSource.listWorkspaces();
      const row = rows.find((item) => String(item?.id ?? '') === workspaceId);
      if (!row) return '';
      const title = typeof row.title === 'string' ? row.title.trim() : '';
      return title || workspaceTitleFromPath(row.path || '') || '';
    },
  });

  // 右侧抽屉的会话产物快照：从当前会话的 deliverables/presented 与 workspace/changes
  // 两类事件派生去重后的产物列表，经 /__dsh-pocket/artifacts 本地端点交给 App。
  const artifactsSource = hostArtifactsSource(ctx);
  // 项目信息与产物同源同会话：cwd 取宿主的 workingDirectory 投影，git 只读命令取分支与 worktree。
  // 会话身份的 cwd 恒是工作区根；进 worktree 后只有投影给真实目录。
  // 与 sessions 共用一个 listSummaries 适配层，避免两处各读一次 sessionController。
  const readWorkingDirectory = async (sessionId) => {
    const values = await observeProjectionValues(ctx, sessionId);
    return typeof values?.workingDirectory === 'string' ? values.workingDirectory : '';
  };
  const projectSource = internals.projectSource ?? createProjectSource({
    listSummaries: (signal) => sessionsSource.listSummaries(signal),
    resolveSession: () => artifactsSource.resolveCurrentSession(),
    readWorkingDirectory,
    log: logger,
  });
  const artifactsHub = internals.artifacts ?? createArtifactsHub({
    log: logger,
    ...artifactsSource,
    // 壳拉 SSE 不带 session 参数时，让中枢自己解析当前会话，给 changed 项补 sessionId。
    resolveSession: () => artifactsSource.resolveCurrentSession(),
    // 右抽屉项目信息节：与产物同一份快照下发，不另开端点与轮询管线。
    loadProject: (sessionId) => projectSource.loadProject(sessionId),
  });

  // 右栏积分快照：Node 侧取数（启动 token 换 dsh-auth cookie 读 handler 路由 +
  // channel-pack 进程内调用），120 秒缓存。Rust 按机器聚合后下发，Kotlin 按
  // currentServerId 取当前机器快照，不再由页面 DOM 推送，避免多 WebView 串机。
  const creditsHub = internals.credits ?? createCreditsHub({ ctx, dshPort, log: logger });

  // 合并自 dsh-connect-credits 的宿主半边：主题补丁自愈 + 四组关键词的权威副本路由。
  // 与积分中枢分开：这里只改主题 bundle 和词表文件，不取数、不碰凭据。
  const disposeCreditsRoutes = internals.creditsRoutes ?? mountCreditsRoutes(ctx, {
    log: (message) => logger.info?.(message),
    warn: (message) => logger.warn?.(message),
  });

  // 产物文件下载：白名单与 web-rpc fileRead 同源；鉴权由 proxy 统一 authCheck 完成，
  // App 用 ?token=<PIN> 直连时统一层已认过，handler 不再重复判 PIN 强度。
  // 会话工作区来自产物中枢的 summary.cwd：改动文件相对它解析，白名单也要放行它。
  const artifactExtraRoots = () => artifactsHub.getWorkspaceRoots?.() ?? [];
  const fileDownload = internals.fileDownload ?? createFileDownloadHandler({
    isAllowed: (abs) => isFileReadAllowed(abs, fileReadRoots(ctx, {}, artifactExtraRoots())),
    log: logger,
  });

  // 改动文件 diff 代理：宿主 workspaceChanges.diff(sessionId, seq, index) 是唯一真相，
  // 旧宿主缺服务时返回 null → 端点回 404，原生查看器降级为只有「预览」，不打挂代理。
  // 白名单与 fileDownload 同源；鉴权由 proxy 统一 authCheck 完成，不记 token 日志。
  const changesDiff = internals.changesDiff ?? createChangesDiffEndpoint({
    diff: (sessionId, seq, index) => {
      const svc = serviceOf(ctx);
      const changes = svc('workspaceChanges');
      if (!changes || typeof changes.diff !== 'function') return Promise.resolve(null);
      return Promise.resolve(changes.diff(sessionId, seq, index, AbortSignal.timeout(10000)));
    },
    isAllowed: (abs) => isFileReadAllowed(abs, fileReadRoots(ctx, {}, artifactExtraRoots())),
    log: logger,
  });

  // 右栏 Git 文件 diff：当前会话工作目录是唯一 cwd，与项目信息同源。
  // 只读 git show + 工作区文件，hunk 由 lib/native/diff.mjs 生成；鉴权与白名单同 fileDownload。
  const gitDiffSource = internals.gitDiffSource ?? createGitDiffSource({
    cwdOf: async () => {
      const sid = await artifactsSource.resolveCurrentSession();
      if (!sid) return '';
      const project = await projectSource.loadProject(sid);
      return project?.error ? '' : (project?.cwd ?? '');
    },
    log: logger,
  });
  const gitDiff = internals.gitDiff ?? createGitDiffEndpoint({
    diff: (abs, scope) => gitDiffSource(abs, scope),
    isAllowed: (abs) => isFileReadAllowed(abs, fileReadRoots(ctx, {}, artifactExtraRoots())),
    log: logger,
  });

  // 底栏计数：当前会话有几条任务、几个子代理。数字来自 session projection
  // （todos + subagentCatalog），页面 DOM 里数不出来——子代理是另一个会话，todos 也不进 summary。
  // 读不到就降级为空计数（底栏不显示胶囊），绝不把端点打成 500。
  const liveHub = internals.live ?? createLiveHub({
    log: logger,
    ...hostLiveSource(ctx),
  });

  // 统一同步管理方：各个数据域只在这里排队。用户动作 immediate，后台变更合并。
  // 事件不携带数据；各 hub 重建快照后只发 signal，壳按 scope 拉对应端点。
  syncBus = internals.syncBus ?? createSyncBus({
    log: logger,
    onRequest: async (event) => {
      const sid = event.scope?.sessionId || event.raw?.sessionId || '';
      switch (event.kind) {
        case 'sessions':
          // 中枢的 touchNow 是内部原语，只由总线调用；测试替身没有它时退回 touch。
          if (typeof sessionsHub.touchNow === 'function') await sessionsHub.touchNow();
          else sessionsHub.touch(event);
          break;
        case 'live':
          liveHub.touch(sid || undefined);
          break;
        case 'project':
        case 'git':
        case 'artifacts':
          if (typeof artifactsHub.touchNow === 'function') artifactsHub.touchNow({ sessionId: sid });
          else artifactsHub.touch({ sessionId: sid });
          break;
        // notify 由通知中枢直接消费宿主事件；machine 由 Rust 线路推送驱动。
        case 'notify':
        case 'machine':
        default:
          break;
      }
    },
  });

  // 提问桥 + 原生能力端点（模型/命令/提问）。
  // 宿主 `user-questions/request` 是 waterfall：订阅者返回 undefined 会被当成答案，
  // 工具随即读 undefined.answers 崩掉（真机报错）。所以回调必须把 next 交给提问桥，
  // 由桥返回挂起的 Promise；prepend 才能排在宿主转发器之前，global 才能在任意会话生效。
  // 手机作答后要撤掉宿主转发给桌面窗口的那一发，否则桌面卡留在回复里。
  // 网关按请求对象本身登记挂起的转发；pendingRemoteEvents / cancelRemoteEvent 是宿主
  // 运行时成员（TS private），老宿主没有就空操作，绝不影响作答。
  const gatewayService = serviceOf(ctx);
  const cancelForwardedQuestion = (requestRef, reason) => {
    const gateway = gatewayService('typertGateway');
    const pending = gateway?.pendingRemoteEvents;
    if (typeof pending?.values !== 'function' || typeof gateway?.cancelRemoteEvent !== 'function') return 0;
    let cancelled = 0;
    for (const item of [...pending.values()]) {
      if (!item?.source || item.source.request !== requestRef) continue;
      try {
        gateway.cancelRemoteEvent(item, reason);
        cancelled += 1;
      } catch { /* 那一发已经走了：没什么可撤的 */ }
    }
    return cancelled;
  };
  const questionBridge = internals.questionBridge ?? createQuestionBridge({
    cancelForwarded: cancelForwardedQuestion,
    log: logger,
  });
  // disposers 在下方才声明，这里先攒到局部数组，声明后再合入（避免暂时性死区）。
  const capDisposers = [];
  if (typeof ctx.on === 'function') {
    try {
      const offReq = ctx.on(
        'user-questions/request',
        (request, next) => questionBridge.onRequest(request, next),
        { prepend: true, global: true },
      );
      if (typeof offReq === 'function') capDisposers.push(offReq);
    } catch { /* 该宿主不派发这个事件 */ }
  }
  // 原生聊天 SSE 中枢：只服务 Android 原生模式。桌面端与网页模式不消费这条流。
  const nativeStream = internals.nativeStream ?? createNativeStream({ ctx, log: logger });
  // 原生发消息端点：原生壳与网页聊天共用，走宿主 session.prompt。
  const nativeSend = internals.nativeSend ?? createNativeSend({ ctx, log: logger });
  // 原生历史端点：GET 给 Kotlin 重进会话拉已落盘轮次，POST 给网页聊天桥拉同一份数据。
  const nativeHistory = internals.nativeHistory ?? createNativeHistory({ ctx, log: logger });
  const nativeCancel = internals.nativeCancel ?? createNativeCancel({ ctx, log: logger });
  // 原生底栏统计端点：轮/步、tok/s、缓存命中、上下文占用，读宿主完整投影。
  const nativeStats = internals.nativeStats ?? createNativeStats({ ctx, log: logger });
  // 会话总结卡片端点：一轮 events + 产物折 Top5 / token / 轮号。网页模式也消费，POST 走 body.sessionId。
  const nativeRoundSummary = internals.nativeRoundSummary ?? createNativeRoundSummary({
    ctx, log: logger, nativeHistory, artifactsHub,
  });
  // 原生排队消息坞端点：读宿主 inbox 一行，编辑/删除/插话三按键，仅 Android 原生模式消费。
  const nativeQueue = internals.nativeQueue ?? createNativeQueue({ ctx, log: logger });
  // 原生会话图片条字节端点：清单在 native/history，字节按引用现取。
  const nativeAttachment = internals.nativeAttachment ?? createNativeAttachment({ ctx, log: logger });
  const nativeCapabilities = internals.nativeCapabilities ?? createCapabilitiesHandler(ctx, {
    listQuestionCards: (sessionId) => questionBridge.list(sessionId),
    answerQuestion: async (sessionId, rpcId, payload) => {
      const result = await questionBridge.answer(sessionId, rpcId, payload);
      // 作答成功就灭问号：宿主的 tool/result 可能晚到、丢事件或走晚答路径。
      notify.clearWaiting?.(sessionId, result?.callId ?? '');
      return result;
    },
    // 模型弹窗的三块装饰：高亮规则读本机 keywords.json，积分读同一个 credits 中枢。
    // 两者各自容错，缺任一项模型列表照常返回（解耦，不互相等）。
    keywordsOf: () => readKeywords(),
    creditsOf: () => creditsHub.snapshot(),
    log: logger,
  });

  // 直连隧道（tailcat）：手机与本机打洞直连，不经过中转服务器。
  // 它是加菜不是主食——助手二进制没装、端口占不上，都只把这条通道标成不可用，
  // 中转与局域网照常工作。落脚代理要转给代理端口，所以 upstreamPort 现读。
  const tailcat = internals.tailcat ?? mountTailcat({
    upstreamPort: () => resolveProxyPort({ fromService: service?.proxyPort, internals, config }),
    readState: () => ({
      tailcatEnabled: tailcatEnabled(),
      tailcatState: tailcatState(),
      tailcatAllowedClients: tailcatAllowedClients(),
    }),
    writeState: (patch) => writeTailcatState(patch),
    // 电脑名字用系统主机名（助手首帧要它，手机配对时显示）。
    hostName: hostname(),
    log: logger,
  });

  // tailcat enroll 本地短路端点：复用 session.enroll，走代理 ?token= 鉴权。
  // Rust 只带 PIN 无法过 /dsh-pocket/* 的浏览器 cookie 栅栏，故单开此端点。
  const tailcatEnrollEndpoint = createTailcatEnrollEndpoint({
    enroll: (nodekey) => tailcat.enroll?.(nodekey) ?? Promise.resolve(null),
  });

  const service = internals.service ?? createPocketService({
    dshPort,
    // 进程 epoch：透传给代理，用于健康端点与恢复脚本
    processEpoch,
    // 端口（issue #70）：优先级见 resolveProxyPort。被占时由 service.startProxy 顺延最多 10 个
    // 端口；全部占满才抛错（用户改端口重启即可）。
    port: resolveProxyPort({ internals, config }),
    home: internals.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh'),
    internals,
    getLanIpOverride: () => lanIpOverride(),
    getLanEnabled: () => lanEnabled(),
    // 桌面端**不再**注入 dsh-desktop-* 标记（issue #76）：
    //   - 旧版 dsh-plugin-desktop 缺 mode/platform 会抛错，当初正是为此加了补丁（issue #3/#4）；
    //   - 但 2.0.3 起，mode 与 platform **同时缺失**时 parseDesktopClientEnvironment 直接返回
    //     undefined（视作非桌面外壳，跳过全部桌面逻辑），正是手机页需要的效果；
    //   - 反之只要 URL 上出现任一 dsh-desktop-* 标记，客户端就会强制校验整组
    //     （material + semver version + mica），只补两个必然抛 "invalid or missing
    //     dsh-desktop-material" → 插件树加载失败 → 页面变成「打开恢复模式」；
    //   - 更糟的是 decideDesktopBrowserAccess 见到 dsh-desktop-* 前缀就把没有渲染器 token 的
    //     普通浏览器判为 denied（403），刷新后直接打不开。
    // 结论：手机/浏览器访问一律不带这些标记，advanced 模式另加警告覆盖层（issue #19）。
    // 注入内容：polyfill / transport 兜底 / SSE 合流 + 任务通知脚本。
    // 注意这里**不能再按 isDesktop 决定是否注入**：非桌面运行时若传 undefined，
    // createPocketService 就不传 injectHtml，代理回落到自己的默认值 DEFAULT_INJECT
    // ——polyfill 还在，但通知脚本没处加，手机/局域网/公网页面永远收不到通知。
    injectHtml: DEFAULT_INJECT + notifyScript() + (desktopAdvanced ? advancedNoticeScript() : ''),
    // 任务通知的页面轮询端点（/__dsh-pocket/notify），本地短路、不转发上游
    notify,
    // 工作区抽屉的会话快照端点（/__dsh-pocket/sessions 与 /stream），同样本地短路
    sessions: sessionsHub,
    // 原生壳右滑归档端点（/__dsh-pocket/archive），写宿主注册表
    archive,
    // 原生加号建会话端点（/__dsh-pocket/native/new-session），写宿主 sessionController
    nativeNewSession,
    // 右侧抽屉的会话产物端点（/__dsh-pocket/artifacts 与 /stream），同样本地短路
    artifacts: artifactsHub,
    // 右栏积分快照端点（/__dsh-pocket/credits），同样本地短路，鉴权在 proxy 统一层
    credits: creditsHub,
    // 产物文件下载端点（/__dsh-pocket/file），同样本地短路
    fileDownload,
    // 改动文件 diff 代理端点（/__dsh-pocket/changes-diff），同样本地短路
    changesDiff,
    // 右栏 Git 文件 diff 端点（/__dsh-pocket/git-diff），同样本地短路
    gitDiff,
    // App 底栏的任务/子代理计数端点（/__dsh-pocket/live），同样本地短路
    live: liveHub,
    // 原生能力端点（/__dsh-pocket/native/capabilities），模型/命令/提问用
    nativeCapabilities,
    // 原生聊天 SSE 端点（/__dsh-pocket/native/stream），仅 Android 原生模式消费
    native: nativeStream,
    // 原生发消息端点（/__dsh-pocket/native/send），仅 Android 原生模式消费
    nativeSend,
    // 原生历史端点（/__dsh-pocket/native/history），仅 Android 原生模式消费
    nativeHistory,
    // 原生停止生成端点（/__dsh-pocket/native/cancel），仅 Android 原生模式消费
    nativeCancel,
    // 原生底栏四项统计端点（/__dsh-pocket/native/stats），仅 Android 原生模式消费
    nativeStats,
    // 会话总结卡片端点（/__dsh-pocket/native/round-summary），Android 原生 + 网页模式共用
    nativeRoundSummary,
    // 原生排队消息坞端点（/__dsh-pocket/native/queue），仅 Android 原生模式消费
    nativeQueue,
    // 原生会话图片字节端点（/__dsh-pocket/native/attachment），仅 Android 原生模式消费
    nativeAttachment,
    // 直连隧道（tailcat）：状态进 status()，开关与配对走 RPC
    tailcat,
    // tailcat 全自动配对注册端点（手机凭 ?token= 换 tc 地址，绕开 webServer 的 cookie 栅栏）
    tailcatEnroll: tailcatEnrollEndpoint,
    // 访问密码（issue #13 + #18 + #24 + #33 + #66）：公网永远要密码且不自动轮换，
    // 用户可自定义固定密码；局域网按开关（默认开启；关闭后局域网扫码直连）。
    // 公网的判定是 fail closed：除了 loopback/私网 Host，一切陌生域名都按公网处理、强制公网密码。
    auth: {
      // sessionKey：进程级随机密钥——登录 cookie 绑定它（会话保持，issue #33）：
      // dsh web 重启/更新后 sessionKey 变化 → 手机需重新输入
      sessionKey: randomBytes(16).toString('hex'),
      getToken: (host) => tokenForHost(host),
      getCredentialKind: (host) => credentialKindForHost(host),
      isProtected: (host) => {
        if (isLanOverrideHost(host)) return lanAuthEnabled();
        return classifyHost(host) === 'public' ? true : lanAuthEnabled();
      },
    },
    // dsh web 浏览器会话启动 token（issue #77）：根路径必须带一次 `?token=` 换 cookie，
    // 否则 /api 与 WebSocket 全 401。token 每次进程启动都变，每次请求实时取。
    // 取法见 lib/dsh-launch-token.mjs：新版走 webserver/entry-url，旧版回 authenticatedUrl。
    launchToken: () => dshLaunchTokenOf(ctx, dshPort),
    // 隧道配置：公网只有自建中转，地址按 instanceId 固定，密码不随隧道启停轮换。
    getTunnelConfig: () => ({
      mode: 'self',
      relayUrl: relayUrl(),
      relaySecret: relaySecret(),
      relayInstanceId: relayInstanceId(),
    }),
  });

  const disposers = [...capDisposers];
  const disposeRpc = installPocketRpc(ctx, {
    service,
    desktop: isDesktop,
    getToken: () => getAccessToken(),
    getLanToken: () => getLanToken(),
    refreshLanToken: () => refreshLanToken(),
    getLanAuthEnabled: () => lanAuthEnabled(),
    setLanAuthEnabled: (on) => setLanAuthEnabled(on),
    getLanEnabled: () => lanEnabled(),
    setLanEnabled: (on) => setLanEnabled(on),
    getMobileRightbarEnabled: () => mobileRightbarEnabled(),
    setMobileRightbarEnabled: (on) => setMobileRightbarEnabled(on),
    getNotifyEnabled: () => notifyEnabled(),
    setNotifyEnabled: (on) => setNotifyEnabled(on),
    getNotifyKinds: () => notifyKinds(NOTIFY_KINDS),
    setNotifyKind: (kind, on) => setNotifyKind(kind, on, NOTIFY_KINDS),
    getLanIpOverride: () => lanIpOverride(),
    setLanIpOverride: (ip) => setLanIpOverride(ip),
    getPinCustom: (which) => pinCustom(which),
    setCustomPin: (which, value) => setCustomPin(which, value),
    // 代理端口（issue #70）：设置页直接读写 settings.proxyPort，0 = 回退默认值（见 resolveProxyPort）
    getProxyPort: () => proxyPort(),
    // 代理与 dsh web 抢同一个端口会导致重启后代理起不来（手机上表现为连不上）。
    // 返回 undefined 让 RPC 层明确报错，而不是静默存一个起不来的端口。
    setProxyPort: (value) => {
      const next = Number(value);
      if (Number.isFinite(next) && next > 0 && next === Number(dshPort)) return undefined;
      return setProxyPort(value);
    },
    // 隧道配置：RPC 只回显脱敏视图（relaySecret 只写不读）
    getTunnelConfig: () => ({
      mode: 'self',
      relayUrl: relayUrl(),
      relaySecretSet: relaySecret().length > 0,
      relayInstanceId: relayInstanceId(),
    }),
    // 恢复出厂设置：清空设置文件 + 重设随机密码（RPC 层已先停掉公网隧道）
    resetPocket: () => resetPocketState(),
    setTunnelConfig: ({ relayUrl: relay, relaySecret: secret } = {}) => {
      if (relay !== undefined) setRelayUrl(relay);
      if (secret !== undefined) setRelaySecret(secret);
      return {
        mode: 'self',
        relayUrl: relayUrl(),
        relaySecretSet: relaySecret().length > 0,
        relayInstanceId: relayInstanceId(),
      };
    },
    // 直连隧道（tailcat）：开关、配对窗口、吊销。
    // 身份串与手机公钥永不出这个 RPC——设置页只需要知道「配了几台」。
    tailcatSetEnabled: (on) => {
      const next = setTailcatEnabled(on);
      if (next) void tailcat.start?.().catch(() => {});
      else tailcat.setEnabled?.(false);
      return next;
    },
    // 全自动配对：手机报 nodekey → 加白名单 → 回 tc 地址，手机据此直接建隧道。
    tailcatEnroll: (nodekey) => tailcat.enroll?.(nodekey) ?? Promise.resolve(null),
    tailcatPair: () => tailcat.openPairingWindow?.(),
    tailcatRevoke: (keep) => tailcat.setAllowed?.(keep),
    getTailcatAllowed: () => tailcatAllowedClients(),
    runUpdate: internals.runUpdate ?? { currentVersion, perform: performUpdate, loadedVersion: () => loadedVersion },
    restart: internals.restart ?? (() => pocketRestart(service)),
    restartNotice: internals.restartNotice ?? consumeRestartNotice,
    log: logger,
  });
  disposers.push(disposeRpc);

  // 宿主事件源 → 通知队列（任务完成 / 任务失败终止 / Agent 等你回答）：
  // session/event 的观察者签名是 (session, event)，由 dsh-session 在事件落盘后同步分发。
  // ctx.on 是 cordis 的订阅接口；个别宿主/测试桩没有它，缺了就不订阅（通知仍有页面侧兜底）。
  const offSessionEvent = typeof ctx.on === 'function'
    ? ctx.on('session/event', (session, rawEvent) => {
      notify.onSessionEvent?.(session, rawEvent);
      // 事件所属会话的权威来源是 session 参数；事件本体跨版本形状不一，
      // 统一补上 sessionId，让三个中枢都能按会话精确失效，不做整表清空。
      const eventSessionId = session?.id ?? session?.sessionId ?? rawEvent?.sessionId ?? '';
      const event = eventSessionId && rawEvent && typeof rawEvent === 'object' && !rawEvent.sessionId
        ? { ...rawEvent, sessionId: eventSessionId }
        : rawEvent;
      // 会话有变化（新回合、结束、改名）→ 抽屉快照防抖重算一次。
      // 传 event：子代理/任务事件只清它所属会话的进度缓存，别的会话留住重读间隔。
      syncBus.request({ kind: 'sessions', scope: { sessionId: eventSessionId }, reason: 'session-event', raw: event });
      // 交付/改动事件落盘 → 产物列表防抖重算并推 patch。
      // 事件所属会话即「当前会话」的权威来源，顺手写进产物源，让无 session 参数的
      // per-machine SSE（Rust 壳用）也认得出要读哪条会话。
      artifactsSource.setCurrentSession(
        eventSessionId,
        rawEvent?.time ?? rawEvent?.at ?? 0
      );
      syncBus.request({ kind: 'artifacts', scope: { sessionId: eventSessionId }, reason: 'session-event', raw: event });
      // 有 id 只失效这一条会话；子代理进度带父 id 时一起失效父会话，没带 id 才整表失效。
      if (eventSessionId) {
        syncBus.request({ kind: 'live', scope: { sessionId: eventSessionId }, reason: 'session-event', raw: event });
        const parentId = rawEvent?.parentSessionId ?? session?.parentSessionId ?? rawEvent?.session?.parentSessionId ?? '';
        if (parentId && parentId !== eventSessionId) {
          syncBus.request({ kind: 'live', scope: { sessionId: parentId }, reason: 'subagent-progress', raw: event, dedupeKey: 'live:' + parentId });
        }
      } else syncBus.request({ kind: 'live', reason: 'session-event', raw: event });
    })
    : null;
  if (typeof offSessionEvent === 'function') disposers.push(offSessionEvent);
  disposers.push(() => notify.dispose?.());

  // 归档/取消归档：注册表在持久化写入后派发这两个事件（见 dsh-workspace README）。
  // 宿主不派发或事件名变化时静默降级——中枢的 5s 兜底刷新会把归档集合重新读对。
  if (typeof ctx.on === 'function') {
    for (const eventName of ['workspace/session-archived', 'workspace/session-unarchiving']) {
      try {
        const off = ctx.on(eventName, () => syncBus.request({ kind: 'sessions', reason: 'archive' }));
        if (typeof off === 'function') disposers.push(off);
      } catch { /* 该宿主不派发这个事件 */ }
    }
  }
  disposers.push(() => syncBus?.stop?.());
  disposers.push(() => sessionsHub.stop?.());
  disposers.push(() => artifactsHub.stop?.());
  disposers.push(() => liveHub.stop?.());
  disposers.push(() => tailcat.close?.());
  disposers.push(() => disposeCreditsRoutes?.());

  // 代理随插件自动启动（局域网二维码开箱即用，零配置）
  void service.startProxy().then((proxy) => {
    logger.info('dsh-pocket: proxy ready on :%d | 局域网代理已就绪', proxy.port);
    // 直连隧道要在代理起来之后才能起（落脚代理要转给它），且只在用户开过时才起。
    if (tailcatEnabled()) {
      void tailcat.start?.().catch((err) => {
        logger.warn('dsh-pocket: tailcat start failed | 直连隧道启动失败: %s', err?.message ?? err);
      });
    }
    // 自动恢复上次开启的公网隧道（DSH 重启后出站连接断开，issue #11）
    void service.restoreTunnelIfNeeded?.().catch(() => {});
  }).catch((err) => {
    logger.error('dsh-pocket: proxy start failed | 代理启动失败: %s', err?.message ?? err);
  });

  ctx.effect(() => async () => {
    for (const d of disposers.reverse()) { try { d(); } catch { /* 忽略 */ } }
    await service.dispose();
  }, 'dsh-pocket: stop proxy and tunnel');
}

export { name, inject, readRestartNotice, consumeRestartNotice };
