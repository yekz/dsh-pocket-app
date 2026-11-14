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
│  tunnel.mjs  cloudflared（quick / named）             │
│  relay-client.mjs 自建 relay 出站连接                 │
│  sse-mux.mjs  N 条 EventSource → 1 条 WS              │
│  notify.mjs  页面通知 + 本机系统通知                  │
│  sessions.mjs 工作区抽屉的会话快照（本地端点）        │
│  settings.mjs $DSH_HOME/dsh-pocket/settings.json      │
└───────────┬──────────────────────────────────────────┘
            │ HTTP（127.0.0.1:3080）
            ▼
        dsh web（上游，DSH 自己的进程）

外部部署件：server/relay.mjs（服务器上的 relay，只依赖 lib/relay-protocol.mjs）
独立入口：bin/dsh-pocket.mjs（不依赖 DSH 宿主的 CLI，复用 lib/proxy + lib/tunnel）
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
| `proxy.mjs` | 反向代理：Host 分类、PIN/cookie 鉴权、限流、HTML 注入、WS 透传、SSE 合流挂载、通知端点短路 | 不生成二维码、不认识设置页 |
| `service.mjs` | 把 proxy + tunnel + 二维码 + 状态组装成一个生命周期对象；端口被占时顺延 | 不写 settings（settings 是纯读写层） |
| `web-rpc.js` | DSH webServer 上的 RPC 路由；把 `client/api.js` 的端点表映射到 handler | 不放业务状态（状态在 service / settings） |
| `tunnel.mjs` | 下载/定位 cloudflared；quick 与 named 两种隧道；代理环境变量剥离 | 不做鉴权 |
| `relay-client.mjs` | 与自建 relay 建立出站 WSS，跑 v2 帧协议 | 不解析用户请求语义 |
| `relay-protocol.mjs` | 帧格式（9 字节头、8MB 上限、TYPE 编号） | 不放连接管理 |
| `relay-headers.mjs` | relay 上下游头清洗与 `isSafePath` | 不决定鉴权 |
| `sse-mux.mjs` | 把页面 N 条 EventSource 合成 1 条 WS；订阅/退订/转发 | 不改事件内容 |
| `poller.mjs` | 页面轮询的唯一调度器（`self.__dshPocketPoll(ms, fn)`）：单定时器、上一轮没回来就跳过、超时 abort、页面隐藏时降频 | 不认识业务；不决定探测谁 |
| `notify.mjs` | 监听宿主 session 事件；页面轮询队列 + 本机系统通知；互斥规则 | 不发 Web Push |
| `sessions.mjs` | 工作区抽屉的数据索引：宿主会话列表 + 工作区注册表合成一份快照（已归档在此过滤），端点 `SESSIONS_PATH` / `SESSIONS_STREAM_PATH` 本地短路；`hostSessionsSource(ctx)` 是宿主 API 的唯一适配处 | 不自己归档、不打开会话、不认识 UI |
| `settings.mjs` | `settings.json` 的读写与默认值；密码自定义开关等 | 不做网络 IO |
| `pin.mjs` | PIN 生成（16 位、31 字符表、CSPRNG） | 不校验用户输入 |
| `restart.js` | 以 detached 方式重启 `dsh web` | 不负责桌面端（桌面端禁用） |
| `ip.mjs` | IPv4 校验、局域网 IP 选择、WSL 检测 | 不做 UI |

### client/

| 文件 | 职责 |
| --- | --- |
| `index.jsx` | 设置页「手机访问」：状态、二维码、密码、隧道、通知、端口、重置 |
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

Tauri 壳：`src-tauri/` 是 Rust 配置与权限，`dist/` 是构建产物（不入库）。壳不改网页逻辑，网页仍由 dsh web 提供。

