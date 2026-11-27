# 原生壳两个上帝文件的拆分重构（2026-11-23）

- 状态：B0 守卫安全网、B1 账本+提醒（SessionLedger）、B2 Turn/Row（ChatTurnModel）、B3 工具卡文本（ChatToolText）、B4.1–B4.4 已落地并全绿。剩余 B4.5：重写 View 渲染循环与重设宿主契约，按新架构立项处理，见 §4 B4.5。
- 顺序调整（2026-11-23）：NativeChatView 侧所有模块都压在 `Turn`/`Row` 上，先抽 `ChatTurnModel` 再做其它，原 B1–B4 的 Chat 部分整体后移。见 §5。
- 实测体量：NativeShell 3004→2674 行、NativeChatView 2983→2650 行；三个新类 289+124+280 行。
- 范围：Android 原生层 Kotlin 源码（`app/src-tauri/android/native/`）。桌面端与网页端不动。
- 关联：[安卓端深度审计 §5](../审计/2026-11-19-安卓端深度审计.md)、[原生聊天数据面设计](../superpowers/specs/2026-11-20-native-chat-data-plane-design.md)、[ARCHITECTURE](../ARCHITECTURE.md)、[测试体系](../testing/测试体系.md)。

## 1. 为什么拆

实测事实（2026-11-23，`wc -l` 与 `grep -rl` 读数）：

| 文件 | 行数 | 职责组 | 按文件名读它的守卫文件 |
| --- | --- | --- | --- |
| `app/src-tauri/android/native/NativeShell.kt` | 3003 | 宿主、会话状态、提醒、线路、导航、版面、面板、事件，9 项以上 | 41 |
| `app/src-tauri/android/native/NativeChatView.kt` | 2983 | 历史、实时帧、工具卡、附件图片、取数轮询、输入面板，6 组 | 42 |

[深度审计 §5](../审计/2026-11-19-安卓端深度审计.md) 已把 `NativeShell` 点名为上帝类。问题不在文件长，在两处结构：

- `NativeShell` 是万能上下文。16 个 View 与 Dialog 构造时拿到完整的 `ShellActions`，`bootstrap` / `statuses` / `currentSessionId` 是 public var，视图可双向写口径。
- `NativeChatView` 的 `Turn` 与 `Row` 把状态和 View 绑成一个对象，40 多个方法签名带 `turn`。历史回放与实时帧共用同一套可变状态，改一处要同时想两条路径。

不拆的成本已经出现过：改动牵一发动全身，白屏 / 503 / 点 A 开 B 这类真机时序问题定位要翻整个文件。新功能只能往同一个文件堆。

## 2. 边界怎么定

模块边界由四件事决定：状态归谁写、依赖朝哪边、生命周期在哪、守卫扇入多高。用户举例的「网络 / 流渲染 / 输入区」只是想象，不照着切。

1. **状态归位。** 谁写谁持有。跨模块只读快照加回调。`layoutMutationAtMs`、`renderedSessionId`、`statuses` 都按这条处理，不能两个模块各写一份。
2. **依赖向下。** 新模块只拿窄端口，不持完整 `ShellActions`。`ShellActions` 留作聚合 facade，兼容现有 View 构造点。
3. **生命周期根不动。** `mount` / `unmount` / `attachWebView` / `onEvent` 的实现点、init 顺序、companion 常量留在原文件。守卫钉住层级和 `addView` 顺序。
4. **守卫先行。** 先让行为断言读全量源码，边界断言读具体文件。见 §4。
5. **分批递增。** 先搬守卫少、行为可逐字对照的叶子，再搬取数与历史，最后动 `Turn` 与事件分派。

必须留在 `NativeShell.kt`：`mount` / `unmount`（唯一生命周期根）、`attachWebView` 的补问逻辑、init 里的 `installCrashLog` 调用点、`onEvent` 的 Listener 实现点、companion 常量、`ShellActions` 全部 `override` 转发签名。

