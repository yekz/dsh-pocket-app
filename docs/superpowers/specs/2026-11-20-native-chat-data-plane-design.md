# 原生安卓聊天页数据面与传输设计

- 日期：2026-11-20
- 状态：已批准（2026-11-20，m01348→m01401 按 core 方案调整）；历史快照，文中 `lib/native/index.mjs` 已于 2026-11-27 删除
- 决策来源：m01301「删掉agui，用他的代码改造」、m01317「桌面端不需要原生模式直接走的网页模式，网页版就是代理的 dsh 原版 和 ag-ui没关系」、m01322「这次就是写一个原生的安卓端原生模式」、m01142「过程明细走全量」
- 关联：`design/native-chat/`（5 屏 HTML 原型）、`app/src-tauri/android/native/`（Kotlin 权威源）

## 1. 范围与边界

### 做什么

只做 Android 原生模式里的一块：把 WebView 中的 React 聊天页替换成 Kotlin 原生 View。数据面用 dsh-mobile-plugin 的协议与代码改造。

### 不做什么

| 不做 | 原因（用户已明确） |
| --- | --- |
| 桌面端的原生模式 | 桌面端走网页模式，不碰（m01317） |
| 网页版聊天页 | 网页版就是代理 DSH 原版，与 AG-UI 无关（m01317） |
| AG-UI 代码 | 已从仓库移除。桌面与网页都不走 AG-UI；原生数据面由 `lib/native/*` 承载 |

### 完成判据

1. `npm run check` 全绿。
2. 新写 `test/native-protocol.test.js`：参考实现的 SSE 帧样本 → 本仓协议字段 → Kotlin View 能消费的 JSON，逐字段断言，绿。
3. `adb devices` 有设备时，MuMu 原生模式发一句话：思考逐字流出、工具卡先入参后结果、回答收尾、统计行有真数。无设备则写明跳过原因（铁律 21）。

## 2. 现状事实

| 事实 | 位置 |
| --- | --- |
| native 模式当前没有原生聊天 View；聊天仍是 WebView 加载 `?pocket_view=chat` 再挂 React chat.jsx | `app/src/main.js:1034-1077,1710-1728`、`app/src/chat.jsx` |
| 宿主全量事件已可订阅：`ctx.on('session/event', (session, event) => …)` | `lib/index.js:749-774` |
| 插件进程内取宿主能力：`apiProxy.sessions[method]`，宿主 0.2.x 只剩 `typertGateway.invoke` | `lib/native/service.mjs`、`lib/native/send.mjs`、`lib/native/capabilities.mjs` |
| 原生事件源是 `ctx.on('session/event')`，流式增量走本地 SSE 帧 | `lib/index.js`、`lib/native/stream.mjs`、`lib/native/frames.mjs` |
| 参考实现已建好完整手机协议：`/api/mobile/v1/*` 约 60 端点，含 `/session/stream` SSE（seq + 15 s 心跳 + Last-Event-ID 回放 + 失活 resync）、`/session/stop` 真停止 | `/tmp/dsh-mobile-plugin/lib/routes/mobile-api.js:279-536`、`lib/mobile/stream.js` |
| 参考实现原策略是裁剪明细（推理/工具参数/结果/diff 都不下发） | `wire-cut.js:1-25`、`live-steps.js` |
| 用户已定：过程明细走全量 | m01142 |

结论：取数层落在 `lib/native/`，沿用参考实现的帧协议，裁剪策略改成全量。E2EE、设备凭据、配对、审批、工作流等 App 私货不搬，鉴权用本仓现有 PIN，事件源用 `ctx.on('session/event')` 与 `lib/live.mjs`。Kotlin 侧自写 `BufferedReader` 行解析，不装新依赖。

## 3. 四个决策

### D1 删 AG-UI，用 mobile-plugin 协议替换

原生聊天页走 `lib/native/stream.mjs` 的本地 SSE 端点，帧格式沿用参考实现（`session/event` 等）。不引入参考实现的设备凭据与 E2EE，鉴权用本仓现有 PIN。

理由：AG-UI 是给 CopilotKit 用的协议，Kotlin 原生端不用 CopilotKit。参考实现已经把「手机↔插件↔宿主」三层跑通，直接用它的帧省掉一套 lane 状态机。

### D2 过程明细全量

参考实现的 `wire-cut.js` 会把推理正文、工具参数、工具结果、diff 全部裁掉，只留身份与结果摘要。本仓改为全量下发。

代价与配套：