`src-tauri/src/lib.rs` 的后台轮询用 Rust `ureq` 探线路；macOS 上该裸 socket 可能被「本地网络」权限拦下，而 WKWebView 网络栈不受影响。因此 `src/probe-fallback.js` 在 Rust 判不通时用 WebView 的 `no-cors` fetch 复核并叠加到卡片状态（见 PITFALLS §4.4），`src-tauri/Info.plist` 提供 `NSLocalNetworkUsageDescription` 让系统能弹授权。

桌面端「一键分屏」把每台电脑各放进一个原生子 webview，Rust 是布局的唯一真源：`AppState.split_edges` 存归一化边界（窗口缩放自动保比例），`pocket://split-layout` 把 `labels/edges/gap/minCell` 广播给主窗口本地页面。相邻格子之间留 `SPLIT_GAP` 的缝露出主窗口，缝里画拖动把手——子 webview 的 DOM 事件互不连通，只有主窗口能收到连贯的拖动。`src/split-layout.js` 只做像素↔归一化换算与本地钳制，最终钳制和重排仍由 `split_resize` 命令在 Rust 侧完成。

本地页有两块视图：**首页**（`#home`，空态：没有会话就一句「还没有打开的会话」+「选择电脑」）与**设置**（`#settings`，原有机器卡片列表）。App 打开先落首页；选中过会话就记在 `localStorage` 的 `pocket.lastSession`（机器 id + 会话 id，只在本机），下次启动自动 `connect` + `open_session` 续上，失败则留在首页并把「继续上次的会话」摆出来。设置入口在抽屉头部（`#drawerSettings`），标题行不再放它。

「工作区」抽屉的数据不经过页面：`lib/sessions.mjs` 从宿主 `ctx.sessionController` / `ctx.workspaceRegistry` 算出一份未归档的会话索引（这两个服务是**按需解析**的：插件 `apply` 时宿主还没挂上，闭包里抓一次引用会永远拿到 `undefined`，端点于是长期返回空 workspaces——取数一律走 `ctx.get(name)`，老宿主退回属性访问），`/__dsh-pocket/sessions` 出快照、`/stream` 出 SSE；壳侧 `spawn_sessions_sync` 每 `SESSIONS_SYNC_SECS` 用各机器自己的 `?token=<PIN>` 拉一遍，内容有变化才 `pocket://sessions` 广播给本地页面。壳不认识「会话/工作区」的语义，只搬运 JSON；哪些算未归档只有插件能判断，而把页面切到某个会话只有页面自己能做——所以点一条会话时壳先 `connect` 切机器，再往目标 webview 注入 `open_session_js`（优先页面里的 `__dshPocketOpenSession`，退化成点 `[data-session-id]`，页面还没加载完就记在 `pending_session` 等 `on_page_load` 补）。抽屉画在本地页上；远程页自己那份由注入的 App 立面提供（见下）。桌面端远程内容仍是覆盖整窗的原生子 webview，所以桌面只保留本地页抽屉。

手机端另有「嵌入模式」（`app/src/shell-embed.js` + `app/index.html` 的 `#stage`）：每台电脑一个 iframe，切机器只切 `visibility`，页面活着，会话/草稿/SSE 都不重连——原生 `open_view` 在移动端只能 `navigate`，等于整页重载。池容量 3、`planEmbeds` 按使用时间回收且绝不回收当前页；父页只接受白名单 origin（`allowedOriginsOf`）的 `postMessage`。桌面端不开：那里有真正的多 webview 分屏。

嵌入模式必须解决「跨站」：面板页在 `tauri.localhost`，iframe 指向 `http://192.168.x.x:3081`，两者跨站，`SameSite=Lax` 的登录 cookie 不会被带上；改 `SameSite=None` 又必须配 `Secure`，局域网明文 http 会被 Chromium 直接拒收——结果是登录后仍绕回登录页。所以 App 在 Rust 里为每台机器起一个本机反代（`app/src-tauri/src/embed_proxy.rs`），把面板页与全部 iframe 都放到 `127.0.0.1` 的不同端口：IP 做 site 时端口不算，于是它们同站，浏览器愿意带 cookie。反代按 `server.id` 稳定哈希到 `39000-39999`（被占则顺延，实际端口由 `embed_proxy_state` 报告），只监听 loopback、只转发地址簿里的内网 http 线路（字节级转发不能终结 TLS，公网 https 不参与）；首次请求既无 `token=` 也无登录 cookie 时补 `?token=<PIN>` 并改写 `Host`，上游种下的 cookie 之后由浏览器自己带。`Origin` / `Referer` 原样转发——上游靠它们判断请求来源，改写只会触发它自己的跨站校验。面板页由同一套监听代码从 `asset_resolver()` 伺服打包资源，并在 `</head>` 前注入 `__POCKET_PANEL__` 与回退地址。