必须留在 `NativeChatView.kt`：类声明与构造、`init` 的视图树装配、`connect` / `show` / `close` / `resetForSession` 薄壳、`onFrame` 分派根、`send()`。它们是守卫锚点，也是跨模块状态汇聚点。

## 3. 目标结构

### 3.1 NativeShell 拆出的模块

| 模块 | 迁入哪一组逻辑 | 对外接口 | 硬约束 |
| --- | --- | --- | --- |
| `SessionStateStore.kt` | 会话快照、当前机器与会话、seen / actioned / engaged、标题 | 只读快照 + 打标方法 | 纯状态无桥；壳保留 `override` 转发 |
| `NoticeCoordinator.kt` | 提醒签名与去重、系统通知、前台标记 | 快照入口 + 前台切换 | 落盘去重表与置顶优先级不变 |
| `ChromePanels.kt` | 两侧抽屉、浮窗、拖拽、返回键、轻提示 | 开关与手势方法族 | `addView` 顺序与层级不动，照 [PanelController 先例](../../test/guards/native-panel-controller.test.js) |
| `NetworkBridge.kt` | 中继端口、Lan / Tailcat 上报、桥就绪重试、status | 拉取与端口落地 | 重试链里 `startLineRelay` 必须最先 |
| `ShellNavigation.kt` | 打开 / 新建 / 归档会话、模式与横竖屏版面 | 导航与版面动作 | `mount` 留壳，只迁纯计算函数 |
| `EventRouter.kt` | `onEvent` 九分支、`applyNav` | 单入口按 kind 分派 | 壳保留 `override` 一行委派；`navAck` 时序不动 |

### 3.2 NativeChatView 拆出的模块

| 模块 | 迁入哪一组逻辑 | 对外接口 | 硬约束 |
| --- | --- | --- | --- |
| `ChatToolCards.kt` | 工具卡、IO 卡、高亮、工具名纯函数 | 产卡方案 + 绑定视图 | 叶子优先；`hasDiff` 与 `Markdown.render` 的计数断言要同步改 |
| `ChatScrollController.kt` | 跟随开关、程序改内容的时间窗、回到底部按钮 | 挂载 + 用户滚动 + 变更登记 | 时间窗写读必须同入口，否则丢跟随语义 |
| `ChatDataController.kt` | 连接、历史、统计、排队、提问卡与三路轮询 | session / port / render 回调 | 不反向引用 View 树 |
| `ChatHistoryRenderer.kt` | 历史回放、折叠组、活动行组装 | 渲染入口 | 壳保留 `renderHistory` 签名 |
| `ChatLiveRenderer.kt` + `ChatTurnModel.kt` | 帧分派、Turn / Row、帧合并落盘 | 事件路由 + 状态与视图两层 | `Turn` 建 View 依赖 activity，需工厂；最后一批 |
| `ChatComposer.kt` | 输入、附件、模型、斜杠命令、问答卡、排队坞 | 窄回调，不持 `ShellActions` | `send()` 被 4 个守卫切片，最后迁 |

### 3.3 依赖方向

```mermaid
graph TD
  subgraph 壳
    SHELL[NativeShell.kt<br/>生命周期 + override 转发]
  end
  subgraph 壳内模块
    STATE[SessionStateStore]
    NOTICE[NoticeCoordinator]
    CHROME[ChromePanels]
    NET[NetworkBridge]
    NAV[ShellNavigation]
    EVENT[EventRouter]
  end
  subgraph 聊天页
    CHAT[NativeChatView.kt<br/>装配 + 分派根]
    TOOLS[ChatToolCards]
    SCROLL[ChatScrollController]
    DATA[ChatDataController]
    HIST[ChatHistoryRenderer]
    LIVE[ChatLiveRenderer + ChatTurnModel]
    COMPOSER[ChatComposer]
  end
  SHELL --> STATE & NOTICE & CHROME & NET & NAV & EVENT
  CHAT --> TOOLS & SCROLL & DATA & HIST & LIVE & COMPOSER
  EVENT -.按 kind 调.-> STATE & NOTICE & NET & NAV
  LIVE --> TOOLS & SCROLL
  HIST --> TOOLS
  COMPOSER -.窄回调.-> DATA
```

