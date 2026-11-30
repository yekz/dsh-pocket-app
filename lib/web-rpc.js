// dsh-pocket Web RPC（loopback-only）：设置页 ⇄ Host 的手机访问通道
//
// 兼容两条路径：
//   1. dsh v0.1.5-alpha.1+（client-connection inject 收缩为 ['credentials']，
//      rpc.handle 内部访问 owner.webServer 必抛 "cannot get property without inject"）
//      → 直接挂到本插件 inject 的 webServer 上，逐分支复刻 Connection /api 传输语义。
//   2. 旧版 dsh / 无 webServer 服务（headless）→ 回退 ctx.connection.rpc.handle(...)。

import { promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { POCKET_RPC_CHANNEL, POCKET_ENDPOINTS, redactStatus } from '../client/api.js';
import { DEFAULT_UPSTREAM, DEFAULT_PROXY_PORT } from './proxy.mjs';
import { qrDataUrl } from './service.mjs';
import { stateDir } from './settings.mjs';
import { NODEKEY_RE } from './protocol-constants.mjs';
import { serviceOf } from './native/service.mjs';

/** 单次读取上限：4 MB，避免把大文件塞进剪贴板 / 内存。 */
const FILE_READ_MAX = 4 * 1024 * 1024;

/** RPC 请求体上限：8 MB。dsh-pocket 的所有 endpoint 都是小控制 JSON（status / 隧道开关 /
 *  自定义密码等），不存在大载荷；413 直接拒绝避免无界缓冲。 */
const POCKET_RPC_BODY_MAX = 8 * 1024 * 1024;

/** 「添加这台电脑」的二维码载荷：手机 App 扫一次即拿到内网 + 公网两套地址与密码。
 *  形如 dshpocket://add?v=1&name=Mac&lan=http%3A%2F%2F192.168.1.5%3A3081&lpin=12345678
 *       &wan=https%3A%2F%2Fpocket.example.com&wpin=87654321&tc=tcABC...
 *  wan/wpin 仅在公网隧道开启时出现；tc 是 tailcat 的直连地址（助手就绪时才有）。
 *  App 端按 lan 优先、公网兜底的顺序连接；tc 地址交给全自动建隧道流程。
 *  兼容旧码：普通 http(s) 链接 + ?token= 也能被 App 识别。 */
export function buildAddPayload({ name, lanUrl, lanPin, wanUrl, wanPin, tc }) {
  const q = new URLSearchParams();
  q.set('v', '1');
  if (name) q.set('name', String(name));
  if (lanUrl) { q.set('lan', lanUrl); if (lanPin) q.set('lpin', String(lanPin)); }
  if (wanUrl) { q.set('wan', wanUrl); if (wanPin) q.set('wpin', String(wanPin)); }
  if (tc) q.set('tc', String(tc));
  return `dshpocket://add?${q.toString()}`;
}

/** 组合二维码缓存：status 每 3 秒轮询一次，载荷不变就不重画。 */
const addQrCache = new Map();
/**
 * 上限：超出时**只淘汰最旧的一条**，不能 clear()。
 * 旧实现是 `if (size > 8) clear()`——一次抖动把整张表清空，接下来 3 秒内
 * status 轮询会把三张二维码（实测单张 3.3–5.7ms 的同步编码 CPU）全部重算一遍。
 * 语义与 lib/service.mjs 的 qrCache 对齐（那边一直是淘汰最旧）。
 */
const ADD_QR_CACHE_MAX = 8;
async function addQrCached(payload) {
  if (!payload) return null;
  if (addQrCache.has(payload)) {
    // LRU：命中即刷新位置（Map 保持插入顺序，删了再插等于挪到队尾）
    const hit = addQrCache.get(payload);
    addQrCache.delete(payload);
    addQrCache.set(payload, hit);
    return hit;
  }
  try {
    const url = await qrDataUrl(payload, { width: 260, margin: 1 });
    while (addQrCache.size >= ADD_QR_CACHE_MAX) {
      const oldest = addQrCache.keys().next().value;
      if (oldest === undefined) break;
      addQrCache.delete(oldest);
    }
    addQrCache.set(payload, url);
    return url;
  } catch { return null; }
}

/** pocket.update 的 profile 白名单：只允许字母/数字/下划线/中划线，1–64 位。
 *  profile 会拼进 `dsh plugin --profile <profile> ...` 命令；限定字符集后
 *  shell 元字符（; & | $ ` 换行等）无法进入，消除命令注入面。 */
const UPDATE_PROFILE_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/** endpoint 段字符（与 dsh-client-connection 的 ENDPOINT_SEGMENT_PATTERN 对齐）。 */
const ENDPOINT_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/;

/** fileRead 允许的根目录：候选路径必须是其中某一项的子路径，否则拒绝。
 *  roots 为已解析好的绝对路径列表；realpath 失败的路径按字面量比较（文件可能尚不存在）。
 *  用 path.relative 判定包含关系，天然挡住 ../ 逃逸与兄弟目录前缀混淆（/a/b 不算 /a/bb 内）。 */
export function isFileReadAllowed(abs, roots, { now = Date.now, realpath = realpathSync } = {}) {
  if (!abs || !Array.isArray(roots) || roots.length === 0) return false;
  // 目标文件每次实时解析：符号链接换指向后要立刻按新目标判，不能吃缓存。
  const target = resolveFileReadRealPath(path.resolve(abs), realpath);
  for (const root of roots) {
    if (typeof root !== 'string' || !root) continue;
    const base = resolveRootRealPath(path.resolve(root), now(), realpath);
    const rel = path.relative(base, target);
    const inside = rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
    if (inside) return true;
  }
  return false;
}

/** realpath 解析：已存在的路径解析符号链接，避免 link.txt 指向白名单外文件被当成内部文件。
 *  不存在时退回字面量，由后续 fs.stat 报「文件不存在」。 */
function resolveFileReadRealPath(abs, realpath = realpathSync) {
  try {
    return realpath(abs);
  } catch {
    return abs;
  }
}

/**
 * 根目录的 realpath 短缓存：工作区根很少变，同一批根在多轮轮询里不必反复同步解析。
 * 目标文件不走这里（见 isFileReadAllowed）；TTL 封住根符号链接换指向后的误放行窗口。
 */
const ROOT_REALPATH_TTL_MS = 1000;
const ROOT_REALPATH_MAX = 256;
const rootRealpathCache = new Map(); // abs -> {at, value}
function resolveRootRealPath(abs, at, realpath) {
  const hit = rootRealpathCache.get(abs);
  if (hit && at - hit.at < ROOT_REALPATH_TTL_MS) return hit.value;
  const value = resolveFileReadRealPath(abs, realpath);
  rootRealpathCache.delete(abs);
  rootRealpathCache.set(abs, { at, value });
  while (rootRealpathCache.size > ROOT_REALPATH_MAX) {
    rootRealpathCache.delete(rootRealpathCache.keys().next().value);
  }
  return value;
}

/** 收集 fileRead 允许的根目录：进程 cwd、宿主注册的工作区目录、产物中枢见过的
 *  会话工作区（extraRoots）、pocket 自己的状态/导出目录。
 *  本次请求的 cwd 只有落在上述已信任的根之内才并入——payload 由请求方自填，
 *  无条件并入等于把白名单开到文件系统根（cwd:"/" 后任意绝对路径都过 path.relative）。
 *  每条都做 realpath 归一化，再交给 isFileReadAllowed 判定。 */
export function fileReadRoots(ctx, payload, extraRoots = []) {
  const roots = [];
  // 会话工作区由产物中枢收集（summary.cwd），要并入白名单根才能预览/下载改动文件。
  for (const r of extraRoots) {
    if (typeof r === 'string' && r) roots.push(r);
  }
  roots.push(process.cwd());
  const svc = serviceOf(ctx);
  try {
    // 宿主服务名是 workspaceRegistry（与 sessions/archive 一致），不是 workspaces。
    // 用错名字会让工作区根永远为空，工作区内文件点击预览/下载被 403 path-outside-workspace。
    // Workspace.path 才是目录字段；cwd/root 只为老形状兼容。
    const ws = svc('workspaceRegistry');
    const list = typeof ws?.list === 'function' ? ws.list() : (ws?.list ?? ws);
    const arr = Array.isArray(list) ? list
      : (list && typeof list === 'object' && 'value' in list && Array.isArray(list.value) ? list.value : []);
    for (const w of arr) {
      const c = w?.path ?? w?.cwd ?? w?.root;
      if (typeof c === 'string' && c) roots.push(c);
    }
  } catch { /* 拿不到工作区注册表：只用进程 cwd 与 pocket 状态目录 */ }
  roots.push(stateDir());
  // 移动端传工作区 cwd（相对路径按它解析）。cwd 只能收窄到已信任的根内，
  // 不能反向扩大白名单；不信任时直接忽略，由上面的根负责放行。
  const cwd = typeof payload?.cwd === 'string' ? payload.cwd.trim() : '';
  if (cwd) {
    const abs = path.resolve(cwd);
    if (roots.some((root) => isFileReadAllowed(abs, [root]))) roots.push(abs);
  }
  return roots;
}

/** client-request 信封校验失败时使用的兜底 rpcId（与 dsh 内部 INVALID_REQUEST_RPC_ID 对齐）。 */
const INVALID_REQUEST_RPC_ID = 'invalid-request';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * 从 `${channel}/<endpoint>` 路径里取出 endpoint，段非法时返回 undefined。
 * 与 dsh-client-connection 的 endpointFromPath 字段对字段一致。
 */
function endpointFromPath(channel, pathname) {
  if (!pathname.startsWith(`${channel}/`)) return undefined;
  const endpoint = pathname.slice(channel.length + 1);
  if (endpoint.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || !ENDPOINT_SEGMENT_PATTERN.test(seg))) {
    return undefined;
  }
  return endpoint;
}

