// 直连隧道（tailcat）的落脚代理：把隧道里进来的请求打上「这是隧道」的标记，再转给本机代理。
//
// 为什么不能直接让助手连代理端口：助手在本机回环上，转进来的请求源地址是 127.0.0.1。
// 代理判「要不要密码」时会看来源与 Host，于是已配对的手机只要写 `Host: 127.0.0.1`，
// 就会被当成电脑自己的浏览器——局域网密码关着时就是一条零认证通道。所以这里做与
// 公网入口那条路同一件事：由代理自己写入一个「我是被隧道转发进来的」信号头，
// 代理见到它就按公网处理。
//
// 头必须由这里覆盖写入：先删掉客户端自带的同名副本（大小写不敏感、数组形态也删干净），
// 再写自己的值。只写不删等于让手机自己声明「我是本机」。
//
// 只绑 127.0.0.1：连进来的只有本进程内的隧道助手，不对外多开一个口。
// 鉴权不在这里做（助手有白名单、代理有密码），这条路的职责只有「打标记 + 转发」。
//
// 升级请求（手机端 WebSocket）必须原样穿过去：握手头要连 `connection` / `upgrade`
// 一起带给上游，所以升级这条自己拼请求行，不套 HTTP 转发那份逐跳头过滤。
import http from 'node:http';
import net from 'node:net';

import { TAILCAT_CLIENT_HEADER, TAILCAT_IDENTITY_RE, TAILCAT_VIA_HEADER, VIA_TAILCAT } from './proxy.mjs';
import { HOP_BY_HOP as RELAY_HOP_BY_HOP } from './relay-headers.mjs';

const UPSTREAM_HOST = '127.0.0.1';

// 权威名单来自 relay-headers.mjs；这里只加本站转发要丢的 content-length。
const HOP_BY_HOP = new Set([...RELAY_HOP_BY_HOP, 'content-length']);

/**
 * 删掉客户端自带的来源头：隧道标记、限速身份头，以及所有 cf-* 头。
 * cf-* 是 relay 从回环权威注入的，隧道这条路不经过 relay，客户端带来的都是伪造值。
 */
function stripClientSourceHeaders(headers) {
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (lower === TAILCAT_VIA_HEADER || lower === TAILCAT_CLIENT_HEADER || lower.startsWith('cf-')) delete headers[key];
  }
}

/**
 * 造一个落脚代理。
 *
 * @param {object} options
 * @param {() => number} options.upstreamPort 本机代理端口（每次请求现读，允许变化）
 * @param {() => string} [options.tailcatIdentity] 服务端派生的限速身份头值（每次请求现读）
 * @param {(message: string) => void} [options.log]
 */