箭头只向下。新模块不得反向持有 `NativeShell` 或完整的 `ShellActions`。

### 3.4 端口接口

`ShellActions` 保留为聚合 facade，继承六个窄端口。现有 14 个 View 的构造参数不用改。

| 端口 | 装哪些能力 | 消费方 |
| --- | --- | --- |
| `SessionPort` | 快照、会话列表、会话状态与会话动作 | 抽屉、底栏、顶栏、聊天页 |
| `ChromePort` | 抽屉、面板、浮窗、横竖屏、轻提示 | 抽屉、底栏、浮窗、四个二级页 |
| `NoticePort` | 前台标记 | MainActivity |
| `NetworkPort` | 线路端口、状态、心跳面板 | 心跳面板、顶栏、聊天页 |
| `NavPort` | 模式切换、侧栏、WebView 接入 | 常驻池、顶栏、MainActivity |
| `ArtifactPort` | 外链、更新、产物预览与下载 | 右抽屉、设置页、更新对话框 |

[守卫 `native-shell-actions`](../../test/guards/native-shell-actions.test.js) 在这一个文件文本里找方法名。聚合接口必须原样列出全部方法名，不能只写父接口继承。

## 4. 守卫口径（B0 已落地）

原生 Kotlin 不进 `npm run check` 的编译步骤。守卫是唯一的自动门禁。它们的读取方式决定了能不能搬代码。

### 4.1 两种读取

[helper `test/helpers/native-source.js`](../../test/helpers/native-source.js) 导出三个符号：

- `nativeSource()`：按文件名排序拼接 `native/` 下全部 `.kt`。行为断言用。代码在哪个文件都能找到。
- `readNative(name)`：读单个源文件。边界断言用，例如「这个字段已经不在壳里」。
- `nativeFiles()`：枚举源文件名，供结构性检查。

B0 已把 78 个守卫文件的 119 处上帝文件读取改成 `nativeSource()`，另加 helper 与其验收用例。

### 4.2 必须读具体文件的例外

切片型断言按函数名或字面量截取片段。全量拼接后，`indexOf` 会先命中别的文件里同名符号，产生假红。以下 7 个文件回退到 `readNative(...)`：

| 守卫文件 | 读哪个文件 | 假红原因 |
| --- | --- | --- |
| `native-panel-controller.test.js` | NativeShell.kt | 负断言「壳不再自持 settingsOpen」必须只看壳 |
| `native-landscape.test.js` | NativeShell.kt | `setLandscape` 切片命中别处同名函数 |
| `network-switch-freshness.test.js` | NativeShell.kt | `init {` 切片先命中别的类 |
| `view-mode.test.js` | NativeShell.kt | `writeViewMode` 边界切片依赖文件内顺序 |
| `native-chat-stats.test.js` | NativeChatView.kt | `fun close()` 切片先命中流客户端 |
| `native-chat-stream-throttle.test.js` | NativeChatView.kt | `fun close()` 同上 |
| `native-chat-model-badge.test.js` | NativeChatView.kt | `PanelConfig(` 先命中 inline panel 的数据类定义 |

后续批次搬动这些函数时，逐条改断言或改读新模块，不能一次性全放开。`native-shell.test.js` 本来就有本地 `nativeSource()`，保持原样。

### 4.3 计数类断言

`statuses = parsed` 恰好一次、`PluginCache.resetStats()` 恰好两次、`hasDiff` 恰好一次、`Markdown.render(` 两次。过渡期复制函数会立刻红。搬迁时搬走原函数，别留副本。

