# 架构

## 一句话

本仓只含 App：桌面端是 Tauri 壳，Android 端是原生 Kotlin 壳。两端共用 Rust 业务实现。手机访问能力、设置页、relay 与 Tailcat 都在另外三个仓，本仓只连本机插件代理。

```
app/（桌面 Tauri 壳 / Android 原生 Kotlin 壳）
        │ 两端共用 Rust 业务实现
        │
Rust lib.rs ──JNI──▶ Kotlin 原生壳
        │
本机插件代理 :3081 ──HTTP──▶ dsh web :3080
        │
        ├─▶ dsh-pocket-relay（另一仓）
        └─▶ Tailcat 打洞直连（另一仓）
```

## 关联仓

| 仓 | 职责 |
| --- | --- |
| dsh-pocket-app（本仓） | 桌面 Tauri 壳与 Android 原生壳 |
| dsh-pocket-plugin | DSH 宿主插件、设置页、本机代理 |
| dsh-pocket-relay | 自建中转服务端 |
| dsh-connect-credits | 积分与界面样式插件 |

跨仓改动先到对应仓核对，不在本仓改别人的代码。

## 模块职责

| 位置 | 职责 | 不要做的事 |
| --- | --- | --- |
| `app/index.html`、`app/src/` | 桌面本地页：会话页、设置页；挂载共享抽屉资产 | 不另写一套抽屉渲染，不实现业务状态 |
| `app/src/drawer/` | 桌面共享抽屉资产：左侧竖条、工作区抽屉、底栏、底栏浮窗的唯一真源。本地页 import；远程页经 `include_str!` 内联同一份 | 不重算业务状态；adapter 只提供取数与动作 |
| `design/desktop-left-rail/` | 桌面左侧竖条设计稿（落后于 Kotlin 实现，仅布局参考） | 不当功能真源 |
| `app/src-tauri/src/lib.rs` | Rust 业务真源：持久化、探活、选线、会话聚合、布局裁决 | 不在 Kotlin 里复制第二份 |
| `app/src-tauri/src/line.rs` | 三条线路的统一抽象：内网 / 中转 / Tailcat | 不在页面里猜线路结构 |
| `app/src-tauri/src/native_bridge.rs` | JNI 桥：`shell.*` 命令与 `onEvent` 事件 | 不新增免认证入口 |
| `app/src-tauri/src/shell_api.rs` | 统一接口真源：`shell_dispatch` 单一入口、`shell_emit` 单一出口、capability 校验、事件帧序 | 不在壳侧复制业务语义，不直连 `*_inner` |
| `app/src-tauri/src/shell_config.rs` | 生成物：事件名 / 命令名 / 数据域 / profile / 组件 / 设置项 / 交互常量 | 禁手改，只由 JSON 生成 |
| `app/src-tauri/src/tests.rs` | Rust 验收用例，用 `cargo test --lib` 跑 | 不 `include_str!` 读仓外文件 |
| `app/shell/chrome-config.json` | 壳 UI 与交互 SSOT：profile、组件行为、数据投影索引、设置项、capabilities、手势 / 动画 / 冲突策略 | 唯一可手改的配置；不复制代码里的数字与字段 |
| `app/src-tauri/android/native/ChromeConfig.kt` | 生成物：Kotlin 壳读取 profile、行为、能力、resolver、transition、交互配置 | 禁手改，与 `GeneratedContracts.kt` 同纪律 |
| `app/src-tauri/android/native/` | Kotlin 原生壳真源 | 不在 `gen/` 里改代码 |
| `app/src-tauri/android/native/SessionShadowView.kt` | 进行中会话影子条：贴会话页左缘竖缝，逐格照抄抽屉「进行中」行的真实屏幕几何 | 不自己算行高；不点击跳转；不碰抽屉的 activeSessions 判定 |
| `app/src-tauri/android/tailcat/` | Tailcat 网络栈 Kotlin 真源 | 不在本仓实现 relay |
| `tools/generate-chrome-config.mjs` | 从 JSON 生成 `ChromeConfig.kt` 与 `shell_config.rs` | 不手改两个生成物 |
| `tools/` | 构建与补丁脚本，例如 `patch-android-gradle.mjs` | 不手改生成物 |
| `test/guards/chrome-config.test.js` | 配置结构、覆盖率、生成物新鲜度、hook 存在性守卫 | 不放宽断言来掩盖漂移 |
| `app/shell/i18n/*.json` | 用户可见文案 SSOT：五语对照，key 即中文源串 | 唯一可手改的文案源；不手改生成物 |
| `tools/generate-i18n.mjs` | 从 i18n JSON 生成桌面 JS、Android Kotlin、Rust 三个门面 | 不手改三个生成物 |
| `app/src/i18n/generated.js`、`app/src-tauri/android/native/GeneratedStrings.kt`、`app/src-tauri/src/generated/i18n.rs` | 生成物：各端 `t/setLang/currentLang/fromSystemLang` 门面 | 禁手改；新鲜度与符号由 `test/guards/i18n-generated.test.js` 守卫 |
| `test/guards/i18n-generated.test.js`、`test/guards/i18n-no-hardcode.test.js` | i18n 生成物新鲜度 / 防新增硬编码中文；存量 hash 记在 `i18n-allowlist.json` | 不放宽断言掩盖漂移；迁移完成后清空 allowlist |

