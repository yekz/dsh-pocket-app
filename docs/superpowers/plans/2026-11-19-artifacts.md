# 会话产物 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 从当前 DSH 会话的 `deliverables/presented` 与 `workspace/changes` 事件派生去重后的产物列表，经 SSE 与原生桥推到 App 右侧抽屉积分上方，网页立面与安卓原生抽屉各画一份，文件名可点下载。

**Architecture:** 插件侧新增 `lib/artifacts.mjs`（纯函数 + hub），在 `lib/proxy.mjs` 本地短路挂快照/SSE/下载三个端点；Rust 壳复用 `spawn_sessions_subscribers` 的订阅模式，每台机器一条 SSE 只发信号，`collect_artifacts` 唯一聚合，经 `pocket://artifacts`、`push_event("artifacts")`、`window.__pocketArtifacts` 三路广播；两份 UI 只消费同一形状，不复制去重语义。下载字节经带 PIN 的本地端点，走系统下载器落盘。

**Tech Stack:** Node ≥ 22 纯 ESM、`node:test`、Tauri v2（Rust `lib.rs`）、Kotlin 原生 View（`RightDrawerView.kt` / `NativeShell.kt`）、注入立面 JS（`REMOTE_FACADE_JS`）、`node:test` 守卫 + `cargo test --lib`。

**Spec:** `docs/superpowers/specs/2026-11-19-artifacts-design.md`

## Global Constraints

- 不新增免认证入口；三个端点全部走 `lib/proxy.mjs` 统一 `authCheck`，下载端点支持 `?token=<PIN>`（铁律 10、§1.12）。
- 下载文件必须在 `isFileReadAllowed(abs, roots)` 白名单内；拒绝目录、拒绝超 `ARTIFACT_DOWNLOAD_MAX = 50 * 1024 * 1024` 的文件；二进制允许。
- 去重键＝规范化绝对路径；交付优先、改动补齐；排序按 `seq` 降序；上限 50。
- 四条用户默认：只跟踪当前会话、切会话重拉；文件名取 basename、重名加来源序号；安卓系统「下载」目录；改动文件每个会话只取最近一轮。
- 数据源唯一：事件来自 `apiProxy.sessions.history`（退回 `sessionQuery.observeSession`），`changes.summary` 来自 `ctx.get('workspaceChanges').summary(sessionId, seq)`（退回 HTTP `/api/changes.summary`）；壳不复制这些语义。
- 旧插件无产物端点时 Rust 长退避 60 s、UI 画空态；宿主无对应服务时插件降级空列表，不打挂现有端点。
- TDD 先红后绿；提交前 `npm run check` 全绿 + `cargo test --lib` 全绿 + `:app:compileArmDebugKotlin` 通过；覆盖率棘轮只升不降；完成＝代码 + 测试 + 文档。

## Review Focus

1. 同一文件既被 `present` 交付、又在同轮 `workspace/changes` 出现 → 只显示一条、带描述；测试：Task 1 的 `buildArtifactList` 去重用例。
2. 下载端点收到 `../../etc/passwd` 或指向白名单外的符号链接 → 必须 403/400，不返回任何字节；测试：Task 3 的越界与 symlink 用例。
3. 下载 URL 不带 `token` / 带错误 PIN → 必须 401，不泄露文件存在性；测试：Task 3 的鉴权用例。
4. 旧插件没有 `/__dsh-pocket/artifacts` 端点 → Rust 不疯狂重连、UI 不崩；测试：Task 4 的 404 退避与 Task 5/6 的空态断言。
5. 交付事件 `data` 嵌套层级与真实会话不符 → 产物区空白且无报错；测试：Task 1 用真实样本固定的解析用例，兼容 `entry.event.data` 与 `entry.data` 两种取法。
6. 两个不同文件同名（`a/x.txt` 与 `b/x.txt`）→ 文件名加序号不覆盖；测试：Task 1 的 `artifactName` 用例。

---

### Task 1: 产物解析与合并的纯函数

