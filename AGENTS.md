# AGENTS.md — dsh-pocket-app 工程契约

> 本文件是唯一上下文入口。它跨 IDE、跨 agent 通用。
> 项目事实必须落在 git 跟踪的文件里。IDE 私有记忆不算数。
> 本文件即铁律与对话协议的单一权威源（SSOT）。不另拆手册、不复制第二份。
> 细节按主题放在 `docs/`。本文件只留命令与边界、恒真环境约束、铁律、索引。

给在本仓库工作的 AI 与人看。读完这一页再动手；细节都在 `docs/`，这里只留入口与铁律。

## 关联仓

四个仓从同一项目拆出，各自独立发版。跨仓改动先到对应仓核对，不在本仓改别人的代码。

| 仓 | 职责 | 本地路径 | GitHub 页面 |
| --- | --- | --- | --- |
| **dsh-pocket-app（本仓）** | 桌面 Tauri 壳 / Android 原生壳 | `E:\projects\dsh-pocket` | https://github.com/yekz/dsh-pocket-app |
| dsh-pocket-plugin | DSH 宿主插件、设置页、代理 | `E:\projects\dsh-pocket-plugin` | https://github.com/yekz/dsh-pocket-plugin |
| dsh-pocket-relay | 自建中转服务端 | `E:\projects\dsh-pocket-relay` | https://github.com/yekz/dsh-pocket-relay |
| dsh-connect-credits | 积分与界面样式插件 | `E:\projects\dsh-connect-credits` | https://github.com/yekz/dsh-connect-credits |

## 0. 第一步：按任务读对应文档

