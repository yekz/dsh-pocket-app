// 本地页（tauri://localhost）访问插件 AG-UI 端点的 fetch 替身。
// 本地页与插件端点跨站，插件无 CORS 头；会话快照早已走「Rust ureq 带 token
// 服务端取数 + Channel 推送」的范式，这里照搬：POST 经 invoke 转发，SSE 字节
// 由 Channel 逐块回流，前端拼成 Response 交给 HttpAgent。
// 纯函数与拼装逻辑放本文件，便于 node:test 直接测（浏览器侧只做注入）。

const AGUI_PREFIX = '/__dsh-pocket/agui/';

/**
 * 从绝对 URL 取出 AG-UI 路径（丢掉 host 与 token query）。
 * 只放行 /__dsh-pocket/agui/*，杜绝被当成任意 URL 代理。
 */
export function aguiPathOf(url) {
  let pathname;
  try {
    pathname = new URL(String(url)).pathname;
  } catch {
    throw new Error(`ipc-fetch: URL 非法，不允许转发：${url}`);
  }
  if (!pathname.startsWith(AGUI_PREFIX)) {
    throw new Error(`ipc-fetch: 路径不在 AG-UI 白名单，不允许转发：${pathname}`);
  }
  return pathname;
}

/** Channel 送来的字节可能是 ArrayBuffer / Uint8Array / 字符串，归一成 Uint8Array。 */
export function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data && typeof data === 'object' && 'buffer' in data && data.buffer instanceof ArrayBuffer) {
    return new Uint8Array(data.buffer, data.byteOffset ?? 0, data.byteLength ?? undefined);
  }
  return new Uint8Array(0);
}

/**
 * 造一个可注入 HttpAgent 的 fetch：
 *   (url, init) => Promise<Response>
 * machineId 可为字符串或函数（切机器时动态取当前选中 id）。
 */
export function createIpcFetch({ invoke, Channel, machineId, sessionId, log }) {
  const resolveId = typeof machineId === 'function' ? machineId : () => machineId;
  const resolveSession = typeof sessionId === 'function' ? sessionId : () => sessionId;
  // release WebView 吞 console（Logger.shouldLog()=BuildConfig.DEBUG=false），
  // 真机上「点了发送没回复」必须靠 log 回调把关键节点写到 Rust 的日志页。
  // log 回调签名为 (level, message)，level ∈ info|warn|error，与 Rust native_log
  // 和 Kotlin LogView 同口径。没有 log 时降级到对应等级的 console 方法。
  const emit = typeof log === 'function'
    ? log
    : (level, msg) => {
        try {
          const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.info;
          (fn ?? console.log).call(console, msg);
        } catch { /* 忽略 */ }
      };
  if (typeof invoke !== 'function' || typeof Channel !== 'function') {
    throw new Error('ipc-fetch: 需要 Tauri 的 invoke 与 Channel');
  }

  return async function ipcFetch(url, init = {}) {
    const path = aguiPathOf(url);
    const id = resolveId();
    emit('info', `ipc-fetch: 请求 ${path} machineId=${id || '(空)'} sessionId=${resolveSession() || '(空)'}`);

    if (!id) {
      emit('error', 'ipc-fetch: 没有选中的电脑（machineId 为空），请求无法转发——顶栏/会话绑定可能没同步到原生页');
      throw new Error('ipc-fetch: 没有选中的电脑，无法转发 AG-UI 请求');
    }

    // HttpAgent 只发 AG-UI 标准 RunAgentInput（threadId/messages），不带 DSH 会话 id。
    // 端点要靠 sessionId 去 agents.resume 并把助手流归属到本会话，这里补上。
    // 失败时宁可转发空 sessionId 让端点报清楚，也不静默丢字段。
    let body = typeof init.body === 'string' ? init.body : init.body == null ? '' : String(init.body);
    try {
      const sid = resolveSession();
      if (sid) {
        const parsed = body ? JSON.parse(body) : {};
        parsed.sessionId = sid;
        body = JSON.stringify(parsed);
      }
    } catch (err) {
      throw new Error(`ipc-fetch: 无法给 AG-UI 请求注入 sessionId：${err?.message ?? err}`);
    }

    let controller;
    const stream = new ReadableStream({
      start(c) {
        controller = c;
      },
      cancel() {
        // 前端主动取消（比如用户停发）。Rust 侧 on_chunk.send 失败会感知到断开。
        controller = null;
      },
    });

    // Channel 先建、回调先挂，再 invoke——Rust 可能在命令返回前就推来第一批字节。
    let firstChunk = true;
    const channel = new Channel((message) => {
      if (!controller) return;
      const bytes = toBytes(message?.data);
      if (bytes.length) {
        if (firstChunk) {
          emit('info', `ipc-fetch: pocket_fetch_stream 回传首批 ${bytes.length} 字节`);
          firstChunk = false;
        }
        controller.enqueue(bytes);
      }
    });

    emit('info', `ipc-fetch: invoke pocket_fetch_stream id=${id} path=${path}`);
    void Promise.resolve()
      .then(() => invoke('pocket_fetch_stream', { id, path, body, onChunk: channel }))
      .then(() => {
        emit('info', `ipc-fetch: pocket_fetch_stream 返回，共${firstChunk ? '0' : '若干'}批字节，关闭流`);
        if (controller) {
          controller.close();
          controller = null;
        }
      })
      .catch((err) => {
        emit('error', `ipc-fetch: pocket_fetch_stream 失败：${err?.message ?? err}`);
        if (controller) {
          controller.error(err);
          controller = null;
        }
      });

    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
    });
  };
}