**Files:**
- Create: `lib/artifacts.mjs`
- Test: `test/artifacts.test.js`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `export const ARTIFACT_SOURCE = Object.freeze({ DELIVERED: 'delivered', CHANGED: 'changed' })`
  - `export const ARTIFACTS_MAX = 50`
  - `export function eventOf(record)` → 从 `session.history` 的 `{type:'event', event}` 或直接事件对象取出事件本体；非事件记录返回 `null`。
  - `export function parseDeliverableEvent(record)` → 事件 `type==='deliverables/presented'` 时返回 `{seq, turn, files:[{path, description?}]}`，否则 `null`；坏数据返回 `null`，不抛。
  - `export function parseChangesEvent(record)` → 事件 `type==='workspace/changes'` 时返回 `{seq, turn}`，否则 `null`。
  - `export function parseChangesSummary(summary, {seq, turn})` → `{seq, turn, files:[{path, name, source:'changed', added, deleted, seq, turn}]}`；坏数据返回 `[]`。
  - `export function buildArtifactList(deliveredGroups, changedGroups)` → 最终数组 `[{path, name, source, description?, added?, deleted?, seq, turn}]`；按规范化 `path` 去重，`delivered` 先入表覆盖同路径 `changed`；按 `seq` 降序；截到 `ARTIFACTS_MAX`。
  - `export function artifactName(item, usedNames)` → basename，重名追加 ` (2)`、` (3)`；`usedNames` 为 `Set<string>`，函数写入该集合。

- [ ] **Step 1: 写失败测试** — `test/artifacts.test.js`：`parseDeliverableEvent` 从 `{type:'event',event:{type:'deliverables/presented',seq:12,data:{turn:3,callId:'c1',files:[{path:'/w/a.txt',description:'结果'}]}}}` 解析出正确对象，坏 `files` 返回 `null`；`parseChangesEvent` 只认 `workspace/changes`；`parseChangesSummary` 把 `{files:[{path,display,added:3,deleted:1}]}` 映射成行数；`buildArtifactList` 用例含「同路径交付与改动只留交付」「不同路径都在」「按 seq 降序」「超过 50 截断」；`artifactName` 两同名文件产出 `x.txt` 与 `x (2).txt`。附一份真实样本：事件本体可能在 `record.event.data` 或 `record.data`，两种都要过。
- [ ] **Step 2: 跑红** — `node --test test/artifacts.test.js`，期望失败（模块/函数不存在）。
- [ ] **Step 3: 实现纯函数** — 路径规范化用 `path.resolve`（不 check 存在），去重键用该字符串；`eventOf` 兼容 `record?.event ?? record` 与 `data` 在 `event.data` / `record.data` 两处；缺失字段一律走空值，不抛异常。
- [ ] **Step 4: 跑绿** — `node --test test/artifacts.test.js` PASS。
- [ ] **Step 5: Commit** — `test(artifacts): 产物解析与去重先红后绿`。

### Task 2: 端点常量、hub 与 proxy 本地短路

**Files:**
- Modify: `lib/artifacts.mjs`
- Modify: `lib/proxy.mjs:22`（import 常量）、`:1449-1466`（sessions/live 短路之后加一段）
- Modify: `lib/index.js:337-344`（建 hub）、`:558-563`（`ctx.on('session/event')` 追加 `artifactsHub.touch(event)`）
- Test: `test/guards/artifacts-wiring.test.js`

**Interfaces:**
- Consumes: Task 1 的 `parseDeliverableEvent` / `parseChangesEvent` / `parseChangesSummary` / `buildArtifactList` / `artifactName`。
- Produces:
  - `export const ARTIFACTS_PATH = '/__dsh-pocket/artifacts'`
  - `export const ARTIFACTS_STREAM_PATH = '/__dsh-pocket/artifacts/stream'`
  - `export function createArtifactsHub({ loadEvents, loadChangesSummary, now = () => Date.now(), pollMs = 5000, log = null })` → `{ snapshot(sessionId), handleRequest(req, res), touch(), stop() }`；`loadEvents(sessionId, signal)` 返回历史记录数组；`loadChangesSummary(sessionId, seq)` 返回 summary 或 `null`；`snapshot` 回 `{generatedAt, artifacts:[...]}`。
  - SSE 帧：`event: snapshot\ndata: <JSON>\n\n`、`event: patch\ndata: <JSON>\n\n`、`: ping\n\n`（20 s），与 `lib/sessions.mjs:599` 同款。