| 你要做的事 | 先读 |
| --- | --- |
| 任何任务开聊前 / 收口 | 本文件 §7 对话协议、§8 回复风格 |
| 任何改动 | 本文件 §1、§4；[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 找活 / 交付 | [docs/待办.md](docs/待办.md)（只列未完成） |
| 写 / 改测试 | 本文件 §1 铁律 2、§5；测试写在 `app/src-tauri/src/tests.rs` |
| 查一个怪现象 | [docs/CHANGE_CHECKLIST-PITFALLS.md](docs/CHANGE_CHECKLIST-PITFALLS.md) |
| 发版 / 装 App | [docs/部署/发版流程.md](docs/部署/发版流程.md) |
| 本机联调 | [docs/开发/本地联调.md](docs/开发/本地联调.md) |
| 认证 / 隧道 / 中转 | [docs/安全/](docs/安全/) 下的安全审计；relay 端另看 `dsh-pocket-relay` 仓 |
| 做大改 / 新方案 | [docs/方案/](docs/方案/) 里按日期命名的设计稿 |

## 1. 铁律

1. **先读再写，先规划再动代码。** 改动超过两个文件、或碰到认证 / 隧道 / relay / 构建流程，先在回复里列步骤与验证方式；不要边猜边改。
2. **测试先红。** 修 bug 先补一个当前会失败的 Rust 用例（`app/src-tauri/src/tests.rs`），再改实现让它转绿；新能力先写验收用例。测试跑不起来或只跑一部分，不算完成。
3. **SSOT：一个事实只有一个家。** 协议常量以 Rust 侧 `LIVE_PATH`、`GeneratedContracts.kt` 为真源；生成物由上游协议生成，禁手改。文档只解释、不复制数字。跨仓契约的漂移由各仓测试守卫拦，本仓 Rust 测试钉住端点同值。
4. **文档不复述代码，过时的结论直接改写。** 文档写「为什么」和「怎么判断」；函数签名、字段清单以源码为准，改了源码就顺手改引用它的文档。不在旧结论下面追加「更新：……」，也不保留“以前是这样”——历史在 git 与 PITFALLS 里。
5. **待办只留未完成。** 做完就从 `docs/待办.md` 删除，不写「已完成」；新疑点当场入表，状态只用 未开始 / 进行中 / 受阻 / 搁置。
6. **同一个坑踩两次，回写 PITFALLS。** 第二次遇到同一现象时（跨会话、跨工具、跨任务均算），在 [CHANGE_CHECKLIST-PITFALLS](docs/CHANGE_CHECKLIST-PITFALLS.md) 加一条：现象、根因、判据/姿势。回写前查重：命中既有条目只在原条目补复发标记，禁另起一条。禁只留在会话或 IDE 私有记忆（不留仓库 = 其它工具下等于不存在）。
7. **注释写当前态。** 注释描述代码此刻做什么；不要留「以前是 X，现在改成 Y」的考古（历史在 git 与 PITFALLS）。发现注释与行为不符，当场改注释——这类漂移本身就是 bug。
8. **产物不入库。** `dist/`、`*.apk`、`*.dmg`、`.app`、`update.json` 一律不提交。安装包经 GitHub Release 分发，见 `docs/部署/发版流程.md`。
9. **提交前验证全绿。** App 仓跑 `cd app && npm run build` 与 `cd app/src-tauri && cargo test --lib`。红灯不许提交，更不许发版。
10. **不新增免认证入口。** 新增监听面必须默认要求凭据；更新检查、状态读取不得绕开本机边界。
11. **跨层调用必须先登记。** Rust 是业务真源，Kotlin 只画 View；新增 JNI 命令要同时改 `native_bridge.rs`、Rust 实现与 Kotlin 调用方。
12. **碰认证、隧道、relay、自更新，先读安全审计**，并在待办里记一条待验证项（哪怕结论是「无需改」）。
13. **完成 = 代码 + 测试 + 文档，三样齐。** 缺任何一样都还在进行中；只改代码不补测试/文档的提交会被下一个人当成半成品。
14. **先调研、先回报、再动手。** 用户提需求后先把事实查清（读代码、跑命令、看真机读数），把结论和打算怎么验回复给他，再改代码；长任务中途要主动汇报进展，不能只闷头干到最后。
15. **测试只增不减。** 新增行为要补 Rust 用例；删用例必须有对应理由。守卫与构建读数写进发版记录。
16. **原生视图只认稳定数据字段。** Kotlin 从 Rust 快照读字段，不在页面 DOM 里猜结构；hooks 与状态迁移要同时改 Rust 事件与 Kotlin 消费方。
17. **Git 协作：不卷入他人 WIP。** 改/删文件前先 `git pull`（merge，不用 rebase）。提交用明确路径，禁裸全量暂存。任务完成即收口：`git status` 核对 → 按铁律 9 跑绿并报读数 → `git add <明确路径>` → `git commit -- <明确路径>` → `git pull`(merge) → 双推 `git push origin main`（Gitee）与 `git push yekz main`（GitHub）。多会话共享工作区时只提交本任务文件，绝不卷入他人未提交 WIP；他人 WIP 让全量验证恒红时，如实报读数、单独验证本任务相关测试，不替他人提交、不谎报绿灯。远端前进一律 merge。
18. **改动 A 必查 B/C/D。** 动手前按 §0 索引与 [ARCHITECTURE §5](docs/ARCHITECTURE.md) 的归属表，核对本次改动牵动的联动项（RPC 端点表 / 守卫白名单 / 跨层例外 / 文档引用 / 移动端样式钩子 / 待办条目）。被守卫拦下先回补联动，再改实现。
19. **真实 Bug 走五步闭环，候选方案须确认才可实施。** ① 核实复现（贴日志，复现不出请用户补充）② 深度归因（禁凭表象臆断）③ 测试体系反思（盲区 / 用例数据 / 旧断言是否需演进）④ 给 ≥2 个候选方案含权衡 ⑤ 反馈闭环＝决策节点：呈现候选后须用户确认/选择才可编码，禁未确认先动手。
20. **开工先建任务清单和目标。** 任何多步任务，动手前先用任务清单工具列出步骤（一步一行、状态可查、边干边补）。工具名按当前 harness 实际可用的选，不写死。清单里写清这次的目标＝完成判据（可跑的命令 / 可看的测试 / 可核的文件，即 §7 三道闸第 3 条）。清单给人看进度、给 agent 防丢步。目标让「做完长什么样」可核对。不建清单、不写目标就开改，等于把「做到第几步、做完算不算成」交给记忆。详见 §7 开工前必做。
21. **开发完成必须在本机模拟器实测通过才允许发版。** 模拟器口径见 §3，不要混用平台。编译过、单测绿、守卫绿都不算完成：本仓库的坑集中在真机时序（WebView 导航、中继转发、JNI 回调），只有模拟器里点一遍才能暴露。做法：`adb devices` 确认有设备 → `adb install -r dist/dsh-pocket-android-arm64.apk` → 起 App → 走一遍本次改动的主路径 → 看 `adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt` 里的 `[nav]` / `cache` 行与屏幕实况。只有在 `adb devices` 无设备时才可跳过，并在回复里写明跳过原因。
22. **真机目视验收不记待办。** 「只过编译 / 单测，没上真机看过」不是待办：它是发版前置动作，归铁律 21 的发版门禁与 `docs/部署/发版流程.md` 的真机清单，结果写进发版记录与审计报告，不进 `docs/待办.md`。待办只记两类：① 有代码定位与可编码判据的缺陷或工程项（现象 + 文件:行 + 判据）；② 真机上已复现、能写明根因与修法的真 bug（记缺陷本身，不记「待真机看一眼」）。
23. **打包产物进会话产物。** `npm run android` / `npm run mac` 产出 APK / dmg 后，收口时用产物呈现工具（当前 harness 为 `present`）把 `dist/` 里的安装包呈进会话产物，用户可直接下载安装。产物不入库（铁律 8）。
24. **用户可见文案全走 i18n，禁新增硬编码。** 事实源是 `app/shell/i18n/{zh,en,ja,ko,ru}.json`，key 即中文源串；生成物 `app/src/i18n/generated.js`、`app/src-tauri/android/native/GeneratedStrings.kt`、`app/src-tauri/src/generated/i18n.rs` 禁手改，只改 JSON 后跑 `node tools/generate-i18n.mjs`。用户可见范围＝UI/Toast/Dialog/通知/错误提示/aria-label/title/placeholder；日志、测试断言、内部 key、协议字段不属于用户可见文案，保持中文即可。新增硬编码中文会被 `test/guards/i18n-no-hardcode.test.js` 拦下（存量按 hash 记在 `test/guards/i18n-allowlist.json`，迁移完成后清空）。收尾必须跑 `node --test test/guards/i18n*.test.js` 全绿。

## 2. 命令速查

| 目的 | 命令 |
| --- | --- |
| 前端构建 | `cd app && npm run build` |
| Rust 测试 | `cd app/src-tauri && cargo test --lib` |
| i18n 守卫（收尾必跑） | `node --test test/guards/i18n*.test.js` |
| App 打包 | `cd app && npm run mac` / `npm run android`（环境变量见发版流程）；Windows 为 `cd app && npm run win` |
| 生成更新清单与签名 | `node tools/publish-update.mjs --dry-run`（需 `TAURI_SIGNING_PRIVATE_KEY`） |
| 推代码 | `git push origin main`（Gitee）；`git push yekz main`（GitHub `dsh-pocket-app`） |

### App 内 debug 通道

本机排障走 loopback-only HTTP 服务，随机端口 / 随机 token，必须带 token 才通。端口与 token 经 `debug` 事件打到 logcat：`adb logcat -d | grep DSH_DEBUG`。完整能力清单、鉴权、curl 示例与扩展规则见 [docs/开发/debug通道.md](docs/开发/debug通道.md)。debug 能力不足时补齐这条通道，不许绕过鉴权或改绑定地址。

## 3. 环境事实（AI 从代码里推不出来的）

- **Node ≥ 22。** App 前端用 Vite 构建，Rust 侧用 Tauri 2；没有 TypeScript 类型检查。
- **App 连的是本机插件代理。** 代理默认 `0.0.0.0:3081`，被占时顺延；上游 `dsh web` 是 `127.0.0.1:3080`。插件源码在 `dsh-pocket-plugin` 仓，relay 在 `dsh-pocket-relay` 仓。
- **插件状态目录**：`$DSH_HOME/dsh-pocket/`（`settings.json`、`token`、`token-lan`）。包名已改为 `dsh-pocket-plugin`，状态目录保持原名，不随包名改。
- **公网入口**：relay 与 Tailcat 两边各自实现。App 只认地址簿里的线路；中转服务由 `dsh-pocket-relay` 仓部署。
- **真机测试不是 CI**：无设备时按铁律 21 写明跳过原因，不许把「没上真机」记成待办。
- **macOS 打包环境**（发版流程里写死）：`JAVA_HOME=/opt/homebrew/opt/openjdk@17`、`ANDROID_HOME=/opt/homebrew/share/android-commandlinetools`、`NDK_HOME=/opt/homebrew/share/android-commandlinetools/ndk/27.0.12077973`；mac 与 android 构建不能并行。三条 `export` 必须分三行写：同一条 `export` 里的 `$ANDROID_HOME` 在赋值前展开，会把 `NDK_HOME` 变成 `/ndk/...`，Tauri 报「Android NDK invalid」。详见 [发版流程](docs/部署/发版流程.md) 与 [PITFALLS §5.30](docs/CHANGE_CHECKLIST-PITFALLS.md)。
- **安卓模拟器口径**：macOS 用 Android Studio 模拟器（AVD），不用 MuMu。Windows 实测机继续用 MuMu（`tools/mumu.mjs`、`127.0.0.1:16384`）。有无设备一律看 `adb devices`，发版门禁按铁律 21 走。
- **远端**：`origin` = `git@gitee.com:yechonghuo/dsh-pocket.git`；`yekz` = `git@github.com:yekz/dsh-pocket-app.git`。安装包走 GitHub Release，不经自建分发站。
- **桌面端差异**：Tauri 桌面壳只负责 UI 与更新；手机访问能力由本机插件提供。更新走 Tauri updater 插件验签，安卓端由系统下载器安装。
- **Windows 打包**：`cd app && npm run win`，直接跑，不要先探测工具链。脚本是 `tauri build --bundles nsis && node ../tools/clean-build.mjs --collect`，产物为 `dist/dsh-pocket-windows-x64-setup.exe`。普通 PowerShell 里 cargo 不在 PATH，报错时按下一节注入 MSVC 环境即可；本机 VS 2022 BuildTools + Windows SDK 已装好。
- **Tauri 更新签名私钥**：本机在仓库根目录 `tauri.key`，用户目录另有一份 `~/.tauri-keys/dsh-pocket-app/tauri.key`（两份 hash 相同）。`tauri.conf.json` 的 `pubkey` 与它配对，私钥绝不入库，`.gitignore` 已排除 `tauri.key` 与 `tauri.pub`。普通 PowerShell 打包需设 `$env:TAURI_SIGNING_PRIVATE_KEY = [System.IO.File]::ReadAllText("E:\projects\dsh-pocket\tauri.key")`，否则 Tauri 报「public key has been found, but no private key」并中止收包。

## 4. 架构一句话

本仓只剩 App：桌面端是 Tauri 壳，Android 端是原生 Kotlin 壳。桌面壳画本地页与远程页；原生壳自绘首屏、聊天页、抽屉、设置。两端共用 Rust 业务实现，Kotlin 经 JNI 调用。手机访问能力、设置页、relay、Tailcat 都在另外两个插件仓，本仓只连本机插件代理。

积分与样式插件已独立为 `dsh-connect-credits`。App 按该插件是否安装决定是否显示积分栏；未安装时整栏不画，也不留空态。

```
app/ (桌面 Tauri 壳 / Android 原生 Kotlin 壳)
        │ 两端共用 Rust 业务实现
        │
Rust lib.rs ──JNI──▶ Kotlin 原生壳
        │
本机插件代理 :3081 ──HTTP──▶ dsh web :3080
        │
        ├─▶ dsh-pocket-relay（另一仓）
        └─▶ Tailcat 打洞直连（另一仓）
```

Rust 是业务真源。Kotlin 只读快照、画 View，不另算业务状态。App 不 import 插件仓源码；`tests.rs` 也不得 `include_str!` 读仓外文件。跨仓引用要在守卫里显式登记。

## 5. 代码约定

- Rust 用例写在 `app/src-tauri/src/tests.rs`，用 `cargo test --lib` 跑。Kotlin 行为由模拟器与真机验证，不靠文本守卫假装通过。
- 一个用例只断言一个行为，失败信息写清楚期望。
- 生成物禁手改：`app/src-tauri/android/native/GeneratedContracts.kt` 来自协议包；`app/src/i18n/generated.js`、`app/src-tauri/android/native/GeneratedStrings.kt`、`app/src-tauri/src/generated/i18n.rs` 来自 `app/shell/i18n/*.json`（铁律 24）。
- 注释与日志面向排障：写「为什么这样做」和「怎么判断」，中英双语仅限用户可见的报错/提示。
- 不引入新依赖除非标准库确实做不到；新增依赖要说明体积、维护状态与替代方案。

## 6. 需求处理流程

1. **定位**：先在 `docs/待办.md` 找对应条目；没有就补一条（现象 + 定位 + 判据），再开工。
2. **定验收**：把「怎么算好了」写成一条或多条测试断言；写不出来说明需求还没想清。
3. **写红**：补测试并确认它在当前代码上失败（贴失败输出）。
4. **实现**：最小改动转绿；顺手修掉同文件的注释漂移。
5. **全量验证**：`cd app && npm run build` 与 `cd app/src-tauri && cargo test --lib`；涉及真机的按铁律 21 走模拟器清单。
6. **收尾**：更新 `docs/ARCHITECTURE.md`（结构变了）、`docs/待办.md`（删已完成）、`docs/CHANGE_CHECKLIST-PITFALLS.md`（踩了第二次的坑）；发版按 `docs/部署/发版流程.md`。

## 7. 对话协议

> 前置目标是让 agent 反思需求，不照做。后置目标是当场收口，不遗留。
> 本文件即本协议的单一权威源，不另拆手册。

### 前置三道闸

改代码前，先过三道闸。任一闸未过，先提问，不开工。

1. **需求自洽**。检查需求内部是否冲突。检查需求与现行文档、代码是否冲突。有冲突就停下报，不照做。
2. **假设显性化**。列出我将依据的假设。标出未经用户确认的假设。假设不超过 5 条。
3. **完成定义**。写清这次做完的可验证判据。判据须是可跑的命令、可看的测试、或可核的文件。

三道闸未过时，禁止开始编码。禁止用固定模板句填完三道闸。

### 开工前必做

1. **先建任务清单和目标再开工**：见铁律 20。清单给进度，目标写完成判据（三道闸第 3 条）。
2. **拉取最新代码**：`git pull`（merge 非 rebase）。见铁律 17。
3. **备运行环境**：确认 Node ≥ 22、Java 17、Android SDK 与 NDK（§3）。环境可疑时先跑 `cargo test --lib` 做基线对照，禁直接改代码。
4. **读取项目状态**：本文件 §1 铁律（必读）→ `docs/待办.md` → `git log`（历史变更）。架构、测试体系、安全审计按需。
5. **改动 A 必查 B/C/D**：按 §0 索引与 ARCHITECTURE 归属表核对联动项（铁律 18）。
6. **读对应文档**：按 §0 索引读该任务对应的 `docs/` 文件。

### 后置收口

回复按「结论 / 已执行 / 下一步（按需）」排版。结论先说。结尾附需求-实现对照表。

「已执行」段必须含两项：

1. **证据**。写出命令与 passed/failed 读数。禁跳过。禁编造绿灯。
2. **未闭合项**。默认 0 条。能当场修的必须当场修。只有需要外部权限或用户决策的才允许留。每条写清卡点、责任人、不做的后果。「已登记待办」不算闭环。

「下一步」只在需要用户动作时写。否则省略。

### 输出工具优先级

**默认结构化，纯文本兜底**。给用户的回答优先用可渲染组件表达。卡片、高亮块、图表、HTML 单页、表格、时间线、步骤条、示意图、代码块，任一可用就要用。

| 内容形态 | 首选形式 |
| --- | --- |
| 3 条及以上并列要点 | 列表或卡片 |
| 数字、对比、多字段记录 | 表格或图表 |
| 步骤、流程、架构 | 步骤条、时间线或示意图 |
| 单条风险、结论、警告 | 高亮块 |
| 原理讲解、全景说明 | HTML 单页 |

**交付前自检**。出现并列要点、对比、数字、步骤、状态任一项，先转组件。连续散文堆叠算不合格输出。

反例：一段接一段的纯文字。正例：要点列表加高亮结论加表格。

**工具名不硬绑**。各 harness 注入的工具不同。按当前上下文实际可用的选，不假设固定工具名。确实没有可用工具时，降级为简短表格并写明原因。

**数据可核**。读数、路径、时间写绝对值。三段式与需求-实现对照表照旧。

### 任务收口必做

1. **回写项目状态**：疑点写入 `docs/待办.md`。完成项立即从表删除，禁止留「已完成」行（铁律 5）。
2. **提交并推送**：按铁律 17 的顺序收口（status 核对 → 跑绿报读数 → 明确路径 add/commit → pull merge → push）。
3. **文档同步**：先 docs 后代码，不得执行完才补文档。
4. **打包产物呈现**：本轮打了 APK / dmg 的，按铁律 23 用产物呈现工具呈进会话产物。

### 需求处理

**默认先规划再动手**。唯一例外：用户给了「动作 + 目标 + 位置」的一句话小事指令（「把 X 改成 Y」），可直接执行。需要犹豫 → 先规划。真实 Bug 走铁律 19 五步闭环。

## 8. 回复风格（用户可见文本）

> 执行方式：人工自检。适用范围＝用户可见文本。
> 本组是英文标准对中文的移植。标准的批准词典、规则编号体系、图示规范不照搬。
> 来源标注：条目末〔标准〕＝ASD-STE100 原文有此要求，〔自定〕＝本项目自己加严。规则编号禁写进本组（二手转录的编号互相矛盾，官方逐字文本受版权限制未取到）。

- 基准＝ASD-STE100（简化技术英语）Issue 9（2025-01，ASD 出版）。强度：**约 80% 按该标准的原则写中文回复**。不追求逐条学术合规，但必须占主流。
- 句子：
  - **一句一个想法**〔标准〕：每句只写一个动作或一个事实。
  - **单句上限 20 个词**〔标准〕：中文按词计。超了拆句。
  - **主语紧邻句首**〔标准〕：先写施事者，再写动词。
  - **主动语态**〔标准〕：写「我跑了 X」，禁「X 被执行了」「据认为是 X」。施事者不明才允许被动。
  - **时态用简单式**〔标准〕：状态用现在时叙述，禁复杂时态套嵌。
  - **定语堆叠上限三层**〔标准·原为名词组规则〕：名词前的修饰连缀不超三层。超了就拆句或改介词短语。
- 词：
  - **一词一义**〔标准〕：同一概念全程同一术语，禁为「避免重复」换近义词。
  - **动词具体**〔标准〕：跑／改／删／提交，禁「进行」「实现」「处理」这类空动词。
  - **动作要用动词写，禁名词化**〔标准〕：写「我查了日志」，禁「我对日志做了检查」。
  - **情态四枚定死**〔标准〕：「必须」＝强制，「应」＝建议，「可」＝能力或允许，「将」＝将来或结果。禁把建议与可能性混写。
  - **禁模糊词**〔自定中文清单〕：不用「基本上」「差不多」「应该没问题」。不确定就写明不确定与原因。
- 段落与列举：
  - **一段一个主题**〔标准〕，段内句子按时间顺序排。
  - **段落首句要短**〔标准〕。
  - **并列项满三枚就出句子**〔标准〕：改编号表或项目符号表，列表项语法要平行。表格与项目符号同样按短句写。
- 标点与数字：
  - **禁分号**〔标准〕：一句只留一个停顿层级，用句号拆。
  - **禁破折号串烧与从句套嵌**〔自定〕：括号只做补充说明，不当第二层从句用。
  - **数字与单位之间留空格**〔标准〕：新写内容写 `159 s`、`512 MB`。既有读数口径（`159,074ms`）不回改。
  - **时间与条件用绝对值**〔自定加严〕：写「2026-10-08」「跑 npm test 前」，禁「最近」「之前」。
- **步骤按执行顺序编号**〔标准〕。
- 两条边界〔自定，非标准条文〕：① 未闭合项须写清卡点与责任人。② 可核实证据（sha／读数／文件路径）不因短句而省略。
- 适用范围＝用户可见文本。代码注释与仓库文档按 §1 铁律写（注释＝当前状态、禁考古、禁历史词）。**本组不追溯改写本文其余章节与 `docs/**` 的既有句式。**