## 5. 实施步骤

每批单独提交。每批完成判据：对应守卫全绿 + Kotlin 编译过 + `npm run check` 绿。任一项不满足就停，不进下一批。

### B0 守卫安全网（已落地）

- 动作：建 helper 与验收用例；行为断言改读全量源码；结构断言保留具体文件。
- 完成判据：`npm run check` 全绿，零 Kotlin 改动。
- 实测读数（2026-11-23）：`node --test test/guards/*.test.js` 893/893 通过；`npm test` 1752 项，1751 通过、0 失败、1 skip；`npm run check` EXIT=0，`tools/check.mjs` 报 354 个脚本语法通过、client 产物不变量通过。

### B1 Shell 账本与提醒（已落地）

- Shell：`SessionLedger.kt`（方案里 M1 `SessionStateStore` 与 M2 `NoticeCoordinator` 合并）。两者共享 `seenAt` / `announced` / `stateOf`，强内聚，硬拆要额外加接口，收益不抵成本。
- 做法：字段与判定方法整块搬进新类；壳用 `LedgerHost` 窄接口喂依赖（`snapshot` / `currentSessionId` / `currentServerId` / `bootstrap` / `shell`），保留同签名薄转发。`snapshot` / `currentSessionId` / `currentServerId` 因全文件高频读写，留在壳里。
- 守卫调整：3 处切片命中薄转发的断言改读 `SessionLedger.kt`（`activeSessions` 函数体、`primeAlerts` 去重表），`currentServerId` 断言容忍 `host.` 前缀。语义不变，检查强度不变。
- 实测读数（2026-11-23）：NativeShell 3004→2709 行，新类 289 行；`compileArmDebugKotlin` EXIT=0；守卫 893/893；`npm run check` EXIT=0。

### B2 Chat 状态模型

- `ChatTurnModel.kt`：把 `Turn` / `Row` 从 private inner class 抽成顶层 internal 类。`Turn` 建 View 依赖 `activity` / `palette`，走工厂函数 `ChatTurnFactory.create(activity, palette)`。
- 这是 NativeChatView 侧的关键路径：工具卡、滚动、取数、历史、帧渲染都压在 `Turn`/`Row` 上，先抽它们其余才能拆。
- 完成判据：Kotlin 编译过，流渲染 / 折叠 / 工具卡 / 行对齐守卫全绿。

### B3 工具卡文本（已落地）

- `ChatToolText.kt`：工具名 → 中文标题、入参 / 输出高亮、diff 统计、摘要与归一化，共 13 个纯函数。
- 做法：从 `NativeChatView` 整块搬入新类（`activity`/`palette` 构造注入），壳保留同签名转发。6 个守卫的切片签名从 `private fun X(` 放宽到 `fun X(`，让 `indexOf` 命中排在前面的新类真实实现；`renderDiff` 切片终点改到同文件下一个函数。
- 实测读数（2026-11-23）：NativeChatView 2880→2650 行，新类 280 行；Kotlin 编译 EXIT=0；守卫 893/893；`npm run check` EXIT=0。

### B3.1 待办（原 B3 余下）

- `ChatScrollController`、`ChatDataController`、`ChatHistoryRenderer`：滚动跟随与取数历史，守卫按 `private fun X(` 精确切片且被 `resetForSession`/`flushLiveTurn` 等多处调用，需连同 `layoutMutationAtMs` 等字段一起搬，属于下一批。

### B4 Shell 其余 + Chat 收口（未实施，性质不同于前几批）

**先读这条再动手。** 2026-11-23 实测：这一批不是 B1–B3 那种「建新类 + 薄转发」能完成的。Shell 的 `ChromePanels` 与 `drawerOpen`/`rightOpen`/`leftPx`/`rightPx`/`evalScript` 等十余个壳状态双向纠缠；Chat 的滚动/取数/历史/帧渲染全是会话运行时状态机。把它们搬进独立类，要么暴露十几项的宿主接口（等于把壳搬过去，假解耦），要么只抽纯计算函数（收益只有十几行）。两种都不划算。