- [ ] **Step 1: 写失败守卫** — `test/guards/artifacts-wiring.test.js`：断言两个端点字符串各只在 `lib/artifacts.mjs` 定义一次；`lib/proxy.mjs` 同时 import 两者且各有一条 `path === ...` 短路；`lib/index.js` 创建 hub 并订阅 `session/event` 调 `touch`。
- [ ] **Step 2: 跑红** — `node --test test/guards/artifacts-wiring.test.js` 失败。
- [ ] **Step 3: 实现 hub 与接线** — hub 内每会话缓存最近一次构建，变更走 300 ms 防抖 + `pollMs` 轮询；`loadEvents` 读最近 500 条，`workspace/changes` 按 `{seq,turn}` 取 `loadChangesSummary`（坏数据当空）；所有取数 `try/catch` 降级空列表并 `log?.warn`。proxy 短路放在 sessions/live 之后、统一认证之后。
- [ ] **Step 4: 跑绿** — 守卫 PASS；`node --test test/artifacts.test.js` 仍 PASS。
- [ ] **Step 5: Commit** — `feat(artifacts): 产物快照与 SSE 端点接线`。

### Task 3: 带鉴权的文件下载端点

**Files:**
- Modify: `lib/web-rpc.js`（导出 `fileReadRoots`，保留 `FILE_READ_MAX` 原用途）
- Modify: `lib/artifacts.mjs`（下载 handler 与常量，不新建文件）
- Modify: `lib/proxy.mjs`（短路注册，放统一认证之后）
- Test: `test/guards/file-download.test.js`

**Interfaces:**
- Consumes: `lib/web-rpc.js` 导出的 `isFileReadAllowed` / `fileReadRoots`。下载端点是 `lib/proxy.mjs` 的本地短路 HTTP GET，与 `LIVE_PATH` 同款，**不进** `client/api.js` 的 `POCKET_ENDPOINTS`（那是 WS-RPC 方法表）。
- Produces:
  - `export const FILE_DOWNLOAD_PATH = '/__dsh-pocket/file'`（定义在 `lib/artifacts.mjs`，proxy 与立面拼 URL 都 import 它）
  - `export const ARTIFACT_DOWNLOAD_MAX = 50 * 1024 * 1024`
  - `export function createFileDownloadHandler({ ctx, log })` → `(req, res) => void`；解析 `path` / `name`，无有效 `token` 且无 cookie → 401，越界或超限 400/403，成功回 `200` + `Content-Disposition: attachment; filename*=UTF-8''<encoded>` + `Content-Type: application/octet-stream` + 字节。

- [ ] **Step 1: 写失败守卫** — `test/guards/file-download.test.js`：断言路径常量只定义一次；handler 源码/`require` 解析出的行为含（a）无 token → 401，（b）`isFileReadAllowed` 拒绝的路径不读字节，（c）超限文件不返回内容，（d）成功响应带 `Content-Disposition` 与 `application/octet-stream`，（e）每次请求有审计日志行且不含 token 原文。用 fake `req/res` 与临时目录跑，写真实 fixture。
- [ ] **Step 2: 跑红** — `node --test test/guards/file-download.test.js` 失败。
- [ ] **Step 3: 实现** — handler 复用 `isFileReadAllowed(abs, fileReadRoots(ctx, {}))`；`?token=<PIN>` 交给 proxy 统一 `authCheck`（不自己再判 PIN 强度），但 handler 必须能在缺 cookie 的环境（App）里工作——按 `lib/proxy.mjs` tailcat 配对那段的写法接；`name` 只做展示，用 `encodeURIComponent` 拼 `filename*`；`fs.stat` → 限大小 → `fs.readFile` → `res.end(buf)`；日志只写 basename。
- [ ] **Step 4: 跑绿** — 守卫 PASS。
- [ ] **Step 5: Commit** — `feat(artifacts): 带鉴权的文件下载端点`。

### Task 4: Rust 订阅、聚合与三路广播

**Files:**
- Modify: `app/src-tauri/src/lib.rs`
- Test: `app/src-tauri/src/lib.rs` 尾部 `#[cfg(test)] mod tests` + `test/guards/artifacts-wiring.test.js`（跨语言端点常量比对）

