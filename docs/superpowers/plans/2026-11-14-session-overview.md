# 会话全览 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 桌面端新增「会话全览」：每个进行中的会话各占一个原生 webview 格子，自动网格均分、新会话自动加格、结束后的格子可手动关闭，并复用分屏列拖拽、修掉拖拽缝透底。

**Architecture:** 在现有 `st.split` 之外另起一份全览状态（格子表 + 列边界），复用 `open_view` 的桌面子 webview 池与 `clamp_edge` 钳制；`collect_sessions` 的每轮快照驱动「只加不删」的同步；格子 label 带会话身份，`pending_session` 由单条改成 label→sid 的 map；注入立面加关闭按钮与运行时钩子，关闭动作由 Rust 复核 running 状态后落地。

**Tech Stack:** Tauri v2（Rust `lib.rs`）、Vite + 原生 JS（`app/src/main.js`、`app/index.html`、`app/src/style.css`）、`node:test` 守卫/单测、Rust `#[cfg(test)]` 单测。

**Spec:** `docs/superpowers/specs/2026-11-14-session-overview-design.md`

## Global Constraints

- 桌面专属：`#[cfg(desktop)]`；移动端命令返回 `Err("手机上没有会话全览")`。
- 不碰认证 / 隧道 / relay，不新增端点，不新增免认证入口。
- `running === true` 是唯一「进行中」判据（`lib/sessions.mjs:90`），壳不复制归档语义。
- `OVERVIEW_MAX = 12`；`OVERVIEW_GAP` 沿用 `SPLIT_GAP = 10.0`。
- 用户原话「仅在会话结束时可以关闭，会话进行中不允许关闭，否者会和自动显示进行中会话打架」。
- 用户原话「如果复用原来的分屏，拖拽调整大小本身没成本的话就加上这个能力，但是注意现在那个8px的拖拽区是透底的，有这个bug」。
- TDD 先红后绿；提交前 `npm run check` 全绿 + `cargo test --lib` 全绿。
- 产物（`dist/`、`*.apk`、`*.msi`、`target/`）不入库；完成 = 代码 + 测试 + 文档。

## Review Focus

1. 同一台机器同时有两个 running 会话 → 必须是两个不同 label、两个独立 webview，且各自落到自己的 sid；测试：Task 1 的 `overview_label` 唯一性 + Task 3 的 `plan_overview_cells` 去重。
2. 多格首次同时加载 → 每条 pending 各自消费，不互相覆盖；测试：Task 2 的 `take_pending` 按 label 取、取完即删。
3. 会话从 running 变结束、用户点关闭 → 该格消失且**不会**被下一轮自动加回；测试：Task 3 的 `sync_overview` 对已关闭格不再补。
4. 进行中会话点关闭 → 必须被拒绝（Rust 复核），格子仍在；测试：Task 4 的 `can_close_cell`。
5. 窗口 resize / 0 宽 / 只有 1 格 / 超过 12 格 → 网格边界不越界、不 NaN、不新建第 13 格；测试：Task 1 的 `grid_bounds` 边界用例。
6. 拖拽缝的整条宽度都要不透明且能吃事件；测试：Task 5 的 CSS 守卫断言。

---

### Task 1: 网格与格子身份的纯函数（Rust）

**Files:**
- Modify: `app/src-tauri/src/lib.rs:1091-1184`（紧挨 `normalize_edges` 一组纯函数之后）
- Test: `app/src-tauri/src/lib.rs` 文件尾部 `#[cfg(test)] mod tests`（`cargo test --lib`）

**Interfaces:**
- Produces:
  - `fn grid_shape(n: usize) -> (usize, usize)` → `(cols, rows)`，0 格返回 `(0,0)`。
  - `fn grid_bounds(width: f64, height: f64, n: usize, gap: f64) -> Vec<(f64, f64, f64, f64)>` → 每格 `(x, y, w, h)`，按行优先排列。
  - `fn overview_label(id: &str, channel: &str, session_id: &str) -> String` → 稳定、唯一、不含裸 `-` 歧义。
  - `fn is_overview_label(label: &str) -> bool`
  - `fn running_cells(payload: &serde_json::Value) -> Vec<OverviewCell>`
  - `pub struct OverviewCell { pub server_id: String, pub channel: String, pub session_id: String, pub title: String }`