`app/src-tauri/gen/android/` 是生成目录，被 `.gitignore` 排除。`npm run android` 的 `preandroid` 先跑补丁脚本，把 `android/native/` 与 `android/tailcat/` 的 Kotlin 逐字铺进 `gen/android/`。改动必须落在 `android/` 真源。

**配置生成纪律。** `app/shell/chrome-config.json` 是壳 UI 与交互的唯一手改源。加 profile、组件、设置项、能力、手势或动画时只改这份 JSON，再跑 `node tools/generate-chrome-config.mjs` 重新生成 `ChromeConfig.kt` 与 `shell_config.rs`。两个生成物与 `GeneratedContracts.kt` 同纪律：禁手改。`node --test test/guards/*.test.js` 断言 JSON 与两个生成物逐字段一致、hook 符号在源码中真实存在。守卫红灯先回补配置或源码，不放宽断言。

**i18n 文案纪律。** `app/shell/i18n/{zh,en,ja,ko,ru}.json` 是用户可见文案的唯一手改源，key 即中文源串。改文案只改 JSON，再跑 `node tools/generate-i18n.mjs` 重新生成桌面 JS、Android Kotlin、Rust 三个门面。三个生成物禁手改。新增用户可见文案必须走 `t()` / `GeneratedStrings.t()`，禁止硬编码中文。收尾必跑 `node --test test/guards/i18n*.test.js`：生成物新鲜度守卫逐字节比对，防硬编码守卫拦清单外新增中文。存量中文按 hash 记在 `test/guards/i18n-allowlist.json`，各 surface 迁移完后重跑 `node test/guards/i18n-no-hardcode.test.js -- --update-allowlist` 收敛，目标清空。

## 关键链路

**业务真源在 Rust。** Kotlin 只画 View。`native_bridge.rs` 用 JNI 暴露 `shell.*` 命令，状态与快照变更用 `NativeShellSink.onEvent` 推回主线程。`lib.rs` 里的 `*_inner` 函数是实体，IPC 与 JNI 转发到同一实现，不复制第二份。

**命令体与分发分支不互调。** 同一能力有两条入口：Tauri 命令体（桌面 `invoke`）与 `native_bridge` 的 `Method` 分支（JNI）。两者都只能调 `*_inner` 实现，任何一边都不许调另一边，否则形成无出口的环——发布档 `panic = "abort"`，栈溢出直接杀进程（见 PITFALLS §5.42）。`shell_dispatch` 只由命令体一侧进入。

**会话产物点击分四档。** 聊天链接、右侧抽屉产物行、底栏产物行三个入口共用同一套规则：带 scheme 的外链交系统 `openExternal`；图片进 `ImageViewerDialog`（按下载端点取原始字节、降采样解码）；代码 / 文本进 `CodeViewerView`（走 `fetchFile` 文本回包）；其余文件先经 `DownloadConfirmDialog` 确认，再交系统 DownloadManager。判顺序先图片后文本，取字节与下载确认都收敛在 `NativeShell` 一处，View 只按类型分流（见 PITFALLS §5.43）。

**会话正文选择。** Markdown 正文段落与表格单元格用 `Theme.selectableText` 创建，长按可交给系统弹选择 / 复制菜单。正文链接不挂 `LinkMovementMethod`：它抢长按手势；`Markdown.enableLinks` 用 `OnTouchListener` 命中 `ClickableSpan` 后触发点击，并在已有选择区时放行抬手，避免复制后误开链接。

**安卓会话过程显示。** 右侧按钮切换详细与精简。NativeChatView 用本机 SharedPreferences 保存选择，所有连接与会话共用，默认详细。详细模式展开当前轮的所有步骤，精简模式收起过程。两种模式都保留正文、错误与总结。切换只改变显示，流继续接收。下一轮开始时收起上一轮，历史组仍可单独查看。

