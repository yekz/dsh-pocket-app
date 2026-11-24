# 会话产物设计

> 状态：方案 A 已获用户批准（m00080），四条默认照旧。本文件记录用户拍板的决定与实现者的裁量；签名、测试与提交切分见同日计划文档。
> 关联待验证项已按 §1.12 登记在 `docs/待办.md`（下载端点鉴权）。

## 意图与 why

用户原话：`dsh的会话应该有个产物的概念`（m00001）、`我希望dah-pocket把它获取到，并推流到app显示到右侧抽屉积分上面`（m00014）。
后续收窄范围（m00047）并追加下载（m00053）：`并且我希望这些文件手机app里可以点击下载`。

DSH 已有「产物」，名字是 deliverables。`present` 工具声明最终文件，写持久化事件 `deliverables/presented`；`workspace/changes` 事件记一轮改动的汇总。两者都只记路径，不搬字节。dsh-pocket 现在既不读这两类事件，也不在右侧抽屉显示文件。本设计补上这条链路，并让手机能点文件名下载。

## Goals / Non-goals / Anti-goals

- Goal：从当前会话的交付与改动事件派生一份产物列表，去重后推送到 App 右侧抽屉积分上方；网页立面与安卓原生抽屉各画一份；点文件名在手机落盘。
- Non-goal：不扫描全部会话历史，不改 DSH 核心，不落产物库，不复制文件字节，不做文件预览，不做全会话文件树。
- Anti-goal：
  - 新端点成为免认证入口。
  - 下载端点读到工作区之外的任意本机文件。
  - 产物区顶掉或挤走现有积分面板。
  - 旧插件没有产物端点时右抽屉报错或空白。
  - 交付事件与改动事件各画一份、同一文件出现两条。

## 用户已定（theirs）

| 决定 | 出处 |
| --- | --- |
| 范围＝显式交付与会话改动合并去重；交付优先、改动补齐 | m00047 |
| 从 DSH 会话读 `deliverables/presented` 与 `workspace/changes` 两类事件 | m00047 |
| 复用现有 SSE 与原生推送通道送到 App | m00047 |
| 显示在右侧抽屉积分面板上方 | m00047 |
| 网页立面与安卓原生抽屉两处都要有 | m00047 |
| 文件在手机 App 里可以点击下载 | m00053 |
| 方案 A：节点读文件字节，新增带 token 鉴权的下载端点 | m00080（选中） |
| 只跟踪当前会话，切换会话时重拉，不扫描全部历史 | m00080（默认保留） |
| 下载文件名取 basename，重名加来源序号 | m00080（默认保留） |
| 安卓下载位置为系统「下载」目录，App 不指定子路径 | m00080（默认保留） |
| 改动文件每个会话只取最近一轮，上限 50 | m00080（默认保留） |
| 先写设计文档，再写实现计划，批准计划后才编码 | m00080 前置选择卡 |

## 约束

- 安全：不新增免认证入口。下载端点必须过 `lib/proxy.mjs` 统一 `authCheck`，并支持 App 用的 `?token=<PIN>`，与现有 tailcat 配对、会话快照同一套认证（铁律 10、§1.12）。
- 安全审计已读：`docs/安全/2026-11-12-源码安全审计.md:84` 明确建议文件读取加目录白名单；`docs/安全/2026-11-12-自建中转安全审计.md:73` 记录 PIN 会出现在 URL 的既有事实。下载 URL 带 token 是同一权衡，不引入新面。
- SSOT：端点常量定义在 `lib/artifacts.mjs`（快照/SSE）与 `client/api.js` 或 `lib/proxy.mjs`（下载端点），登记进 `docs/ARCHITECTURE.md` §5 归属表，补 `test/guards/ssot.test.js` 用例（铁律 3、11、18）。
- 工程契约：TDD 先红后绿；提交前 `npm run check` 全绿 + `cargo test --lib` 全绿 + 安卓 `:app:compileArmDebugKotlin` 通过；产物不入库；完成＝代码 + 测试 + 文档三样齐；覆盖率棘轮只升不降（铁律 2、9、13、15）。
- 兼容性：旧插件无 artifacts 端点时，Rust 壳长退避、产物区画空态；宿主无 `apiProxy.sessions.history` 时退回 `sessionQuery.observeSession`（与 `lib/history-replay.mjs:59` 同款）。

## 数据模型