- [ ] **Step 1: 写失败测试** — `grid_shape(6) == (3,2)`、`grid_shape(1) == (1,1)`、`grid_shape(0) == (0,0)`、12 格不越界、`grid_bounds` 首格 x=0/y=0、末格右边界 <= width、宽高非有限时不产生 NaN；`overview_label` 同机双会话不相等且 `is_overview_label` 为真；`running_cells` 从带 running/非 running/离线的快照里只挑出 running 且带对 channel。
- [ ] **Step 2: 跑红** — `cd app/src-tauri && cargo test --lib` 期望编译失败（函数/类型不存在）。
- [ ] **Step 3: 最小实现** — `grid_shape`: `cols = (n as f64).sqrt().ceil() as usize`；`grid_bounds` 用列均分 + 行均分、每边扣 `gap/2`、末列/末行吃余数、`max(1.0)` 保底；`overview_label` 用 `format!("pocket-{id}-{ch}-ov{}", hex_hash(session_id))`，hash 取 `DefaultHasher` 的稳定 u64 十六进制（与 `embed_proxy::embed_port_for` 同一手法，不引入新依赖）；`running_cells` 只读 `servers[].workspaces[].sessions[]`，`server.online` 为 false 时跳过，`channel` 取 `servers[].channel`。
- [ ] **Step 4: 跑绿** — `cargo test --lib` 期望 PASS。
- [ ] **Step 5: Commit** — `test(app): 会话全览的网格与格子身份先红后绿`

### Task 2: 全览状态与 pending map（Rust）

**Files:**
- Modify: `app/src-tauri/src/lib.rs:300-318`（`AppState`）、`:320-350`（`Default`）、`:907-940`（`open_session`）、`:3450-3463`（`on_page_load`）

**Interfaces:**
- Consumes: Task 1 的 `OverviewCell` / `overview_label`。
- Produces:
  - `AppState.overview: Vec<OverviewCell>`、`overview_edges: Vec<f64>`、`overview_closed: Vec<String>`（已手动关闭的格子 key）、`pending_sessions: HashMap<String, String>`
  - `fn pending_key(cell: &OverviewCell) -> String`（= `overview_label(...)`）
  - `fn take_pending(st: &mut AppState, label: &str) -> Option<String>`

- [ ] **Step 1: 写失败测试** — `take_pending` 两个 label 各放一条，取 A 只删 A、B 仍在；取不存在的 label 返回 None 且不动其它。
- [ ] **Step 2: 跑红** — `cargo test --lib` 期望失败。
- [ ] **Step 3: 最小实现** — 把 `pending_session: Option<(String,String)>` 改成 `pending_sessions: HashMap<String,String>`；`open_session` 仍写单条但改用 map 的 `insert`；`on_page_load` 改调 `take_pending`；`Default` 补三个新字段的空值。
- [ ] **Step 4: 跑绿** — `cargo test --lib`；并确认现有 `open_session` 行为不变（单格路径）。
- [ ] **Step 5: Commit** — `refactor(app): pending_session 改按 label 排队，支持多格同时加载`

### Task 3: 全览进入 / 自动同步 / 关闭 / 退出（Rust）

**Files:**
- Modify: `app/src-tauri/src/lib.rs:1566-1634`（`enter_split` 之后新增一组）、`:853-872`（`spawn_sessions_sync` 内挂同步）、`:2358-2431`（命令区）、`:3372-3378`（`generate_handler!`）

**Interfaces:**
- Consumes: Task 1/2 的全部产物；`collect_sessions`、`sessions_line`、`entry_url`、`open_view`、`set_*bounds`。
- Produces:
  - `fn plan_overview_cells(current: &[OverviewCell], payload: &serde_json::Value, closed: &[String], max: usize) -> Vec<OverviewCell>`（纯函数：running ∩ 未关闭 ∩ 未超上限，保留 current 顺序，新会话追加）
  - `fn enter_overview(app: &AppHandle, shared: &Shared) -> Result<Vec<String>, String>`
  - `fn sync_overview(app: &AppHandle, shared: &Shared, payload: &serde_json::Value)`（只加不删）
  - `fn close_overview_cell(app: &AppHandle, shared: &Shared, label: &str) -> Result<(), String>`
  - `fn exit_overview(app: &AppHandle, shared: &Shared)`
  - 命令：`overview_all` / `overview_exit` / `overview_state` / `overview_layout` / `overview_resize` / `overview_close`
  - 事件：`pocket://overview`（`{labels}`）、`pocket://overview-layout`（`{labels, edges, gap, minCell, cols, rows}`）