export function createTailcatForwarder(options) {
  const upstreamPort = options.upstreamPort;
  /** 身份头只写服务端派生且格式正确的值；其余情况不写，代理按 untrusted 单桶处理。 */
  const identityOf = () => {
    const value = typeof options.tailcatIdentity === 'function' ? String(options.tailcatIdentity() ?? '') : '';
    return TAILCAT_IDENTITY_RE.test(value) ? value : '';
  };
  // DSH 宿主传的是 console 风格对象（info/warn/error），测试传函数；两者都要能记日志。
  // 曾因把对象当 log(...) 调用，转发出错就抛 TypeError 打挂整个 host。
  const rawLog = options.log || (() => {});
  const log = typeof rawLog === 'function'
    ? rawLog
    : (...args) => (rawLog.info ?? rawLog.log).call(rawLog, ...args);
  let server = null;
  let port = 0;
  let starting = null;
  const live = new Set();

  const upstreamOf = () => `${UPSTREAM_HOST}:${Number(upstreamPort())}`;

  /** 转发用的头：删掉客户端自带的来源头，写自己的标记与配对身份。 */
  function forwardedHeaders(incoming) {
    const headers = { ...(incoming || {}) };
    stripClientSourceHeaders(headers);
    // 保留手机端原始 Host（代理按 Host 判定归属），缺省回退本地上游。
    if (!headers.host) headers.host = upstreamOf();
    headers[TAILCAT_VIA_HEADER] = VIA_TAILCAT;
    const identity = identityOf();
    if (identity) headers[TAILCAT_CLIENT_HEADER] = identity;
    return headers;
  }

  function forwardRequest(req, res) {
    const up = http.request(
      {
        hostname: UPSTREAM_HOST,
        port: Number(upstreamPort()),
        method: req.method,
        path: req.url,
        headers: forwardedHeaders(req.headers),
      },
      (ures) => {
        const out = {};
        for (const [key, value] of Object.entries(ures.headers)) {
          // `content-length` 不是逐跳头，照原样转出去：丢了它每一发响应都退化成 chunked，
          // 手机侧判断「这份文件收完了没有」就没了依据。
          if (!HOP_BY_HOP.has(key) || key === 'content-length') out[key] = value;
        }
        res.writeHead(ures.statusCode, out);
        // 流的第一段（响应头）立刻走：等工作攒满一个段会把「流建好了」拖到十几秒之后。
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
        ures.pipe(res);
      },
    );
    up.on('error', (error) => {
      log(`隧道转发失败：${error.message}`);
      try {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(`upstream error: ${error.message}`);
      } catch { /* 手机侧已经断开 */ }
    });
    // 手机走了就把上游这条请求一起拆掉，否则宿主那边的流订阅永远等不到收尾。
    res.on('close', () => {
      if (res.writableEnded) return;
      try { up.destroy(); } catch { /* 已经断开 */ }
    });
    if (req.method === 'GET' || req.method === 'HEAD') up.end();
    else req.pipe(up);
  }

  /**
   * 升级请求的原始头：按 `rawHeaders` 逐条搬，换掉 Host，重建标记、身份头，
   * 并剥掉客户端自带的 cf-*（握手也是一次密码尝试，同样不能换桶）。
   *
   * 不能走 `forwardedHeaders`：那份要滤掉 `connection` / `upgrade`，而握手恰恰靠这两条。
   */
  function upgradeHead(req) {
    const replace = new Set(['host', TAILCAT_VIA_HEADER, TAILCAT_CLIENT_HEADER]);
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let at = 0; at + 1 < req.rawHeaders.length; at += 2) {
      const lower = String(req.rawHeaders[at]).toLowerCase();
      if (replace.has(lower) || lower.startsWith('cf-')) continue;
      lines.push(`${req.rawHeaders[at]}: ${req.rawHeaders[at + 1]}`);
    }
    lines.push(`Host: ${upstreamOf()}`);
    lines.push(`${TAILCAT_VIA_HEADER}: ${VIA_TAILCAT}`);
    const identity = identityOf();
    if (identity) lines.push(`${TAILCAT_CLIENT_HEADER}: ${identity}`);
    // 头是按字节传的，Node 的 rawHeaders 就是 latin1 解出来的，按同一个编码写回。
    return Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1');
  }

  function forwardUpgrade(req, socket, head) {
    const upstream = net.connect({ host: UPSTREAM_HOST, port: Number(upstreamPort()) });
    live.add(socket);
    live.add(upstream);
    const drop = () => {
      live.delete(socket);
      live.delete(upstream);
      socket.destroy();
      upstream.destroy();
    };
    socket.on('error', drop);
    upstream.on('error', drop);
    socket.on('close', drop);
    upstream.on('close', drop);
    upstream.on('connect', () => {
      upstream.write(upgradeHead(req));
      if (head && head.length > 0) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
  }

  return {
    /**
     * 把回环端口开起来，拿到端口之后才算成；失败回 0。
     *
     * 异步与成对取值器都是必须的：`listen(0)` 之后 `address()` 要等 `listening` 才有值，
     * 同步读回来恒是 null——助手于是拿到端口 0，整条通道静默不可用。
     */
    start() {
      if (starting) return starting;
      server = http.createServer(forwardRequest);
      server.on('upgrade', forwardUpgrade);
      server.on('error', (error) => {
        log(`隧道落脚代理没有开起来：${error && error.message ? error.message : error}`);
      });
      starting = new Promise((resolve) => {
        try {
          server.listen(0, UPSTREAM_HOST, () => {
            // 这条监听不该把进程钉住：它只是个转发口。
            server.unref?.();
            const address = server.address();
            port = address && typeof address === 'object' ? address.port : 0;
            resolve(port);
          });
        } catch (error) {
          log(`隧道落脚代理监听失败：${error && error.message ? error.message : error}`);
          resolve(0);
        }
      });
      return starting;
    },
    port: () => port,
    close() {
      for (const socket of live) socket.destroy();
      live.clear();
      if (server) {
        try { server.close(); } catch { /* 已经关了 */ }
      }
      server = null;
      port = 0;
      starting = null;
    },
  };
}