- 单帧上限 256 KiB（超过截断并置 `truncated:true`，客户端可点开回取）。
- 断线回放仍按 seq，回放帧与实时帧格式一致。
- `tool.result` 的 `diff` 原样透传（dsh-tool-fs 的 meta 里带，见 DSH `persistence-catalog.md`）。

### D3 Kotlin 走 HTTP/SSE 直连插件

Kotlin App 经 HTTP/SSE 直连插件的本地 SSE 端点，用本仓现有 PIN 鉴权。不搬参考实现的配对码、设备凭据与 E2EE（m01401）。

与旧方向（Rust JNI 桥）的区别：旧方向让 Kotlin 经 NativeShellBridge.call 转发，需要新增 `chat.stream`/`chat.cancel` 两个 JNI 方法，且受 512 字节分片约束（`app/src-tauri/src/lib.rs:1800`）。新方向不走 JNI，Kotlin 直接用原生 `HttpURLConnection` 请求插件本地端点，SSE 用 `BufferedReader` 行解析，不装 OkHttp 等新依赖。

理由：参考实现已经解决取数、断线回放、心跳、停止的算法思路，搬核心算法比在 JNI 上重建一套更小。Kotlin 侧没有现成的 HTTP 或 SSE 客户端。`LineRelay.kt` 用的是原生 Socket 与 SSLSocketFactory 做回环转发，不是 HTTP 库。SSE 行解析属于新增代码，用 `BufferedReader` 自写，不装新依赖（m01401）。

### D4 分阶段搬运，先跑通主链路

按 5 屏所需的最小集搬运，不做参考实现的全量 60 端点。

| 阶段 | 内容 | 完成判据 |
| --- | --- | --- |
| P1 取数与 SSE | `frames.mjs`、`stream.mjs`（薄 handler）、`steps.mjs`、`history.mjs`、`step-detail.mjs` | `test/native-protocol.test.js` 绿 |
| P2 Kotlin 连接 | Kotlin SSE 行解析、PIN 鉴权、会话列表，挂到 NativeShell | MuMu 里连上插件并看到会话 |
| P3 聊天主屏 | `stats.mjs` 四项指标 + Kotlin 五类活动行 + 思考流式 + 工具卡 + 回答收尾 | 判据 3 中思考/工具/回答流式 + 统计真数 |
| P4 五屏 | 提问卡、模型弹层、附件选择接 `session/event` 与现有 RPC | 五屏全通 |

P3 现状（2026-11-21 真机）：冷启动进原生页会自愈——中继端口未就绪时按 700 ms 轮询重连（`NativeChatView.connectRetry`），WebView 在挂载与首帧后各藏一次（`NativeShell.attachWebView` + `show()` 里的 `post`）；流式实测：同一会话连上 `native/stream` 后，12 秒收到 200 帧（其中 97 条 `reasoning-delta`、78 条 `tool-call-delta`），三次连拍整片消息区都在变，即思考与工具入参逐字上屏。

P4 现状（2026-11-21 真机）：提问卡走 `question.cards` 轮询 + `question.answer`，模型弹层走 `session.modelCatalog` 读目录、`sessionController.resolveAgent → agent.model.select` 落选择，斜杠命令走 `commands.list` / `commands.execute` 全部接好。附件（2026-11-21 补）：`+ → 从相册选图片 / 从文件选图片` 走系统选择器，图片在后台线程压到最长边 1600 px 后转 base64 chip 展示（可点 ×），`lib/native/send.mjs` 把 `parts` 归一成宿主认的 `{type:'image', mediaType, data, name}`（单图 ≤ 4 MB base64、一条 ≤ 4 张），宿主只收内联 base64 不收引用。这条链路代码与单测已齐，真机发图未验：宿主进程加载的还是改前的 `lib` 模块，见 [PITFALLS §1.4](../../CHANGE_CHECKLIST-PITFALLS.md)。宿主 0.2.0 删掉了 `apiProxy` 服务，原生端点必须走 `typertGateway`，形状见 [PITFALLS §5.18](../../CHANGE_CHECKLIST-PITFALLS.md)。

## 4. 数据源与四项指标

两个源，职责不重叠（与旧方向相同，因为这是 DSH 官方文档事实，不随传输变）：

| 源 | 内容 | 时机 |
| --- | --- | --- |
| `agent/assistant-stream` | text/reasoning/tool 增量 | 逐字，生成中 |
| `session/event` | `assistant/message`（含 `stream[]`+`usage`）、`tool/result`（含 `meta.diff`） | 落盘后，按步 |

DSH 官方事实（`persistence-catalog.md`、`llm-streaming.md`）：

