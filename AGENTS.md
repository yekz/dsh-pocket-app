# AGENTS.md — dsh-pocket 工程契约

> 本文件是唯一上下文入口。它跨 IDE、跨 agent 通用。
> 项目事实必须落在 git 跟踪的文件里。IDE 私有记忆不算数。
> 本文件即铁律与对话协议的单一权威源（SSOT）。不另拆手册、不复制第二份。
> 细节按主题放在 `docs/`。本文件只留命令与边界、恒真环境约束、铁律、索引。

给在本仓库工作的 AI 与人看。读完这一页再动手；细节都在 `docs/`，这里只留入口与铁律。

## 0. 第一步：按任务读对应文档

| 你要做的事 | 先读 |
| --- | --- |
| 任何任务开聊前 / 收口 | 本文件 §7 对话协议、§8 回复风格 |
| 任何改动 | 本文件 §1、§4；[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 找活 / 交付 | [docs/待办.md](docs/待办.md)（只列未完成） |
| 写 / 改测试 | [docs/testing/测试体系.md](docs/testing/测试体系.md) |
| 查一个怪现象 | [docs/CHANGE_CHECKLIST-PITFALLS.md](docs/CHANGE_CHECKLIST-PITFALLS.md) |
| 发版 / 装 App | [docs/部署/发版流程.md](docs/部署/发版流程.md) |
| 本机联调 | [docs/开发/本地联调.md](docs/开发/本地联调.md) |
| 认证 / 隧道 / 中转 | [docs/安全/](docs/安全/) 下两份审计 |
| 做大改 / 新方案 | [docs/方案/](docs/方案/) 里按日期命名的设计稿 |

## 1. 铁律

1. **先读再写，先规划再动代码。** 改动超过两个文件、或碰到认证 / 隧道 / relay / 构建流程，先在回复里列步骤与验证方式；不要边猜边改。
2. **测试先红。** 修 bug 先补一个当前会失败的 `node:test` 用例，再改实现让它转绿；新能力先写验收用例。测试跑不起来或只跑一部分，不算完成。
3. **SSOT：一个事实只有一个家。** 端口、路径、端点名、帧格式、密码规则等写入 `contracts/domains/*.json`，JS、客户端副本与 Rust / Kotlin 常量由 `npm run gen:contracts` 生成；生成物禁手改，改事实只改域文件。其余代码引用常量，文档只解释、不复制数字。归属表见 [ARCHITECTURE §5](docs/ARCHITECTURE.md)。`test/guards/ssot.test.js` 拦已知重复，`npm run audit:ssot -- --strict` 拦新增漂移。
4. **文档不复述代码，过时的结论直接改写。** 文档写「为什么」和「怎么判断」；函数签名、字段清单以源码为准，改了源码就顺手改引用它的文档。不在旧结论下面追加「更新：……」，也不保留“以前是这样”——历史在 git 与 PITFALLS 里。
5. **待办只留未完成。** 做完就从 `docs/待办.md` 删除，不写「已完成」；新疑点当场入表，状态只用 未开始 / 进行中 / 受阻 / 搁置。
6. **同一个坑踩两次，回写 PITFALLS。** 第二次遇到同一现象时（跨会话、跨工具、跨任务均算），在 [CHANGE_CHECKLIST-PITFALLS](docs/CHANGE_CHECKLIST-PITFALLS.md) 加一条：现象、根因、判据/姿势。回写前查重：命中既有条目只在原条目补复发标记，禁另起一条。禁只留在会话或 IDE 私有记忆（不留仓库 = 其它工具下等于不存在）。
7. **注释写当前态。** 注释描述代码此刻做什么；不要留「以前是 X，现在改成 Y」的考古（历史在 git 与 PITFALLS）。发现注释与行为不符，当场改注释——这类漂移本身就是 bug。
8. **产物不入库，唯一例外 `client/client.js`。** `dist/`、`*.apk`、`*.dmg`、`.app`、`update.json` 一律不提交；`client/client.js` 是 npm 包导出、必须随源码提交（改 `client/index.jsx` 后跑 `node client/build.mjs`）。
9. **提交前 `npm run check` 全绿。** check = 语法/产物不变量 + 全量测试（含 docs、分层、SSOT 守卫）。红灯不许提交，更不许发布。
10. **不新增免认证入口。** CLI 的 `--no-auth` 是显式自担风险开关，不能变成默认值、文档推荐或插件行为；新增监听面必须默认要求凭据。
11. **跨层 import 必须先登记。** 依赖方向见 §4；确需例外（目前只有 `lib/web-rpc.js → client/api.js`），先写进 ARCHITECTURE 的「跨层例外」，再加守卫白名单。
12. **碰认证、隧道、relay、自更新，先读安全审计**，并在待办里记一条待验证项（哪怕结论是「无需改」）。
13. **完成 = 代码 + 测试 + 文档，三样齐。** 缺任何一样都还在进行中；只改代码不补测试/文档的提交会被下一个人当成半成品。
14. **先调研、先回报、再动手。** 用户提需求后先把事实查清（读代码、跑命令、看真机读数），把结论和打算怎么验回复给他，再改代码；长任务中途要主动汇报进展，不能只闷头干到最后。
15. **覆盖率是棘轮，只升不降。** `npm run test:cov:gate` 低于基线即红（基线在 `tools/coverage-baseline.json`）；提升后跑 `node tools/cov-baseline.mjs --update` 并同步 [测试体系 §5](docs/testing/测试体系.md)。
16. **移动端样式 hack 只认稳定钩子。** 选择器用自有 `data-mobile-nav` / 宿主 `data-*` / class 后缀（`[class$=]`）三种，禁止直写构建哈希类名；每条宿主选择器上方写明依赖的结构与失效表现。规则与宿主升级检查清单见 [移动端样式钩子](docs/开发/移动端样式钩子.md)，`test/guards/mobile-css.test.js` 拦违规。
17. **Git 协作：不卷入他人 WIP。** 改/删文件前先 `git pull`（merge，不用 rebase）。提交用明确路径，禁裸全量暂存。任务完成即收口：`git status` 核对 → 按 §1.9 跑绿并报读数 → `git add <明确路径>` → `git commit -- <明确路径>` → `git pull`(merge) → `git push origin main`。多会话共享工作区时只提交本任务文件，绝不卷入他人未提交 WIP；他人 WIP 让全量 check 恒红时，如实报读数、单独验证本任务相关守卫，不替他人提交、不谎报绿灯。远端前进一律 merge。
18. **改动 A 必查 B/C/D。** 动手前按 §0 索引与 [ARCHITECTURE §5](docs/ARCHITECTURE.md) 的归属表，核对本次改动牵动的联动项（RPC 端点表 / 守卫白名单 / 跨层例外 / 文档引用 / 移动端样式钩子 / 待办条目）。被守卫拦下先回补联动，再改实现。
19. **真实 Bug 走五步闭环，候选方案须确认才可实施。** ① 核实复现（贴日志，复现不出请用户补充）② 深度归因（禁凭表象臆断）③ 测试体系反思（盲区 / 用例数据 / 旧断言是否需演进）④ 给 ≥2 个候选方案含权衡 ⑤ 反馈闭环＝决策节点：呈现候选后须用户确认/选择才可编码，禁未确认先动手。
20. **开工先建任务清单和目标。** 任何多步任务，动手前先用任务清单工具列出步骤（一步一行、状态可查、边干边补）。工具名按当前 harness 实际可用的选，不写死。清单里写清这次的目标＝完成判据（可跑的命令 / 可看的测试 / 可核的文件，即 §7 三道闸第 3 条）。清单给人看进度、给 agent 防丢步。目标让「做完长什么样」可核对。不建清单、不写目标就开改，等于把「做到第几步、做完算不算成」交给记忆。详见 §7 开工前必做。
21. **开发完成必须在本机模拟器实测通过才允许发版。** 模拟器口径见 §3，不要混用平台。编译过、单测绿、守卫绿都不算完成：本仓库的坑集中在真机时序（WebView 导航、中继转发、JNI 回调），只有模拟器里点一遍才能暴露。做法：`adb devices` 确认有设备 → `adb install -r dist/dsh-pocket-android-arm64.apk` → 起 App → 走一遍本次改动的主路径 → 看 `adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt` 里的 `[nav]` / `cache` 行与屏幕实况。只有在 `adb devices` 无设备时才可跳过，并在回复里写明跳过原因。
22. **真机目视验收不记待办。** 「只过编译 / 单测 / 守卫，没上真机看过」不是待办：它是发版前置动作，归铁律 21 的发版门禁与 `docs/部署/发版流程.md` 的真机清单，结果写进发版记录与审计报告，不进 `docs/待办.md`。待办只记两类：① 有代码定位与可编码判据的缺陷或工程项（现象 + 文件:行 + 判据）；② 真机上已复现、能写明根因与修法的真 bug（记缺陷本身，不记「待真机看一眼」）。`test/guards/docs.test.js` 拦目视验收项回流。
23. **打包产物进会话产物。** `npm run android` / `npm run mac` 产出 APK / dmg 后，收口时用产物呈现工具（当前 harness 为 `present`）把 `dist/` 里的安装包呈进会话产物，用户可直接下载安装。产物不入库（铁律 8）。

## 2. 命令速查

| 目的 | 命令 |
| --- | --- |
| 跑全部单测 + 守卫 | `npm test` |
| 带覆盖率跑 | `npm run test:cov` |
| 覆盖率棘轮（低于基线即红） | `npm run test:cov:gate`；提升后 `node tools/cov-baseline.mjs --update` |
| 真机冒烟（需 dsh web + 可用中转） | `npm run test:local` |
| 提交前总检 | `npm run check` |
| 契约生成 | `npm run gen:contracts`；改 `contracts/domains/*.json` 后必跑 |
| 漂移审计 | `npm run audit:ssot -- --strict`；新增漂移即红，基线更新用 `--update-baseline` |
| SSOT 验收 | `npm run verify:ssot -- --check`（快档）/ `--quick` / 默认全量 |
| 重新打包设置页 | `node client/build.mjs` |
| CLI 直跑 | `node bin/dsh-pocket.mjs --public`（`--help` 看全部参数） |
| 装 / 更新插件 | `dsh plugin --profile web add dsh-pocket -w`。升版用 `dsh plugin update dsh-pocket --latest`，见 ARCHITECTURE §4。 |
| 重启 dsh web | 见 [本地联调 §二](docs/开发/本地联调.md)，必须 detached，`nohup` 会被终端回收 |
| App 壳构建 | `cd app && npm run mac` / `npm run android`（环境变量见发版流程） |
| Rust 测试 | `cd app/src-tauri && cargo test --lib` |
| 自建 relay 部署 | `./tools/deploy-relay.sh --key ~/chonghuo.pem --run` |
| 推代码 | `git push origin main`（Gitee）；GitHub 镜像 `yekz` 按需 `git push yekz main` |

## 3. 环境事实（AI 从代码里推不出来的）

- **Node ≥ 22，纯 ESM。** `lib/`、`bin/`、`server/` 没有构建步骤；`client/` 用 esbuild 打成 CJS 包装产物。仓库没有 TypeScript 类型检查，`npm run check` 不含 tsc。
- **上游必须先跑起来。** `dsh web` 监听 `127.0.0.1:3080`；插件代理默认监听 `0.0.0.0:3081`，被占时自动顺延最多 10 个端口（`lib/service.mjs`）。
- **DSH 家目录**：`$DSH_HOME`（默认 `~/.dsh`），profile 通常是 `web` 或 `desktop`。插件装在 `$DSH_HOME/profiles/<profile>/node_modules/dsh-pocket`。pocket 自己的状态在 `$DSH_HOME/dsh-pocket/`（`settings.json`、`token`、`token-lan`）。
- **公网入口**：自建 relay（`lib/relay-client.mjs` → `server/relay.mjs`）或 Tailcat 打洞直连。中继地址按实例标识固定，重启不变；Tailcat 的开关、配对与吊销在设置页。
- **真机测试不是 CI**：`test/local/` 需要本机 3080 与真实隧道，失败必须红灯，不许降级成 skip。
- **macOS 打包环境**（发版流程里写死）：`JAVA_HOME=/opt/homebrew/opt/openjdk@17`、`ANDROID_HOME=/opt/homebrew/share/android-commandlinetools`、`NDK_HOME=/opt/homebrew/share/android-commandlinetools/ndk/27.0.12077973`；mac 与 android 构建不能并行。三条 `export` 必须分三行写：同一条 `export` 里的 `$ANDROID_HOME` 在赋值前展开，会把 `NDK_HOME` 变成 `/ndk/...`，Tauri 报「Android NDK invalid」。详见 [发版流程](docs/部署/发版流程.md) 与 [PITFALLS §5.30](docs/CHANGE_CHECKLIST-PITFALLS.md)。
- **安卓模拟器口径**：macOS 用 Android Studio 模拟器（AVD），不用 MuMu。Windows 实测机继续用 MuMu（`tools/mumu.mjs`、`127.0.0.1:16384`）。有无设备一律看 `adb devices`，发版门禁按铁律 21 走。
- **远端**：`origin` = `git@gitee.com:yechonghuo/dsh-pocket.git`（主，HTTPS 无凭据，用 SSH）；`yekz` = `git@github.com:yekz/dsh-pocket.git`（镜像）。npm 包名仍是 `dsh-pocket`。
- **桌面端差异**：DSH Desktop 的 advanced 模式不支持手机访问。桌面环境里更新/重启被禁用。`lib/index.js` 优先用 Electron 特征识别。旧 `desktopProfiles` / `desktopPnpm` 服务只作回退。

## 4. 架构一句话

浏览器里的「手机访问」设置页与移动端适配（`client/`）通过 WebSocket RPC 调本机插件（`lib/`）。插件把请求代理给 `dsh web`，并按需开自建 relay 或 Tailcat 直连隧道。`bin/` 是等价的独立 CLI。`server/` 是部署在服务器上的 relay。`app/` 在桌面是 Tauri 壳，加载本地页与远程页。Android 另有原生 Kotlin 壳，自绘首屏、聊天页、抽屉、设置。原生壳经 Rust/JNI 调插件的 `lib/native/*` 端点取数。

原独立插件 `dsh-connect-credits` 已合并进本包：网页侧的积分面板、促销胶囊、分组头积分、关键词高亮、会话图片条与移动端样式收口在 `client/credits-legacy.js`，由本包 client 在 `apply()` 里挂载；主题补丁与四组关键词的权威路由在 `lib/credits-routes.mjs`。桌面与手机只装 `dsh-pocket` 一个插件，不再依赖旧包。

```
app/ (桌面 Tauri 壳 / Android 原生 Kotlin 壳)
        │ 桌面加载本地页与远程页。原生壳经 Rust/JNI ─▶ lib/native/* 端点
        │
client/ (浏览器包) ──WS RPC/HTTP──▶ lib/ (插件核心) ──HTTP──▶ dsh web :3080
        │                              │
        │                              ├─▶ relay-client / tailcat ─▶ server/relay.mjs
        │                              └─▶ $DSH_HOME/dsh-pocket/*
bin/ (CLI) ──────────────────────────▶ lib/
tools/ (构建/部署/发布) ──允许──▶ lib/、app/
```

图中两条公网路径并列。relay-client 经 `server/relay.mjs` 转发。tailcat 打洞直连，不经过中继服务器。

依赖只能向下。`bin` / `client` / `server` / `app` 不得被 `lib` 依赖。`server` 只允许 import `lib/relay-protocol.mjs`。`client` 不得 import `lib`。唯一的反向例外是 `lib/web-rpc.js` 复用 `client/api.js` 的 RPC 端点表，已在 ARCHITECTURE 登记并由守卫放行。`test/guards/layering.test.js` 的 LAYERS 含 `app/src`（JS 可依赖 `lib`，不得依赖 `client` / `server` / `bin`）。Rust / Kotlin 不解析 import，`tests.rs` 用 `include_str!` 读 `lib` 源码这类例外由 `test/guards/app-layering.test.js` 文本守卫钉住方向，不做全量图分析。

## 5. 代码约定

- ESM 语法。`lib/` 统一用 `.mjs`。少数历史文件用 `.js`：`lib/index.js`、`lib/web-rpc.js`、`lib/restart.js`、`lib/artifact-preview-entry.js`、`lib/artifact-preview-vendor.js`。它们仍是 ESM。
- 测试用 `node:test` 的 `test('中文行为描述', ...)` + `node:assert/strict`；一个用例只断言一个行为，失败信息写清楚期望。
- 测试文件与模块同名、kebab-case：`test/proxy.test.js` 对应 `lib/proxy.mjs`；跨模块契约放 `test/<主题>.test.js`；守卫放 `test/guards/`。
- 导出用具名导出，不用 default；内部函数不导出，除非测试需要（测试需要时优先抽纯函数到 `lib/`）。
- 注释与日志面向排障：写「为什么这样做」和「怎么判断」，中英双语仅限用户可见的报错/提示。
- 不引入新依赖除非标准库确实做不到；新增依赖要说明体积、维护状态与替代方案。

## 6. 需求处理流程

1. **定位**：先在 `docs/待办.md` 找对应条目；没有就补一条（现象 + 定位 + 判据），再开工。
2. **定验收**：把「怎么算好了」写成一条或多条测试断言；写不出来说明需求还没想清。
3. **写红**：补测试并确认它在当前代码上失败（贴失败输出）。
4. **实现**：最小改动转绿；顺手修掉同文件的注释漂移。
5. **全量验证**：`npm run check`；涉及真机/隧道的，补跑 `npm run test:local` 并按测试体系 §6 手工清单验收。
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
3. **备运行环境**：确认 Node ≥ 22、纯 ESM（§3）。环境可疑时先跑 `npm test` 做基线对照，禁直接改代码。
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