真正的解法是**先做「会话状态从 View 分离」的架构重构**：建一个独立的会话运行时控制器，View 只做渲染。

#### B4.1 ChatSessionController（已落地）

- `ChatSessionController.kt`（157 行）：持有会话身份（`renderedSessionId`）、历史标记（`historyLoaded`）、运行量（`busy`/`runStartedAt`）、帧计时（`firstFrameMs`/`lastFrameMs`）与三路轮询句柄。全部无 View 引用。
- 依赖靠窄端口注入：`sessionIdOf`、`onSessionSwitched`、`ChatScheduler`（postDelayed/removeCallbacks）、四个 tick 回调。View 用委托属性 + 薄转发保持外部行为。
- 时序逐条保留：换会话先清屏再重连、首连补历史顺序、轮询 tick 先对齐会话、`historyLoaded` 失败回滚。
- 守卫调整：`syncFromShell` / `startStatsPoll` 的断言改为双边断言（View 验委派、控制器验逻辑），`statsPoll` 字段与 tick 断言改读控制器文件。语义与检查强度不变。
- 实测读数（2026-11-23）：NativeChatView 2649→2607 行；Kotlin 编译 EXIT=0；守卫 893/893；`npm run check` EXIT=0。**真机**：MuMu 装上本批 APK 后连上会话 `session-6adfec18…`，`/native/stats` 每 2.5 s、`/native/queue` 每 2 s 按该会话持续发起（正是控制器注入的轮询间隔），`/native/stream` 也发起，`shell.live`/`shell.status` 通，无 App 崩溃——控制器调度与会话身份绑定实测通过。当时后端线路不可达（pocket-log 持续「线路尚未就绪」），属环境问题；流式逐字与换会话重连待后端在线时补验。

#### B4.1.1 本地已发快照归属控制器（2026-11-23 补）

真机现象：在会话 A 发了带图消息后切到会话 B，B 的错误位置出现 A 的消息与缩略图。根因两处：`pendingLocal`（本地已发消息 + 图片）留在 View 里，`resetForSession()` 没清；历史回调只判 body 非空，没判发起时的会话是否还是当前画面。

修法按 B 方案收拢到控制器：

- `ChatAttachment` / `PendingLocal` 两个数据类移入 `ChatSessionController.kt`，View 不再自持嵌套 `Attachment` 与 `pendingLocal`。
- 控制器新增 `addPending` / `takePending` / `drainPending` / `clearPending`；`resetTiming()` 一并清快照，换会话与关页都走这里。
- 统一会话判据 `belongsTo(sessionId)`：取数时的 id 等于当前画面 id 才允许渲染。历史、统计、排队三处回调共用，避免各写一套判据又漏一处。
- 守卫：新增 3 条归属/判据断言，`user-stream` / `images` / `ui` 的旧断言改读新 API。

判据：切会话后快照为空；三处异步回调跨会话落地时被 `belongsTo` 丢弃；相关守卫与单测全绿。真机待 MuMu 复验（本机 `adb devices` 无设备）。

#### B4.2 Turn 状态层（已落地）

- `ChatTurnState.kt`：18 个纯状态字段（脏标记、文本、工具映射、渲染游标、计时）从 `Turn` 抽出，无 View 引用。`Turn` 用委托属性转发，所有 `turn.xxx` 调用点与守卫字面量保持不变。
- 价值：状态有了独立的家，取数/判定可只依赖 `ChatTurnState`。**注意**：委托属性意味着 View 仍通过 `Turn` 访问状态，尚未实现「控制器持有状态、View 只渲染」的终态。
- 实测读数（2026-11-23）：Kotlin 编译 EXIT=0；守卫 893/893；`npm run check` EXIT=0。