**远程 IPC 的边界**：面板页来源是 `http://127.0.0.1:<port>`，不再是 Tauri 的本地来源，默认拿不到命令授权。`capabilities/remote-panel.json` 的 `remote.urls` 只匹配 `http://127.0.0.1:*`（不匹配 https、不匹配其它主机、`local: false`），并通过 `permissions/remote-embed.toml` 逐条列出 App 命令；两者缺一个，面板上的 `invoke` 就会全部失败。注意 Tauri 2 **没有** `app.security.dangerousRemoteDomainIpcAccess`（那是 v1 的键，v2 的 `SecurityConfig` 拒绝未知字段，写进去直接解析失败）。若某个平台实测远程 IPC 不成立，前端会写 `settings.json` 的 `loopbackPanel=false` 并整页回退到本地页（回退地址由面板 HTML 注入），Rust 侧的机器反代与静态服务保留不删。

**远程页的 App 立面**：嵌入/直连打开的 DSH 页面没有 App 的顶栏与抽屉，用户不知道自己在哪台机器上，也没法换会话。所以 `lib.rs` 的底栏注入顺带加一层「立面」：顶部固定标题行（首字母块 + 机器名 + 线路/延迟，`env(safe-area-inset-top)` 留刘海）、底栏右侧工具组里一颗三横线 `.gear`（`aria-label="工作区"`，复用现有底栏形态，不另起一套）、以及整页左右滑手势（右滑拉开、左滑收起，只有确认是横向时才 `preventDefault`，纵向滚动照旧）。抽屉里的会话直接读同源 `GET /__dsh-pocket/sessions`——请求由本机反代/代理本地短路，不带 token、不跨站；点会话优先调页面里的 `__dshPocketOpenSession`，没有就点同 `data-session-id` 的行。边界：这层注入活在第三方页面的 DOM 里，选择器只能依赖既有标记（`data-mobile-nav`、`data-session-id`）；顶栏只在整屏看一台机器时出现，分屏/手机横屏/桌面窗口用 CSS 隐藏并把 `body` 的顶部留白归零；插件版本过旧（没有 sessions 端点）时抽屉里给一句可见说明，不静默留白。

## 4. 关键链路

**局域网**：手机 → `http://<局域网IP>:3081` → proxy 判 Host 为私网 → 要局域网密码（可关）→ 反代到 `127.0.0.1:3080`。页面 HTML 被注入 mobile 适配、SSE 合流、通知脚本。

**公网 quick / named**：cloudflared 以 `http://127.0.0.1:3081` 回连本机 → 外部 Host 是陌生域名 → fail closed 按公网处理，要公网密码。quick 每次换域名，named 固定域名（需 Cloudflare token）。

**自建 relay**：手机 → nginx（TLS）→ `127.0.0.1:8790` relay → 出站 WSS → Mac 的 `relay-client` → 本机 proxy。鉴权仍由 proxy 做；relay 只做「注册密钥 + 重建 Host / 只信 nginx X-Real-IP / 丢逐跳头 / 拒 CL+TE」。

**SSE 合流**：DSH 页面为多个会话各开一条 EventSource，HTTP/1.1 每域 6 条连接会被占满。`SSE_MUX_SHIM` 把它们并成一条 WS（`/__dsh-pocket/sse-mux`）：页面发 `{op:'sub', id, path}` / `{op:'unsub', id}`，代理回 `open` / `event` / `end` / `err`。设 `DSH_POCKET_SSE_MUX=0` 可关闭。