- `assistant/message = {turn, step, message, stream, usage?, interrupted?}`（`packages/core/session/src/types.ts:349`）。
- `tool/result = {turn, step, message, error?, meta?}`（`:383`）。
- `TokenUsage = {inputTokens, cacheReadTokens?, cacheWriteTokens?, outputTokens, reasoningTokens?, totalTokens?}`。

四项指标算法：

| 指标 | 算法 |
| --- | --- |
| tok/s | `outputTokens / (末帧 time - 首帧 time)` |
| 缓存命中 | `cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens)` |
| 上下文占用 | `(input + cacheRead + cacheWrite + output) / contextWindow` |
| 窗口余量 | `contextWindow - 已占用` |

`contextWindow` 来自 `LlmModelContext`，模型目录里没有，需精确路由解析（llm-streaming.md）。

## 5. 协议帧

沿用 `/session/stream` SSE。事件帧形状（参考实现 `stream.js` 的 `session/event` 转发 + 本仓全量扩展）：

```json
{ "type": "session/event", "sessionId": "s-1", "event": { "type": "assistant/message", "seq": 12, "time": 1763650000000, "data": { "turn": 3, "step": 2, "message": {}, "stream": [], "usage": { "inputTokens": 120, "cacheReadTokens": 9000, "outputTokens": 340 } } } }
{ "type": "session/event", "sessionId": "s-1", "event": { "type": "tool/result", "seq": 13, "time": 1763650001000, "data": { "turn": 3, "step": 2, "message": {}, "meta": { "diff": "…" } } } }
{ "type": "session/event", "sessionId": "s-1", "event": { "type": "agent/assistant-stream", "seq": 14, "time": 1763650001200, "data": { "type": "chunk", "chunk": { "type": "reasoning-delta", "text": "先查" } } } }
```

传输规则：

1. `seq` 单调；客户端重连带 `Last-Event-ID: <sessionId>:<seq>`。
2. 15 s 发一次 `: keepalive`。
3. 明细字段全量保留；超 256 KiB 单帧截断并标记。
4. 终止：流断开或收到 `session/resync-required` 时客户端重连。

## 6. 代码搬运（core 方案，m01401 定）

落点 `lib/native/`（新目录）。上游路径省略前缀 `lib/mobile/`。

### 6.1 为什么不照搬 17 个模块

开工前实测：这 17 个 seed 模块的传递闭包是 **89 模块 / 20788 行**，核心聊天链路闭包 **85 模块 / 18414 行**。文档原估 17 模块 / 8100 行不成立。根因：上游 `stream.js` 把 E2EE 逐帧加密（`stream.js:295-305,429`）、设备凭据吊销、配对体系与它自己 App 的十几种 UI 中间态（审批、任务、工作流、turn-facts）编在同一条主流程。本仓没有解密栈，也不搬配对体系。

### 6.2 搬什么

只搬核心算法与帧协议，自写薄 SSE handler 承载。E2EE、设备凭据、配对、审批、工作流不搬。鉴权用本仓 PIN，事件源用 `ctx.on('session/event')`，计数用 `lib/live.mjs`。

| 上游算法（参考，不逐字拷） | 行数 | 落点 | 搬法 |
| --- | --- | --- | --- |
| `wire-cut.js` 的帧切分 | 249 | `lib/native/frames.mjs` | 重写：删裁剪，保留 256 KiB 截断与 seq |
| `live-steps.js` 的五类聚合 | 570 | `lib/native/steps.mjs` | 抽纯函数：思考/工具/编辑/读取/代码 START→CONTENT→END |
| `history-derive.js` 的历史派生 | 1450 | `lib/native/history.mjs` | 抽纯函数：`session/event` → 消息块，含 tool/reasoning 全量 |
| `session-step.js` 的单步详情 | 234 | `lib/native/step-detail.mjs` | 抽纯函数 |
| `stats-collect.cjs` + `stats-ledger.cjs` 的四项指标 | 1980 | `lib/native/stats.mjs` | 抽纯函数：tok/s、缓存命中、上下文占用、窗口余量 |
| `events.js` 的订阅与回放思路 | 314 | `lib/native/stream.mjs` | 自写薄 handler：`ctx.on('session/event')` → SSE，心跳 + seq + Last-Event-ID |
| 发消息链路 `apiProxy.sessions.prompt` | — | `lib/native/send.mjs` | POST body `{sessionId,text,requestId?}` → 宿主 `session.prompt`，宿主 0.2.x 回退 `typertGateway.invoke`；requestId 由 Kotlin 分配，宿主写成 user/message 的 source.rpcId |

