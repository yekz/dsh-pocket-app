# ADR-003 · JSON 响应助手全域口径

- 日期：2026-11-28
- 状态：已确认（round 3）
- 性质：澄清 ADR-002 的范围措辞，跨轮不可逆决策。

## 背景

ADR-002 第 9 行写「所有返回 JSON 的本地 HTTP 端点必须 import 它」，但验收名单只列六方。round 2 独立复审指出措辞与名单不一致（R4）。round 3 复核实测：全仓同签名/同构助手共 8 处，但分两类语义。

## 决策：按「响应头语义」分类，不按「长得像」分类

### 类一：无 content-length 的 JSON 响应 —— 统一用 `sendJson`

共享实现：`lib/http-json.mjs` 的 `sendJson(res, status, body)`，写 `content-type: application/json; charset=utf-8` + `cache-control: no-store` + `res.end(JSON.stringify(body))`，不写 content-length。

八处中的六处（round 2 已迁）+ 两处（round 3 迁）：

| 文件 | 原局部名 | 状态 |
| --- | --- | --- |
| `lib/archive.mjs` | sendJson | round 2 已迁 |
| `lib/native-new-session.mjs` | sendJson | round 2 已迁 |
| `lib/native/attachment.mjs` | sendJson | round 2 已迁 |
| `lib/native/cancel.mjs` | sendJson | round 2 已迁 |
| `lib/native/queue.mjs` | sendJson | round 2 已迁 |
| `lib/native/send.mjs` | sendJson | round 2 已迁 |
| `lib/artifacts-diff.mjs` | send | round 3 迁 |
| `lib/git-diff.mjs` | send | round 3 迁 |

判定依据：这八处函数体去掉参数名差异后逐字节一致，去空白规范化字符串为 `res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store',});res.end(JSON.stringify(body));`。

### 类二：带 content-length 或写失败保护的 JSON 响应 —— 保持独立

| 文件 | 差异 | 理由 |
| --- | --- | --- |
| `lib/credits-routes.mjs:28` `json()` | 多写 `content-length: Buffer.byteLength(body)` | 语义不同：显式长度头是客户端缓存/流式判断的依据，强行复用 sendJson 会丢该头 |
| `lib/tailcat-enroll-endpoint.mjs:21` `send()` | 多写 content-length，且 writeHead/end 外包 try/catch 回退 `res.destroy()` | 语义不同：打洞握手失败需要主动断 socket，sendJson 无此保护 |

按项目原则「语义不同的概念各自独立，形式整齐让位于准确」，这两处**不纳入** sendJson 单源。

## 类三：headers 可变（不属于类一或类二）

`lib/artifacts.mjs:625` 的 `send(res, code, body, headers = {})` 有第 4 参数 `headers` 展开进 writeHead，且 body 为字符串时直通（文件下载场景）。它既不满足类一「三参数、无额外头」，也不是类二的 content-length / 写失败保护。**保持独立，不迁、不入名单**。此记录防止下轮重扫把它误判为漏迁。

## 后果与防回归

- 扩展 `test/guards/http-json-single-source.test.js` 的消费方名单到 8 方；同时明确排除 credits-routes / tailcat-enroll-endpoint 并说明理由。
- 守卫新增断言：类二两文件必须保留 content-length 与各自保护语义，防止有人为「凑单源」误删。
- ADR-002 第 9 行的「所有返回 JSON 的本地 HTTP 端点」以此 ADR 为准收窄为类一八方。