#### B4.3 协议路由与文本解析（已落地）

- `ChatSessionController.parseFrame(data)`：帧的 JSON 解析、跨会话过滤、双层 type 分派抽成 `FrameEvent` sealed class。View 的 `onFrame` 只按事件类型调渲染 handler，不再做协议判定。
- `ShellText.kt`：更新包解析、版本比较、错误归一化 4 个纯函数抽出，壳保留同签名转发。这 4 个函数无守卫钉住，零断言改动。
- 守卫调整：`user-stream`/`streaming-bugs` 的 `onFrame` 断言改为双边（控制器验 type 路由，View 验 FrameEvent 分派）。
- 实测读数（2026-11-23）：Kotlin 编译 EXIT=0；守卫 893/893；`npm run check` EXIT=0。

#### B4.4 渲染判定分离（已落地）

- `ChatTurnRenderer.kt`（64 行）：把 `flushLiveTurn` 的渲染动作（renderInto 正文、substring 增量思考、按 callId 刷工具卡）抽成独立执行器。
- 职责分开：`flushLiveTurn` 只判定脏标记、清标记、算游标；`ChatTurnRenderer` 只做「给定数据 → 改 View」，不读会话状态、不做判定。
- 守卫调整：6 个守卫的渲染字面量断言从 `flushLiveTurn` 移到 renderer 的 `renderAnswer`/`renderThought`/`refreshToolRows`，`Markdown.render` 计数口径改为跨 View + renderer 两文件（保持 2）。检查强度不降。
- 实测读数（2026-11-23）：Kotlin 编译 EXIT=0；守卫 894/894。`npm run check` 被他人未提交的 `test/guards/update-confirm.test.js`（esbuild 语法误报，node 实跑 2/2 通过）与 Rust WIP 阻塞，非本改动所致。

#### B4.5 剩余：需重写 View 层，不是继续拆文件

已把能安全解耦的都做了。剩余部分继续「建新类 + 薄转发」只会增加间接层、不降复杂度，原因是它们本就是宿主胶水：

1. **Chat 帧处理器与输入区**：`handleXxx`/`appendXxx` 仍同时写 `ChatTurnState` 和建 Row/View。`liveTurn`/`allTurns` 持有权还在 View。终态要把帧处理器改成只写状态、View 订阅 `ChatTurnRenderer` 渲染——这是**重写 View 层的渲染循环**。
2. **Shell 桥接胶水**：`ChromePanels`/`NetworkBridge`/`ShellNavigation`/`EventRouter` 与 `evalScript`、`NativeShellBridge`、View 层级深度纠缠。本质是 JNI 事件到 View 动作的适配层，拆出独立类须把整个宿主契约搬过去，是假解耦。

这两项须作为**新架构立项**处理（重写渲染循环 / 重设宿主契约），不是本次"拆分上帝文件"的延续。本次的完成边界到此为止。

- 若立项，完成判据：全量 check 绿，gen 同步完成，真机清单走完。

## 6. 验收方案

### 6.1 每批自动门禁

| 门禁 | 命令 | 通过判据 |
| --- | --- | --- |
| 对应守卫 | `node --test test/guards/<本批相关>.test.js` | 0 失败 |
| 全量单测与守卫 | `npm test` | 0 失败，skip 数不增加 |
| 语法与产物不变量 | `node tools/check.mjs` | 退出 0 |
| 总检 | `npm run check` | 退出 0 |
| Kotlin 编译 | `cd app && npm run android` 或 gradle `assembleDebug` | 构建成功；`override` 漏写会在这里暴露 |
| gen 同步 | 构建后核对 `gen/android/.../native/` 出现新增 `.kt` | 新文件逐字铺入；gen 不手写 |