- [ ] **Step 1: 写失败测试** — `plan_overview_cells` 覆盖：新 running 追加；已结束的旧格保留；已关闭的不再补；第 13 个被截掉；同机双会话都进表；两次调用幂等。
- [ ] **Step 2: 跑红** — `cargo test --lib` 期望失败。
- [ ] **Step 3: 最小实现** — `enter_overview` 先 `exit_split`、拉一次 `collect_sessions`、按 plan 写 `st.overview` + `overview_edges = normalize_edges(cols)`、逐格 `open_view_labeled`（见 Task 3b）、`set_grid_bounds`、广播；`sync_overview` 在 `spawn_sessions_sync` 每次拿到 payload 后调，只在 `!st.overview.is_empty()` 时生效；`close_overview_cell` 复核 `can_close_cell`（Task 4）后移除 + 记入 `overview_closed` + 重排 + 广播；`exit_overview` 清状态、隐藏所有全览格、广播空表。
- [ ] **Step 3b: `open_view_labeled`** — 把 `open_view`（`:1398-1518`）抽成 `open_view_labeled(app, shared, label, id, channel, url)`，原 `open_view` 委托给它；桌面分支里 `WebviewBuilder::new(label.clone(), …)` 用传入 label，`touch_view_lru` 在全览期间与分屏同样跳过淘汰（`!st.split.is_empty() || !st.overview.is_empty()`）。
- [ ] **Step 4: 跑绿** — `cargo test --lib`。
- [ ] **Step 5: Commit** — `feat(app): 会话全览——每会话一格，新会话自动加分区`

### Task 4: 底栏关闭按钮与关闭复核（Rust）

**Files:**
- Modify: `app/src-tauri/src/lib.rs:2519-2700`（`control_bar` 注入模板）、`:2930-2996`（`REMOTE_FACADE_CSS`）、`:1311-1352`（`inject_bar`）、`:1428-1463`（`on_navigation`）、`:3428-3464`（`on_page_load`）

**Interfaces:**
- Consumes: Task 3 的 `overview` / `overview_closed`。
- Produces:
  - `fn can_close_cell(cell: &OverviewCell, payload: &serde_json::Value) -> bool`（纯函数：该 sid 已不在任何 running 集合里）
  - `fn set_cell_closable_js(closable: bool) -> String`（生成 `window.__pocketSetCellClosable(bool)` 调用）
  - 注入底栏新增 `<button class="gear cell-close" … dshpocket://close-cell?label=…>`，图标用内联 SVG（不引外链图片）

- [ ] **Step 1: 写失败测试** — `can_close_cell`：还在 running → false；变非 running → true；快照里整台离线 → true（不阻着用户收）；同一 sid 在别的机器下重名不受影响（按 server_id + sid 匹配）。守卫测试断言注入模板含 `cell-close` 与 `dshpocket://close-cell`，且 CSS 里该按钮进行中为 `disabled` 态。
- [ ] **Step 2: 跑红** — `cargo test --lib` + `npm test -- test/guards/remote-facade.test.js` 期望失败。
- [ ] **Step 3: 最小实现** — `control_bar` 末尾追加关闭按钮（仅 `data-pocket-split` / 全览形态下显示）；`inject_bar` 末尾追加一次 `set_cell_closable_js`；`spawn_sessions_sync` 每轮对所有全览格 eval 刷新可用态；`on_navigation` 的 `host == "close-cell"` 分支解析 `label` → `close_overview_cell`，并 `return false` 不导航。
- [ ] **Step 4: 跑绿** — 两个测试命令。
- [ ] **Step 5: Commit** — `feat(app): 全览格底栏可关闭已结束的会话，进行中由 Rust 复核拦住`

### Task 5: 前端按钮、网格把手、透底修复（JS / CSS / HTML）

**Files:**
- Modify: `app/index.html:21-24`（顶栏 actions）、`app/src/main.js:711-750`（按钮逻辑旁新增）、`:752-859`（把手/布局）、`:907-928`（平台可见性）、`:1124-1152`（事件监听）、`app/src/style.css:326-350`（缝样式）
- Test: `test/split-layout.test.js` 扩充、`test/guards/mobile-ia.test.js` 或新 `test/guards/overview.test.js`

