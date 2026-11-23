// DSH web 的启动 token：取法随宿主版本分化。
//
// DSH ≤ 0.2.2-rc.1 把 token 放在 connection.authenticatedUrl() 里。
// DSH ≥ 0.2.2-rc.2 把默认 Token 登录搬进 dsh-host-authentication-token，
// Connection 删掉 authenticatedUrl / browserAuth / requestRejection。token 只能
// 经 webserver/entry-url 事件读取：Token provider 在该事件上贡献带 ?token= 的入口。
// 这条路径与 dsh-client-remote-connection 的 loginUrl() 同一语义。
//
// 取不到就回空串：代理会按未握手处理，让上游给出自己的登录页，不伪造凭据。

/**
 * @param {object} ctx - 插件上下文，inject 至少含 connection / webServer
 * @param {number} dshPort - dsh web 实际监听端口
 * @returns {string} 启动 token，取不到返回空串
 */
export function dshLaunchTokenOf(ctx, dshPort) {
  const base = `http://127.0.0.1:${dshPort}`;

  try {
    const webServer = ctx?.webServer;
    if (webServer && typeof ctx?.emit === 'function') {
      const entries = [];
      ctx.emit(webServer, 'webserver/entry-url', base, entries);
      const root = new URL(base);
      for (const entry of entries) {
        let url;
        try { url = new URL(entry?.url); } catch { continue; }
        if (url.origin !== root.origin || url.pathname !== root.pathname) continue;
        const tokens = url.searchParams.getAll('token');
        if (tokens.length === 1 && tokens[0]) return tokens[0];
      }
    }
  } catch {
    // 老宿主可能不派发该事件；继续走 authenticatedUrl 兼容路径。
  }

  try {
    const fn = ctx?.connection?.authenticatedUrl;
    if (typeof fn !== 'function') return '';
    const url = new URL(fn.call(ctx.connection, base));
    return url.searchParams.get('token') ?? '';
  } catch {
    return '';
  }
}