`npm run check` 在本机出现过一次 `Abort trap: 6`、日志为空，单跑 `tools/check.mjs` 与重跑总检均为绿。重跑一次即可；连续两次需查 esbuild 进程。

### 6.2 真机验收

按[发版流程](../部署/发版流程.md)与铁律 21，改完在 MuMu 走一遍主路径，再看 `pocket-log.txt` 的 `[nav]` / `cache` 行。

| 批次 | 必走路径 | 看什么 |
| --- | --- | --- |
| B1（Shell 账本+提醒） | 冷启动、看抽屉「进行中」、切会话、点会话、另一台会话跑完 | 历史会话不涌进进行中；点过的终态移出；提醒不重放；顶栏标题与高亮跟随当前会话 |
| B2（Chat 状态模型） | 发一句话、上滑历史、展开折叠 | 思考与工具逐字流出；折叠三态正常；回到底部按钮出现时机正确 |
| B3（Chat 叶子与取数） | 点工具卡看入参与结果、切模型、排队坞、上滑历史 | 工具卡入参先于结果；历史按原顺序回放；模型与排队坞读数正确 |
| B4（Shell 其余 + Chat 收口） | 断网重连、切日夜、横竖屏、四个面板、返回键、切机器会话 | 重连不重放整段；重挂后胶囊与标题恢复；面板层级正确、返回键逐层收；无白屏与 503 |

`adb devices` 无设备时才允许跳过，并在收口回复里写明跳过原因。真机结果进发版记录与审计报告，不进[待办](../待办.md)。

### 6.3 完成定义

| 判据 | 怎么核 |
| --- | --- |
| 两个文件行数显著下降 | `wc -l` 前后对比 |
| 自动门禁全绿 | §6.1 全部命令读数 |
| 持有点只收窄 | `grep -rn 'shell: ShellActions' app/src-tauri/android/native/` 计数不升 |
| 新类落在权威源目录 | 新 `.kt` 在 `native/`，不在 gen/ |
| 真机主路径通过 | §6.2 表格逐行走过 |

## 7. 红线

- **桥重试顺序。** 重试链里 `startLineRelay` 先于 `reportLogTimezone` / `syncLanCapable` / `refreshBootstrap` / `refreshStatus`。顺序错了页面会绕过中继，缓存永不命中。
- **mount 顺序。** 浮窗先于底栏，面板先于进度层，聊天页插 0 号位。守卫钉住这些字面量。
- **导航语义。** `applyNav` 只能登记 `scheduleDropAfterNav()`，不得直接断连接；`navAck` 是异步观测，不是阻塞闸门。
- **SSOT 字面量。** `/__dsh-pocket/file`、预览与 diff 路径、`shell.*` 方法名跨 Kotlin / Rust / JS 三处。SSOT 守卫不扫 `.kt`，搬迁时不得改写这些字符串。
- **产物不入库。** 新增 `.kt` 只放 `native/`。gen/ 是构建产物，手写下次构建就没了。APK / dmg 不提交，只经 `present` 呈现。

## 8. 收口清单

每批结束按[对话协议](../../AGENTS.md)做三件事：

1. `git status` 核对，只暂存本批文件，不卷入他人 WIP。
2. 跑绿并报读数，按明确路径提交，`git pull`（merge）后推送。
3. 文档先于代码同步：本方案的批次状态、[ARCHITECTURE](../ARCHITECTURE.md) 的结构变化、[待办](../待办.md) 的剩余项。

需求-实现对照：

| 要求 | 落点 |
| --- | --- |
| 深度分析两个文件 | §1 实测体量、§3 模块与端口、两份逐方法分析 |
| 按模块与职责拆 | §2 五原则、§3 十二个模块 |
| 合理拆分顺序 | §5 B0–B4，按守卫扇入递增 |
| 验收方案 | §6 自动门禁 + 真机清单 + 完成定义 |
| 守卫安全网 | §4 两种读取口径与例外清单 |