**Interfaces:**
- Consumes: Task 3 的命令与事件名、`app/src/split-layout.js` 的 `edgesToHandles` / `clampFraction` / `pixelToFraction`。
- Produces:
  - `async function toggleOverview()`（与 `toggleSplit` 同构；进全览前先 `split_exit`，进分屏前先 `overview_exit`）
  - `function syncOverviewBtn()`
  - `applyOverviewLayout(payload)` → 复用 `applySplitLayout` 的把手渲染，但 `cols/rows` 由 payload 给，竖向把手跨所有行
  - `queueOverviewResize(index, fraction)` → `invoke('overview_resize', …)`
  - `#overviewBtn`（桌面端可见，与 `#splitBtn` 并列）

- [ ] **Step 1: 写失败测试** — 守卫断言 `index.html` 有 `#overviewBtn`、`main.js` 调 `overview_all/overview_exit/overview_resize`、`.split-handle` 有 `background:` 声明（修透底）、`edgesToHandles` 对 `cols-1` 条列边界返回同样条数。
- [ ] **Step 2: 跑红** — `npm test -- test/guards/overview.test.js test/split-layout.test.js` 期望失败。
- [ ] **Step 3: 最小实现** — 按钮 + 互斥切换 + 两个新事件监听；把手层按 `cols` 把竖向把手的高度铺满全窗（而不是只一行）；`.split-handle` 加 `background: var(--bar-solid)` 与 `box-shadow` 让 10px 缝实心；`overview_resize` 复用 `queueSplitResize` 的每帧一次 IPC 结构。
- [ ] **Step 4: 跑绿** — `npm test`。
- [ ] **Step 5: Commit** — `feat(app): 会话全览按钮与网格列拖拽，修拖拽缝透底`

### Task 6: 文档、待办与全量验证

**Files:**
- Modify: `docs/ARCHITECTURE.md`（新增全览一节）、`docs/待办.md`（只留未完成项）、`docs/CHANGE_CHECKLIST-PITFALLS.md`（记透底坑）、`app/index.html:56`（删过时注释「嵌入模式开关…都在这一页」）
- Test: `test/guards/docs.test.js`

- [ ] **Step 1:** 写文档，并在 `docs/待办.md` 记「真机验收：新会话自动加格 / 结束后可关 / 进行中关不掉」三条带判据的未完成项。
- [ ] **Step 2:** `npm run check`（期望 exit 0）、`cd app/src-tauri && cargo test --lib`（期望全绿）、`npm run test:cov:gate`（不低于基线）。
- [ ] **Step 3:** 覆盖率若提升，`node tools/cov-baseline.mjs --update` 并同步 `docs/testing/测试体系.md §5`。
- [ ] **Step 4: Commit** — `docs(app): 会话全览的架构与验收判据`

### Task 7（独立任务，见 m02840）: 打包最新 Windows 版并安装

- [ ] 等功能验证通过后执行 `npm --prefix app run tauri -- build`（`bundle.targets="all"` → msi + nsis），先停掉正在跑的 `dsh-pocket-app` 进程，静默安装，回报产物路径与版本号。
- [ ] 注意每次 pwsh 需显式设 `JAVA_HOME` / `ANDROID_HOME` 无关，但 `app/.env` 的 `VITE_UPDATE_URL` 必须在（`app/build-env.mjs` 构建守卫）。

## Self-Review

- **Spec coverage**：自动加格（Task 3 `sync_overview`）、仅结束可关（Task 4 `can_close_cell`）、每格底栏图片（Task 4）、复用列拖拽（Task 5）、透底修复（Task 5 CSS）、网格均分（Task 1）、上限 12（Task 1/3）、手机端提示（Task 3 命令）、互斥（Task 5）均有归属。
- **Step scan**：每步一条可验证动作；纯函数只给签名 + 一句算法，不抄函数体。
- **Type consistency**：`OverviewCell` / `overview_label` / `pending_key` / `close_overview_cell` 全程同名；事件名 `pocket://overview` 与 `pocket://overview-layout` 前后一致。
- **Review Focus**：6 条各自挂到 Task 1/2/3/4/5 的测试步骤。
- **Proportion**：计划不转录实现代码，只固定签名与判据。