参考行数 3797 行；实际新写预估 1200–1800 行。**不搬**：`stream.js` 的 E2EE/凭据/配对主流程、`approvals.js`、`jobs.js`、`workflow-live.js`、`turn-facts.js`、`sessions.js` 的 24 个宿主分支。

### 6.3 新增文件

| 文件 | 职责 |
| --- | --- |
| `lib/native/stream.mjs` | 薄 SSE handler：订阅 `ctx.on('session/event')`，写 §5 帧，心跳 + seq + Last-Event-ID 回放 |
| `lib/native/send.mjs` | 原生发消息端点，走 `apiProxy.sessions.prompt` |
| `lib/native/frames.mjs` | 帧封装纯函数：seq、256 KiB 截断、全量明细 |
| `lib/native/steps.mjs` | 五类活动行聚合纯函数 |
| `lib/native/history.mjs` | 历史派生纯函数 |
| `lib/native/step-detail.mjs` | 单步详情纯函数 |
| `lib/native/stats.mjs` | 四项指标纯函数 |
| `lib/native/index.mjs` | 挂到 `lib/proxy.mjs` 的本地端点分发 |
| `vendor/dsh-mobile-plugin/LICENSE` + `NOTICE.md` | 上游 MIT 版权与许可全文、版本 0.5.82、改动清单 |

**不装新依赖**。SSE 在 Node 侧用原生 `http` 写响应，Kotlin 侧自写 `BufferedReader` 行解析。

许可：上游 MIT（Copyright (c) 2026 WNLUO），本仓 GPL-2.0。MIT 进 GPL-2.0 兼容，但需保留版权与许可全文。落点 `vendor/dsh-mobile-plugin/LICENSE` 与 `NOTICE.md`，写来源、版本 `0.5.82`、改动清单。

## 7. Kotlin 侧改动

| 文件 | 改动 |
| --- | --- |
| `app/src-tauri/android/native/` | 新增聊天 View（继承 FrameLayout），持 ShellActions |
| `app/src-tauri/android/native/Theme.kt` | 复用 Palette，不造新色 |
| `NativeShell.kt:2574` handleBack() | 加聊天 View 分支 |
| `tools/patch-android-gradle.mjs` | 不装新依赖；SSE 用 BufferedReader 行解析，不改 gradle |
| `app/src/main.js:1710-1728` | native 模式不再 mount React chat.jsx（由壳层决定） |

Kotlin 端点消费映射：聊天主屏 ← 本地 SSE（帧按 §5）；提问卡/模型 ← `lib/native/capabilities.mjs` 与 `question-bridge.mjs`；附件 ← 现有发送链路 content-part。发消息走本地 `native/send` 端点（`lib/native/send.mjs`），由它调宿主 `session.prompt`（0.2.x 回退 `typertGateway`）。主输入框发送只进排队坞，会话窗口不画气泡；点排队坞的发送按钮才乐观上屏，并继续走 `session/updateQueue`。宿主回推的 user/message 帧按 `source.rpcId` 认领本机快照：排队消息在帧到达时画一次并带原缩略图；已乐观画过的回放帧跳过。失败撤掉气泡与快照，草稿保留。不新建参考实现的问/模型/上传端点。

## 8. 风险

| 风险 | 处置 |
| --- | --- |
| 上游漂移 | NOTICE 钉版本；保留原函数名便于 diff |
| 全量流量 | 256 KiB 单帧截断 + 点开回取 |
| SSE 断线 | 15 s 心跳 + Last-Event-ID |
| 鉴权与三线路不一致 | 用本仓 PIN 与三线路；不引 E2EE/设备凭据/配对；`bonjour-service` 不引入 |
| 桌面/网页被误改 | 改动只在 `lib/native/` 与 Android native 目录；`npm run check` 守回归 |

## 9. 已定与待批

已定（m01301 / m01317 / m01322 / m01142 / m01348 / m01401）：删 AG-UI、只做 Android 原生模式、过程明细全量。传输＝Kotlin HTTP/SSE 直连插件本地端点（不走 Rust JNI），搬核心算法与帧协议，自写薄 SSE handler；E2EE、设备凭据、配对、审批、工作流不搬，鉴权用本仓 PIN，事件源用 `ctx.on('session/event')`。

待批：

1. 搬运范围：已定 P1–P4 全做，按 core 方案（§6，参考 3797 行，新写预估 1200–1800 行）。
3. 设计稿遗留：30 处点击区 <44×44 是否撑开；统计页眉「X 次工具调用」是否改「X 次工具」。