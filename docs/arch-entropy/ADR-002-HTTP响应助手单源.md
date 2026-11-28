# ADR-002 · HTTP JSON 响应助手单源

- 日期：2026-11-28
- 状态：已确认（round 2）
- 性质：跨轮不可逆决策。后续轮次照此执行；改它要重新出 ADR。

## 决策

本地端点的「写 JSON 响应头 + 序列化 body」助手唯一实现是 `lib/http-json.mjs` 导出的 `sendJson(res, status, body)`。所有返回 JSON 的本地 HTTP 端点必须 import 它，不得各自复制函数体。

函数体固定为：`res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'})` 后 `res.end(JSON.stringify(body))`。

## 理由

round 0 侦察与 round 2 复核实测：`lib/archive.mjs`、`lib/native-new-session.mjs`、`lib/native/attachment.mjs`、`lib/native/cancel.mjs`、`lib/native/queue.mjs`、`lib/native/send.mjs` 六处的 `sendJson(res, status, body)` 函数体完全一致，无测试直接引用内部函数。核验口径：逐字提取大括号配平的函数体、去掉 `export` 前缀后逐字节比对；再去空白规范化后 MD5 为 `39602f56fe2fe11cf6c1eed61b37e7d9`（`res.writeHead(...);res.end(JSON.stringify(body));`，空白不参与）。这是复制粘贴式重复（P1），任一处修改（如加安全头、改 content-type）都要改六处，漏改即行为分叉。

## 边界

- `lib/notify.mjs:443` 的 `sendJson(code, obj)` 与 `lib/relay-client.mjs:293` 的 `sendJson(type, id, obj)` 是不同签名、不同用途（分别写 SSE 与隧道帧），不属于本决策，保持独立。
- 生成代码、公开 API、DB schema 均不涉及。
- 迁移必须覆盖全部六个调用方；只建模块不迁移算失败。

## 后果与防回归

- 新增守卫 `test/guards/http-json-single-source.test.js`：断言六个文件不再各自定义 `function sendJson`，且都 import `lib/http-json.mjs`。
- 后续新增本地 JSON 端点一律复用该助手。