### 输入事件（读自当前会话）

两类事件都从 `apiProxy.sessions.history.call(this, {rpcId, method:'session.history', payload:{sessionId, maxMessages}}, signal)` 读，回执 `{result:{ok,value:{events}}}`，与 `lib/history-replay.mjs:65-86` 同款；退回 `sessionQuery.observeSession(id, {projectionMode:'none'})`，租约必须 `[Symbol.dispose]()` 释放。

| 事件 | 形状 | 取数 |
| --- | --- | --- |
| `deliverables/presented` | `{turn, callId, files:[{path, description?}]}` | 事件自带路径与可选描述 |
| `workspace/changes` | `{turn}` | 路径不在事件里；按事件 `seq` 另取 `changes.summary` |

`changes.summary` 取数：宿主向插件暴露 `ctx.get('workspaceChanges').summary(sessionId, seq)` 同步方法（`dsh-workspace-changes/src/types.ts` 的 `interface Context { workspaceChanges: WorkspaceChanges }`），优先用它；无该服务时退回经插件本地代理向 dsh web 发 `GET /api/changes.summary?sessionId=<id>&seq=<seq>`（`dsh-client-ui-deliverables/src/changes.ts:6,111-113` 的 `CHANGED_FILES_PATH` / `changesSummaryUrl`）。返回 `{turn, files:[{path, display, added, deleted, binary?, oversized?}], total, added, deleted}`；`added`/`deleted` 是行数，不是增删改类型。

核验记录（2026-11-19，从安装版 ASAR 只读提取）：事件 `type` 字符串确认为 `deliverables/presented`（persistence-catalog.md:38,483-492）与 `workspace/changes`（同文件:87,1338-1349）；`presented` 形状 `{turn, callId, files:[{path, description?}]}`，`changes` 只有 `{turn}`，路径不在事件里。`workspaceChanges.summary(sessionId, seq)` 是同步方法、Session 释放后返回 `undefined`。这两条已定，实现期不再重新核验；只剩「真实会话里事件 `data` 的嵌套层级」需在首个红测里用一份真实样本固定（计划 Task 1 附样本）。

### 产物项（壳侧唯一形状）

```
{ path, name, source: 'delivered'|'changed', description?, added?, deleted?,
  seq, turn }
```

- `path` 保留绝对路径，供下载端点定位。
- `name` = `path.basename`；重名按来源序号加后缀（`foo.txt` → `foo (2).txt`）。
- `source` 只取 `delivered` / `changed`。交付项带 `description`；改动项带 `added`/`deleted` 行数。
- 去重键为规范化绝对路径：`delivered` 先入表，同路径的 `changed` 被丢弃。
- 排序：按 `seq` 降序，最新在前；上限 50 条。

### 端点与帧

- 快照：`GET /__dsh-pocket/artifacts?session=<id>` → 产物数组（本地短路，已过认证）。
- 推送：`GET /__dsh-pocket/artifacts/stream?session=<id>` → SSE；连上先 `event: snapshot` 一帧，之后变更发 `event: patch` 帧，20 s `: ping` 心跳。帧格式沿用 `lib/sessions.mjs:599` 的 `frame()`。
- 下载：`GET /__dsh-pocket/file?path=<abs>&name=<file>&token=<PIN>` → 文件字节；`Content-Disposition: attachment`；失败回 JSON + 4xx。

### 下载端点安全判据

1. 路径解析复用 `lib/web-rpc.js:83` `isFileReadAllowed(abs, roots)` 与 `fileReadRoots` 同一套白名单（DSH 工作区、进程 cwd、注册工作区、pocket 状态目录）；符号链接走 `realpath`。
2. 拒绝目录、拒绝白名单外路径、拒绝超过上限（默认 50 MB，常量导出）的文件。二进制允许，不再做 NUL 检测。
3. 鉴权走 proxy 统一 `authCheck`；`?token=<PIN>` 与 cookie 二选一，不放宽任何权限。
4. 每次下载写一行审计日志（时间、会话、路径 basename、大小、结果），不含 token。

## 用户已定的默认（实现者不得擅自改）

1. 只跟踪当前打开会话的产物，切换会话时重拉。
2. 文件名取 basename，重名加来源序号。
3. 安卓下载位置为系统「下载」目录，App 不指定子路径。
4. 改动文件每个会话只取最近一轮，上限 50 条。