**Interfaces:**
- Consumes: Task 2 的 `ARTIFACTS_PATH` / `ARTIFACTS_STREAM_PATH` 字面量。
- Produces（Rust 侧）:
  - `const ARTIFACTS_PATH: &str = "/__dsh-pocket/artifacts";` `const ARTIFACTS_STREAM_PATH: &str = "/__dsh-pocket/artifacts/stream";`
  - `fn artifacts_signature(value: &serde_json::Value) -> String`（去掉 `generatedAt` 再序列化）
  - `fn parse_artifacts_frames(text: &str) -> Vec<...>` 或等价：只从 SSE 帧里取 `event: snapshot|patch` 的 `data:` 行，`ping` 忽略
  - `fn collect_artifacts(state: &AppState) -> serde_json::Value`（逐台逐线拉到通为止；404 记为不可用）
  - `fn recompute_artifacts(state: &AppState, app: &AppHandle)`：签名变更才广播，三路＝`app.emit("pocket://artifacts", ...)`、`native_bridge::push_event("artifacts", ...)`、`push_artifacts_snapshot`（eval `window.__pocketArtifacts = <json>`）
  - `fn spawn_artifacts_subscribers(...)` / `fn subscribe_artifacts(...)` / `fn stream_artifacts(...)`，复用 `SessionsBus` 的 `signal()` / `bump_gen()`；404 退避 60 s、断线 3 s。
  - `AppState` 增 `artifacts_snapshot: Mutex<serde_json::Value>` 与 `artifacts_bus: SessionsBus`（或同等结构）。
  - `native_bridge.rs` 交付面：`push_event` 通用，新增 `const KIND_ARTIFACTS = "artifacts"` 与 `NativeShellSink` 常量；Kotlin `onEvent` 的 `when(kind)` 加一支 `KIND_ARTIFACTS -> { artifactSnapshot = parseArtifacts(payloadJson); if (rightDrawerOpen) rightDrawer?.renderArtifacts(artifactSnapshot) }`。实测锚点：`NativeShell.kt:2334` 的 `onEvent` / `:2343` 的 `KIND_SESSIONS` 分支，`native_bridge.rs:791` 的 `push_event`。

- [ ] **Step 1: 写失败测试** — Rust 用例：`artifacts_signature` 忽略 `generatedAt`；`parse_artifacts_frames` 从含 `retry:` / `: ping` / 两帧的文本里只取两条 data；`collect_artifacts` 对一台 404、一台有数据 → 只输出有数据那台；`recompute_artifacts` 同签名不广播。守卫侧断言 Rust 字面量与 JS 常量一致。
- [ ] **Step 2: 跑红** — `cd app/src-tauri && cargo test --lib` 编译失败（符号不存在）。
- [ ] **Step 3: 实现** — 照 `spawn_sessions_subscribers`（lib.rs:2151）/ `recompute_sessions`（:1989）/ `push_sessions_snapshot`（:6729 附近）同构复制，把「会话」换成「产物」；`ureq` agent 仍只设 `timeout_connect` / `timeout_read`，绝不设整体 `.timeout()`。
- [ ] **Step 4: 跑绿** — `cargo test --lib` PASS；守卫 PASS。
- [ ] **Step 5: Commit** — `feat(app): 产物 SSE 订阅、聚合与三路广播`。

### Task 5: 网页立面右侧抽屉产物区

**Files:**
- Modify: `app/src-tauri/src/lib.rs`（`REMOTE_FACADE_JS` 常量，在 `#__pocket_credits` aside 之前插 `#__pocket_artifacts`）
- Test: `test/guards/remote-facade.test.js`

**Interfaces:**
- Consumes: `window.__pocketArtifacts`（Task 4 eval 写入）、`FILE_DOWNLOAD_PATH`（从插件 `lib/artifacts.mjs` 通过立面注入时的常量拼入，不硬编码第二份字符串）。
- Produces: `renderArtifacts()`；产物区 DOM `#__pocket_artifacts`，每个文件名一个 `<a href="…/__dsh-pocket/file?path=…&name=…&token=…" download>`；空态一行「暂无产物」。

- [ ] **Step 1: 写失败守卫** — `test/guards/remote-facade.test.js`：断言 `REMOTE_FACADE_JS` 含 `#__pocket_artifacts` 且其出现位置在 `#__pocket_credits` 之前；下载 URL 拼法含 `FILE_DOWNLOAD_PATH` 字面量；空态文案存在；不直接写构建哈希类名。
- [ ] **Step 2: 跑红** — 守卫失败。
- [ ] **Step 3: 实现** — 在 `renderCredits()` 的 2 s 节奏旁加 `renderArtifacts()`，数据来自 `window.__pocketArtifacts`；token 取当前页面 URL 的 `token` 参数（与现有立面取法一致）；交付项显示 description，改动项显示 `+added −deleted`；刷新只改文本/链接，不整块重建（滚动中不跳）。
- [ ] **Step 4: 跑绿** — 守卫 PASS；`npm run check` 全绿。
- [ ] **Step 5: Commit** — `feat(app): 网页立面右侧抽屉产物区`。

