// 本地端点 JSON 响应的唯一实现，所有返回 JSON 的本地 HTTP 端点都必须 import 它，事实见 docs/arch-entropy/ADR-002-HTTP响应助手单源.md。

export function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}