**模型弹窗渠道折叠。** 模型选择面板按渠道分组，点渠道标题收起或展开该组模型行。状态按电脑 id 与渠道 id 存进 `NativeModelMemory`，缺省为展开；关弹窗重开与冷启都沿用同一份记忆。搜索时临时展开命中组，不改写记忆。面板组件只消费 `Group.collapsed` 与 `onToggle`，折叠后重算面板高度，不让底边停在空白上。表头箭头用 24 网格居中路径，绕视图中心旋转；标题与积分固定同一行高，三者始终落在一条中线上。

**进行中会话影子条。** 竖屏抽屉推开后，抽屉右缘与正文之间露出的竖缝里画一条 4dp 细轨，一格对应抽屉「进行中」一条会话。几何是单一真源：`DrawerView` 在进行中列布局完成后用 `getLocationOnScreen` 量每行屏幕 y 与真实高度（含任务条与子代理树撑高），经 `ShellActions.publishActiveRowGeometry` 发布；`SessionShadowView` 照抄这份 `ActiveRowGeometry`，绝不重算 28/10/20 这些常数。两处不在同一父容器，屏幕坐标是唯一公共语言。视图挂在正文同层、吃 `applyShift` 同一份 `translationX`，抽屉推开时始终贴住会话页左缘。状态色沿用 `Theme.palette` 五档，跑过待处理（IDLE 但在进行中区）画灰轨；只读、不点击、不跳转。集合与抽屉共用滤离线的 `activeSessions()`；抽屉还没发布几何时，兜底段按屏幕底边扣掉导航栏、抽屉底栏 `FOOT_DP`、1dp 分隔线与 `ACTIVE_GAP_DP` 反推，不从顶部猜位置。守卫 `test/guards/session-shadow-rail.test.js` 钉住这条链路。

**线路选择。** 先探内网，不通再按优先级退到 Tailcat 或中转。连着外网时后台持续回探内网，恢复后自动切回。地址簿里每台电脑最多三条线路，各自带密码与延迟读数。

**启动时内网地址自愈。** App 打开时后台跑一次：只处理中转可达的电脑，带 PIN 向插件代理的 `/__dsh-pocket/network-config` 只读端点问一次当前内网地址。新地址与地址簿不同才写回；中转不通、地址为空或插件不可达时都不改。端点与积分快照同构，挂在代理已有端口、走统一 `?token=` 鉴权，不新增监听面。

**会话状态补丁。** 插件 `/__dsh-pocket/sessions/stream` 的变更帧改成单会话 `event: patch`；`snapshot` 与旧 `signal` 只唤醒全量重拉兜底，`: ping` 不唤醒。Rust 按机器绑定 rev，丢弃旧帧，把补丁应用到聚合快照与落盘缓存，经 `sessionsPatch` 单一出口推 Kotlin 与桌面立面。新建会话回包也走同一出口，不靠 Kotlin 臆造空行。Kotlin 按机器、工作区、会话 id 合并补丁，不整份替换快照；已读基准、进行中登记与三栏刷新沿用全量快照那套后处理。

**Orca 调度会话。** Orca 的 ACP/CLI 根会话是未登记到 workspaceRegistry 的裸 UUID。插件按 cwd 之外的单源规则把它们收进虚拟分组「Orca 调度」，只保留最近 1 小时有活动的会话，并从日志 observation 补全可读标题、模型与 running/waiting/tasks/agents 状态；行上带 `readOnly` 与 `orchestrated`。Android 抽屉对该虚拟分组不画新建加号、不提供归档手势；打开只读会话时，整个输入区（输入框、附件、权限、模式、模型、发送/停止）禁用并显示只读提示，普通会话不受影响。只读会话跑完只回到空闲：不计入待查看、不留在进行中未确认集合，也不触发完成/等待/失败弹窗与系统通知。Rust 原样透传行字段，Android 只按 `readOnly` 管 View；桌面共享抽屉识别虚拟分组并隐藏加号。

**右抽屉首帧。** 积分与产物首轮取数前，Rust 先推一帧 `loading`。积分有落盘缓存时先推缓存快照，右抽屉于是立刻画出三块内容；没有缓存才画骨架与「正在读取…」。环境、会话产物、积分三块在数据未到时常驻，不再整屏撤成一行提示。切网时内网能力变更同时唤醒三条聚合线程，不让产物和积分等各自的兜底周期。产物快照按会话带 `sessionId`：取数超时只兜同一会话的上一轮，切会话时旧快照不再冒充新会话。产物列表本身由插件只从 `deliverables/presented` 派生，不再扫会话历史的全部变更。

**桌面布局。** 分屏按每台电脑一格，会话全览按每条进行中的会话一格。两者互斥，Rust `AppState` 是布局的唯一真源，窗口缩放时自动保持归一化边界比例。

