# 架构

一句话：**dsh-pocket 是一台跑在 DSH 旁边的反向代理 + 隧道管理器**。它把 `dsh web` 暴露给手机，并在前面加上访问密码、移动端适配、SSE 合流、任务通知和自更新。

## 1. 组装图

```
┌─ 浏览器（手机 / 电脑） ──────────────────────────────┐
│  设置页（client/index.jsx → client/client.js）        │
│  移动端适配（client/mobile/*，注入到 DSH 页面）        │
└───────────┬───────────────────────────┬──────────────┘
            │ WS RPC（/dsh-pocket）      │ HTTP / WS
            ▼                           ▼
┌─ lib/（DSH 插件，同进程） ───────────────────────────┐
│  index.js   注册 webServer、起 service、挂 RPC        │
│  web-rpc.js 浏览器 ↔ 插件的方法表（端点定义在 client/api.js）│
│  proxy.mjs  鉴权 / 限流 / 注入 / 反代 / WS 透传       │
│  service.mjs 端口探测、生命周期、二维码、状态          │
│  relay-client.mjs 自建 relay 出站连接                 │
│  tailcat-wiring.mjs 直连隧道（打洞配对）              │
│  sse-mux.mjs  N 条 EventSource → 1 条 WS              │
│  notify.mjs  页面通知 + 本机系统通知                  │
│  sessions.mjs 工作区抽屉的会话快照（本地端点）        │
│  live.mjs   底栏计数与浮窗：任务/目标/子代理/共享任务 │
│  settings.mjs $DSH_HOME/dsh-pocket/settings.json      │
└───────────┬──────────────────────────────────────────┘
            │ HTTP（127.0.0.1:3080）
            ▼
        dsh web（上游，DSH 自己的进程）

外部部署件：server/relay.mjs（服务器上的 relay，只依赖 lib/relay-protocol.mjs）
独立入口：bin/dsh-pocket.mjs（不依赖 DSH 宿主的 CLI，复用 lib/proxy 与自建 relay）
外壳：app/（Tauri，加载 DSH 页面，不 import 任何 lib/client 代码）
工具：tools/（构建、发布、relay 部署；允许 import lib）
```

## 2. 四种运行形态

| 形态 | 入口 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| DSH 插件（主） | `lib/index.js` `apply()` | 公网 / 局域网两套密码 | 设置页、二维码、隧道、通知、更新都在这里 |
| 独立 CLI | `bin/dsh-pocket.mjs` | 默认随机 PIN，`--no-auth` 显式关闭 | 不依赖 DSH 插件系统；参数见 `--help` |
| 自建 relay | `server/relay.mjs` + nginx | **不鉴权**，只校验注册密钥 | 鉴权仍在 Mac 侧代理；relay 只重建头、搬字节 |
| App 壳 | `app/`（Tauri） | 无（壳本身不联网） | 只是带图标/权限/更新提示的浏览器窗口 |

## 3. 模块职责

### lib/