## 实现者的裁量（proposal，用户可推翻）

1. **独立模块 `lib/artifacts.mjs`**：纯函数（`parseDeliverableEvent` / `parseChangesEvent` / `mergeArtifacts`）与 hub（`createArtifactsHub`）同文件，与 `lib/sessions.mjs` 同构。聚合判据全在纯函数里，便于红测。
2. **事件读取上限**：单次读最近 500 条历史事件；不做 `beforeSeq` 分页拉全量。理由：默认只跟踪当前会话最近产物，全量分页首屏代价大且用户未要求。
3. **下载端点挂 proxy 本地短路**：与 sessions/live 并列，不新增 webServer RPC 端点（铁律 10）。
4. **Rust 侧单条 SSE/机器**：复用 `spawn_sessions_subscribers` 的订阅模式，新增 `spawn_artifacts_subscribers`；收到帧只 `bus.signal()`，聚合在 `collect_artifacts` 一处（`recompute_artifacts` 为唯一出口）。
5. **三路广播**：`pocket://artifacts`（Tauri）、`push_event("artifacts", …)` → Kotlin `KIND_ARTIFACTS`、`window.__pocketArtifacts`（远程页立面）。产物区数据形状三处一致，壳不复制「交付优先」语义。
6. **网页立面**：在 `#__pocket_credits` 之前插 `#__pocket_artifacts`，复用 `renderCredits()` 的定时推送节奏（2 s），但数据来自 `window.__pocketArtifacts`；点文件名拼下载 URL（含 `?token=`）交给浏览器。
7. **安卓原生**：`RightDrawerView.kt` 在 `body` 顶部、`summary(totals)` 之前插产物区；每行文件名可点，点击走 `shell.openExternal(url)` → ACTION_VIEW → 系统下载器。
8. **空态**：无产物时产物区显示一行「暂无产物」，不占位过高；旧插件返回 404 时 Rust 长退避 60 s，不反复猛连。
9. **下载上限常量**：`ARTIFACT_DOWNLOAD_MAX = 50 * 1024 * 1024`，导出供守卫引用。

## Approaches（考虑过的方式）

1. **A. 节点读文件字节**（选中）：新增带 token 鉴权的下载端点，手机点名即下载。代价是新增端点与白名单；安卓侧保存位置由系统下载器决定。
2. **B. 只展示信息，跳转 DSH 网页打开**：零新增端点，但手机上不满足「点击下载」，且要离开 App。否决。
3. **C. 把文件字节塞进 SSE / 原生桥**：完全自控，但大文件撑爆消息通道、限流复杂、改动面最大。否决。

选 A 的理由：列表走 SSE 推送，字节在点击时按需拉取，两者互不拖累。

## 验收判据

1. 红测先行：产物解析、去重、交付优先、坏数据降级在 `test/artifacts.test.js` 先红后绿。
2. 端点守卫：钉住端点常量、proxy 本地短路注册、SSE 帧格式。
3. 聚合守卫：钉住去重规则与三路广播。
4. UI 守卫：钉住产物区在积分区上方、两处数据形状一致、下载链接拼法。
5. 下载守卫：钉住 token 鉴权、路径白名单、大小上限、`Content-Disposition`、审计日志。
6. 全量：`npm run check` 全绿；`cargo test --lib` 与 `:app:compileArmDebugKotlin` 通过。
7. 真机：右侧抽屉积分上方出现产物区；交付文件带描述、改动文件带行数；点文件名落到手机「下载」目录；旧插件无产物时显示空态而非报错。

## 2026-11-24 修正：取数窗口与交付文件白名单

- 取数只拉最近 500 条消息时，长会话的上一轮 `deliverables/presented` 落在窗外，右栏恒显示 0 项。现在按三轮窗口取数（`maxMessages: 2000` + `turnWindow.minTurns: 3`），交付产物仍按路径去重。
- Rust 拉产物时从 `nav_target.session_id` 带 `?session=`，原生模式不再靠 `session/event` 猜当前会话。
- 交付文件的父目录并入下载白名单。APK 等产物落在 `dist/`，不在 `changes.summary.cwd` 下，原实现会回 403；点名后交给系统 DownloadManager 落到「下载」目录。

## 留给实现者的

纯函数签名、状态字段、端点名、事件名、逐步红绿与提交切分，见 `docs/superpowers/plans/2026-11-19-artifacts.md`。