/** 构造 server-response JSON 串（与 dsh-client-connection 的 fullResponse 字段对齐）。 */
function serverResponseJson(rpcId, result) {
  return JSON.stringify({ type: 'server-response', rpcId, result });
}

/**
 * 旧版 dsh / 无 connection.requestRejection 时的最小信任栅栏：仅放行 loopback Host，
 * 拒 cross-site fetch 与 Origin 不匹配（与 isTrustedApiRequest 的 loopback 分支对齐）。
 * 新版 dsh 走 ctx.connection.requestRejection(req)（401/403 都在那里），本函数只是兜底。
 */
function isTrustedLoopbackRequest(req) {
  const host = req.headers?.host;
  if (!host) return false;
  const hostName = host.split(':')[0];
  if (!LOOPBACK_HOSTNAMES.has(hostName)) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}

/**
 * 把 RPC handler 包装成 fetch-shaped handler，逐分支复刻 dsh-client-connection 的
 * rpcFetchHandler：404（非 POST / 无 endpoint）、415（content-type）、400（非 JSON）、
 * gateway/bad-request（信封非法 / method 与 endpoint 不匹配）、500（handler 抛错），
 * 成功返回 server-response JSON（200）。wire 协议与原 /api 通道逐字节一致。
 */
function pocketFetchHandler(channel, handler, log) {
  return {
    async fetch(request) {
      const endpoint = endpointFromPath(channel, new URL(request.url).pathname);
      if (request.method !== 'POST' || endpoint === undefined) {
        return new Response('not found', { status: 404 });
      }
      const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
      if (mediaType !== 'application/json') {
        return new Response('content type must be application/json', { status: 415 });
      }
      let body;
      try {
        body = await request.json();
      } catch {
        return new Response('body is not JSON', { status: 400 });
      }
      // 最小信封校验（不依赖 @deepseek-ai/dsh-host-apiproxy 的 clientRequestSchema，
      // 形状稳定：{ rpcId: string, method: string, payload?: any }）。
      const rpcId = body && typeof body.rpcId === 'string' ? body.rpcId : INVALID_REQUEST_RPC_ID;
      const method = body && typeof body.method === 'string' ? body.method : null;
      if (rpcId === INVALID_REQUEST_RPC_ID || method === null) {
        return new Response(
          serverResponseJson(INVALID_REQUEST_RPC_ID, {
            ok: false,
            error: { code: 'bad-request', message: 'invalid client-request message', details: { issues: [] } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (method !== endpoint) {
        return new Response(
          serverResponseJson(rpcId, {
            ok: false,
            error: {
              code: 'bad-request',
              message: `method ${JSON.stringify(method)} does not match endpoint ${JSON.stringify(endpoint)}`,
              details: { issues: [] },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      try {
        const result = await handler(endpoint, body.payload, request.signal);
        return new Response(serverResponseJson(rpcId, result), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      } catch (err) {
        log.error?.('dsh-pocket: rpc %s failed | RPC 失败: %s', endpoint, err?.message ?? err);
        return new Response(`handler failure: ${String(err)}`, { status: 500 });
      }
    },
  };
}

/**
 * node:http 请求 → fetch-shaped handler → node:http 响应的桥接。
 * 与 dsh-client-connection 的 bridge 行为一致：
 *   - res.close 时若响应未结束 → abort（client 主动断开不再等 handler）；
 *   - 声明 content-length 超 maxBodyBytes → 413 + 销毁 socket；
 *   - 流式读取超 maxBodyBytes → 413 + 销毁 socket（防无界缓冲）；
 *   - 把请求头里 string 值原样传给 fetch handler（数组头被丢弃，与原实现一致）；
 *   - 响应 body 流式回写，遇背压等 drain / close。
 */
async function pocketHttpBridge(req, res, fetchHandler, maxBodyBytes) {
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });

  const declaredLen = req.headers['content-length'];
  if (declaredLen !== undefined && Number(declaredLen) > maxBodyBytes) {
    res.writeHead(413, { connection: 'close' });
    res.end();
    req.destroy();
    return;
  }
  const chunks = [];
  let received = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    received += chunk.length;
    if (received > maxBodyBytes) { tooLarge = true; break; }
    chunks.push(chunk);
  }
  if (tooLarge) {
    res.writeHead(413, { connection: 'close' });
    res.end();
    req.destroy();
    return;
  }

  const url = `http://${req.headers.host ?? '127.0.0.1'}${req.url}`;
  const init = {
    method: req.method ?? 'GET',
    headers: Object.fromEntries(
      Object.entries(req.headers).filter(([, v]) => typeof v === 'string'),
    ),
    signal: abort.signal,
  };
  if (chunks.length > 0) init.body = Buffer.concat(chunks);
  const request = new Request(url, init);

  const response = await fetchHandler.fetch(request);
  const headers = Object.fromEntries(response.headers.entries());
  // 不写 content-length（流式响应长度未知），交由 Node 自动分块。
  res.writeHead(response.status, headers);
  if (response.body === null) { res.end(); return; }
  for await (const chunk of response.body) {
    if (!res.write(chunk)) {
      await new Promise((resolve) => {
        const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
        res.once('drain', done);
        res.once('close', done);
      });
    }
    if (res.writableEnded) break;
  }
  res.end();
}

/**
 * 直接把 /dsh-pocket 通道挂到插件自己 inject 的 webServer 上。
 * 返回 disposer（同步或异步均可调用），返回 null 表示环境无 webServer（调用方应回退 rpc.handle）。
 *
 * 行为分支与 dsh-client-connection 的 register() /api 路由 1:1 对齐：
 *   - connection.requestRejection(req) 可用时（dsh v0.1.5-alpha.1+）→ 走它，
 *     401 unauthorized / 403 forbidden 都在那里判定（浏览器 cookie + Host/Origin 栅栏）；
 *   - 不可用时（旧版 dsh）→ 用 isTrustedLoopbackRequest 兜底，仅做 loopback 信任栅栏，
 *     浏览器 cookie 认证旧版本就没有，行为与原 rpc.handle({authority:'loopback'}) 一致；
 *   - 之后交给 pocketHttpBridge + pocketFetchHandler，复刻 /api 的 4xx/5xx/200 分支。
 */
function mountPocketWebRoute(ctx, { channel, handler, log }) {
  const webServer = ctx?.webServer;
  if (!webServer || typeof webServer.register !== 'function') return null;
  // 必须持有 connection 本体并以**方法形式**调用 requestRejection（issue #117）：
  // dsh 的 HostConnectionService.requestRejection 是类方法，内部读 this.trustedHosts /
  // this.browserAuth。先把方法抽成裸函数（`const fn = ctx.connection.requestRejection`）
  // 再调用会丢失 this → TypeError → 被下面的 catch 兜底成 403，于是**任何**请求
  // （本机、带会话 cookie 的浏览器、移动端）都被判 forbidden，设置页 status RPC 全挂
  // （用户可见症状：局域网区块一直显示「代理未就绪…」，公网隧道开启报 403）。
  // dsh 自己的 /api 路由也是以方法形式调用的（见 client-connection 的 register()）；
  // 本仓库 lib/dsh-launch-token.mjs 取 authenticatedUrl 时同样用 fn.call(ctx.connection, ...) 绑定。
  // 等价写法：requestRejection.call(ctx.connection, req)（issue #117 报告者的建议）。
  const connection = ctx?.connection;
  const fetchHandler = pocketFetchHandler(channel, handler, log);
  const route = {
    kind: 'prefix',
    path: channel,
    handler: async (req, res) => {
      let rejection;
      if (typeof connection?.requestRejection === 'function') {
        try { rejection = connection.requestRejection(req); } catch { rejection = 403; }
      } else if (!isTrustedLoopbackRequest(req)) {
        rejection = 403;
      }
      if (rejection !== undefined) {
        res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(rejection === 401 ? 'unauthorized' : 'forbidden');
        return;
      }
      await pocketHttpBridge(req, res, fetchHandler, POCKET_RPC_BODY_MAX);
    },
  };
  const registered = webServer.register(route);
  // register 可能返回 disposer、Promise<disposer> 或 undefined（仅写入路由表）。
  // 统一规整成「可幂等调用的清理函数」。
  const cleanup = typeof registered === 'function'
    ? () => { try { registered(); } catch { /* 已清理 */ } }
    : (registered && typeof registered.then === 'function')
      ? (() => { let done = false; return async () => { if (done) return; done = true; try { const d = await registered; if (typeof d === 'function') d(); } catch { /* 已清理 */ } }; })()
      : () => {};
  return cleanup;
}

function ok(value) {
  return { ok: true, value };
}

/**
 * 构造符合 DSH rpcErrorSchema 的错误（按 code 的 discriminated union，
 * details 必填且分分支定形；'internal' 不在合法 code 集合里）。
 */
function fail(code, message) {
  if (code === 'cancelled') return { ok: false, error: { code: 'cancelled', message, details: {} } };
  // 其余一律归入 bad-request（issues 是自由数组）
  return { ok: false, error: { code: 'bad-request', message, details: { issues: [{ message }] } } };
}

/** 各平台停止 dsh web 进程的命令（Windows 没有 lsof/kill）。 */
export function killHint(port) {
  if (process.platform === 'win32') {
    return `netstat -ano | findstr :${port}（找 LISTENING 的 PID）→ taskkill /PID <PID> /F`;
  }
  return `lsof -ti :${port} | xargs kill -9`;
}

/** 注册 /dsh-pocket 逻辑通道（仅本机 loopback 可调）。
 * 优先直接挂到本插件 inject 的 webServer 上（dsh v0.1.5-alpha.1+ 兼容路径），
 * 不可用时回退 ctx.connection.rpc.handle（旧版 dsh 兼容路径）。
 * wire 协议两条路径完全一致：client-request → handler → server-response。 */
export function installPocketRpc(ctx, { service, log = console, desktop = false, runUpdate = null, restart = null, restartNotice = null, getToken = null, getLanToken = null, refreshLanToken = null, getLanAuthEnabled = null, setLanAuthEnabled = null, getLanEnabled = null, setLanEnabled = null, getMobileRightbarEnabled = null, setMobileRightbarEnabled = null, getNotifyEnabled = null, setNotifyEnabled = null, getNotifyKinds = null, setNotifyKind = null, getLanIpOverride = null, setLanIpOverride = null, getPinCustom = null, setCustomPin = null, getProxyPort = null, setProxyPort = null, getTunnelConfig = null, setTunnelConfig = null, resetPocket = null, tailcatSetEnabled = null, tailcatEnroll = null, tailcatPair = null, tailcatRevoke = null, getTailcatAllowed = null }) {
  const pocketRpcHandler = async (endpoint, payload = {}, signal) => {
    if (signal?.aborted) return fail('cancelled', 'The request was cancelled.');

    // status 响应：服务状态 + 重启提示 + 停止命令 + 桌面端标志 + 密码存在标记 + 局域网密码开关。
    // 明文 PIN 与组合二维码不在此下发：需显式调 revealPin / addQr（安全修复 P0）。
    // payload.skipRestartNotice：移动端启动探测只读 mobileRightbarEnabled，必须跳过
    // 一次性读取——restartNotice 底层 consumeRestartNotice 会删除 restarted.json。
    // 窄屏下探测先于设置页挂载会把标记吃掉，横幅与 2 秒自动刷新再也不触发（H-12）。
    const statusPayload = async (payload = {}) => {
      let notice = null;
      if (payload?.skipRestartNotice !== true) {
        try { notice = (await restartNotice?.()) ?? null; } catch { notice = null; }
      }
      const s = await service.status();
      return ok({
        ...redactStatus(s),
        desktop,
        restartNotice: notice,
        killHint: killHint(s.dshPort ?? DEFAULT_UPSTREAM.port),
        tokenSet: !!(getToken?.()),
        lanTokenSet: !!(getLanToken?.()),
        lanAuthEnabled: getLanAuthEnabled?.() ?? true,
        lanEnabled: getLanEnabled?.() ?? true,
        mobileRightbarEnabled: getMobileRightbarEnabled?.() ?? true,
        notifyEnabled: getNotifyEnabled?.() ?? true,
        notifyKinds: getNotifyKinds?.() ?? null,
        publicPinCustom: getPinCustom?.('public') ?? false,
        lanPinCustom: getPinCustom?.('lan') ?? false,
        tunnelConfig: getTunnelConfig?.() ?? { mode: 'self', relayUrl: '', relaySecretSet: false, relayInstanceId: '' },
        proxyPortSetting: getProxyPort?.() ?? null,
      });
    };

    // 「添加这台电脑」组合二维码：内网 + 公网（隧道开启时）一次配齐。
    // 按需生成，不再随 status 每 3 秒轮询下发明文 PIN（安全修复 P0）。
    const addQrPayload = async () => {
      const s = await service.status();
      const lanUrl = s.lanUrl ?? null;
      const wanUrl = s.tunnelUrl ?? null;
      const tc = s.tailcat?.address ?? null;
      const payload = lanUrl || wanUrl || tc
        ? buildAddPayload({
          name: os.hostname(),
          lanUrl,
          lanPin: getLanToken?.() ?? null,
          wanUrl,
          wanPin: getToken?.() ?? null,
          tc,
        })
        : null;
      return { addPayload: payload, addQr: await addQrCached(payload) };
    };

    try {
      if (endpoint === POCKET_ENDPOINTS.status) {
        return await statusPayload(payload);
      }
      if (endpoint === POCKET_ENDPOINTS.revealPin) {
        // 按类型返回明文 PIN。调用方必须已通过 RPC 鉴权栅栏（与 status 同源）。
        const which = payload?.which === 'public' || payload?.which === 'lan' ? payload.which : null;
        if (!which) return fail('bad-request', '未知密码类型 | unknown PIN kind');
        const pin = which === 'public' ? getToken?.() : getLanToken?.();
        if (!pin) return fail('bad-request', '密码不可用 | PIN unavailable');
        return ok({ pin });
      }
      if (endpoint === POCKET_ENDPOINTS.addQr) {
        return ok(await addQrPayload());
      }
      if (endpoint === POCKET_ENDPOINTS.tailcatSetEnabled) {
        // 开关直连隧道。关掉停进程但保留白名单，再打开不用重新配对。
        const next = tailcatSetEnabled?.(payload?.on === true);
        if (next === undefined || next === null) return fail('bad-request', '直连隧道不可用 | direct tunnel unavailable');
        return ok({ enabled: next });
      }
      if (endpoint === POCKET_ENDPOINTS.tailcatEnroll) {
        // 全自动配对：手机经已认证的 lan/wan 通道报 nodekey，这里加白名单并回 tc 地址。
        // nodekey 在入口校验（与电脑白名单同一判据），非法值不进会话层。
        const nodekey = payload?.nodekey;
        if (typeof nodekey !== 'string' || !NODEKEY_RE.test(nodekey)) {
          return fail('bad-request', '非法的设备公钥 | invalid node key');
        }
        const result = await tailcatEnroll?.(nodekey);
        if (!result?.address) return fail('bad-request', '配对没完成（助手未就绪）| enrollment unavailable');
        return ok({ address: result.address, port: result.port });
      }
      if (endpoint === POCKET_ENDPOINTS.tailcatPair) {
        // 开一个配对窗口，把地址与一次性证明交给设置页生成二维码。
        // 窗口只在内存里活两分钟，助手那边自己过期。
        const window = await tailcatPair?.();
        if (!window) return fail('bad-request', '配对窗口没能打开（助手未就绪）| pairing window unavailable');
        return ok({
          address: window.address,
          port: window.port,
          key: window.key,
          proof: window.proof,
          expiresAt: window.expiresAt,
        });
      }
      if (endpoint === POCKET_ENDPOINTS.tailcatRevoke) {
        // 吊销：清空白名单（或只删指定的那台手机）。助手会整体重启节点。
        const keep = Array.isArray(payload?.keep) ? payload.keep : [];
        const allowed = tailcatRevoke?.(keep);
        if (allowed === undefined || allowed === null) return fail('bad-request', '直连隧道不可用 | direct tunnel unavailable');
        return ok({ paired: allowed.length });
      }
      if (endpoint === POCKET_ENDPOINTS.lanTokenRefresh) {
        const fresh = refreshLanToken?.() ?? null;
        if (!fresh) return fail('bad-request', '局域网密码刷新不可用 | LAN PIN refresh unavailable');
        return ok({ lanToken: fresh });
      }
      if (endpoint === POCKET_ENDPOINTS.lanAuthSetEnabled) {
        const enabled = setLanAuthEnabled?.(payload?.on === true);
        if (enabled === undefined || enabled === null) return fail('bad-request', '局域网密码开关不可用 | LAN PIN switch unavailable');
        return ok({ lanAuthEnabled: enabled });
      }
      if (endpoint === POCKET_ENDPOINTS.lanSetEnabled) {
        const enabled = setLanEnabled?.(payload?.on === true);
        if (enabled === undefined || enabled === null) return fail('bad-request', '局域网访问开关不可用 | LAN access switch unavailable');
        return ok({ lanEnabled: enabled });
      }
      if (endpoint === POCKET_ENDPOINTS.mobileRightbarSetEnabled) {
        const enabled = setMobileRightbarEnabled?.(payload?.on === true);
        if (enabled === undefined || enabled === null) return fail('bad-request', '手机端右边栏开关不可用 | mobile right sidebar switch unavailable');
        return ok({ mobileRightbarEnabled: enabled });
      }
      if (endpoint === POCKET_ENDPOINTS.notifySetEnabled) {
        const enabled = setNotifyEnabled?.(payload?.on === true);
        if (enabled === undefined || enabled === null) return fail('bad-request', '任务通知开关不可用 | task notification switch unavailable');
        return ok({ notifyEnabled: enabled });
      }
      // 逐类型开关：按事件类型单独关掉某一类（设置页「按事件类型」那一组）
      if (endpoint === POCKET_ENDPOINTS.notifySetKind) {
        const changed = setNotifyKind?.(payload?.kind, payload?.on === true);
        if (changed === undefined || changed === null) return fail('bad-request', '事件类型开关不可用 | notification kind switch unavailable');
        return ok({ kind: payload?.kind, on: changed });
      }
      if (endpoint === POCKET_ENDPOINTS.lanSetOverride) {
        // 返回完整 status：前端 setStatus(await call(...)) 直接替换 status 对象，
        // 若只返回 { lanIpOverride } 会丢掉 accessToken/lanToken/tunnelUrl 等字段，
        // 且 lanUrl/二维码不会随新 IP 刷新（PR #47 的客户端写法依赖完整 status）。
        try {
          const ip = setLanIpOverride?.(payload?.ip ?? '');
          if (ip === undefined || ip === null) return fail('bad-request', '局域网地址设置不可用 | LAN address setting unavailable');
          return await statusPayload();
        } catch (err) {
          return fail('bad-request', err?.message ?? String(err));
        }
      }
      if (endpoint === POCKET_ENDPOINTS.pinSetCustom) {
        const which = payload?.which === 'public' || payload?.which === 'lan' ? payload.which : null;
        if (!which) return fail('bad-request', '未知密码类型 | unknown PIN kind');
        try {
          const pin = setCustomPin?.(which, payload?.value);
          if (!pin) return fail('bad-request', '自定义密码不可用 | custom PIN unavailable');
          return ok({ which, pin, custom: true });
        } catch (err) {
          return fail('bad-request', err?.message ?? String(err));
        }
      }
      if (endpoint === POCKET_ENDPOINTS.tunnelSetConfig) {
        // 隧道配置：{ relayUrl, relaySecret }——秘密（relaySecret）只写不读，
        // 留空表示保持不变（undefined 不覆盖）；返回完整 status 供前端直接替换。
        if (!setTunnelConfig) return fail('bad-request', '隧道配置不可用 | tunnel config unavailable');
        try {
          setTunnelConfig({
            relayUrl: payload?.relayUrl,
            relaySecret: payload?.relaySecret,
          });
          return await statusPayload();
        } catch (err) {
          return fail('bad-request', err?.message ?? String(err));
        }
      }
      if (endpoint === POCKET_ENDPOINTS.proxyPortSet) {
        // 代理端口（issue #70）：1-65535 持久化到 settings.proxyPort，0/空 = 回退 DEFAULT_PROXY_PORT。
        // 端口在宿主启动时绑定，改完必须重启 dsh web 才生效 —— 这里只回写设置并告知需要重启。
        try {
          const saved = setProxyPort?.(payload?.port);
          if (saved === undefined || saved === null) {
        return fail('bad-request', '这个端口被 DSH 自己占了，换一个 | that port is used by DSH itself');
      }
          const live = (await service.status())?.proxyPort ?? null;
          return ok({ proxyPort: saved || DEFAULT_PROXY_PORT, live, needsRestart: (saved || DEFAULT_PROXY_PORT) !== live });
        } catch (err) {
          return fail('bad-request', err?.message ?? String(err));
        }
      }
      if (endpoint === POCKET_ENDPOINTS.pocketReset) {
        // 恢复出厂设置：必须显式确认（payload.confirm === true），先停隧道再清空设置与密码，
        // 返回完整 status 供前端直接替换（旧密码立即作废，手机需重新输入）。
        if (payload?.confirm !== true) {
          return fail('bad-request', '恢复出厂设置需要确认 | factory reset requires confirmation');
        }
        if (!resetPocket) return fail('bad-request', '恢复出厂设置不可用 | factory reset unavailable');
        try {
          service.stopTunnel();
          resetPocket();
          return await statusPayload();
        } catch (err) {
          return fail('bad-request', err?.message ?? String(err));
        }
      }
      if (endpoint === POCKET_ENDPOINTS.tunnelStart) {
        // 安全免责声明（issue #31）：每次开启公网都必须先确认（前端弹框勾选）。
        // 服务端强制校验，防止绕过前端直接调 RPC。
        if (payload?.disclaimer !== true) {
          return fail('bad-request', '开启公网前请先阅读并勾选安全免责声明 | please accept the security disclaimer before enabling public access');
        }
        await service.startTunnel();
        return await statusPayload();
      }
      if (endpoint === POCKET_ENDPOINTS.tunnelStop) {
        service.stopTunnel();
        return await statusPayload();
      }
      if (endpoint === POCKET_ENDPOINTS.version) {
        return ok({ current: runUpdate?.currentVersion?.() ?? null, loaded: runUpdate?.loadedVersion?.() ?? null });
      }
      if (endpoint === POCKET_ENDPOINTS.fileRead) {
        // 移动端「复制文件内容」（issue #17）：手机点复制按钮 → 主机读文件正文返回。
        // 路径三种形态：绝对路径 / ~/ 展开 HOME / 相对「客户端 cwd 或进程 cwd」。
        // 白名单（安全修复）：只允许 DSH 工作区、进程 cwd、宿主注册工作区与 pocket
        // 状态目录内的文件；realpath 解析符号链接，挡住 ../ 逃逸与 symlink 越界。
        const raw = String(payload?.path ?? '').trim();
        if (!raw) return fail('bad-request', '缺少文件路径 | missing path');
        let abs;
        try {
          if (/^~[/\\]?/.test(raw)) {
            abs = path.resolve(os.homedir(), raw.replace(/^~[/\\]?/, ''));
          } else if (path.isAbsolute(raw)) {
            abs = path.resolve(raw);
          } else {
            const base = typeof payload?.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
            abs = path.resolve(base, raw);
          }
        } catch {
          return fail('bad-request', '路径非法 | invalid path');
        }
        if (!isFileReadAllowed(abs, fileReadRoots(ctx, payload))) {
          return fail('bad-request', `路径超出允许的工作区范围：${abs} | path outside allowed workspace`);
        }
        let stat;
        try {
          stat = await fs.stat(abs);
        } catch {
          return fail('bad-request', `文件不存在：${abs} | file not found`);
        }
        if (stat.isDirectory()) return fail('bad-request', '这是目录，不是文件 | it is a directory');
        if (stat.size > FILE_READ_MAX) {
          return fail('bad-request', `文件过大（${(stat.size / 1024 / 1024).toFixed(1)} MB），无法复制 | file too large`);
        }
        let buf;
        try {
          buf = await fs.readFile(abs);
        } catch (err) {
          return fail('bad-request', `读取失败：${err?.message ?? String(err)} | read failed`);
        }
        // 二进制检测：前 8KB 含 NUL 字节即视为二进制，文本复制无意义。
        if (buf.subarray(0, 8192).includes(0)) {
          return fail('bad-request', '二进制文件，无法复制文本 | binary file');
        }
        return ok({ content: buf.toString('utf8'), path: abs, size: stat.size });
      }
      if (endpoint === POCKET_ENDPOINTS.update) {
        // 桌面端：更新由 DSH Desktop 管理，这里关闭（不删除，仅禁用）
        if (desktop) return fail('bad-request', '桌面版更新由 DSH Desktop 管理，已在此环境停用 | updates are managed by DSH Desktop here');
        if (!runUpdate) return fail('bad-request', '更新不可用 | update unavailable');
        const profile = payload?.profile ?? 'web';
        // profile 拼进 dsh plugin --profile <profile> 更新命令，必须过白名单
        // （安全修复：含 shell 元字符的 profile 可注入命令）。
        if (typeof profile !== 'string' || !UPDATE_PROFILE_RE.test(profile)) {
          return fail('bad-request', '非法的 profile 名称 | invalid profile name');
        }
        const result = await runUpdate.perform(profile);
        // 更新成功 → 自动重启生效（用户只点一次；helper 拉起失败则保持现状，可手动重启）
        if (result?.ok && restart) {
          const rr = restart();
          result.autoRestart = rr?.helperPid != null;
        }
        return ok(result);
      }
      if (endpoint === POCKET_ENDPOINTS.restart) {
        // 桌面端：重启由 DSH Desktop 管理，这里关闭（不删除，仅禁用）
        if (desktop) return fail('bad-request', '桌面版重启由 DSH Desktop 管理，已在此环境停用 | restart is managed by DSH Desktop here');
        if (!restart) return fail('bad-request', '重启不可用 | restart unavailable');
        const result = restart();
        // 重启拉起失败（helper 都没 spawn 出来）→ 如实报错，别让 UI 误报成功
        if (!result || result.helperPid == null) {
          return fail('bad-request', `重启失败：${result?.error ?? '未知'} | restart failed`);
        }
        const dshPort = service.dshPort ?? DEFAULT_UPSTREAM.port;
        return ok({ ...result, hint: `重启后进程在后台运行；如需停止：${killHint(dshPort)}` });
      }
      return fail('bad-request', `Unknown endpoint: ${endpoint}`);
    } catch (err) {
      log.error?.('dsh-pocket: rpc %s failed | RPC 失败: %s', endpoint, err?.message ?? err);
      return fail('bad-request', err?.message ?? String(err));
    }
  };

  // 优先路径：直接挂到本插件 inject 的 webServer 上（dsh v0.1.5-alpha.1+）。
  // 该路径下 ctx.connection 仅用于 requestRejection（401/403 完整栅栏），即使
  // client-connection 已不再 inject webServer，本插件自己 inject 的 webServer 也照常工作。
  const directMount = mountPocketWebRoute(ctx, { channel: POCKET_RPC_CHANNEL, handler: pocketRpcHandler, log });
  if (directMount) return directMount;

  // 回退路径：旧版 dsh（无 webServer 服务，如 headless / 测试 fixture）走 rpc.handle。
  // { authority: 'loopback' } 旧版用、新版 Connection 从未消费，保留向后兼容。
  if (!ctx?.connection?.rpc?.handle) {
    log.warn?.('dsh-pocket: DSH Host Connection RPC unavailable — settings tab disabled | 无 Connection RPC，设置页不可用');
    return () => {};
  }
  return ctx.connection.rpc.handle(POCKET_RPC_CHANNEL, pocketRpcHandler, { authority: 'loopback' });
}