| 文件 | 职责 | 不要在这里做的事 |
| --- | --- | --- |
| `index.js` | Cordis 插件入口：读配置、建 service、注册 webServer 与 RPC、密码文件、自更新/重启 | 不直接处理 HTTP 请求（交给 proxy / web-rpc） |
| `dsh-launch-token.mjs` | 取 DSH web 启动 token 的唯一处：新版发 `webserver/entry-url` 向 Token provider 要带 `?token=` 的入口，旧版回退 `connection.authenticatedUrl()`；取不到回空串 | 不猜 token、不发网络请求、不记日志；token 只用于上游握手 |
| `credits.mjs` | 右栏积分的宿主侧唯一取数处：用启动 token 换 loopback cookie 读连接器 usage，进程内调 channel-pack，按插件同款口径折成快照；`/__dsh-pocket/credits` 本地短路，120s 缓存、失败保留旧快照 | 不读页面 `window.__DCC_CREDITS__`、不记凭据、不新增免认证入口；Rust/壳只做聚合与渲染 |
| `credits-routes.mjs` | 合并自旧插件的宿主半边：`/plugins/dsh-pocket/keywords` 读写四组关键词权威副本，`/plugins/dsh-pocket/theme` 报主题补丁状态；词表路径引用 `native/capabilities.mjs` 的 `KEYWORDS_REL` | 不取积分、不碰凭据、不重复写死词表路径；主题补丁状态只读 |
| `theme-patch.js` | 给 `dsh-claude-style` 的压缩 bundle 补模型行 provider/model 属性与主题色圆点；启动补一次，运行期发现主题被升级再补；写前留备份、原子替换 | 不重建主题 bundle、不假装补丁成功；锚点变了要明确报错 |
| `proxy.mjs` | 反向代理：Host 分类、PIN/cookie 鉴权、限流、HTML 注入、WS 透传、SSE 合流挂载、通知端点短路 | 不生成二维码、不认识设置页 |
| `service.mjs` | 把 proxy + relay + tailcat + 二维码 + 状态组装成一个生命周期对象；端口被占时顺延 | 不写 settings（settings 是纯读写层） |
| `web-rpc.js` | DSH webServer 上的 RPC 路由；把 `client/api.js` 的端点表映射到 handler | 不放业务状态（状态在 service / settings） |
| `relay-client.mjs` | 与自建 relay 建立出站 WSS，跑 v2 帧协议 | 不解析用户请求语义 |
| `relay-protocol.mjs` | 帧格式（9 字节头、8MB 上限、TYPE 编号） | 不放连接管理 |
| `relay-headers.mjs` | relay 上下游头清洗与 `isSafePath` | 不决定鉴权 |
| `sse-mux.mjs` | 把页面 N 条 EventSource 合成 1 条 WS；订阅/退订/转发 | 不改事件内容 |
| `poller.mjs` | 页面轮询的唯一调度器（`self.__dshPocketPoll(ms, fn)`）：单定时器、上一轮没回来就跳过、超时 abort、页面隐藏时降频 | 不认识业务；不决定探测谁 |
| `notify.mjs` | 监听宿主 session 事件；页面轮询队列 + 本机系统通知；互斥规则 | 不发 Web Push |
| `native/history.mjs` 的会话图片清单 | 从 history 已取到的事件窗口折图片引用（type=image 或 image/* 的 type=file，跳过块外 attachment，按 attachmentId 去重、最新在前、上限 30），成功与失败响应都带 `images`，只含引用不含字节；分页只裁正文 | 不取字节、不认识 UI |
| `native/history.mjs` 的上下文注入派生 | `deriveTurns` 把所有非 `user` 来源的 `user/message` 逐条投影成 `context` 块：标题取 `source.kind`，正文优先取 `source.sections[]`，退回模型可见正文；与网页版逐条上下文行同口径。其中 `subagent-settled`/`notice` 与 `agent-message`/`relay` 先走 `noticeBlockOf`，投影成带中文标题的 `notice` 块，正文去掉英文摘要与转发前缀 | 不按首个 section 猜标题；不丢未知来源；其它 form 的 notice 仍走 context |
| `native/attachment.mjs` | 原生会话图片条的字节端点：POST `{sessionId, attachment}` 转宿主 `session/attachment`，单张 base64 ≤ 4 MB、mediaType 白名单、失败回 `dataUrl:null`。只服务 Android 原生模式；不随历史批量取字节 | 不认识 UI；不缓存字节 |
| `native/queue.mjs` | 原生聊天排队消息坞的端点：GET 读宿主 `session/state` 的 queued 项 + 逐张 `session/attachment` 换缩略图；POST 转 `session/updateQueue` 的 edit / remove / steer。只服务 Android 原生模式；不缓存队列、不放宽鉴权 |
| `native/capabilities.mjs` | 模型列表 / 切换、命令列表 / 执行、技能列表、智能体团队读写、提问卡 / 回答的唯一能力端点：`NATIVE_CAPABILITIES_PATH` 本地短路，POST + `text/event-stream` 单事件 `CAP_RESULT`，action 由 `CAP_ACTIONS` 定死；提问走 `question-bridge.mjs`，高亮与积分装饰各自容错。Kotlin 原生端消费，网页端不再单接 | 不认识 UI；不绕过 proxy 统一鉴权；不放宽 action 白名单 |
| `native/team.mjs` | 智能体团队开关的唯一读写处：sessionId → 根会话 Agent（`sessionController.resolveAgent`，旧宿主退 `agents.get`），转调宿主 `TeamService.isEnabled` / `setEnabled`。宿主没装团队服务回 `available:false`——壳据此隐藏开关，而不是当成「关着」；输入栏团队图标常驻，颜色取 `/live` 的本会话共享任务数（有则主题色、无则默认色），不跟着开关显隐；`enableTeamForSession` 供原生新建会话默认开启，Agent 还没挂出来时短等几次，最终失败只记日志。宿主 `setEnabled` 只认根会话，子会话会抛 `TEAM_LEAD_REQUIRED`，原样交回壳提示 | 不认识 UI；不改宿主全局 `defaultEnabled` 配置；不把「没装服务」判成失败 |
| `archive.mjs` | 原生壳右滑归档的唯一写入口：`ARCHIVE_PATH` 本地短路，POST `{sessionId}` 调宿主 `workspaceRegistry.archiveSession`；鉴权由 proxy 统一层负责，写成功后让会话中枢重算 | 不认识 UI；不做本地隐藏；不绕过统一鉴权 |
| `native-new-session.mjs` | 原生壳工作区加号的唯一建会话入口：`NEW_SESSION_PATH` 本地短路，POST `{workspaceId}` 调宿主 `sessionController.create`，回 `{ok:true, sessionId}`；鉴权由 proxy 统一层负责，成功后让会话中枢重算，并按 `native/team.mjs` 默认开启智能体团队（失败只记日志，不改建会话结果） | 不认识 UI；不自己打开会话（壳拿 id 走 `openSessionInMode`）；不绕过统一鉴权 |
| `sessions.mjs` | 工作区抽屉的数据索引：宿主会话列表 + 工作区注册表合成一份快照（已归档在此过滤），端点 `SESSIONS_PATH` / `SESSIONS_STREAM_PATH` 本地短路；`hostSessionsSource(ctx)` 是宿主 API 的唯一适配处。会话行带 `blank`（还没发过一句）与 `model`（取自 `modelSelection` 投影 + `brandOf` 认品牌）：会话行还带 `tasks`（任务清单四档计数）与 `agents`（子代理：`{total, working, rows[{id,label,startAt}]}`，抽屉「进行中」行下面那棵树的数据）：`todos` 与 `subagentCatalog` 投影都声明了 `summary:false`，摘要里读不到，只能按候选项单独 `observeSession`——**两样出自同一次观察、共用一个缓存条目**（`listTasks` / `listAgents` 都走 `readProgress`）；候选＝正在跑 / 在等回答 / 刚有动作的，最多 24 条，同一会话最短 1.2 秒重读一次（一轮跑起来 `updatedAt` 几乎每个事件都变，抽屉每 300 毫秒重建一次索引，不压这一下每格进度都在开租约读全量投影），状态没变则最多复用 15 秒。**blank 不在这里藏**，与宿主 `sessionVisible` 一致，由壳按「是不是当前打开那条」过滤 | 不自己归档、不打开会话、不认识 UI |
| `live.mjs` | 底栏计数胶囊与浮窗共用的一份数据源：一次 `sessionQuery.observeSession(id, { projectionMode:'all' })` 读出 `todos` / `subagentCatalog` / `goal` / `agentTeam` 四份投影，运行数按 `ctx.get('agents').get(childId).status === 'running'` 判（与会话列表同源）；`summarizeAgents` 把同一份目录折成抽屉要的明细（`total` / `working` / 按开始时刻排的 `rows`）与浮窗要的 `members`（全部条目带 running 标记），底栏的 `summarizeLive` 复用前两个数，两处不可能各报一个值；`todoItems` / `summarizeGoal` / `summarizeTeam` 供浮窗摊开明细（任务正文截 200 字、上限 60 条；`objective` 截 400 字、`phase` 过白名单；团队滤掉 `deleted`、`ready` 由 status 与 `blockedBy` 推出、上限 50 条）——上限挡的是宿主一次塞几千条时把浮窗卡住，不是省流量；团队卡右侧的 token 读数由 `childTokenTotals` 从 `sessionController.list` 的摘要折出（四项相加，口径与宿主子代理面板一致），一次列全表、按 id 对号、缺项给 null 不画 0——tokenUsage 不在父会话投影里，逐条 observeSession 会白开 N 个租约；端点 `LIVE_PATH` 本地短路，中枢带 1.5s 缓存、`touch()` 让下一次轮询重算，读失败降级为空计数并 warn | 不认识 UI；不写宿主状态；只数本会话的**直接子代理**，不递归子代理的子代理 |
| `project.mjs` | 当前会话工作目录的 Git 坐标与状态：cwd 优先取宿主 `workingDirectory` 投影（进 worktree 后会话身份 cwd 仍是工作区根），读不到或目录已删才回退会话列表 cwd；`git rev-parse` 取分支 / worktree，`git status --porcelain=v1 -z`（porcelain 路径恒相对仓库根，`enrichGit` 换算成会话 cwd 相对路径，cwd 外不列） 折出 staged / changed 两组（每组上限 50）；`git diff --numstat HEAD` 的逐文件增删按换算前的仓库根路径附到每项（未跟踪 / 二进制行给 0），随产物快照下发，只读、无 shell | 不认识 UI；不执行写操作；错误只降级为一行说明 |
| `git-diff.mjs` | 右栏 Git 文件 diff 端点：`GIT_DIFF_PATH` 本地短路，GET + `path` / `scope`，优先跑 `git diff --no-color --unified=3` 用 git 原生 unified hunk（大文件也按行对齐，不自算以免超阈值回退成位置比对、插入点后整段误报）；git diff 输出为空时（未跟踪文件）退回 `git show` 取 HEAD / index 文本，经 `lib/native/diff.mjs` 出 hunk；鉴权由 proxy 统一层负责，路径必须落在当前会话工作区且过 fileRead 白名单 | 不认识 UI；不用 shell；不返回白名单外文件字节 |
| `artifacts.mjs` | 会话产物：纯函数解析 `deliverables/presented` 与 `workspace/changes` 两类宿主事件（交付优先、同路径改动去重，上限 50），`createArtifactsHub` 出快照 / SSE（端点 `ARTIFACTS_PATH` / `ARTIFACTS_STREAM_PATH` 本地短路，帧 `snapshot`/`patch`/20s ping）；`createFileDownloadHandler` 出带鉴权的文件字节端点 `FILE_DOWNLOAD_PATH`，复用 `web-rpc.js` 的 `isFileReadAllowed`/`fileReadRoots` 白名单、限 50 MB、审计日志不记 token | 不存文件字节；不硬编码端点路径（三处 SSOT 由 `ssot.test.js` 守卫）；不绕过 proxy 统一鉴权 |
| `settings.mjs` | `settings.json` 的读写与默认值；密码自定义开关等 | 不做网络 IO |
| `pin.mjs` | PIN 生成（16 位、31 字符表、CSPRNG） | 不校验用户输入 |
| `restart.js` | 以 detached 方式重启 `dsh web` | 不负责桌面端（桌面端禁用） |
| `ip.mjs` | IPv4 校验、局域网 IP 选择、WSL 检测 | 不做 UI |

### client/

| 文件 | 职责 |
| --- | --- |
| `index.jsx` | 设置页「手机访问」：状态、二维码、密码、隧道、通知、端口、重置；在 `apply()` 里挂载合并进来的积分模块 |
| `credits-legacy.js` | 合并自 `dsh-connect-credits` 的网页 hack：侧栏积分面板、模型促销胶囊、分组头积分、关键词高亮、会话图片条、移动端样式收口；导出 `creditsFactory`，由 `index.jsx` 调用 |
| `api.js` | RPC 通道名、端点表、`redactStatus`、版本比较；**同时被 lib/web-rpc.js 复用** |
| `pocket-locales.js` | 设置页中英文案 |
| `mobile/*` | 从 dsh-web-mobile（MIT）移植的移动端布局、导航、图标兼容、文件守卫、文案 |
| `build.mjs` | esbuild 打包：`index.jsx` → `client.js`（CJS 包装，保留标识符以便契约测试） |

### server/

| 文件 | 职责 |
| --- | --- |
| `relay.mjs` | 单进程 relay：注册密钥校验、头清洗、HTTP/WS 帧转发 |
| `setup.sh` / `nginx-pocket.conf` / `dsh-pocket-relay.service` | 一键部署与 systemd/nginx 配置 |

`server/` 与 `lib/relay-protocol.mjs` 必须保持相对位置（relay 直接 import 它）。

### app/

Tauri 壳：`src-tauri/` 是 Rust 配置与权限，`dist/` 是构建产物（不入库）。本地页提供会话页与设置页；远程页仍由 dsh web 提供。安卓端另外有一层原生 Kotlin 壳，见下文。

`src-tauri/src/lib.rs` 的后台轮询用 Rust `ureq` 探线路；macOS 上该裸 socket 可能被「本地网络」权限拦下，而 WKWebView 网络栈不受影响。因此 `src/probe-fallback.js` 在 Rust 判不通时用 WebView 的 `no-cors` fetch 复核并叠加到卡片状态（见 PITFALLS §4.4），`src-tauri/Info.plist` 提供 `NSLocalNetworkUsageDescription` 让系统能弹授权。

**安卓的壳是原生的**（方案与验收清单见 [2026-11-15-安卓原生化壳.md](方案/2026-11-15-安卓原生化壳.md)）：顶栏、工作区抽屉、设置页、添加/删除电脑、更新提示都由 Kotlin View 画在 `window.decorView` 上，**不再由注入的 Web 立面承担**。顶栏不显示线路延时与网速；切原生/网页模式入口在居中的标题组，不依赖那块读数。 网页模式底下没有 App 底栏，注入 CSS 把 body 的底部让位与 `--pocket-bar-h` 一并归零，页面不再空出一条白带；顶栏标题按 viewMode 取当前会话名，原生首屏仍显示电脑名。没有打开会话时那一屏也由原生 `native/NativeHomeView.kt` 画（空态与「继续上次会话」两态，见 [2026-11-25-安卓原生首屏.md](方案/2026-11-25-安卓原生首屏.md)），`NativeShell.syncHome()` 统一显隐并在显示时藏掉底下的 WebView 本地页；`app/index.html` 的 `#session` 只留作桌面端与非 Tauri 环境兜底。原生聊天页 `native/NativeChatView.kt` 的自动滚到底按「是否还在底部」判定：在底部时新流帧持续跟随，往上翻历史时暂停跟随并在输入框右上角露出回到底部按钮，点按钮或滑回底部恢复跟随；往消息区追加内容引起的滚动范围变化不算用户滑动（守卫 `test/guards/native-back-to-bottom.test.js`）。发送失败时输入框里的文本与附件留在原处，失败原因（HTTP 码与响应体片段）写在输入区上方的常驻提示条，点一下收起、下一次发送成功自动清掉；成功才清输入并收起输入栏（守卫 `test/guards/native-composer-draft.test.js`）。主输入框点发送只进宿主排队坞，会话窗口不画气泡；点排队坞的发送按钮才立即画气泡，并继续走 `session/updateQueue`。Kotlin 生成 `native-send-<UUID>` 经 `lib/native/send.mjs` 透传，宿主写成 `user/message` 的 `source.rpcId`；帧到达按 id 认领快照并画一次，已画过的回放帧跳过，旧插件按文本兜底。失败撤掉乐观气泡与快照，草稿保留（守卫 `test/guards/native-chat-user-stream.test.js`）。原因是真机反馈里「平时就卡、整页卡死、右侧内容不跟着动」都出在同一个地方——壳与页面挤在一个 WebView 的主线程里，注入的五层脚本（mobile 适配、两个全子树 MutationObserver、SSE 合流、通知与计数轮询、顶栏底栏抽屉）和 DSH 自己的流式渲染互相拖；推送式位移（`body > *{transform:translateX(...)}`）又推不动 fixed/portal 容器，于是抽屉开了、正文不动。原生层只做「读数据 + 画 View」，数据仍全部来自 Rust：`src-tauri/src/native_bridge.rs` 通过 JNI 暴露 `shell.bootstrap` / `shell.status` / `shell.sessions` / `shell.saveServer` / `shell.deleteServer` / `shell.openSession` / `shell.newSession` / `shell.openExternal` / `shell.checkUpdate`，状态与快照变更反向用 `NativeShellSink.onEvent` 推回主线程。**逻辑只有一份**：壳方法背后的实体是 `lib.rs` 里 `pub(crate)` 的 `open_session_inner` / `new_session_inner` / `save_server_inner` / `delete_server_inner`，IPC 命令与 JNI 都转发到它们——复制一份实现迟早分叉，症状是「原生点了没反应、页面点正常」。Kotlin 源码入库在 `src-tauri/android/native/`，由 `tools/patch-android-gradle.mjs` 逐字铺进 `gen/android/`（`gen/` 在 `.gitignore` 里，写在那儿下次构建就没了；铺过去的定制项清单以脚本头部注释为单一权威，不在文档里复制）；`test/guards/native-shell.test.js` 钉住「Kotlin 调的每个 `shell.*` 都能在 `route` 里找到」「JNI 与反射入口进了 proguard」「原生视图只用框架控件」。抽屉「进行中」只收在线机器的会话：离线机器的列表是上次回填的缓存，状态停在断开那一刻，不算「现在还在跑」。子代理树有几个在跑就列几行，不按条数截断——截断后剩下的只能靠「还有 N 个在跑」猜，猜不到是谁。机器的系统名在快照第一次读到后写回地址簿（`Server.platform`，`adopt_platform`）：地址簿才是「这台电脑是什么系统」的家，之后离线时图标仍按它画，不回落成方框；网页设置页保存不带该字段，`keep_learned_platform` 保住已学到的值。**任务进度条**同一套画法出现在两处（`native/SegmentBar.kt`）：抽屉「进行中」每一行标题下一条、底栏上沿一条。格数＝任务总数，完成格填绿 `#29C258`、进行中格填主题色、其余留轨——比按比例填充的连续条多一个信息：还剩几件。超过 14 格退回连续条，再细分每格不足 3dp，屏幕上只会糊成一条虚线。抽屉行因此从 28dp 变 38dp，**只对有清单的行生效**（全表都留一条空轨等于白占十行高度）；底栏有清单时进度条顶掉那条 1dp 分隔线（两条叠着会看成一条 4dp 粗边），没清单时退回那条线。那颗胶囊点开的不是宿主面板，而是原生浮窗 `native/LivePanelView.kt`：任务 / 进行中的目标 / 智能体团队 / 共享任务四段，**只画有内容的那几段**——空段整块不出现，四段全空时只留一句「这一刻没有清单」，读的是同一份 `/__dsh-pocket/live` 读数（底栏报数、浮窗报明细，一份投影两处渲染）；悬在底栏上方 8dp，开是自下而上顶出、收是原路落回，点遮罩、再点胶囊、按返回键三种收法都通；读数每 3 秒刷新一次，刷新只换内容不重播开合动画。切日夜会重挂整层原生壳，新壳挂上 WebView 后向页面补问一次当前会话：页面里同一个会话只上报一次，不问就丢胶囊与标题（`window.__pocketSessionNow`）。桌面端**不动**：它没有性能抱怨，而多子 webview 分屏要靠 `window.add_child()` 与自写 objc 绑定，成本远高于收益；两套壳靠三条纪律防分叉——旧 Web 壳不再为安卓加分支、UI 字段契约单源、新功能一律先落后端。安卓落到本地页时由 `NATIVE_SHELL_LOCAL_JS` 挂 `html.native-shell`，`app/src/style.css` 据此收起本地页顶栏与抽屉（本地页仍留着会话页与设置页做冷启动兜底）；远程页的注入立面由 `NATIVE_SHELL_CSS` 藏掉——只藏不删，因为桌面仍在用同一份注入，删了要同步改十几条钉住字面量的 Rust 断言。

原生会话页的思考明细挂在 `native/ThoughtScrollView.kt`：高度上限取消息区可见高度的一半，超出部分在区内滚动，滑到区内边界才把手势交还外层消息流；实时与历史思考共用这个容器，流式新增在区内跟底，用户上翻后暂停跟随（`test/guards/native-thought-scroll-cap.test.js`）。渲染入口 `row.bodyContainer` 不变，外层回到底部与工具卡限高逻辑不受影响。

原生壳的强调色可以在设置页改：底栏「主题色」一行打开 `native/ThemeColorDialog.kt`，选预设色或填 `#RGB` / `#RRGGBB`。色值落在手机本地的 `native/ThemeColorPrefs.kt`，不写电脑侧配置，跨重启保留。`Theme.palette()` 把用户色派生到 `clay` / `clayDeep` / `clayWash` / `clayText` 四档，`clayText` 按 WCAG 对比度在纸面上校准到 4.5:1；纸面、线条、完成绿、受阻红等语义色不动。选色后与日夜切换走同一条 `shell.applyTheme()` 重挂路径，已建好的抽屉与浮窗一起换色。`BrandMarks.kt` 里的 `#D97757` 是品牌图标素材，不随 UI 强调色变。改动范围只在安卓原生壳，网页端与桌面壳的配色不受影响。

原生设置页底栏的「清除缓存」打开 `native/ClearCacheDialog.kt`：按地址簿里的电脑分组，每台电脑列插件缓存、图片缓存、文件缓存、会话数据四项占用，每行独立清理。抽屉底栏的清缓存按钮已撤掉，下拉手势只重拉会话。读数与清理由 `native/CacheReport.kt` 统一给出：插件缓存按条目旁车的机器 id 归属，会话副本按机器目录归属，图片与文件新条目写机器旁车、旧条目按 `SessionStore.currentMachine()` 归到当前电脑，不属于任何地址簿机器的残留单独放「未归属」卡片。清理只删手机本地副本，不碰电脑上的文件或会话。方案与验收见 [2026-11-27-设置页清除缓存.md](方案/2026-11-27-设置页清除缓存.md)。

桌面端「一键分屏」把每台电脑各放进一个原生子 webview，Rust 是布局的唯一真源：`AppState.split_edges` 存归一化边界（窗口缩放自动保比例），`pocket://split-layout` 把 `labels/edges/gap/minCell` 广播给主窗口本地页面。相邻格子之间留 `SPLIT_GAP` 的缝露出主窗口，缝里画拖动把手——子 webview 的 DOM 事件互不连通，只有主窗口能收到连贯的拖动。`src/split-layout.js` 只做像素↔归一化换算与本地钳制，最终钳制和重排仍由 `split_resize` 命令在 Rust 侧完成。

桌面端「会话全览」是分屏之外的另一套布局，两者互斥，都从本地页顶栏进（`#splitBtn` / `#overviewBtn`，仅桌面可见）。分屏按**每台电脑**一格、横向 N 列；全览按**每条进行中的会话**一格（`running === true`，判据来自 `lib/sessions.mjs` 的 `rowOf`）、自动网格 `cols = ceil(sqrt(n))` / `rows = ceil(n/cols)`、上限 `OVERVIEW_MAX = 12`（每格是一个完整 WebView，常驻 80–200 MB）。Rust 仍是唯一真源：`AppState.overview` 存 `OverviewCell { server_id, channel, session_id, title }`，`overview_edges` 存列边界（只复用分屏的列宽拖拽，行高永远等分），`grid_shape` / `grid_bounds_with_edges` 算格子矩形，`pocket://overview` / `pocket://overview-layout` 把 `labels/edges/gap/minCell/cols/rows` 广播给主窗口本地页画把手。格子的 label 走 `overview_label`（`DefaultHasher` 把 session_id 哈希成 16 位十六进制）保证「机器+线路+会话」唯一、且能安全塞进 `dshpocket://close-cell?label=…`；`pending_sessions: HashMap<String,String>` 只服务抽屉/普通机器页的一次性待办（点某台机器的某个会话时按 `view_label` 排队，`on_page_load` 取完即删）；**全览格不排这张表**：入口 URL 会先落一张握手过渡页（或限流时的 blocked 文档），meta refresh 后才是真正的 DSH 页面，Tauri 对每个新文档都会触发 `on_page_load`，一次性待办会被第一跳消费掉、脚本打在还没有会话列表的过渡页上，第二跳起所有格子都回落到默认/上次会话（真机症状：最后两格打开同一个会话）。全览期间 `session_for_page_load` 每次加载都按 label 回 `st.overview` 读自己的 `OverviewCell.session_id`（不删除），退出/关闭全览后自然不再补跳，各格互不覆盖。**自动跟随**：聚合收口到 `recompute_sessions`（SSE 帧、兜底轮询、点刷新、配置变更都只调它）拿到快照后调 `sync_overview`，只按 `plan_overview_cells` **加**新出现的 running 会话、绝不自动删已建的格子（否则快照抖动会反复重建 WebView）。每格底栏注入一颗「关闭分区」图片键（`cell-close`，`dshpocket://close-cell?label=`），但**只有该会话已结束**（`can_close_cell` 判它不在最新 running 集合里）才可点：进行中时按钮 `aria-disabled` 且 `pointer-events:none`，因为关掉进行中的格子下一轮同步会立刻补回来、用户只看到闪一下。`close_overview_cell` 在 Rust 侧复核同一判据后才移除并把 label 记进 `overview_closed`，前端绕不过去。

本地页只有两层：**会话页**（`#session`）与**设置页**（`#settings`）。App 打开就停在会话页；每打开一条会话就记一笔「本机看过」（`localStorage` 的 `pocket.sessionViewers`，键 `机器 id:会话 id` → 时间戳，只保留最近 30 条、只存本机），下次启动延时 800ms 自动 `connect` + `open_session` 续上**本机看过的最新那条**——这正是它与「别的设备的当前会话」的分界：三台设备各看一摊时，谁也不会被拽去别人的会话；续不上（会话被删/归档）就忘掉那条，下次试更新的一条（用户在延时内点了抽屉或设置就 `cancelAutoResume()` 取消，否则会把刚进的设置页顶回会话页），续不上（或从没选过）就显示会话页空态：一句「还没有打开的会话」+「选择电脑」，点了开抽屉。设置页只能从抽屉底部进来（远程页那份抽屉里的「设置」链接，手机端指向 `http://tauri.localhost/?pocket_view=settings`——必须真导航回本地页，用远程 origin 加 query 只会原地刷新远程页，就是「点设置被弹回会话」的成因；本地页落地即读 `pocket_view` 切设置页并取消自动续会话）：顶部「‹ 返回」回会话页（返回时把最近看过的会话接回来，手机只有一个 webview，远程页此刻已不在屏上）、标题居中、右侧圆形加号扫码添加；下面「电脑」分组标签 + 机器卡片（卡片名 + 右上角线路胶囊，两行地址，不通时地址下方一行红字写原因 `lib/line-cells.js`），再下面是一组设置行（检查更新 + 版本号合成一行、横竖屏只在底栏那颗键上切，设置页不列），末行写明「设置只有这一个入口」。

抽屉是**推送式**：打开时 `body.drawer-open` 让顶栏与正文整体右移 `--drawer-w`（`min(80vw, 320px)`），不盖暗色遮罩（遮罩只接「点一下就关」，不压暗——压暗会把用户刚看的位置盖掉，也是 PITFALLS §3.3 那类发烫/糊字的来源）；抽屉列表按电脑分段（`.drawer-group`，段间细线），每段里依次是机器行（平台图标 + 名字，右上角两行延迟 `内 16ms` / `公 73ms`，缺的写 `—`；图标来自插件快照里的 `process.platform`——`darwin` 画苹果、`win32` 画四格、其余退显示器轮廓，猜不出就不猜）、工作区行（文件夹 + 名称 + 会话数）、会话行（标题一行省略；知道用哪个模型时下面再叠一行「品牌 mark + 模型名」，行高固定 12px 不成块变化；空白会话只画 `activeSession` 那条——`blank` 的判据同宿主 `sessionVisible`；右侧等宽相对时间，进行中行首圆点实心）；段尾固定一颗齿轮（`#drawerSettings`），列表再长也挤不走它。Android 上系统返回键由 `MainActivity.kt` 的 `OnBackPressedCallback` 接管：本地页在开/关抽屉时通过 `window.PocketUI.setDrawerOpen()` 同步状态，原生侧则调 `window.__pocketCloseDrawer`（即 `closeDrawer`），两边只有这一条状态通路；iOS / 桌面没有这颗桥，`try/catch` 静默跳过。

**返回行为收在一条链上**：Android 原生壳的系统返回键与左缘右滑都走 `NativeShell.handleBack()`，链按 View 的 Z 序自顶向下收——文件查看器（含 diff）→ 进度层 → 二级面板 → 右抽屉 → 左抽屉 → 底栏浮窗 → 聊天页，返回 `true` 表示这一手已消费。右滑只在 `NativeShell.swipeBackPageOpen()` 认出的页上接管：设置、日志、崩溃记录、通知与文件查看器；Activity 在 `dispatchTouchEvent` 的抽屉手势之前判定，起手落在左缘 40dp 内、横移过 96dp 且横向位移大于纵向的 1.5 倍才收页，取消不收。抽屉与浮窗各有自己的拖拽关闭路径，不占这条链。开左抽屉必先收底栏浮窗：`openDrawer()` 直接 `closeLivePanel()`，跟手拉开的 `settle(true)` 也复用 `openDrawer()`，避免浮窗留在抽屉下面。守卫 `test/guards/native-back-unified.test.js` 钉住链序与手势入口。

「工作区」抽屉的数据不经过页面：`lib/sessions.mjs` 从宿主 `ctx.sessionController` / `ctx.workspaceRegistry` 算出一份未归档的会话索引（这两个服务是**按需解析**的：插件 `apply` 时宿主还没挂上，闭包里抓一次引用会永远拿到 `undefined`，端点于是长期返回空 workspaces——取数一律走 `ctx.get(name)`，老宿主退回属性访问），`/__dsh-pocket/sessions` 出快照、`/stream` 出 SSE（`session/event` 触发 `touch()` → 300ms 防抖重算 → 首帧 `event: snapshot` 带全量、之后只发空 `event: signal` 帧，另有 20s `: ping` 心跳；壳只读帧不解析正文，收到就重拉快照）。**一份 SSE 只推单机**，而抽屉是多机聚合，聚合点只能在 Rust 壳：`spawn_sessions_subscribers` 给每台已配置机器挑一条线（内网优先、尊重 `lan_capable`、密码冷却期不建连）开一条 SSE 长连接，`stream_sessions` 用只设 `timeout_connect` / `timeout_read` 的 ureq agent（**绝不设整体 `.timeout()`**，否则长连接被整体截止时间掐断），收到任一帧只 `bus.signal()` 一次——帧内容不解析，主机标识 / lan-wan / `session_auth_hold` 只在唯一权威 `collect_sessions` 里算（SSOT）。`SessionsBus` 的两枚 Condvar 分开：推流帧合并事件风暴只唤醒聚合线程，`bump_gen()`（地址簿 / 网络 / 前台变更）另唤醒订阅线程按新 gen 重连、后台挂起时收线；404（老插件没推流端点）长退避 60s、断线短退避 3s，绝不无限猛连。聚合唯一出口是 `recompute_sessions`：`collect_sessions` 逐台逐线拉到通为止 → `sessions_signature`（去掉 `at` 再比）做真 diff → 写回 `sessions_snapshot` → `pocket://sessions` 广播给本地页 → `push_sessions_snapshot` 把全量快照 `webview.eval("window.__pocketSessions = …")` 补推到远程页（复用 `__pocketUpdate` 范式；远程 http(s) webview 没有 Tauri IPC）。`spawn_sessions_sync` 只等信号，外加 `SESSIONS_SYNC_SECS`（30 秒）低频兜底；改动前是每 10 秒无条件拉且 `at: now_ms()` 让 `if text != last` 恒真、每轮全量重画。**远程页立面**：`window.__pocketSessions` 的 setter 接住就重画，注入那一刻的 `__SESSIONS__` 只作首帧；点刷新 `loadSessions` 只把 `workspaces` / `host` 合回当前机器，**保留壳 entry 的 `id` / `online`**——整块替换插件原始快照（它没有 `id`/`online`）会让 `byId[m.id]` 落空、`render` 判 `!online`，把整台机器塌成「这台电脑现在连不上」。每台机器的条目额外带 `lanMs` / `wanMs`（两条线各自的延迟，没探到写 0），抽屉与远程页顶栏据此画两行延迟，`ms` 只表示当前生效那条线。再带一份 `beat`：最近 `BEAT_WINDOW`（60）次探测，探一次一格，字段 `at` / `ms` / `ch` / `level`（`ms` 为 null 表示这次没探通，不写 0）。三档阈值只在 `beat_sample` 一处定（≤80 ms 畅通、更慢算延时高、探不通算不通），壳与页面只认 `level`；档位判据用的是**纯链路延时**——`lanConnMs` / `wanConnMs` 是另起线程量的一次 TCP 握手（不含 TLS 与 HTTP，回环不量留 null），`lanMs` / `wanMs` 仍是完整 HTTPS 请求耗时，两者一起下发，抽屉与面板标题默认显示纯链路、诊断面板并排列出完整请求；通不通只看 `reachable`（完整请求的结论），免得中转还活着而宿主已掉时把界面画成绿灯；看门狗 / 手动重探 / 整轮重探三个入口都经 `store_probe` 写回，所以历史窗口不会因为某次重探而断掉。原生抽屉画末 16 格、诊断面板按五分钟窗画折线，几何与交互见 [网络心跳与诊断面板](方案/2026-11-17-网络心跳与诊断面板.md)。**拉取要能自己刹车**：`?token=<PIN>` 在代理侧算一次密码尝试，代理对连续失败有 60 秒滑动窗口限速。`x-dsh-pocket-app` 头可由任意客户端伪造，`lib/proxy.mjs` 并不读取它，也不提供任何限速豁免；唯一豁免是有效的 `dsh_pocket_token` cookie。`collect_sessions` 见到 401/403/429 就把这台电脑记进 `session_auth_hold`（`SESSION_AUTH_HOLD`，180 秒，必须长于限速窗口），冷却期内直接给出「密码不对或刚被临时锁定，N 秒后自动重试；也可以现在在设置里改掉密码」，不再碰网络。
反馈回路：机器快照里的 `host` 只有两个字段——`platform`（画图标）与 `notifyEnabled`（任务通知开关的当前值）。设置页那一行「任务通知」改的是**那台电脑插件**里的开关（原生路径经 `native_bridge.rs` 的 `*_inner` 调插件的 `notify.setEnabled` RPC，需要 PIN），不是 App 本地状态：通知本来由页面里的插件弹，本地存一份没有意义；目标机器取「本机最后看过的那台」，没有就取第一台在线的，都没有时整行隐藏。
壳不认识「会话/工作区」的语义，只搬运 JSON；哪些算未归档只有插件能判断，而把页面切到某个会话只有页面自己能做——所以点一条会话时壳先 `connect` 切机器，再往目标 webview 注入 `open_session_js`（优先页面里的 `__dshPocketOpenSession`，退化成点 `[data-session-id]`，普通机器页还没加载完就按 `view_label` 记进 `pending_sessions` 等 `on_page_load` 取完即删；全览格走 `st.overview`（见上））。抽屉画在本地页上；远程页自己那份由注入的 App 立面提供（见下）。桌面端远程内容仍是覆盖整窗的原生子 webview，所以桌面只保留本地页抽屉。

**跨机器切会话要过三段整页导航**（远程页 → 本地页 `tauri.localhost` → 目标 DSH 页），DSH 又只有「页面渲染完再 eval 点开」这一条开会话的路，没有 `?session=` 深链。三段各自的中间帧会漏出上一台机器的画面，目标页还必然先渲染一屏首页才被点进对话。远程页和本地页各盖一层不透明过渡：远程页点别台机器的会话或机器行时先盖「正在切到…」，本地页带 `pocket_server` 落地第一帧就盖「正在切换…」；目标 DSH 页不盖正文，先闪一帧首页再由 `open_session_js` 点开会话。`pending_sessions` 的键必须等于目标 webview 的 label——手机端只有一个主 webview、恒为 `main`，桌面端按机器与线路各一格——否则 `on_page_load` 取不到待办会停在首页；`on_page_load` 只认加载完成那一次事件，DOM 还没换页时 eval 会丢。横屏切机器另有布局一坑：手机端切换靠 WebView 导航，不会重跑「横竖屏」按钮那次带 `dsh-layout` 的重载；注入脚本原本还会删掉 URL 里的布局参数、清掉布局记忆，插件按「URL > localStorage > 媒体查询」判布局时就掉回手机版（这已是横屏布局在同一次 `syncLand` 里第二次复发）。现在壳按方向把 `dsh-layout` 与布局记忆一起写死（`desktop` / `mobile`），切机器的目标 URL 带上这个参数，token 握手两跳也原样透传。判据：`test/guards/switch-transition.test.js` 钉两层过渡与 URL 透传、`test/guards/desktop-drawer.test.js` 钉桌面遮罩不收抽屉、`cargo test --lib` 钉待办键与加载门控，真机横屏切机器不再闪上一台页面、布局保持电脑版。

App 只走一条路径：原生 webview 加载远程页，再由 `lib.rs` 注入顶栏与工作区抽屉（见下「远程页的 App 立面」）。壳内 iframe 池与本机反代搬页已整段删除：`shell-embed.js`、`embed_proxy.rs`、`remote-panel.json`、`loopbackPanel` 设置与两个退役命令都不在仓库里。原因是面板页在 `tauri.localhost`、页面在 `http://192.168.x.x:3081`，两者跨站，`SameSite=Lax` 的登录 cookie 带不上；改 `SameSite=None` 又必须配 `Secure`，局域网明文 http 会被 Chromium 直接拒收。`test/guards/embed-proxy.test.js` 只守「不得重新接线」的回归，不再对 `shell-embed.js` 做存在性断言；`embed_proxy.rs` 与 `remote-panel.json` 仍守不回流。

**远程 IPC 的边界**：本地页不再把页面搬到 `127.0.0.1`。`permissions/remote-embed.toml` 这个名字是历史遗留，文件本身仍在，但只登记现行命令（视图模式、流式桥等），不再描述 loopback 面板。`notify_set` / `notify_set_kind` / `overview_close` / `pocket_fetch_stream` 四个 IPC 包装及其中四条权限条目已删除。原生路径走 `native_bridge.rs` 的 `*_inner` 与 `dshpocket://close-cell`；`capabilities/default.json` 授予 `remote-embed-panel`，本地页才能调用自定义命令——Tauri 2 的自定义命令不授予即拒绝，2026-12-01 桌面首启整页按钮失效即此因。远程页仍拿不到 IPC。注意 Tauri 2 **没有** `app.security.dangerousRemoteDomainIpcAccess`（那是 v1 的键，v2 的 `SecurityConfig` 拒绝未知字段，写进去直接解析失败）。

**远程页的 App 立面**：直连打开的 DSH 页面没有 App 的顶栏与抽屉，用户不知道自己在哪台机器上，也没法换会话。所以 `lib.rs` 注入时顺带加一层「立面」：顶部固定标题行（首字母块 + 机器名 + 线路/延迟，`env(safe-area-inset-top)` 留刘海；标题位随 `document.title` 同步成当前会话名），底栏最左一颗三横线 `.gear`（`aria-label="工作区"`）开抽屉、紧跟一颗「左栏面板」图标开宿主侧栏、右端是右侧栏与横竖屏两枚——**机器胶囊与设置齿轮已从底栏撤掉**：换机器、进设置都只在抽屉里，底栏不再承载状态，也就不会因为探测延迟而闪文案。分屏与会话全览时每格底栏多一颗退出键（`dshpocket://exit-grid?label=…&session=…`）：点击那一刻用 `pocketCurrentSession()` 读本格当前会话，Rust 复核 label 属于当前布局后退出整套布局、保留被点那格并把会话接回单屏；单屏不显示。安卓网页模式不藏 DSH 自带的左上角侧栏开关（`_leadingSeat`）：网页版没有 App 底栏，那是打开左侧菜单的唯一入口。底栏**正中**另有一颗计数胶囊（`.pbc`，绝对居中、不接收点击）：当前会话「任务 x/y · 子代理 x/y」，数字由插件 `lib/live.mjs` 从 session projection 算出，页面注入脚本每 4 秒拉一次 `GET /__dsh-pocket/live?session=<id>`（同源、走同一套 cookie 鉴权），页面隐藏时停表；这两样在页面 DOM 里数不出来——任务清单是投影且不进会话列表 summary，子代理根本是**另一个会话**（抽屉里被隐藏）。横屏没有横条，胶囊由 CSS 藏掉。抽屉自上而下是三级，而**三级必须由壳注入的两份 JSON 拼出来**：`__LINKS__`（每台电脑的名字、内网/公网延迟、可点地址、是不是当前这台）与 `__SESSIONS__`（注入那一刻壳侧 `sessions_snapshot` 的所有机器会话快照，只作首帧；之后由 `push_sessions_snapshot` eval 补推 `window.__pocketSessions` 覆盖）。远程页自己只读得到「这台机器」的同源快照，看不到别的电脑，所以分组只能发生在注入脚本里（`byId[snaps[i].id]`）；每台电脑一个 `.pd-g` 组：机器行（名字 + 两行延迟，切换走 `dshpocket://switch?id=` / 手机端的整页地址）→ 工作区行（折叠箭头 + 名称 + 会话数，**点一下收起/展开这个项目**：一台电脑下十几个项目摊开一屏装不下，折叠态按「电脑 id|工作区」记在 `sessionStorage` 的 `pd-ws-fold`，折叠时计数仍留在行上，免得看着像「会话没了」）→ 会话行（标题一行省略；知道模型时下面再叠一行「品牌 mark + 模型名」，mark 来自随包打进来的 `app/src/brand-marks.json`——远程页跨插件拉图要过鉴权，实测 401，只能内联；右侧等宽相对时间，进行中行首圆点），**空白会话（`blank`，还没发过一句）只画「当前打开的那条」**（和宿主 `sessionVisible` 同一判据，否则同一个工作区下会并排挂出好几条一模一样的「新会话」），别台电脑的会话链接带上 `&session=<会话 id>`，壳切过去后再打开它。底部固定一条：**左边 App 版本号**（`pd-foot-ver`，一颗 `data-pd="update"` 的按钮）、**右边一颗滑杆图标**（`data-pd="settings"`，`href` 由壳侧替换成 App 页地址）：设置是导航，不是命令，远程页拿不到 App 状态只能交给壳跳转；添加电脑归设置页，抽屉里不再重复。**点版本号是纯本地判断**：更新清单由壳取好注进来（`__UPDATE_INFO__`，`build.rs` 从 `app/.env` 的 `VITE_UPDATE_URL` 烘进 `UPDATE_URL` 常量，`spawn_update_check` 启动查一次、失败每分钟重试、成功后每 `UPDATE_CHECK_SECS`（2 分钟）复查——取清单要用**跟随重定向**的 agent（清单地址是一次 301，探测那套 `redirects(0)` 会永远取不到），取到后再 eval 推 `window.__pocketUpdate` 给已开页面，因为注入那一刻的常量可能还是空；清单服务器没有 CORS 头，页面自己 `fetch` 会被浏览器挡掉）。**复查间隔必须短**：清单只有几百字节，拉到几小时就等于「发版之后那阵子谁说都说不准」，用户点检查更新只会得到「已是最新版本」。点版本号时先看手上这份，没有新版本就每 700ms 再看一次、最多等 9 秒——壳的补推常常就在这几秒里到，立刻下结论正是「刚发版却检查不到」的由来；还没有就把「已是最新版本」用主题色写在按钮上（4 秒后换回版本号），有更新就在当前页画 `.pd-sheet` 更新层，下载按钮是清单里的直链（系统下载器接手），**两种结论都不离开这一页**。壳推来一份更新的清单时**不用点也会自动弹一次**（同一版本只弹一次，`sessionStorage` 的 `pd-update-shown` 记着），所以「打开 App 就该知道有新版本」这件事不依赖用户去点版本号。本地页那份版本号同理：结论写在旁边的 `#footVerNote`（主题色），并在启动 1.5 秒后自动查一次。会话直接读同源 `GET /__dsh-pocket/sessions`——请求由代理本地短路，不带 token、不跨站；点会话优先调页面里的 `__dshPocketOpenSession`，没有就点同 `data-session-id` 的行。竖屏的抽屉是推送式（`html.pd-open` 把正文与顶底栏右移 `--pd-w`，顶底栏同时收窄以免右侧按钮被推出屏幕）；**横屏的抽屉是停靠式**（`html.pd-dock`：抽屉直接停在左边、不挂遮罩也不平移正文，页面骨架改成给自己加一条 `padding-left: var(--pd-w)` 收窄让位——横屏的布局视口是 1280 CSS px，继续推送位移会把四分之一的页面顶出屏幕、右栏那颗键也点不到），进横屏时自动展开、转回竖屏自动收起，停靠期间切会话不收起。**宿主自己的会话标题会被隐藏**（`[data-mobile-nav="frame"] [class*="_titleCluster"]{display:none}`，标题行改为右对齐）：顶栏已经有会话名，同一行重复两遍纯属浪费，省下的横向空间留给右侧按钮组。抽屉里的「当前这条会话」只有一处实现（`pocketCurrentSession()`，底栏胶囊与抽屉高亮共用），五个来源按可靠性排——**宿主标在对话容器上的 `data-conversation-session`**（屏幕上看的是谁就是谁，读它最省事也最准）、侧栏里被标成当前行的那条（`[data-session-id][aria-current]`，这一版宿主其实不标，留着防以后加回来）、壳打开会话时写的 `window.__pocketCurrentSession`（走 eval，地址栏不会出现 `?session=`；分屏每格各写各的，所以排在持久化来源之前）、宿主持久化的 `localStorage` 键 `dsh.sessions.current`（`{"sessionId":…}`，宿主 `UiWorkspaceService` 的 selection 每次换主视图就写；它只记「上次在侧栏点过谁」，从抽屉或链接进别的会话时不更新，**只能当兜底**——2026-11-15 手机上一片「任务 0·xxxxxx」就是这么来的：它停在上一条会话上）、地址栏的 `session=`；**胶囊从不留白**：认不出会话是「—」、请求没成是「!401」/「!net」、请求成了但会话说没有任务是「任务 0·会话id末六位」、脚本刚跑到这一步还没拿到数据是「…」——这四种都藏起来时线上一片空白，只能对着空格子猜是哪一段断了（连着三次「没数字」都栽在这上面）；**手机端切机器一律交回壳**：抽屉里的别的电脑链接是 `http://tauri.localhost/?pocket_view=session&pocket_server=<id>`，本地页读到参数后 `connect`（会验 PIN、必要时换线）再 `open_session`，参数用完 `history.replaceState` 抹掉。以前远程页直接 `location.href` 跳到那台机器的 `?token=` 地址，绕过了壳的线路判断——地址簿里两条线各有各的 PIN，探测却把「密码页」也算「通」（都是 200），于是一条过期 PIN 敲下去就是「要输密码 / 尝试次数过多」，跳到密码页之后那里没有抽屉，再也回不来。同一份链接在桌面端仍是 `dshpocket://switch?id=`。整页手势：**整屏都是起手区**，往右拉露出左抽屉、往左拉露出右面板，出哪块板由位移方向定、与手指落点无关（两块板共用一套控制器 `pickPanel(dx)`）；**手机上的判定归原生**：`MainActivity` 覆写 `dispatchTouchEvent`，`ACTION_DOWN` 照常透传给 WebView（点击与纵向滚动起步），`ACTION_MOVE` 一旦判成横向（位移 > 10dp 且 `|dx| > |dy|×1.5`）就接管——先给 WebView 补一个 `ACTION_CANCEL` 收掉它已起的那一段，此后 move 不再往下传，每帧按 `rawX` 调 `dragBy` / `dragPanelRightBy`，`ACTION_UP` 按面板宽度 1/3 吸附；判成纵向就原样透传。位移用 `rawX` 是因为拖动期正文自己也在被平移（[`applyShift`]），在页面里量客户端坐标只会读到缩水后的一半；三种触摸不接管：落在已开面板自己身上（`touchesPanel`，面板里要能滚）、多指、以及页面在 `ACTION_DOWN` 同步报上来的「这一指落在横向可滚元素里」（`PocketUI.lockSwipe`）。有原生接管时（`NATIVE_PANELS`）页面那套跟手整体不装，只留这条上报——两套同时活着就是「打架」。**位移按 `screenX` 量、不按 `clientX`**——抽屉跟手时正文被一起推开（原生壳平移 webView），客户端坐标随视图缩水，手指走一份只读到半份，右侧面板于是永远够不到 1/3 阈值、松手就回弹；**起手那一刻先问壳要两侧真实开合**（`PocketUI.panelState()` 返回「左,右」两位）——底栏 ☰、左缘接管条、返回键与原生侧的互斥都绕开页面直接开关面板，页面那份布尔不跟就会岔成「两块板一起露出来」或「滑中间毫无反应」；**一侧只要露出一点，手势就归那一侧**（`shownLeft` / `shownRight` 记露出像素数，半开的板不算「关着」，否则往回收的那一下会先被当成另一侧的开手势，看着就是两块板一起动）；两块板都关着时落在可横滚元素里（`inHorizontalScroller`）就不接管，让页面自己横滑；监听挂在 `document` 的**捕获阶段**且 `passive: false`，只有确认横向才 `preventDefault`，纵向滚动照旧；一次拖动只有一个 `drag` 状态、一套 `touchstart/touchmove/touchend`——以前左右各写一套，互斥全靠人写 if，漏一条就是两块板一起动；这套只在网页版与桌面端生效，手机上交给原生那一套；Android 上系统返回由 `MainActivity.kt` 的 `OnBackPressedCallback` 接管——注入侧在开合时 `window.PocketUI.setDrawerOpen()` 上报状态，原生侧调 `window.__pocketCloseDrawer`，两边只有这一条通路（iOS/桌面没有这颗桥，`try/catch` 静默跳过）；Android 上左缘这条带子此前被系统返回手势占着——原生侧在 `MainActivity.kt` 的 `bindWebView` 里用 `applyGestureExclusion(view)`（`View.setSystemGestureExclusionRects`，32dp）把它从系统手势里豁免掉，页面才收得到 `touchstart`，所以**左缘右滑是 Android 上的主入口**，底栏那颗 ☰ 是备用入口。边界：这层注入活在第三方页面的 DOM 里，选择器只能依赖既有标记（`data-mobile-nav`、`data-session-id`）；顶栏只在整屏看一台机器时出现，分屏/手机横屏/桌面窗口用 CSS 隐藏并把 `body` 的顶部留白归零；插件版本过旧（没有 sessions 端点）时抽屉里给一句可见说明，不静默留白。

**右侧栏（积分面板）**：同一份注入立面里还有一层从左向右滑开的右抽屉 `#__pocket_credits`（遮罩 `#__pocket_cmask`），只放合并进来的积分明细。手势**与左侧抽屉共用同一套控制器**，不再各写一份——整屏起手、方向决定出哪块板、拖动期把位移实时写进 `transform` 跟手，右面板只保留「怎么把位移画到自己身上」这一件自己的事（`panelDragTo` 里的 `setRightDrag`）；互斥由「一次拖动只认一块板」天然保证，不需要两边各写一条「另一块开着就别跟」。数据**只读**本插件自己发布的 `window.__DCC_CREDITS__`（`credits-legacy.js` 的 `publishCredits()` 每次渲染都写一份，含 `at` 时间戳），抽屉不重拉任何接口：积分要过宿主同源鉴权、还有账号级限流语义，自己再算一遍必然和宿主面板对不上；面板开着时每 2 秒比一次 `at`，变了才重画（`RD_CREDITS_MS`，关掉即停表），组级合计由各账号 `credits` 求和得出（快照里不带组级总数），插件没装或没加载完时写可见说明，不留空白。面板贴屏幕右缘铺满全高、**四角都是直角**（面板是整块画布的一部分，圆角只会在屏幕边缘切出一条缝），打开时给 `<html>` 加 `pd-rdraw`，把正文与立面顶底栏整体往左推 `min(80vw,320px)`（`--pd-rw` 与左抽屉 `--pd-w` 同一口径），走的是和左抽屉同一套 `body > *{transform:...}` 通道，所以两边观感一致，遮罩 `#__pocket_cmask` 也和左侧一样不压暗、只接点击关闭；安卓原生壳里这份 DOM 不再露面：壳给 `<html>` 挂 `pd-ncred`，把它和遮罩一起藏掉（不删节点——桌面端与还没更新的旧壳仍靠它们），可见的那一份换成原生 `RightDrawerView`（宽度 `Theme.drawerWidth()`，与 `min(80vw,320px)` 同一口径；铺满全高，只圆左边两角）。开合、跟手全归原生，且**开合都要回调页面**（`window.__pocketRightDrawer.sync(true/false)`）：积分快照只由页面 `renderCredits()` 经 `rightSet()` 推过来，原生拉开却不通知，面板就是一块空的。画像素全归原生：`PocketUI.rightOpen()` / `rightClose()` / `rightDrag()` / `rightSettle()` 落到 `NativeShell.pushRight()`，WebView、顶栏、底栏一起按 `-px` 位移，不再用 `setChromeHidden()` 把它们藏掉——藏掉只有网页版才需要，因为那份面板被 WebView 的上下边距裁着够不到那两行，原生这份铺满全高，顶底栏能跟着正文一起动，才和左侧抽屉对称。页面这边只留两件它才有的事：认手势（起手区、跟手位移）、以及把 `at|status` 去重后的整份快照经 `rightSet()` 推过去（网页版仍走原来那套 DOM 渲染）。返回键由 `NativeShell.handleBack()` 里的 `rightOpen` 分支先收面板再退页。面板上下留白恒为 0（`padding:0`）：WebView 已由 `MainActivity.applyBarsPadding` 让出系统栏，视口顶端就在状态栏下沿，再叠一次 inset 或 `env(safe-area-inset-*)` 就是重复计算，真机上表现为面板顶上平白空掉一大块。刷新是原地改文本而非重建 DOM（`buildCredits()` 建一次、`patchCredits()` 只改变化的那几行，`textContent = ''` 只在整体结构变了时才走），面板里滚动时 800ms 内跳过刷新（`R_SCROLL_HOLD_MS`），因此上下滑动不会跳回原位。左侧会话抽屉同步改了两处：**圆角属于正文视窗、不属于抽屉**——抽屉贴屏幕左缘，自己圆了只会把屏幕边缘切出一条缝，所以抽屉保持直角，改在它右缘外侧压两枚 18px 角楔（网页立面 `#__pocket_drawer::before/::after` 用 `radial-gradient` 抠掉贴视窗那侧的四分之一圆，原生 `DrawerView` 挂两枚 `CornerWedge`、`rightMargin` 取负值压在右缘外），随抽屉一起平移，看起来就是视窗被切了左上 / 左下两个角；以及**松手规则不对称**：关着时要够过面板宽度的 1/3 才算「拉出来」（`PANEL_SETTLE_RATIO`，够不到回弹），开着时往回收方向一推就收——两边都要求 1/3，用户得划两三次才关得掉。两个抽屉的滚动条永久不显示（`scrollbar-width:none` + `::-webkit-scrollbar{display:none}`，原生侧 `isVerticalScrollBarEnabled = false`）。

**右栏 Git 章节**：同一份产物快照的 `project.git` 带出当前会话工作树的 staged / changed 两组文件（`lib/project.mjs` 只读 `git status --porcelain=v1 -z`（porcelain 路径恒相对仓库根，`enrichGit` 换算成会话 cwd 相对路径，cwd 外不列），每组上限 50）。原生右栏把它画在积分节上方、产物节下方；每组按状态字符分色，点一行进 App 内预览，URL 带 `gitScope=staged|unstaged`，预览页据此拉 `GIT_DIFF_PATH` 看真实 git diff（旧文本取 HEAD / index，新文本取 index / 工作区文件，hunk 只由 `lib/native/diff.mjs` 生成）。网页立面不画这一节。取数失败只让 Git 节降级为一行说明，不牵动产物与积分。

原生抽屉的下拉刷新在 `DrawerView` 顶层裁决：列表滚动容器不再自己认手势，`requestDisallowInterceptTouchEvent` 只放行会话行右滑归档，拦住 ScrollView 起滚后掐断父层拦截的那一下；下拉时列表、进行中区、底栏一起跟手。空快照期间的骨架行不再写死「点 ↻ 重试」：`lib.rs` 的 `collect_sessions_with` 逐线推 `sessionsProgress`（机器名、线路全称、序号、`phase`），Kotlin 按机器记进度，抽屉每秒只改那行文字、不重画列表。守卫 `test/guards/session-read-progress.test.js` 与 `test/guards/drawer-swipe-refresh.test.js` 钉住两条链路。 抽屉底部工具键里网页/原生切换紧贴日夜键：网页模式没有 App 顶栏读数，顶栏那颗入口会被宿主顶栏遮住，手机上只能从抽屉切回原生；图标画当前模式，权威仍读 Rust settings.json 经 bootstrap 投影下来的 viewMode，点击只调壳已有的 toggleViewMode，不另造切换路径。

## 4. 关键链路

**局域网**：手机 → `http://<局域网IP>:3081` → proxy 判 Host 为私网 → 要局域网密码（可关）→ 反代到 `127.0.0.1:3080`。页面 HTML 被注入 mobile 适配、SSE 合流、通知脚本。

**自建 relay**：手机 → nginx（TLS）→ `127.0.0.1:8790` relay → 出站 WSS → Mac 的 `relay-client` → 本机 proxy。地址按实例标识固定，不随重启变化。鉴权仍由 proxy 做；relay 只做「注册密钥 + 重建 Host / 只信 nginx X-Real-IP / 丢逐跳头 / 拒 CL+TE」。

**Tailcat 直连**：手机与本机打洞直连，不经过中转服务器。开关、配对与吊销走设置页；配对窗口一次性，成功后作废旧码。

**SSE 合流**：DSH 页面为多个会话各开一条 EventSource，HTTP/1.1 每域 6 条连接会被占满。`SSE_MUX_SHIM` 把它们并成一条 WS（`/__dsh-pocket/sse-mux`）：页面发 `{op:'sub', id, path}` / `{op:'unsub', id}`，代理回 `open` / `event` / `end` / `err`。设 `DSH_POCKET_SSE_MUX=0` 可关闭。

**通知**：宿主 `session/event` 中 turn 结束（completed / error）或 `ask_user_question` 触发；页面在 15 秒内有 focus 心跳则不弹；有页面自报通知权限 granted（20 秒内）则交给页面；否则本机 `osascript` / `notify-send`。子代理会话不通知。

**重启 / 更新**：设置页 RPC → 写 `restarted.json` 提示 → detached 拉起新 `dsh web`；桌面端（Electron 特征）禁用这两项。更新走 `dsh plugin update dsh-pocket --latest`，会重启宿主。

## 5. SSOT：一个事实一个家

| 事实 | 唯一出处 | 消费方 / 注意 |
| --- | --- | --- |
| 上游地址默认 `127.0.0.1:3080` | `contracts/domains/protocol.json` `ports.upstream`（契约源 + 生成物 `PORTS_UPSTREAM`） | `lib/proxy.mjs` 的 `DEFAULT_UPSTREAM` 取生成物；文档只写「dsh web 默认 3080」 |
| 代理默认端口 3081、被占顺延 | `contracts/domains/protocol.json` `ports.proxy`（契约源 + 生成物 `PORTS_PROXY`） | `lib/proxy.mjs` 的 `DEFAULT_PROXY_PORT` 取生成物；被占顺延是 `lib/service.mjs` 的运行时端口重试逻辑，暂未契约化，真源留在该循环；不要在别处写「固定 3081」 |
| PIN 正则 `^[a-zA-Z0-9]{8,64}$` | `lib/index.js` `PIN_RE`（暂未契约化） | 正则真源只在 `lib/index.js`；CLI 的 `MIN_PIN_LENGTH` 取生成物 `MIN_LENGTH` |
| 自动 PIN 长度/字符表 | `contracts/domains/pin.json` `minLength` / `maxLength` / `generatedLength` / `alphabet`（契约源 + 生成物 `MIN_LENGTH` / `MAX_LENGTH` / `GENERATED_LENGTH` / `ALPHABET`） | `lib/pin.mjs` 的 `PIN_LENGTH` / `PIN_ALPHABET` 取生成物，CLI 取 `MIN_LENGTH`；测试与文档引用常量，不抄数字 |
| cookie 名与 30 天有效期 | `contracts/domains/protocol.json` `tokenCookie`（契约源 + 生成物 `TOKEN_COOKIE`）；`COOKIE_MAX_AGE` 是 `lib/proxy.mjs` 常量 | 生成物 `TOKEN_COOKIE` 由 `lib/generated/contracts.mjs` 生成，Kotlin `GeneratedContracts.kt` 消费，`LineRelay` 引用它，`test/guards/relay-contract.test.js` 比对两边；30 天有效期暂未契约化，真源留在 `lib/proxy.mjs`；不要在测试里另造 cookie 名 |
| 失败限流参数 | `lib/proxy.mjs` `DEFAULT_RATE_LIMIT` | 单 IP + 全局两层；tailcat 桶按配对设备数放大，上限由 `TAILCAT_MAX_FAILURES_CAP` 定 |
| tailcat 限速身份头 | `lib/proxy.mjs` `TAILCAT_CLIENT_HEADER` | 落脚代理剥掉客户端副本后写入服务端派生值（配对身份哈希 + 设备数）；代理只在回环来源采信。`test/guards/ssot.test.js` 钉住单一出处，`test/tailcat-rate-limit-identity.test.js` 钉住不可伪造 |
| 通知端点 | `lib/notify.mjs` `NOTIFY_PATH` | 代理与注入脚本都引用它 |
| 会话快照端点 | `lib/sessions.mjs` `SESSIONS_PATH` / `SESSIONS_STREAM_PATH` | 代理、壳侧拉取方都引用它，不硬编码路径 |
| 会话「进行中」时长起点 | `lib/notify.mjs` 的信号 `turnAt`（记录宿主 `turn/start` 的事件时刻，`turn/end` 清 0），经 `lib/sessions.mjs` 会话行 `turnAt` 下发 | 与网页端计时同一口径：中途插话只刷新 `promptAt`，不重置本数。Kotlin `sessionStartOf` 依次取 `turnAt` → `promptAt` → `updatedAt`，抽屉与聊天页总结条共用这一份；`test/sessions-turn-at.test.js` 钉住信号与透传，`test/guards/native-chat-streaming-bugs.test.js` 钉住回退顺序 |
| 归档端点 | `lib/archive.mjs` `ARCHIVE_PATH` | 代理短路、Rust 桥、Kotlin 与守卫比对同值；只在统一鉴权后接 POST |
| 原生建会话端点 | `lib/native-new-session.mjs` `NEW_SESSION_PATH` | 代理短路、Rust `new_session_url`、守卫 `test/guards/native-new-session-wiring.test.js` 比对同值；只在统一鉴权后接 POST。原生模式桥回新会话 id，壳据此收抽屉并进入会话 |
| 原生上次模型 | Android `NativeModelMemory.kt` 的 SharedPreferences，按机器 id 分桶 | 记忆在 App 侧；生效仍走既有 `models.select` 端点，因为模型由宿主持有。`test/guards/native-app-model-memory.test.js` 钉住记忆与新建会话应用两处接线 |
| 原生主题色 | Android `ThemeColorPrefs.kt` 的 SharedPreferences，一个十六进制串；空串＝默认陶土 | 只属 App 观感，与电脑侧无关。`Theme.palette()` 是唯一换色出口，`clay` / `clayDeep` / `clayWash` / `clayText` 四档从用户色派生，语义色不动；设置页 `ThemeColorDialog.kt` 提供预设与手填，保存后走 `shell.applyTheme()` 重挂。`test/guards/native-theme-color.test.js` 钉住接线 |
| 四类缓存的按机归属与清理解释 | `native/CacheReport.kt` 的 `groups()` / `clear()` | 插件按 `PluginCache` 旁车 `machine`，会话按 `SessionStore` 机器目录，图片与文件新条目写 `.machine` 旁车、旧条目按 `SessionStore.currentMachine()`；弹窗只读这份汇总，抽屉不再清缓存；`test/guards/native-cache-settings.test.js` 钉住 |
| 宿主模式清单与当前模式 | `lib/native/capabilities.mjs` 的 `modes.list`：清单取 `agentPresets`，当前取 `presetForSession()` 投影；会话头 `agentPreset` 是创建时的冻结值，只在投影不可用时兜底 | App 侧 `NativeModeMemory.kt` 按机器缓存，进程内每台机器懒同步一次；显示名去「模式」只在 Kotlin 层；`test/native-capabilities.test.js` 钉住投影优先，`test/guards/native-app-mode-memory.test.js`、`test/guards/native-chat-mode-chip.test.js` 钉住 App 侧 |
| 产物快照 / 推送 / 下载端点 | `lib/artifacts.mjs` `ARTIFACTS_PATH` / `ARTIFACTS_STREAM_PATH` / `FILE_DOWNLOAD_PATH` | 代理短路、Rust 订阅与注入立面、Kotlin 抽屉都引用同一路径；跨四处由 `test/guards/ssot.test.js` 与 `test/guards/artifacts-wiring.test.js` 比对，不硬编码第二份 |
| 原生会话图片字节端点 | `lib/native/attachment.mjs` `NATIVE_ATTACHMENT_PATH` | 代理短路、Kotlin `NativeAttachment.PATH` 与守卫 `test/guards/native-attachment-wiring.test.js` 三处比对同值；清单随 `native/history` 的 `images` 下发，wire 形状见 `docs/方案/2026-11-24-原生会话图片条.md` |
| 原生排队消息端点 | `lib/native/queue.mjs` `NATIVE_QUEUE_PATH` | 代理短路、Kotlin `NativeQueue.PATH` 与守卫 `test/guards/native-queue-wiring.test.js` 三处比对同值；编辑/删除/插话的 wire 形状见 `docs/方案/2026-11-22-排队消息.md` |
| 原生 diff 算法与渲染 | `lib/native/diff.mjs` `diffLines` / `unifiedDiff` | 行对齐与 hunk 头只在这里生成，`lib/native/history.mjs` 的 `diffFromTexts` / `diffFromArgs` 复用；Kotlin `DiffRender.kt` 只负责上色，配色取自 `Theme.Palette`。活动行加减数走独立计数列，文件名省略不会吞掉统计。守卫 `test/guards/native-chat-diff-render.test.js` |
| 历史在途工具行 | Kotlin `NativeChatView.pendingToolRows`；判据＝尾部轮最后一块 + `endMs == 0` + 无输出/错误 | 历史回放里只有 `tool/call`、没有 `tool/result` 的调用按运行中画：亮呼吸点、按调用时刻读秒；结果到达先按 `source.callId` 认领这一行再渲染，不新建第二张卡；轮末、关页、换会话、重画历史都清表。`lib/native/history.mjs` 只负责给出 `endMs = 0` 这个事实，不做「是否还在跑」的判断。守卫 `test/guards/native-history-pending-tool-row.test.js` |
| 实时工具行收束时机 | Kotlin `NativeChatView.finishToolRows`；终点＝`tool/result` / 轮末 / 停止 | `block-end` 只代表参数流结束、工具才开始跑，不能在那里 `finishRow`。秒表 `ensureLiveTicking()` 幂等，`liveTick` 按 `streaming` 续排，不依赖 `busy` 快照。守卫 `test/guards/native-live-tool-row-running.test.js` |
| 父工具折叠行标题 | Kotlin `ChatToolText.toolPreview`，代码与命令类先取参数 `description`、再退 `code` / `command` | 与网页端同一口径：网页的 `SUMMARY_KEYS.code` 只取 `description`，工具行画「代码 · 标题」。实时流式刷新与历史回放共用这一个入口，标题不另存字段、不改后端。守卫 `test/guards/native-parent-tool-title.test.js` |
| 提问工具行卡片 | Kotlin `ToolCallCard.parseAsk` / `NativeChatView.renderAskCard` | `ask_user_question` 的 `questions` 作题目、`answers[].selected` 作选择；结果未到写「待回答」，结果到达写「已回答」，状态只在题目行画一次，卡头摘要留空。selected 为数组时只取元素，标量才兜底，重复值去重；不把数组的字面量当选择项。流式与历史在途都先画待答卡，题目 JSON 没流完整时留通用 IO 卡。底部弹层的可作答提问卡由 `NativeChatSheets` 独立负责，二者不互相打开。守卫 `test/guards/native-ask-tool-card.test.js` |
| 右栏 Git diff 端点 | `lib/git-diff.mjs` `GIT_DIFF_PATH` | 代理短路、预览页 diffUrl 由 `lib/artifacts.mjs` 按 `gitScope` 拼出；`test/guards/ssot.test.js` 与 `test/git-diff.test.js` 钉单一出处与鉴权边界 |
| 底栏计数端点 | `lib/live.mjs` `LIVE_PATH` | 代理引用它；壳里注入脚本写的字面量由 `test/guards/live-wiring.test.js` 与 `app/src-tauri/src/lib.rs` 的 Rust 用例双向比对 |
| SSE 合流端点 | `lib/sse-mux.mjs` `SSE_MUX_PATH` | 注入脚本用 JSON 拼入 |
| 统一同步事件总线 | `lib/sync-bus.mjs` 的 `SYNC_KINDS` / `createSyncBus` | 七类更新请求只有这一个排队入口。用户动作 `immediate` 取消合并窗口，后台变更按 `dedupeKey` 合并；每个 kind 串行、失败重试一次、队列有上限。事件只带 `scope / reason / priority`，不带数据；hub 重建快照后只发 signal，壳按 scope 拉。`lib/index.js` 不再直接调各 hub 的 `touch`；Kotlin `NativeShell.requestSync` 是壳侧唯一合并点，兜底定时器仍自己给自己发消息。`test/sync-bus.test.js`、`test/guards/sync-coordinator.test.js` 钉住 |
| 原生发消息 requestId | Android `NativeChatView.send()` 生成 `native-send-<UUID>`，`lib/native/send.mjs` 校验后原样透传给宿主 | 宿主写成 `user/message` 的 `source.rpcId`，Kotlin 按 id 认领乐观气泡、按文本兜底旧插件；`test/native-send.test.js` 钉住透传与回显，`test/guards/native-chat-user-stream.test.js` 钉住 Kotlin 去重 |
| 原生发送模式 | `lib/native/send.mjs` 读宿主 `@deepseek-ai/dsh-client-ui-conversation` 的 `busyEnter` | 偏好 `steer` 且会话在运行才给 `session.prompt` 传 `mode:'steer'`，其余传 `queue`；与宿主输入框同一偏好，读不到配置或会话状态一律降级排队；`test/native-send.test.js` 钉住两种调用口、空闲降级与 steer 收敛后重发 |
| 原生任务通知卡 | `lib/native/history.mjs` 的 `NOTICE_META` 与 `noticeBlockOf` | `subagent-settled`/`notice` → 「子智能体已完成任务」，`agent-message`/`relay` → 「收到任务消息」；Kotlin `noticeMeta` 与 `addNoticeCard` 历史回放和实时帧共用同一张卡，标题字面量不得分叉。`test/native-task-notice.test.js` 钉住正文口径，`test/guards/native-task-notice-wiring.test.js` 钉住双层接线。卡内间距口径：标题灰条竖向 5dp，标题与明细共用 `DETAIL_INSET_DP` 22dp 左沿，副标题下留 4dp，通知卡之间 6dp；`test/guards/native-task-notice-spacing.test.js` 钉住卡内 dp，`test/guards/native-tool-card-fold-spacing.test.js` 钉住卡间 6dp 及工具卡折叠口径，Kotlin 改动后必须跑 `node tools/patch-android-gradle.mjs` 同步 gen 镜像 |
| 原生能力端点 | `lib/native/capabilities.mjs` `NATIVE_CAPABILITIES_PATH` | 模型选择 / 命令列表与执行 / 技能列表 / 团队读写 / 提问卡 / 回答走同一 POST 单端点，回 `CAP_RESULT`；Kotlin `NativeCapabilities.PATH` 由 `test/guards/native-capabilities-wiring.test.js` 比对同值 |
| 原生端点直连 | Kotlin `NativeStreamClient` / `LineRelay` | 网页侧 IPC 流式桥和 Rust 路径白名单已删除；原生侧经同一代理直连 HTTP，摘要端点同值由 `test/guards/round-summary-rust-whitelist.test.js` 比对 |
| 提问桥 | `lib/question-bridge.mjs` `createQuestionBridge` | 宿主 `user-questions/request` 是 waterfall 钩子，必须返回答案；桥自铸 `rpcId`、本地与下游竞速、`NO_PROVIDER` 不算结论。手机先答时按 `requestRef` 撤掉网关转发给桌面的那一发（`cancelForwarded`），否则桌面卡留在回复里。`lib/index.js` 以 `prepend+global` 订阅，`test/guards/capabilities-wiring.test.js` 钉住这两个选项与撤转发接线 |
| 视图模式权威 | `app/src-tauri/src/lib.rs` `Settings.view_mode`（settings.json） | Kotlin 经 `shell.viewMode` 读写，本地页启动经 `get_view_mode` 同步；localStorage 只是镜像，由 `test/guards/view-mode.test.js` 钉住 |
| 页面轮询节拍 / 超时 / 隐藏降频 | `lib/poller.mjs` `pollerBody()` 里的 `TICK` / `TIMEOUT` / `HIDDEN_FACTOR` | 通知与恢复脚本只声明自己的间隔，不自建定时器 |
| RPC 通道与端点表 | `client/api.js` `POCKET_RPC_CHANNEL` / `POCKET_ENDPOINTS` | `lib/web-rpc.js` 复用（跨层例外） |
| relay 帧格式 | `lib/relay-protocol.mjs` `HEADER_LEN` / `MAX_FRAME_BYTES` / `TYPE` | `server/relay.mjs`、`lib/relay-client.mjs` 引用 |
| relay 端口 8790 / 8791 | `server/README.md`（部署契约） | 代码里不写死，由 env/systemd 给 |
| 状态目录 | `lib/settings.mjs` `settingsPath()` | 其余文件通过函数取，不拼路径 |
| 设置项默认值 | `lib/settings.mjs` 各 getter | UI 只读状态，不复制默认值 |

守卫 `test/guards/ssot.test.js` 检查其中可机器验证的部分（PIN 规则、通知/SSE 端点、帧常量、RPC 通道只定义一次；文档不得写死测试数量）。

## 6. 跨层例外（必须保持这份清单最短）

| 方向 | 位置 | 原因 | 守卫 |
| --- | --- | --- | --- |
| `lib → client` | `lib/web-rpc.js` import `../client/api.js` | RPC 端点表必须前后端共用一个定义，否则漂移 | 白名单放行，其余 lib→client 一律失败 |
| `server → lib` | `server/relay.mjs` import `../lib/relay-protocol.mjs` | 帧协议只有一个实现 | 只允许这一个文件 |
| `tools → lib` | `tools/relay-tunnel.mjs` import `../lib/relay-client.mjs` | 本地联调工具复用隧道客户端 | 仅 tools 允许 |
| `app(Rust) → lib(JS)` | 无 import，只有契约复制 | 原生能力端点与流式桥白名单需与插件一致 | 不做构建期耦合（Rust 不能 import ESM），靠 `test/guards/native-capabilities-wiring.test.js` 与 `test/guards/relay-contract.test.js` 比对路径和 cookie 名 |

分层依赖方向由守卫钉住。`test/guards/layering.test.js` 的 `LAYERS` 包含 `app/src`，其 JS 可依赖 `lib`，不得依赖 `client` / `server` / `bin`。Rust / Kotlin 不解析 import，`tests.rs` 用 `include_str!` 读 `lib` 源码这类已知例外由 `test/guards/app-layering.test.js` 文本守卫钉住方向，不做全量图分析。

## 7. 构建与产物

- `client/client.js` 是唯一入库的构建产物（npm `exports["./client"]`、DSH 页面直接加载）。改 `client/**` 必须 `node client/build.mjs` 并一起提交；`npm run check` 会验证产物基本不变量。
- `app/` 的 APK / dmg / `.app`、`dist/`、`update.json` 一律不入库，走 `tools/publish-update.mjs` 推分发站。
- `package-lock.json`、`app/src-tauri/Cargo.lock` 是锁文件，保留。

## 8. 明确不负责

- 不做 DSH 自身的会话、模型、工具逻辑；只是它的反向代理。
- 不做用户账号体系；只有「公网密码 / 局域网密码」两套共享凭据。
- relay 不做鉴权与限流（nginx 做连接/频率限制，Mac 侧 proxy 做密码与失败限速）。
- App 壳不实现业务逻辑；它负责会话页、设置页与安卓原生壳的绘制，数据仍全部来自插件侧与 dsh web。