### Task 6: 安卓原生抽屉产物区与点击下载

**Files:**
- Modify: `app/src-tauri/src/native_bridge.rs`（`push_event` 的 kind 允许 `artifacts`）
- Modify: `app/src-tauri/android/native/NativeShell.kt`（`KIND_ARTIFACTS`，`ArtifactParser.parseArtifacts`）
- Modify: `app/src-tauri/android/native/RightDrawerView.kt`（`render(json)` 在 `summary(totals)` 之前插产物区，行可点 → `shell.openExternal(url)`）
- Modify: `tools/patch-android-gradle.mjs`（若新增 Kotlin 文件，加入逐字铺 `gen/` 清单）
- Test: `test/guards/native-shell.test.js`、`test/guards/drawer-render.test.js`

**Interfaces:**
- Consumes: Task 4 的 `push_event("artifacts", json)`；Task 3 的下载 URL 形状。
- Produces: `ArtifactParser.parseArtifacts(json) -> List<Artifact>`，字段与 Task 1 产物项一一对应；`KIND_ARTIFACTS = "artifacts"`。

- [ ] **Step 1: 写失败守卫** — 断言 Kotlin 源文件含 `KIND_ARTIFACTS` 且 `RightDrawerView.kt` 的产物区插入点在 `summary` 之前、点击调 `openExternal`；`native-shell.test.js` 断言新增的 `shell.*` 调用都在 `native_bridge.rs` 的 `route` 里；`drawer-render.test.js` 断言产物字段与 Task 1 形状一致。
- [ ] **Step 2: 跑红** — 守卫失败。
- [ ] **Step 3: 实现** — 按 `SessionParser.parseSessions`（NativeShell.kt:2229）同款写一个纯解析；点击行拼 `file` URL 走 `bridge.openExternal`，不申请新权限；空态与网页立面同文案。
- [ ] **Step 4: 跑绿** — 守卫 PASS；`:app:compileArmDebugKotlin --rerun-tasks` BUILD SUCCESSFUL。
- [ ] **Step 5: Commit** — `feat(app): 安卓原生抽屉产物区与下载`。

### Task 7: 文档、守卫收口与全量验证

**Files:**
- Modify: `docs/ARCHITECTURE.md`（§3 模块表加 `artifacts.mjs`；§5 SSOT 归属表加三个端点；§1 组装图按需）
- Modify: `docs/待办.md`（按 §1.12 加一条下载端点鉴权待验证项，写清定位/判据；完成时删已完成项）
- Modify: `test/guards/ssot.test.js`（三个端点字符串各只定义一次）、`test/guards/docs.test.js`（文档引用存在）
- Test: `npm run check`、`cd app/src-tauri && cargo test --lib`、`:app:compileArmDebugKotlin`

- [ ] **Step 1: 写失败守卫** — `ssot.test.js` 加 `assertSingle("'/__dsh-pocket/artifacts'", 'lib/artifacts.mjs')`、`assertSingle("'/__dsh-pocket/artifacts/stream'", 'lib/artifacts.mjs')`、`assertSingle("'/__dsh-pocket/file'", 'lib/artifacts.mjs')`；`docs.test.js` 加设计文档/计划文档存在性断言。
- [ ] **Step 2: 跑红** — 守卫失败（文档/归属还没写）。
- [ ] **Step 3: 补文档** — ARCHITECTURE §3/§5 登记；待办加鉴权待验证行；覆盖率若被新代码拉低，跑 `node tools/cov-baseline.mjs --update` 并同步 `docs/testing/测试体系.md` §5。
- [ ] **Step 4: 全量验证** — `npm run check` 全绿（贴读数）；`cargo test --lib` 全绿（贴读数）；`:app:compileArmDebugKotlin --rerun-tasks` 通过；真机按设计文档验收判据第 7 条逐条验，未验的如实写入待办。
- [ ] **Step 5: Commit 并推送** — 按铁律 17：status 核对 → 明确路径 add/commit → pull(merge) → push。