**会话区让位。** 桌面设置页与主题色等弹窗画在本地页，Tauri 子 WebView 永远在 DOM 之上，所以进非会话视图或开弹窗时必须隐藏 `pocket-*` 子 WebView。本地 `main.js` 的 `syncShellContext()` 把视图与弹窗状态交给 Rust 的 `set_shell_context`，Rust 负责隐藏与恢复（单屏回 active，分屏 / 全览回各自布局）。异步新建 WebView 也查同一判据，不让自动续会话晚一拍盖住本地页。

**更新。** 桌面端走 Tauri updater 验签。安卓端由系统下载器安装。安装包经 GitHub Release 分发，不入库。

**时间脉络（Timeline Chronicle）。** 插件 `/__dsh-pocket/live` 的 `timeline.chronicle` 是「周期报告 / 任务演进 / 讨论」三类流的合并结果。合并算法在插件仓 `lib/chronicle.mjs`：按时间倒序合并，任务修订按 5 分钟聚簇、同树同任务去重，落在报告 burst 窗口前后的修订在「全部脉络」里剔除，相邻条目间隔 ≥30 分钟标休止。插件一次下发 all/reports/milestones/discussions 四种筛选，App（Kotlin 浮窗与桌面抽屉）只按 `entries` 画，不重算业务。数据源仍是 DSH timeline wire（`reports` 含 workMs/ranges/children，`trees[].tasks[].history` 与 `annotations`）。用户可见文案走 i18n 15 语（铁律 24）。

**时间脉络（Timeline Chronicle）。** 插件 `/__dsh-pocket/live` 的 `timeline.chronicle` 是「周期报告 / 任务演进 / 讨论」三类流的合并结果。合并算法在插件仓 `lib/chronicle.mjs`：按时间倒序合并，任务修订按 5 分钟聚簇、同树同任务去重，落在报告 burst 窗口前后的修订在「全部脉络」里剔除，相邻条目间隔 ≥30 分钟标休止。插件一次下发 all/reports/milestones/discussions 四种筛选，App（Kotlin 浮窗与桌面抽屉）只按 `entries` 画，不重算业务。数据源仍是 DSH timeline wire（`reports` 含 workMs/ranges/children，`trees[].tasks[].history` 与 `annotations`）。用户可见文案走 i18n 15 语（铁律 24）。
 安卓「立即更新」弹系统浏览器选择器（`Intent.createChooser`），让用户选浏览器打开 GitHub Release 的 APK 直链；会话里的普通外链仍走系统默认（`openExternal`），两条链分离。
 安卓更新弹窗同时摆出完整下载地址并提供「复制链接」，地址过长时单行省略显示；chooser 候选里没有目标浏览器时，用户可复制网址自己去浏览器打开。

## SSOT：一个事实一个家

| 事实 | 唯一出处 | 注意 |
| --- | --- | --- |
| 协议常量与端点 | Rust 侧 `LIVE_PATH` 与 `GeneratedContracts.kt` | 生成物由上游协议生成，禁手改 |
| 应用版本 | `app/package.json` 与 `app/src-tauri/Cargo.toml` | 文档不复制版本号 |
| 公网入口地址 | 地址簿与插件代理 | App 不硬编码内外网地址 |
| 会话区显隐 | Rust `AppState.shell_view` / `shell_modal` 与 `set_shell_context` | 本地页只上报状态，不直接操作子 WebView |
| 壳 UI 行为与交互 | `app/shell/chrome-config.json` | 桌面 JS 直接 import，Android 读生成的 `ChromeConfig.kt`，Rust 读生成的 `shell_config.rs` |
| 统一接口方法 / 事件名 | `app/src-tauri/src/shell_api.rs` 与生成的 `shell_config.rs` | 新壳只实现 transport 与 adapter，不在壳里另写方法名 |
| 用户可见文案 | `app/shell/i18n/{zh,en,ja,ko,ru}.json` | key 即中文源串；三个生成物禁手改，只改 JSON 再跑 `node tools/generate-i18n.mjs` |

文档只解释「为什么」和「怎么判断」。函数签名、字段清单以源码为准。改了源码就顺手改引用它的文档。不在旧结论下面追加「更新：」，也不保留「以前是这样」。历史在 git 与 `CHANGE_CHECKLIST-PITFALLS.md` 里。

## 文档索引

| 主题 | 文件 |
| --- | --- |
| 工程契约与对话协议 | `AGENTS.md` |
| 待办 | `docs/待办.md` |
| 常见坑 | `docs/CHANGE_CHECKLIST-PITFALLS.md` |
| 发版与安装 | `docs/部署/发版流程.md` |
| 本机联调 | `docs/开发/本地联调.md` |
| 安全审计 | `docs/安全/` |
| 测试体系 | `docs/testing/测试体系.md` |
| 设计稿 | `docs/方案/`（按日期命名） |