**通知**：宿主 `session/event` 中 turn 结束（completed / error）或 `ask_user_question` 触发；页面在 15 秒内有 focus 心跳则不弹；有页面自报通知权限 granted（20 秒内）则交给页面；否则本机 `osascript` / `notify-send`。子代理会话不通知。

**重启 / 更新**：设置页 RPC → 写 `restarted.json` 提示 → detached 拉起新 `dsh web`；桌面端（Electron 特征）禁用这两项。更新走 `dsh plugin update dsh-pocket --latest`，会重启宿主。

## 5. SSOT：一个事实一个家

| 事实 | 唯一出处 | 消费方 / 注意 |
| --- | --- | --- |
| 上游地址默认 `127.0.0.1:3080` | `lib/proxy.mjs` `DEFAULT_UPSTREAM` | 文档只写「dsh web 默认 3080」 |
| 代理默认端口 3081、被占顺延 | `lib/proxy.mjs` `createPocketProxy` + `lib/service.mjs` 重试循环 | 不要在别处写「固定 3081」 |
| PIN 规则 `^[a-zA-Z0-9]{8,64}$` | `lib/index.js` `PIN_RE` | CLI 只校验长度（`MIN_PIN_LENGTH`） |
| 自动 PIN 长度/字符表 | `lib/pin.mjs` `PIN_LENGTH` / `PIN_ALPHABET` | 测试与文档引用常量，不抄数字 |
| cookie 名与 30 天有效期 | `lib/proxy.mjs` `TOKEN_COOKIE` / `COOKIE_MAX_AGE` | Rust 反代是消费者（`embed_proxy.rs` 的同名常量），`test/guards/embed-proxy.test.js` 比对两边；不要在测试里另造 cookie 名 |
| 本机反代端口区间 | `app/src-tauri/src/embed_proxy.rs` `EMBED_PORT_BASE` / `EMBED_PORT_SPAN` | 前端不自己算端口，只读 `embed_proxy_state` |
| 失败限流参数 | `lib/proxy.mjs` `DEFAULT_RATE_LIMIT` | 单 IP + 全局两层 |
| 通知端点 | `lib/notify.mjs` `NOTIFY_PATH` | 代理与注入脚本都引用它 |
| 会话快照端点 | `lib/sessions.mjs` `SESSIONS_PATH` / `SESSIONS_STREAM_PATH` | 代理、壳侧拉取方都引用它，不硬编码路径 |
| SSE 合流端点 | `lib/sse-mux.mjs` `SSE_MUX_PATH` | 注入脚本用 JSON 拼入 |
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
| `app(Rust) → lib(JS)` | 无 import，只有契约复制 | 反代需要与插件一致；`embed_proxy.rs` 的未使用开销（端口区间）由此而来 | 不做构建期耦合（Rust 不能 import ESM），靠 `test/guards/embed-proxy.test.js` 比对 cookie 名与上游只认 http |

## 7. 构建与产物

- `client/client.js` 是唯一入库的构建产物（npm `exports["./client"]`、DSH 页面直接加载）。改 `client/**` 必须 `node client/build.mjs` 并一起提交；`npm run check` 会验证产物基本不变量。
- `app/` 的 APK / dmg / `.app`、`dist/`、`update.json` 一律不入库，走 `tools/publish-update.mjs` 推分发站。
- `package-lock.json`、`app/src-tauri/Cargo.lock` 是锁文件，保留。

## 8. 明确不负责

- 不做 DSH 自身的会话、模型、工具逻辑；只是它的反向代理。
- 不做用户账号体系；只有「公网密码 / 局域网密码」两套共享凭据。
- relay 不做鉴权与限流（nginx 做连接/频率限制，Mac 侧 proxy 做密码与失败限速）。
- App 壳不实现业务功能；所有功能在插件侧，App 只是容器。
