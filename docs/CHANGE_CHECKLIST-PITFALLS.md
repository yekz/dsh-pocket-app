# 踩坑与改动检查清单

规则：**同一个坑踩到第二次，必须在这里加一条。** 每条写清四件事——现象、根因、怎么判断、正确姿势。

本文件初始化时从 README FAQ、本地联调与发版流程回填了一批已经踩过两次以上的坑；之后只增不减，除非某条被代码彻底消除（删掉时在提交信息里说明）。

## §1 构建与本地联调

### §1.0 源码守卫在 Windows CRLF 下整片失败

- **2026-12-16 复发**：`chrome-config.test.js` 逐字节比较时，Windows 检出的 CRLF 与生成器的 LF 不同。确认差异仅为换行后，跑 `node tools/generate-chrome-config.mjs` 再跑守卫，不手改生成物。

- **现象**：`cargo test --lib` 里 6 项读源码的守卫同时报「函数没有闭合的大括号」，而 `lib.rs` / `tests.rs` 没有任何改动。插件仓的 locale 守卫也有同类 CRLF/LF 断言失败。
- **根因**：源码在 Windows 检出是 CRLF（`\r\n`），守卫用 `.find("\n}\n")` 找顶层右花括号，恒返回 -1。
- **判据**：`node -e "const s=require('fs').readFileSync('src/tests.rs','utf8');console.log(s.includes('\n}\n'))"` 输出 false 即命中。
- **姿势**：切函数体统一用行首 `\n}` 定位，不要带尾部换行；封装成共享 helper（本仓 `tests.rs` 的 `top_level_body`），避免每处各写一套。

### §1.1 改了 `client/`，页面一点变化都没有

- **现象**：源码改了、`dsh web` 也重启了，手机看到的还是旧界面。
- **根因**：DSH 加载的是打包产物 `client/client.js`，不是 `client/index.jsx`；忘了 `node client/build.mjs`。
- **判据**：本机换代读 `curl -sI 'http://127.0.0.1:3081/?pocket-check=1' | grep -i x-dsh-pocket-plugin-rev`。页面 URL 的 `rev` 来自产物文件元数据，不是内容哈希，不作为判据。
- **姿势**：改完 `client/**` 先 `node client/build.mjs`，再重启；提交时把 `client/client.js` 一起带上。

### §1.2 `kill` 后用 `nohup` 拉起的 `dsh web` 一会儿就没了

- **现象**：重启成功几秒后端口又空，日志停在启动处。
- **根因**：进程仍挂在当前终端会话，终端/SSH 退出被回收。
- **判据**：`ps` 里进程的父进程是 shell，或日志出现 SIGHUP。
- **姿势**：用 detached spawn（`detached: true` + `unref()`），完整命令见 [本地联调 §二](开发/本地联调.md)。

### §1.3 3081 起不来 / 手机连不上

- **现象**：设置页显示代理未运行，或二维码指向的端口打不开。
- **根因**：3081 被别的实例占用；`service.startProxy()` 会从配置端口起最多试 10 个端口，实际端口可能不是 3081。
- **判据**：`lsof -ti :3081` 有输出；设置页 `status.proxyPort` 与二维码端口一致。
- **姿势**：以 `status.proxyPort` 为准；要固定端口就在设置页改 `proxyPort`，改完重启。

### §1.4 改了 `lib/**`，手机还是旧行为

- **现象**：后端逻辑明明改了，接口返回旧结果。
- **根因**：插件代码在 `dsh web` 启动时加载；不重启宿主就不会重新 import。
- **判据**：`/tmp/dsh-web-dev.log` 的启动时间早于你的修改时间。
- **姿势**：每次改 `lib/**` 后重启 `dsh web`；用本地软链联调时确认软链没被 `dsh plugin add` 换回正式包。

- **复发（2026-11-21，桌面宿主没有 `dsh web` 可重启）**：本机插件宿主是 DeepSeek Harness Desktop 拉起的子进程（`dsh-desktop-host/lib/index.js` + profile `desktop`，监听 `*:3081`），改完 `lib/**` 后只能整机重启桌面 app，而重启会中断正在进行的 GUI 会话。**判据**：不要看文件时间，直接 curl 端点的**报错文案**——仓库里已是新文案而响应还是旧文案，就是旧模块。例：`curl -X POST http://127.0.0.1:3081/__dsh-pocket/native/send?token=$(cat ~/.dsh/dsh-pocket/token-lan) -d '{"sessionId":"probe"}' -H 'content-type: application/json'`，回 `sessionId 与 text 必须是非空字符串` 说明加载的是 5de8c3b 那版，回 `sessionId 必须非空，text 与图片至少要有一个` 才是当前版。**姿势**：改完 `lib/**` 要在回复里显式写明「需重启桌面 app 才生效」，并把这句写进验收判据；不要指望只重启插件子进程，宿主进程退出即本会话结束。

- **复发（2026-12-06，升级 App 到 4.0.14 后发消息失败）**：用户装了新 APK 后在 App 里发消息发不出去，重启 DSH 后恢复。根因与上面同一条：手机发消息走本机插件代理的 `native/send` 端点（插件侧 `lib/native/send.mjs`，在另一仓），App 升级并不重启 DSH 宿主；宿主进程在升级前加载的旧模块若状态已陈旧，发消息链路就断。**判据**：App 侧 4.0.14 只改打包配置（so 压缩与 remap），`git show --stat` 里没有任何发消息代码；现象在安装后、重启 DSH 前出现，重启后消失，即可归到宿主旧状态，不是 App 回归。要区分时用 §1.4 的 curl 报错文案法直接读端点返回。**姿势**：App 发版说明里提醒「升级后若发消息失败，重启 DSH 宿主」；排查顺序先重启 DSH 复验，再查 App 代码，别一上来就怀疑新包。

### §1.5 `dsh plugin add` 报 `ERR_PNPM_ADDING_TO_ROOT`

- **现象**：装插件时 pnpm 拒绝，说不能往根目录加依赖。
- **根因**：DSH 的 profile 是一个 pnpm workspace，必须指明装到哪个 profile。
- **判据**：命令里没有 `--profile` / `-w`。
- **姿势**：`dsh plugin --profile web add dsh-pocket -w`（桌面版把 `web` 换成 `desktop`）。

### §1.6 0.x 版本升级后还是旧功能

- **现象**：`dsh plugin update dsh-pocket` 跑完，版本没变。
- **根因**：0.x 的 semver 范围不会自动跨 minor；不带 `--latest` 就停在旧范围。
- **判据**：`dsh plugin list` 显示的版本与 npm 最新版不一致。
- **姿势**：升级加 `--latest`；升级后重启 `dsh web`。

## §2 隧道与公网

### §2.1 自建 relay 部署后 502 / 404，而不是 503

- **现象**：nginx 通了，但返回 502/404。
- **根因**：`server/` 与 `lib/relay-protocol.mjs` 的相对位置被破坏，relay 进程起不来；或 nginx upstream 端口不对。
- **判据**：`journalctl -u dsh-pocket-relay` 有 import 失败；Mac 未注册时正确行为应是 **503**。
- **姿势**：按 `server/README.md` 保持 `lib/` 与 `server/` 同级上传；先看 503 再看 502。

## §3 性能与连接

**跨仓“只读状态”优先复用代理本地短路端点，而不是新开 RPC 或端口。** 现象：想让 App 启动时读插件算出的 `lanUrl`，`/dsh-pocket/*` RPC 只认浏览器 cookie、App 只有 PIN。判据：积分、live、notify、tailcat-enroll 都在 `lib/proxy.mjs` 的统一 `authCheck` 之后短路，认 `?token=<PIN>`。姿势：照 `credits` 的 `createXxxEndpoint` + proxy 选项那条路加端点，挂在既有 3081 端口，不改认证边界。

### §3.1 页面越用越卡，新请求一直排队

- **现象**：打开多个会话后，点按钮很久才响应，Network 里请求 pending。
- **根因**：DSH 每个会话一条 EventSource；HTTP/1.1 同域最多 6 条连接，长连接占满后普通请求排队。
- **判据**：Network 面板有 6 条 pending 的 `text/event-stream`，其余请求 stalled。
- **姿势**：确认 SSE 合流开启（`DSH_POCKET_SSE_MUX` 不为 `0`），页面应只有一条 `/__dsh-pocket/sse-mux` WS；详见 [启动慢与 SSE 合流](性能/2026-11-13-启动慢与SSE合流.md)。

### §3.2 通知有时弹两次 / 有时完全不弹

- **现象**：同一条任务完成，有时两条通知，有时没有。macOS 上通知归属脚本编辑器，点击后打开脚本编辑器而不是 App。
- **根因**：曾经的 osascript display notification 由 Node 进程发出，macOS 把通知算作脚本编辑器。页面通知与本机系统通知靠 focus / 权限心跳互斥，局域网 http 非安全上下文拿不到 Notification 权限，于是有时两跳、有时全吞。
- **判据**：通知中心显示来源为「脚本编辑器」即命中。App 自己发的通知来源必须是 DSH Pocket。
- **姿势**：系统通知一律由 App 发。插件只把带 sessionId 的通知写进 /__dsh-pocket/notify 流，App 经 SSE 订阅，按本地 settings.json 的 notifyPrefs 过滤后用 Tauri notification 投递。点击回调用 notification id 查回 sessionId，反查机器再调 open_session_inner。插件端不放通知开关，也不调 osascript。

### §3.3 手机发烫、偶发整页与底栏点了没反应

- **现象**：App 挂着不用也发热耗电；用久了整页发卡，底栏按钮点了完全没响应。
- **根因**：三条独立浪费叠在一起。① `app/src-tauri/src/lib.rs` 的 `spawn_watcher` 每秒建一次 UDP socket 采网络指纹，而且 `paused` 判断在采指纹之后——App 在后台仍一天约 8.6 万次，CPU 与射频一直醒着。② `lib/notify.mjs` 4 秒、`lib/recovery.mjs` 5 秒各起一条 `setInterval`，都没有 in-flight 保护与超时：链路一抖就堆积挂起请求，占满 WebView 同域约 6 条 HTTP/1.1 连接，页面自己的 `/api/*` 与 SSE 开始排队。③ 底栏 `backdrop-filter:blur(10px)` 铺在 94% 不透明的背景上，视觉收益接近零，流式输出时每帧全宽重算，低端机把合成线程打满 → 底栏点击无响应。
- **判据**：`adb shell top -H -p <pid>` 空闲时应接近 0%；`chrome://inspect` 录一次流式回复看每帧 Composite/Paint；Network 里同域出现 6 条 pending 请求即②。
- **姿势**：轮询一律走 `lib/poller.mjs` 的 `self.__dshPocketPoll(ms, fn)`——单定时器、上一轮没回来就跳过、超时 abort、隐藏降频；注入顺序它必须排最前（`lib/proxy.mjs` 的 `POLLER_SHIM`）。网络指纹按 `NET_FP_INTERVAL` 节流，且 `paused` 要在采指纹之前判。底栏这类常驻浮层不要用 ``backdrop-filter``，用不透明背景。`test/guards/inject-polling.test.js` 守这三条。

### §3.4 手机从左侧右滑「没反应」，嵌入模式还有一套自己的顶栏

- **现象**：手指从屏幕左缘往右滑，工作区抽屉不出来，像完全没接手势；同一版本里，嵌入模式开着时页面上多出一条自己的顶栏、且没有底栏，与非嵌入模式对不上。
- **根因**：四件事各自成立，症状却长得很像。① 注入侧起手区只有 24px，正落在 Android 系统返回手势的专属边缘带里——`touchstart` 被系统先截走或随即 `touchcancel`，我们的监听收不到，`preventDefault` 也无从谈起。② 就算事件进来了，监听挂在 `document` 的冒泡阶段，而 DSH 手机布局自己接管横滑并 `stopPropagation`，事件也到不了。③ 抽屉改推送式后如果只挪正文、不挪 `fixed` 的顶栏底栏，它们会停在原位压住抽屉，看起来仍像「没打开」。④ 嵌入模式（面板页在 `tauri.localhost`、内容在 `http://192.168.x.x:3081`）跨站带不上 `SameSite=Lax` 登录 cookie，只能在本地页另画一套 UI 兜着——于是两套栏并存。
- **判据**：真机上问一次 `window.__pocketDrawer.state()`：`touched` 始终 `false` 说明触摸事件根本没进来（系统吃掉或被 stopPropagation）；`edge` 应是 32。拦截方式看 `#__pocket_top` 元素数：注入只在顶层文档生效，跨源 iframe 里不会出现第二份。
- **姿势**：左缘这条带子必须先从系统返回手势里豁免出来——`MainActivity.kt` 的 `applyGestureExclusion(view)` 调 `View.setSystemGestureExclusionRects`（32dp，`view.post` 与 `addOnLayoutChangeListener` 各一次，logcat tag `DshPocket`），否则页面永远收不到 `touchstart`；注入侧 `EDGE_PX = 32` 与它对齐，仍然是“确认横向才 preventDefault”；监听一律 `{ passive: false, capture: true }`，只在锁定横向后才 `preventDefault`，纵向滚动放行；推送位移必须同时覆盖 `body > *` 与 `#__pocket_bar`/`#__pocket_top`（并收窄 `width`）；Android 返回键交给 `MainActivity.kt` 的 `OnBackPressedCallback`，注入侧用 `window.PocketUI.setDrawerOpen()` 上报、`window.__pocketCloseDrawer` 接受关闭，两头只有这一条通路；左缘右滑是 Android 上的主入口，底栏 ☰ 是备用入口（豁免区之外的边缘仍归系统）。嵌入模式不再恢复，立面只保留注入这一份。`test/guards/remote-facade.test.js` 守这些点。

### §3.5 内网切会话要等好几秒：线路缓存说中转通着，导航却吃 503

- **现象**：手机在内网，切会话时壳侧各段都快（`show 22ms` / `nav-ack 35ms` / `connect 45ms` / `history 106ms`），但正文空白、`正在连接…` 挂住；十余秒后才恢复。
- **根因**：`known_line` 原先优先沿用 `st.active`，而 `status.wan_ok` 是上一轮探测的缓存。中转入口关掉后缓存仍写 true，开会话就不重新选线，`[nav] → 经 relay` 回 503；看门狗下一次探测才把这条线判死并回内网（真机日志 14:17:34 → 14:17:46，12 秒）。回内网后同机切会话 `first-frame 162ms`。
- **判据**：真机 `grep [switch]` 看 `authority.channel` 与 `[nav] ← 503`；壳侧计时都不长而正文晚到，就是线路问题，不是渲染问题。`cargo test --lib` 的 `open_session_prefers_lan_over_stale_relay_active` 与 `nav_503_falls_back_to_lan_without_waiting_for_watchdog` 钉住两处判据。
- **姿势**：开会话按 `LineId::PREFERENCE` 取第一条缓存可用的线，不沿用 active（同一台且页面在眼前时走 `open_session_inner` 的同源注入，不经过选线）；导航拿到 503 时 Kotlin 经 `shell.lineFailed` 上报，Rust 把失败线当不通交给 `switch::decide` 当场回切，5 秒去重防预开连接重放。路由与上报由 `test/guards/nav-503-fallback.test.js` 守。
- **冷启动第二次（2026-11-24 14:40，真机复验发现）**：装完新版首次开会话时 `status` 全是 `offline`，`known_line` 取不到结论，`connect_to` 的兜底分支仍默认 `wan`；`shell.lineFailed` 因没有可用替代线路返回 `switched:false`，只能等看门狗 14:41:05 才回内网。**判据**：`navState.authority.channel=wan` 且同一秒 `shell.status` 的 `channel=offline` 即为冷启动分支。**姿势**：兜底分支按 `default_line_without_probe(lan_capable, has_lan, has_wan)` 选线，内网优先、蜂窝才先走中转；没有探测结论时也不能默认中转。`cargo test --lib` 的 `cold_start_without_probe_prefers_lan` 钉住这一条。

### §3.6 外网中转「网络不慢但几乎没法用」

- **现象**：同一台中转服务器，DSH mobile 稳定；Pocket App 上中转探针 5 分钟只成功 3/30，最慢 2072 ms，抽屉会话读取 2500 ms 超时，切会话要等数秒到十几秒。
- **根因**：三件事叠在一起。① stats/queue/card 每 2.5 s、live 每 3 s 的轮询没有在途门，慢链路上回包 30 s 才到时会堆出十条并发；② 单条 WS 隧道 pump 按插入顺序发流，7.5 MB 插件包占住队首，probe 的 204 被挡在后面，发送缓冲门限又是 8 MB；③ WAN 探针 1500 ms、会话 2500 ms 的超时比真机抖动还短，线路被误判 dead 后换线重连，会话再次重拉。
- **判据**：`grep shell.live` 看是否约 30 s/条且并发在飞；诊断面板「近五分钟采样」成功率个位数；`[nav] ← 503` 与 `wan→lan reason=dead` 成对出现。
- **姿势**：`ChatSessionController` 三路轮询与 `NativeShell.refreshLive` 都加在途门和 15 s 兜底；WAN 探针 3000 ms、会话 5000 ms；`relay-client.mjs` 的 `sortStreamsForPump` 按待发字节升序调度，发送门限从 8 MB 降到 512 KB；首屏历史 8 轮改 3 轮，更多靠上滑分页。守卫：`test/guards/poll-inflight.test.js`、`test/relay-pump-priority.test.js`。
- **原生冷启动不加载网页（0.3.230 已做）**：Rust 加 `SUPPRESS_WEB_NAV`，`connect_to` 的 nav 权威、seq、lineRelay 照常下发并推给 Kotlin，只在 `webview.navigate` 前拦住真正加载；Kotlin 在原生启动时置位、切网页模式时清除、切回原生再置位。之前误判「跳过导航导致空态」——真机复验发现那次空态是会话快照未到的暂态，与抑制无关。判据：冷启动日志无 `[nav] →`；切网页模式后出现 `[nav] →`；原生切会话 `first-frame 375ms`、503 计数 0。守卫 `test/guards/native-boot-no-web.test.js`。

### §3.7 大文件 diff 预览显示整段删除又新增

- **现象**：右栏点开 `NativeChatView.kt`（约 6400 行）的 diff，hunk 头是 `@@ -4266,2150 +4266,2154 @@`，从改动点铺到文件末尾、两千多行红绿；而同页「本地变更」只写 `+6 −2`。
- **根因**：`lib/native/diff.mjs` 的 LCS 有 `MAX_DIFF_CELLS = 250000` 上限，超过就走 `positionalDiff` 按位置逐行比。文件 6415×6421 ≈ 4119 万单元远超阈值，中间插 4 行就让后续每行错位，全被判成「删一行又加一行」。600 行文件只有 36 万单元也超阈值，但只改一行时位置不偏移，所以看着正常——这个坑只在「大文件 + 插入/删除行」时暴露。
- **判据**：`node --test test/git-diff.test.js` 的大文件插一行用例，未修时 `504 !== 4`（hunk 铺 504 行）。hunk 头 oldLines 远大于实际改动行数即命中。
- **姿势**：`lib/git-diff.mjs` 优先跑 `git diff --no-color --unified=3` 用 git 原生 unified hunk，git 按行对齐不受阈值影响；`parseUnifiedHunks` 放行 hunk 头尾部的函数上下文；`git diff` 输出为空（未跟踪文件）才退回 `git show` + `lib/native/diff.mjs` 自算。改动工具卡的 diff 仍走 LCS，那段输入只有几十行。逐文件增删由 `foldNumstatByPath` 附到 GitFile，`gitRow` 显示 `+N −N`。
## §4 发版与 App

### §4.1 mac 与 android 同时打包，Gradle 报 `app-metadata.properties` 不存在

- **现象**：并行构建时 Android 侧随机失败。
- **根因**：`tools/clean-build.mjs` 会删 `app/src-tauri/gen/android/app/build`，两个构建互相踩。
- **判据**：两个 `npm run` 同时在跑。
- **姿势**：串行；android 前先删 `gen/android/.gradle/configuration-cache`。

### §4.2 电脑端提示「有安卓更新」

- **现象**：macOS App 弹出安卓 APK 的版本号。
- **根因**：`update.json` 顶层放了 `url/size/sha256`（旧单文件清单遗留），桌面端在 `files.macos` 缺失时回退到顶层，拿到的是 APK。
- **判据**：`curl -sS https://dsh-pocket.chonghuo.vip/update.json` 顶层出现这三个字段。
- **姿势**：清单只按 `files.android` / `files.macos` 给包，顶层只留 `version/notes/publishedAt`。

### §4.3 只发了 App，用户看不到新功能

- **现象**：新版 APK/dmg 装上了，设置页没有新开关。
- **根因**：功能在插件侧（`lib/**`、`client/**`），App 只是壳；只走 App 构建不会更新插件。
- **判据**：`dsh plugin list` 里的 dsh-pocket 版本没变。
- **姿势**：按发版流程四步走；改 `lib/**` 也要重装插件并重启宿主。

### §4.4 桌面 App 卡片判「离线」，点「打开」却能进页面

- **现象**：macOS App 里某台内网电脑显示 `不通 · 网络不可达（多半不在同一个 Wi-Fi）`，但同局域网手机能连、点「打开」也能进页面。
- **根因**：macOS「本地网络」隐私权限拦下 App 主进程里 Rust `ureq` 的裸 socket（connect 到 192.168.1.x 直接拿到 `No route to host`），而 WKWebView 网络子进程不受影响。App 的 `Info.plist` 缺 `NSLocalNetworkUsageDescription`，授权弹窗无处可弹、策略按拒绝处理。
- **判据**：`lsof` 高频采样 App 主进程零个到目标私网 IP 的 socket；命令行 `curl` / `ureq` 复现探测却 200；系统日志出现 `com.apple.networkextension: LocalNetwork: found bundle id com.yekz.dshpocket`；`plutil -p ...Info.plist` 无 `NSLocalNetworkUsageDescription`。
- **姿势**：① `app/src-tauri/Info.plist` 写 `NSLocalNetworkUsageDescription`，`npm run mac` 重建重装、首次启动点「允许本地网络」（Tauri 2 自动 merge 同目录 Info.plist）；② 前端用 WebView `no-cors` fetch 复核 Rust 判不通的线路（`app/src/probe-fallback.js`），即使权限被拒也不误报离线；③ 顺手统一 `probe_now` 用 `lan_capable_now`、修正 `probe_detail` 注释里 204 的漂移。

### §4.5 底栏「右侧栏」按钮只能展开、再点收不起来

- **现象**：手机上点底栏右侧那颗「右侧栏」，面板开了；再点没反应，只能去点面板右上角自带的关闭。
- **根因**：窄屏下右栏是官方**浮层**形态——浮层开着时 frame 上的 `data-rightbar-collapsed` 仍然是 `true`、`[data-rightbar-col]` 宽度仍然是 0。拿这两个信号判开合，永远判成「关着」，于是每次都去点「打开右侧边栏」，点了等于没点。
- **判据**：`document.querySelector('[data-sidebar-right-panel]').hasAttribute('data-sidebar-right-open')` 为 true 的同时，`[data-mobile-nav="frame"]` 上依然有 `data-rightbar-collapsed`。
- **姿势**：开合只认浮层标记 `data-sidebar-right-open`（全屏形态再加 `data-rightbar-fullscreen`）；收起必须点官方那颗「收起右侧边栏」，它才同时撤销浮层标记与列折叠，只点「打开」当开关用会留下浮层盖住会话页。

### §4.6 `npm run android` 第一步就 `ReferenceError: ensurePermissions is not defined`

- **现象**：`npm run android` 刚过 `preandroid` 的一半就抛 `ReferenceError: ensurePermissions is not defined`（`tools/patch-android-gradle.mjs:110`），包根本没开始编。退出码还可能被 `| tail` 之类的管道吃掉，看起来像成功。
- **根因**：`preandroid` 调了 `tools/manifest-permissions.mjs` 里的函数，但只加了调用、没加 `import`——该文件是纯 ESM，缺 import 就是运行时 ReferenceError，测试只测模块本身所以全绿。
- **判据**：构建日志里出现 `[patch-android] ...` 之后紧跟 `ReferenceError`；单独跑 `node tools/patch-android-gradle.mjs` 可立刻复现。
- **姿势**：`test/guards/patch-android.test.js` 已锁住「调用 → 必须 import」与「missing 非空必须抛错」。跑构建时不要把输出接管道再看退出码，或直接看 `/tmp/build-android.log` 的 `exit=`。

### §4.7 Tauri 2 配置里写 `dangerousRemoteDomainIpcAccess` 直接启动失败

- **现象**：为了给 `http://127.0.0.1:<port>` 的面板页开 IPC，往 `tauri.conf.json` 的 `app.security` 里加 `dangerousRemoteDomainIpcAccess`，App 起不来（配置解析报 unknown field）。
- **根因**：那是 Tauri **v1** 的键；v2 的 `SecurityConfig` 用 `deny_unknown_fields`，且 v2 改成了「capability + remote URL 模式」。照 v1 文档抄必然踩。
- **判据**：`tauri-utils` 的 `SecurityConfig` 里没有该字段；错误信息是 `unknown field 'dangerousRemoteDomainIpcAccess'`。
- **姿势**：v2 用 `src-tauri/capabilities/*.json` 的 `remote: { urls: ["http://127.0.0.1:*"] }` + `local: false` + 显式 permissions，并且每个 App 命令要在 `src-tauri/permissions/*.toml` 里 `commands.allow` 列出（漏一个就那一块功能全瘫）；`test/guards/embed-proxy.test.js` 已锁住「能力只匹配 loopback」与「权限覆盖 generate_handler 全部命令」。

### §4.8 Windows 上打安卓包：符号链接被拒 + 打好的 APK 被清理脚本删掉

- **现象**：Windows 上 `npm run android` 走两步才死。第一步 `cargo: 无法将"cargo"项识别为...`（在 bash/PowerShell 的 PATH 里没有 `%USERPROFILE%\.cargo\bin`）。补上后第二步 `failed to build Android app: Failed to create a symbolic link ... Creation symbolic link is not allowed for this system.` 更糟的是：`tools/clean-build.mjs --collect` 随后仍跑完并 `removed app/src-tauri/gen/android/app/build (0.17 GB)`，刚打好的 APK 一起没了。
- **根因**：`tauri android build` 把 `target/<abi>/release/lib*.so` 符号链接进 `gen/android/app/src/main/jniLibs/<abi>/`，Windows 建符号链接要管理员权限或开发者模式。`clean-build.mjs --collect` 的白名单只认 `apk/universal/release/app-universal-release.apk`，`assembleArm64Release` 产出在 `apk/arm64/release/`，不在名单里被静默跳过，然后整个 `build/` 目录被删。
- **判据**：构建日志出现 `Creation symbolic link is not allowed`；`gradlew` 能编译 Kotlin 但卡在 rust 任务；`dist/` 里 APK 的 `LastWriteTime` 早于本轮构建时间。
- **姿势**：跳过 gradle 的 rust 任务，产物自己搬。
  ① `cargo build --release --target aarch64-linux-android --lib` 或先跑一次 `npm run android` 让它编出 `.so`；
  ② `Copy-Item app/src-tauri/target/aarch64-linux-android/release/libdsh_pocket_app_lib.so app/src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a/`；
  ③ 在 `app/src-tauri/gen/android` 跑 `.\gradlew.bat assembleArm64Release -x rustBuildArm64Release --console=plain`（`-x` 必须，否则 rust 任务会去 `require('.../src-tauri/tauri')` 报 MODULE_NOT_FOUND）；
  ④ **先** `Copy-Item .../apk/arm64/release/app-arm64-release.apk dist/dsh-pocket-android-arm64.apk`，**再**单独跑 `node tools/clean-build.mjs` 清理。顺序反了就要重打一遍（25 s，不致命但会白等）。
- **连带发现（比上面更坑）**：`test/guards/native-*.test.js` 那类「读源码断言字符串」的守卫，在 Kotlin **根本编译不过**时照样全绿。本轮 `DrawerView.kt:162` 把 `dp()`（Int）直接喂给 `Theme.rounded(radiusPx: Float, strokeDp: Float)`，守卫断言的正是同一行字符串，于是测试 560 条全绿、包一个都打不出来，靠真编译才暴露。姿势：动 Kotlin 必跑一次真编译 `.\gradlew.bat :app:compileArmReleaseKotlin`（**任务名带 ABI**，写 `compileReleaseKotlin` 会 `Ambiguous matches: compileArmReleaseKotlin / compileUniversalReleaseKotlin`）。另外两条本机前置：`JAVA_HOME=E:\android-dev\jdk-17.0.21.0.2+1`（`java` 不在 PATH），以及 `npm` 要在 PATH 里——`assembleRelease` 不带 ABI 时会去建 x86 / armv7，`BuildTask.kt` 用 `Command.create("npm", …)`，缺了就报 `A problem occurred starting process 'command 'npm.bat''`，`-x` 掉那些 `rustBuild*` 任务即可。

### §4.9 深色顶栏下缘一条白带（看着像夜间配色写错）

- **现象**：系统浅色启动后切到深色（系统日夜切换，或抽屉底部的日夜按钮），顶栏由 `#191919` 渐变成近白，到顶栏底边硬切回纸色；白色标题压在近白底上读不出来。冷启动就是深色时看不到这条白带。
- **根因**：`TopBarView.topBarBackground` 的深色分支是「纸色 → 透明」竖向渐变，透明端透出窗口底色。窗口底色由启动时的主题资源解析一次，`AndroidManifest` 的 `configChanges` 带 `uiMode`，Activity 不重建，系统切换与手动翻面都不会重解析它。浅色启动时窗口底色是近白，深色顶栏就画在它上面。冷启动深色时窗口底色是 `#141218`，白带被掩盖，但它同样不是纸色。
- **判据**：切主题后顶栏最末一行像素等于纸色 `#191919`（每通道差 ≤ 6），不出现 > 200 的亮值；模拟器上 `adb shell cmd uimode night yes` 即可复现，冷启动深色不复现。
- **姿势**：窗口底色与状态栏纸色写在同一次主题应用里（`applyStatusBarTheme()` 的 `window.setBackgroundDrawable(ColorDrawable(Theme.palette(this).paper))`），系统切换与手动翻面都走 `applyTheme()`；`test/guards/native-window-background.test.js` 钉住这一行。凡「背景渐变到透明」的视图，先确认它下面那层在两种主题下都被赋过色。

### §4.10 新增原生全屏页的顶栏压在状态栏下面（同现象第二次）

- **现象**：崩溃记录页顶栏「崩溃记录 / 刷新 / 复制 / 清空」与时钟、网速、5G 信号、电池图标重叠；诊断日志页没有这个问题。用户截图 sha256 `07f0adf77563f89ea3a0677f9532df5602bc51a80e87842e764c63d6260217ca`。
- **根因**：MainActivity 开边到边，系统栏透明覆盖。`CrashView` 不消费 `statusBars` inset，顶栏画在 `y=0`，正文只有固定 `52dp` 顶距。`LogView` 在 `0dc830b`（2026-11-16）补过这套处理，崩溃页同批漏做；同款现象第一次只在源码注释里记了原因，没进本清单。
- **判据**：竖屏下用 `am broadcast -a com.yekz.dshpocket.CRASHPAGE` 打开崩溃页，顶栏四个控件全部落在状态栏下沿之下，正文第一行不被压；`test/guards/crash-log.test.js` 钉住 `getInsets(statusBars()).top` 与两个子 View 的 `topMargin` 同步下移。横屏 inset 归零时同一式子仍成立。
- **姿势**：新建全屏原生页时照 `LogView.applyInsets` / `CrashView.applyInsets` 接 `ViewCompat.setOnApplyWindowInsetsListener`，`init` 里再 `ViewCompat.requestApplyInsets(this)`；顶栏 `topMargin = top`、正文 `topMargin = top + 顶栏高`，改完写回 `layoutParams`。构造期请求发生在挂进窗口之前，重挂（切日夜拆层重建）后要再问一次，见 `NativeShell.kt` 的 `ViewCompat.requestApplyInsets(bar)`。

### §4.11 电脑发的「图片 + 文字」到 APP 只剩文字

- **现象**：在电脑上给模型发一张图片和一个问号，手机 APP 的用户气泡只显示问号，没有图片。
- **根因**：用户消息两条路径都只取 text。实时帧 `NativeChatView.handleUserMessage` 用 `textOfContent` 取文字后就调 `addUser(text)`，content 里的 image part 全丢；历史重画 `buildHistoryTurn` 传 `emptyList()`，也不读历史 user turn 的 `images`。图片字节本身没丢，`NativeAttachment.fetch` 一直能按 attachmentId 现取。这个坑早有修复提交 `cfe0e651`（`fix-history-image-bubble` 分支），但拆仓时插件 `lib/` 移出、Kotlin 侧引用还原代码从未合进 main，属于同一现象第二次。
- **判据**：`test/guards/user-bubble-images.test.js` 钉住实时帧提取图片引用、历史读 `turn.images`、`addUser` 接 refs、按引用现取缩略图并带代次丢弃旧回调；插件 `test/native-history-images.test.js` 钉住 user turn 带 `images` 引用。真机上电脑发「图片+文字」，用户气泡文字下方出现缩略图，重开会话后历史里仍在。
- **姿势**：用户消息图片走统一口径——实时帧从 `user/message.content`、历史从 turn 的 `images` 都收敛成 `[{attachmentId, mediaType, name}]` 引用，交给 `addUser` 的 `refs` 参数，由 `buildUserRefThumbs` 按 id 现取字节、解缩略图、写会话缓存；纯文字不带 images 字段，避免 wire 膨胀。跨仓改动必须两仓都修：插件 history 带引用，APP 消费引用；拆仓后核对旧分支修复是否真的合进 main，别让代码随 `lib/` 一起搬走后失联。

### §4.12 ANR 窗口回收后历史轮变成等高空白，点一下才显示

- **现象**：4.0.22 上打开会话，部分历史轮显示成与原文等高的空白，点空白后该轮内容出现。用户确认点一下即恢复。
- **根因**：`a94a3515` 加的 `recycleOutOfWindow` 把视口外的轮 block 从 View 树移除，换成等高占位，只在点击时调用 `restoreTurn` 挂回。滚动回视口不会触发恢复，于是占位一直空白。`recycledTurns` 在 `renderHistory` / `resetForSession` / `close` 都没清空，换会话后残留上一会话的 id 与 View。`HISTORY_WINDOW_TURNS` 声明后没有消费，真正的回收边界只是视口高度。守卫 `history-window.test.js` 只查常量存在与 `removeView`，没覆盖「回视口自动恢复」与「换会话清状态」，所以 4/4 绿仍漏掉这个现象。
- **判据**：`test/guards/history-window.test.js` 钉住滚动中先恢复视口占位、停手后再回收远处轮，`resetForSession` 与 `close` 清 `recycledTurns` 并撤 `recycleTick`；改动后 6/6 绿，全量守卫 109/109 绿。模拟器或真机打开超大会话，滑动中内容随到随显，无需停手或点击；换会话再切回不残留空白。
- **姿势**：窗口化回收必须双向同步——滚动中先恢复进入视口的占位，让内容随到随显；回收远处轮放到滚动停 300 ms 后，避免滑动中 measure 整棵树掉帧。恢复按 `recycledTurns.keys.toList()` 遍历快照，避免 `restoreTurn` 改同一 map 触发 ConcurrentModificationException。恢复路径不能写 `layoutMutationAtMs`，否则滑动中的跟随状态被误判为程序布局变更。页面重置（换会话、关页）必须清 `recycledTurns` 并撤掉待执行回调。新增优化要配行为守卫，不只查常量和单个调用，否则优化本身制造的新 UX 回归漏网。

## §5 测试与文档

### §5.1 测试里用 `fetch` 发不出自定义 `Host`

- **现象**：想测 Host 伪造，`fetch` 报错或 Host 被改写。
- **根因**：`fetch` / `undici` 把 `Host` 当 forbidden header 丢弃。
- **判据**：服务端看到的 Host 不是你写的值。
- **姿势**：用 `node:http` 的 `http.request` 显式设 `headers.host`（见 `test/proxy.test.js`）。

### §5.2 文档里的测试数量总是过时

- **现象**：README、本地联调、发版流程三处写的测试数量互相矛盾，且都比实际少。
- **根因**：把派生数字写进文档，每加一个用例就漂移一次。
- **判据**：`npm test` 的 `tests` 数与文档不一致。
- **姿势**：文档只说「跑 `npm test`」，不写数量；`test/guards/ssot.test.js` 会拦文档里的测试数量写法。
- **复发（2026-11-28，架构降熵 round 1/3/10/11/12）**：治理账本 `docs/arch-entropy/PROGRESS.md` 五度写「N 用例 / N tests」触发该守卫。记账只写「全量绿」，具体读数放聊天汇报。根治办法：写完账本先跑 `node --test test/guards/ssot.test.js` 再提交。

### §5.3 注释说「端口被占会抛错」，实际会自动顺延

- **现象**：照着注释排障，以为 3081 被占就必挂，结果代理跑在 3082。
- **根因**：`lib/index.js` 的注释停留在 `service` 加重试循环之前；实现早已改成顺延。
- **判据**：读 `lib/service.mjs` `startProxy()` 的重试循环。
- **姿势**：注释与行为不符时先改注释（铁律 §1.7）；排障以 `status.proxyPort` 为准。

### §5.4 卡片上看不到探测结果（ms / 不通 · 原因）

- **现象**：`npm run check` 全绿，但 App 里线路行只显示一长串 URL，看不到 `6 ms` 或 `不通 · 原因`；首次渲染正常、状态广播后就没了。
- **根因**：`app/src/main.js` 的 `lineRow`（首次渲染）与 `updateCard`（增量更新）各写了一套文本算法。某次合并把增量分支改成 `dd.textContent = \`${r.url}  ·  ${tail}\``、并把 `dd.className` 清成 `''` / `'bad'`——URL 挤进结果列、`.line-tail` 类丢失（`app/src/style.css:140` 靠这个类保证结果列不被省略）。
- **判据**：`test/line-cells.test.js` 的源码守卫用例；界面上「地址」「结果」两列必须始终分离。
- **姿势**：三列文本只由 `app/src/line-cells.js` 的 `lineCells()` 产出，`lineRow` 与增量更新都调它（SSOT，铁律 §1.3）；改渲染别在两处各写一遍算法。
- **第二次（2026-11-14）**：文本没问题了，但 `.lines .line-tail` 是 `grid` 的 `auto` 列且 `white-space:nowrap; overflow:visible`——「不通 · 网络不可达（多半不在同一个 Wi-Fi）」这种长原因按内容撑开，把中间的地址列压成 `h`。**判据**：`test/guards/foot-drawer.test.js` 断言 `.line-tail` 必须有 `max-width` 且允许折行、不得有 `overflow: visible`。**姿势**：auto 列永远只是「短结果」（ms / 状态词），长原因一律允许折行并给上限（`min(30ch, 52vw)`），地址列保底 `5ch`。

- **第三次（2026-11-14）**：长原因不挤地址了，但把 `ms` 放在第三列没锁 `white-space`——窄屏下「73 ms」被折到地址下面，用户原话「换行了 太丑了」。**判据**：`test/guards/foot-drawer.test.js` 断言 css 里不再有 `.line-tail`、`.line-ms` 必须 `white-space: nowrap`、`.line-note` 有 `grid-column: 2` 与 `color: var(--off)`。**姿势**：三列 = 「标签 / 地址 / 结果」，结果列只放短结论（`16 ms` / `通` / `不通`）且永不折行，地址列 `minmax(0,1fr)` 自己省略；长原因永远另起一行，不要塞回数据行里。
- **第四次（2026-11-26，原生底栏胶囊）**：时间线标题只设了 `maxWidth = 200dp`，没设 `maxLines` / `ellipsize`，长标题折成两行并把胶囊顶出 40dp 底栏。用户原话「底栏第一行文字不允许换行……如果确实占满了，就用省略号」。**判据**：`test/guards/native-shell-bars.test.js` 断言标题 `maxLines = 1`、`ellipsize = END`、限宽按 `displayMetrics.widthPixels` 随两端工具键显隐变化。**姿势**：`maxWidth` 只限宽、不禁止换行；要「先用满富余宽度、真满才省略」就同时设 `maxLines = 1` 与 `ellipsize`，并按当前可见工具键算限宽，别在两行时代写死 dp 上限。

### 5.5 工作区抽屉里一台电脑都没有会话（「这台电脑还没有会话」）

- **现象**：机器卡片显示已连上，点「工作区」抽屉里却只有机器名和「这台电脑还没有会话」；`curl 'http://127.0.0.1:3081/__dsh-pocket/sessions?token=<PIN>'` 回 200 但 `{"workspaces":[]}`。
- **根因**：`lib/sessions.mjs` 的 `hostSessionsSource(ctx)` 在插件 `apply` 期间就把 `ctx.sessionController` / `ctx.workspaceRegistry` 抓进闭包，而插件 `inject` 只声明了 `connection` / `webServer`——这两个服务当时根本没挂上，闭包里是 `undefined`，取数于是永远返回空（连工作区注册表也为空，这正是与「过滤规则把会话藏了」区分开的关键判据）。
- **判据**：端点 200 且 `workspaces` 为空数组 → 服务没解析到；若 `workspaces` 有值而 `sessions` 为空，才去看归档/空会话/子代理的过滤规则。
- **姿势**：宿主服务一律**按需解析**（`ctx.get(name)`，老宿主退回 `ctx[name]`），不要在 `apply` 阶段留引用；`test/sessions-source.test.js` 里有「服务晚于 apply 挂上也能取到」的用例守着。

### 5.7 页面停在空态，点哪都没反应（启动期 ReferenceError）

**现象**：App 打开就停在「还没有打开的会话 / 选择电脑」，点按钮、滑手势全无反应，像整个页面死了，但顶栏和布局都正常渲染。

**根因**：`app/src/main.js` 里把 `platformClass()` 写进了 `renderDrawer()` 的函数体，而设置页卡片 `buildCard()` 在启动时的 `render()` 里就要调用它 → 模块求值阶段抛 `ReferenceError: platformClass is not defined`。`await refresh()` 因此 reject，它之后的代码（事件监听、按钮绑定、`pocket://sessions` 订阅）一条都没执行，页面只剩静态 HTML。

**判据/姿势**：桌面浏览器打开 `app/index.html`（或临时桩掉 `window.__TAURI__`）就能在 console 看到那条 ReferenceError；启动路径上的辅助函数一律放模块顶层，别缩在渲染函数里。守卫 `test/guards/mobile-ia.test.js` 里有一条断言钉住 `platformClass` 必须是模块级定义。

**第二次（2026-12-01，mac 4.0.1 桌面首启）**：现象同上，报错换成 `list_servers not allowed. Permissions associated with this command: remote-embed-panel`。`capabilities/default.json` 只留 `core:default` / `opener:default`，自定义命令一条都没授予；`permissions/remote-embed.toml` 的注释误判「本地页命令按 Tauri 默认行为可达」。Rust 侧 4 秒兜底 show 让静态页照常显示，更容易误判成样式问题。判据：dev 页挂全局 error 监听即可读到这条授权错误；守卫 `desktop_capability_grants_app_commands` 钉住 capability。姿势：Tauri 2 自定义命令必须显式授予；启动期 `await refresh()` 包 try/catch，按钮绑定不要排在 await 之后。

**第三次（2026-12-02，mac 4.0.3 点更新）**：报错 `下载或校验失败：Command plugin:updater|check not allowed by ACL`。commit `17a5a214` 注册了 `tauri_plugin_updater` 并让前端调用 `check`，但没有给 capability 授权；`capabilities/default.json` 仍只有 `core:default` / `opener:default` / `remote-embed-panel`。判据：错误串直接点名 `plugin:updater|check`；`acl-manifests.json` 的 `updater` 默认权限含 `allow-check` / `allow-download` / `allow-install` / `allow-download-and-install`。姿势：启用任何 Tauri 插件时同步配置 capability；桌面端更新用 `updater:default`，守卫 `desktop_capability_grants_updater_commands` 钉住这条配置。

**第四次（2026-12-06，安卓打包）**：`cargo build --target aarch64-linux-android` 在 build script 阶段失败，报 `Permission updater:default not found, expected one of remote-embed-panel, core:default, ...`。根因是 `tauri-plugin-updater` 已按平台门控为桌面专属依赖（安卓壳不注册它），但 `capabilities/default.json` 仍对全部平台授予 `updater:default`。判据：错误串点名某插件权限，而该插件在当前目标没有被编译。姿势：插件依赖按平台门控时，capability 同步拆文件并写 `platforms`（本仓 `capabilities/desktop.json` 只留 macOS / windows / linux）；守卫 `desktop_capability_grants_updater_commands` 同时钉住「桌面文件有、default 没有」。

### 5.6 用 headless Chrome 截图验收手机版式，看到「右侧被切」

- **现象**：`--headless --window-size=390,844 --screenshot=...` 截出来的图，卡片右边、胶囊、动作按钮全被切掉，看起来像布局溢出；量 DOM 却报 `vw=500 sw=500`。
- **根因**：headless 的 CSS 视口有 500px 最小宽度，`--window-size` 小于它时窗口按 500 布局、截图仍按 390 裁。
- **判据**：截图前先量 `document.documentElement.clientWidth`（或在页面顶部打一行 `vw=… sw=…` 到截图里），不等于目标宽度就是被这个坑骗了。
- **姿势**：目标 390 宽就外面套一层 `<iframe style="width:390px;height:820px">` 的 frame 页，用 `--window-size=520,880` 截整页；DOM 量测改用 `ego_cdp` 的 `Emulation.setDeviceMetricsOverride` 也不行（同样被 500 兜底），关系到像素时必须走 iframe。

### 5.8 手机键盘弹起时想收起输入框下面两行，结果键盘弹不出来 / 收起来了但没贴底

- **现象**：加 `:focus-within` 规则在点输入框那一刻收起模型行和 token 统计行，桌面和模拟器都正常；真机上「点输入框瞬间丢焦，键盘根本弹不起来」。改成「键盘真的展开后再改布局」后不丢焦了，但两行没收起来、输入卡离键盘还有一条缝。
- **根因**：三条叠在一起。① `:focus-within` 命中同帧就改 composer 布局，Android WebView 重排 composer 并丢掉输入焦点；② Android 键盘使用 `resizes-visual`，**`window.innerHeight` 不缩**，只有 `visualViewport.height` 缩，用 `max(innerHeight, vv.height)` 判高度永远测不出「缩水」；③ 键盘态下手势条已被盖住，`body` 上那 40px 的底栏预留仍生效，输入卡就悬在键盘上方四五十像素处。
- **判据**：`body[data-dsh-keyboard="open"]` 是否真的被写上（`visualViewport.height` 缩水 > 150px 才算开）；标签/日志里 `innerHeight` 与 `vv.height` 同时打出来对比；收起两行后输入卡底边应等于 `visualViewport.height + offsetTop`（差值 ≤ 4px）。
- **姿势**：键盘检测只认 `visualViewport.height`（`mobile-apply.tsx` 的 `'dsh-mobile-nav: keyboard inset'` effect），判定结果落到 `body[data-dsh-keyboard]`，**布局改动一律挂在这个属性上**，不要在 focus 事件里改布局；键盘态同时清 `body` / `[data-mobile-nav=frame]` / `composerSeat` / `composerStack` 的下内边距。

### 5.9 手机上整个内容区白屏，DOM 里主列宽度是 0

- **现象**：手机上能进 App、能看见顶栏和输入框的壳，中间对话/内容区一片白；桌面同宽度正常。量 DOM：`[data-mobile-nav="frame"]` 的 `grid-template-columns` 是 `0px 500px 0px`，而 `[class*="_centerCol"]` 的宽度是 0。
- **根因**：主列的落点由两条规则同时决定。pocket 把网格压成 `[1fr, 0, 0]` 并把主列钉在第 1 轨（`grid-column: 1`）；主题 dsh-claude-style ≥ 0.21.1 在 `data-dsh-claude-page-under-768` 下用**更高特异性**的规则把同一个 frame 改写成 `[0, 1fr, 0]`（侧栏收成 0、主列让到第 2 轨）。两条都是 `!important`，主题赢，于是主列被钉进那条 0px 轨道，宽 0。
- **判据**：`getComputedStyle(frame).gridTemplateColumns` 的第 1 轨是不是 0px；把主列临时改成 `grid-column: 1 / -1 !important` 若立刻恢复宽度，就是这个冲突（而不是数据没取到）。
- **姿势**：主列一律 `grid-column: 1 / -1 !important`（横跨所有轨道），不要假设网格是 `[1fr, 0, 0]`——列定义可能被主题改写。守卫 `test/guards/mobile-css.test.js` 里有一条断言钉住 `1 / -1`。

### 5.10 点抽屉版本号说「还没配更新服务器」

**现象**：远程页抽屉底部的版本号点下去提示「还没配更新服务器」，而清单地址明明配着（`app/.env` 的 `VITE_UPDATE_URL`），浏览器里能打开。

**根因**：`fetch_update_info()` 图省事复用了探测那套 agent（`build_probe_agent`），而探活要的是「到底通不通」，所以它是 `redirects(0)`；清单地址在服务器上是一次 301（`/dsh-pocket/update.json` → `/update.json`），不跟随就等于永远取不到，`update_info` 一直是 `null`。第二个坑是时序：立面里的 `UPDATE` 是注入那一刻烘进脚本的常量，App 刚起来就打开页面时那次 fetch 还没回来，页面里那份也是 `null`。

**判据/姿势**：`curl -sS -o /dev/null -w '%{http_code} -> %{redirect_url}\n' <清单地址>`——出现 301 就要用跟随重定向的 agent（`ureq::AgentBuilder::new().timeout(..).build()`，默认跟 5 跳），别复用探测 agent。注入型的常量一律配一条「取到之后 eval 补推」（这里是 `window.__pocketUpdate`），点击处理优先读后推的那份；取不到时提示「正在检查更新…」，不要说成「没配服务器」——那是两回事。

- **第二次（2026-11-15）：`__SESSIONS__` 又把注入常量当实时流用** —— 远程页 App 立面的 `var SNAPSHOT = __SESSIONS__` 也是注入那一刻烘进来的常量，却没有补推通道，于是改名 / 新建会话后抽屉永远停在首帧（用户 m00001/m00050）。同一批还暴露两个「只做了一半」：插件 `/__dsh-pocket/sessions/stream` 的 SSE 推流（snapshot + patch + 20s 心跳）整条 `app/` 侧零消费者，壳退回 10s 轮询且 `pocket://sessions` 只到本地页；点 `data-pd="refresh"` 把壳 entry `{id,online,workspaces}` 整块换成插件原始快照（后者没有 `id`/`online`），`byId[m.id]` 落空就误报「这台电脑现在连不上」。`collect_sessions` 的 `at: now_ms()` 还让「变了才发」的 `text != last` 恒真，每轮全量重画。**判据**：`grep -rn 'sessions/stream' app/` 必须命中消费端；`test/guards/sessions-wiring.test.js` 钉「端点 SSOT + 消费端存在 + 聚合收口 `recompute_sessions` + eval 补推 `window.__pocketSessions`」、`test/guards/remote-facade.test.js` 钉「setter 接住即重画 + 刷新只合并 `workspaces`」；`cargo test --lib` 的 `sessions_signature_ignores_generated_at_only` 钉真 diff。**姿势**：注入型常量一律配 `webview.eval` 补推（远程 http(s) webview 没有 Tauri IPC）；一份 SSE 只推单机、多机聚合只能在 Rust 壳，推流帧只当「信号」唤醒一次 `recompute_sessions`，主机标识 / lan-wan / 鉴权只在 `collect_sessions` 一个家（SSOT，铁律 §1.3）；`sessions_signature` 去掉 `at` 再比；刷新只**合并** `workspaces` / `host`，别整块替换壳 entry；守卫不能只钉服务端接线，必须钉消费端存在（铁律 §1.18 改 A 查 B/C/D）。**复发（2026-11-15，第三次）：** 抽屉渲染层又踩「内容没变却整表重画」——本机页 `openDrawer` 的 `sessions_refresh.then` 无条件二次 `renderDrawer()`，`pocket://sessions` 与 `#drawerRefresh` 也都整表重建；远程页 `__pocketSessions` setter 在抽屉开着时无条件 `render()`，两份 render 都全量清空再建，折叠一次也整表重建。姿势升级为：签名幂等（只取会改变画面的三样，别把每轮变的 `at` 算进去）+ `DocumentFragment` 离屏一次挂载 + 折叠只切容器 class + 持久化延迟合并写；守卫 `test/guards/drawer-render.test.js` 钉两端对称，本机页 `.drawer` 单独提合成层、远程页因 fixed 弹层 containing-block 约束不动。

- **复发（2026-12-04，CI 构建）：Rust 常量是空串** —— 现象仍是点版本号报「检查失败：还没配更新服务器」，但 `app/.env` 与线上 `update.json` 都正确。根因：`app/src-tauri/build.rs` 用 `fs::read_to_string("../.env")` 读地址，而 `app/.env` 被 `.gitignore` 排除，CI checkout 里没有；`.github/workflows/release.yml` 只把地址设为进程环境变量，Vite 的 `loadEnv` 读得到、Rust 构建读不到，于是空串被烘进 `env!("DSH_POCKET_UPDATE_URL")`。判据：下载 Release 的 APK，解出 `lib/arm64-v8a/*.so` 后搜「还没配更新服务器」的 UTF-8 字节，出现就说明编译期常量为空（本地正常包为 0 次，编译器把死分支消掉了）；`cargo test --lib` 的 `baked_update_url_is_non_empty_https` 与 `build_script_reads_update_url_from_process_env` 必须绿。姿势：把地址解析抽成 build.rs 与测试共用的纯函数（`app/src-tauri/build_env.rs`），进程环境变量优先、`.env` 回退，两个来源都空就 `panic!` 让构建当场失败；构建守卫只覆盖前端不够，Rust 侧必须有一份。

### 5.11 分屏 / 会话全览两格之间 8px 拖拽区「透底」

- **现象**：一键分屏或会话全览铺开后，相邻格子之间的 8–10px 缝里能看见主窗口本地页的内容（按钮/文字露一条），用户描述为「拖拽区透底」；拖动把手只有中间 2px 细线是实心的。
- **根因**：`#splitHandles .split-handle` 只给了 `width:var(--split-gap,10px)` 与 `pointer-events:auto`，**没有 `background`**；`::after` 才画 2px 提示线。缝本身是主窗口本地页露出来的，子 webview 的 DOM 事件互不连通，所以只有主窗口能画把手——透明的那 8px 就一直透着底色。深浅色切换时更明显（`--paper` 与 `--surface` 不一致）。
- **判据**：守卫 `test/guards/overview-wiring.test.js` 断言 `#splitHandles .split-handle {` 规则体内有 `background:`；目测缝里除中间 2px 线外不应出现任何本地页文字/按钮。
- **姿势**：给整条把手铺 `background: var(--surface)`（`--surface` 在 `app/src/style.css` 的 `:root` 与 dark 覆盖里都有定义，深浅色自动跟随），`::after` 仍只负责 2px 提示线；不要把背景画在 `::after` 上，那只能盖住 2px。

### 5.12 会话全览最后两格打开同一个会话（握手过渡页吃掉一次性待办）

- **现象**：新增一条进行中会话触发全览自动补格后，最后两格没有各自打开自己的会话，而是显示同一个会话。
- **根因**：`lib/proxy.mjs` 的入口 URL 不是直接返回 DSH 应用页，而是一张握手过渡页（`x-dsh-pocket-handshake: transition`，558B + meta refresh；限流时是 `blocked` 文档）；Tauri `Builder::on_page_load` 对**每个新文档**都会触发。旧实现把「这一格该打开哪条会话」记进 `pending_sessions` 并由 `take_pending` 在第一跳 `remove` 掉，`open_session_js` 打在还没有 `__dshPocketOpenSession` / `[data-session-id]` 的过渡页上，重试定时器随 meta refresh 销毁；第二跳加载真正 DSH 页面时待办已空，格子回落到宿主默认/上次会话，多格同源就看起来是「同一个会话」。
- **判据**：Rust 单元测试 `overview_session_survives_handshake_transition_page_load`（第一跳、真正应用页、第二格、退出全览）与 `ordinary_view_consumes_pending_once`（抽屉单次待办仍取完即删）要绿；守卫 `test/guards/overview-wiring.test.js` 锁住 `on_page_load` 调 `session_for_page_load`、`open_overview_cell` 不再排 `pending_sessions`。
- **姿势**：全览期间把 `st.overview` 当真源，`session_for_page_load` 按 label 只读地回表取 `OverviewCell.session_id`，每次 `on_page_load` 都补跳自己的会话；只有普通机器页/抽屉仍走 `take_pending` 的一次性语义。不要在 URL 上猜「是不是过渡页」——第一跳、限流页、后续重连都可能换形态，而 `st.overview` 本来就是会话全览的唯一真源。

### 5.13 手机横屏切机器后掉回手机版（布局参数与记忆被同一段脚本清掉）

- **现象**：App 里手动开了「横屏模式」，从抽屉切到别台电脑的会话后，目标 DSH 页变回窄屏手机版布局（用户 m00453）；同一次切换还会闪一帧上一台机器的对话页、再先露一屏会话首页才进对话（m00463 / m00522）。
- **根因**：横屏的电脑版由插件按 `?dsh-layout=desktop` 判定（`resolveLayout` 优先级 URL > localStorage > matchMedia），只有点「横竖屏」按钮那次 `loadUrl(withLayout(...))` 会带参数；跨机器切换是 WebView 导航，不会重跑它。而 `syncLand`（`app/src-tauri/src/lib.rs`）在手机端每次都删掉 URL 里的 `dsh-layout` 并 `localStorage.removeItem('dsh-pocket.layout')`，三个来源一起失效，下一帧按窄屏媒体查询判手机版。这是横屏布局第二次栽在同一段脚本手里（第一次是停靠抽屉）。另外三段整页导航（远程页 → 本地页 → 目标 DSH 页）没有过渡层，DSH 又没有 `?session=` 深链，首页必须先渲染完才能 eval 点开会话。
- **判据**：切机器的目标 URL 必须带 `dsh-layout=desktop`（token 握手两跳原样透传）；`grep syncLand lib.rs` 里不应再有 `searchParams.delete('dsh-layout')` 或 `removeItem('dsh-pocket.layout')`；`test/guards/switch-transition.test.js` 钉三层过渡与 `withPendingParam` 透传。
- **姿势**：布局状态按方向写死到 URL 与 localStorage 两处，让插件三个来源一致；切机器的导航 URL 自己带参数，别指望按钮那次重载。三段导航各盖一层不透明过渡，目标页用 document-start 注入按 `dsh-pocket-pending` 藏正文、`open_session_js` 成功后揭盖并留 8 秒硬兜底；`pending_sessions` 的键与 webview label 对齐（手机恒 `main`），`on_page_load` 只认加载完成事件。

### 5.14 底栏计数显示「任务 0·xxxxxx」：把「上次点过谁」当成「现在看的是谁」

- **现象**：手机上底栏胶囊一直写「任务 0·1f2dbc」，而屏幕上的会话明明有 8 条任务（宿主自己的 composer pill 也写着「任务 1 进行中 · 7 待处理」）。0.3.83 之前表现为一片空白（胶囊被整颗隐藏）。
- **根因**：`pocketCurrentSession()`（`app/src-tauri/src/lib.rs` 的注入脚本）当时按「侧栏有 `aria-current` 的行 → `window.__pocketCurrentSession` → `localStorage['dsh.sessions.current']` → 地址栏」取会话。① 这一版宿主不给侧栏行打 `aria-current`/`aria-selected`/`.active`；② `__pocketCurrentSession` 只在壳 eval 打开会话那一刻写进页面，页面一刷新就没了；③ `dsh.sessions.current` 是宿主 `UiWorkspaceService.selection` 的持久化，它只在**在侧栏点会话**时更新，从抽屉/链接进别的会话时不动，于是停在好几条之前那条上。取到的 id 还在、`/live` 也返回 200，只是读的是别人的会话，于是「命中」了一条永远 0 任务的路径。
- **判据**：在真实页面上把 `localStorage['dsh.sessions.current']` 故意写成别的会话，`pocketCurrentSession()` 仍要返回 `[data-conversation-session]` 那条，且 `/live` 的 `todos.total` 与屏幕上的 pill 一致。守卫：Rust 用例 `current_session_reads_the_visible_conversation`（`querySelector('[data-conversation-session]')` 必须出现，且位置在 `getItem('dsh.sessions.current')` 之前）。
- **姿势**：判断「用户现在看的是哪条会话」只认**对话容器上的标记**（`data-conversation-session`）。带持久化的「上次选择」只能当兜底——它天生会落后，而落后的代价是安静地显示别人的数字，比显示「—」更难查。凡是「沉默的错误数字」，都要让它在界面上留下可分辨的痕迹（0.3.84 起胶囊从不留白就是这条的产物）。

### 5.15 抽屉的会话点是圆角方块、当前会话高亮停在旧那条

- **现象**：真机上抽屉会话行前面的状态点不是圆，是圆角方块（用户 m00424）；另外「当前会话」的底色有时停在上一条上，切了会话再拉开抽屉也不跟（m00444）。
- **根因**：两件事。① 注入脚本给点用的类名是 `.dot`——`REMOTE_FACADE_JS` 跑在 DSH 页面里，和宿主共用一份文档，`.dot` 这种被用烂的类名撞上宿主的同名规则，同为类选择器时后加载的样式表按「后到者赢」把 `border-radius:50%` 覆盖成方角。样式表里写了圆角并不等于渲染出来是圆的。② `openDrawer()` 里是 `if (!loadedAt) { render(); }`：只在**第一次**拉开时画列表，之后切会话（点宿主侧栏、壳 eval 跳转）都不重画，`.cur` 冻在首帧，看着就是「高亮不跟手」。
- **判据**：远程页的状态点类名不是 `dot`（吃自己的命名空间），且脚本对元素再内联一次 `border-radius`（Inline style 压得住样式表，只有 `!important` 能反过来压它）；`openDrawer()` 里每次都有一次 `render()` 调用、`loadedAt` 这个变量不再存在。守卫 `test/guards/drawer-session-row.test.js` 的「会话行状态点」与 `test/guards/remote-facade.test.js` 的「每次拉开都重算签名」锁这两条。
- **姿势**：注入进宿主页面的元素，类名一律带自己的前缀（`pd-` / `sdot` 这种），不要赌宿主的类名不会被占用；关键几何属性（圆形、尺寸）再内联一份兜底。列表类视图不要在「首次打开」时画一次就走幂等早退——让每次打开都算一遍签名，签名没变时那只是一次字符串比较，比「错了再查为什么错」便宜得多。

### 5.16 远程页更新层的「下载并安装」点了没反应（Android）

- **现象**：手机上抽屉点版本号弹「发现新版本」，点「下载并安装」什么都不会发生（用户 m00459）。同一个按钮在桌面端是好的。
- **根因**：那是个 `<a target="_blank" href="安装包直链">`。桌面窗口是完整浏览器，直链能下载；Android WebView 既没有 `DownloadListener`（`grep DownloadListener app/src-tauri/gen/android` 零命中），也没开 `supportMultipleWindows`，于是 `target=_blank` 既不导航也不下载，点下去就是静默。远程页里也没有 Tauri IPC（`grep __TAURI__|invoke(` 于注入段零命中），所以「本地页那套 `invoke('open_external')`」在远程页直接调不到。
- **判据**：手机端打开更新层后点按钮必须发生一次导航，落在 `http://tauri.localhost/?pocket_view=update`，由本地页的 `checkUpdate(true)` → `downloadAndInstall` → `open_external` 拉起系统下载器；桌面端（`dshpocket://` 协议入口）保留直链，不把用户从会话页拽回主窗口。守卫：`test/guards/remote-facade.test.js` 的「更新下载」用例；`__APP_UPDATE__` 必须是 **JS 字面量**注入（`serde_json::to_string`），走 `esc_attr` 会把 `&` 转义成 `&amp;` 拼出坏地址。
- **姿势**：远程页里凡是「要真的干一件事」的按钮，都得先问「这一页有没有做这件事的能力」。拿不到 IPC 就走壳的入口（自定义协议或本地页查询串）回本地页复用已有逻辑，不要在远程页里造第二条实现。渲染成链接的按钮尤其危险：`target=_blank` 在桌面是功能，在 Android WebView 是静默失败。

### 5.17 `.git` 与整仓被插件自动更新清空（五次复发）

- **现象**：`E:\projects\dsh-pocket` 里 `.git` 顶层元数据消失（`HEAD`/`config`/`index`/`logs`/`hooks` 全丢，只剩 `objects/` `refs/` `packed-refs`），或整个仓库连工作区一起被清空（2026-11-16 那次连 `.git`、37 个 tracked 文件、`app/node_modules`、`app/dist`、`app/.env`、`app/src-tauri/gen/android` 全没了）。`git status` 报 `not a git repository` 或 240 个 tracked 文件全 `D`。**2026-11-16 19:35:19 第五次**：整个 `E:\projects\dsh-pocket` 变成空目录——`Get-ChildItem` 计数 0，`.git` 与 21 项顶层文件全没了，目录 `LastWriteTime` 正好是清空时刻。
- **根因**：`@sueleven/dsh-auto-update` 在 `bundles` 里，每次启动检查更新后跑 `dsh plugin --profile desktop add <11 个包> --config.minimum-release-age=0 --save-exact`。profile 的 `package.json` 里 `dsh-pocket` 是 `link:E:/projects/dsh-pocket`，pnpm 把 link 目录当成要导入的包去搬运，输出 `dsh-pocket is linked to … from E:\projects\dsh-pocket` 后 `Packages: +29 -26`，最终 `ERR_PNPM_EPERM`（`rename …_tmp_...`）退出码 1——清空是这个过程的副作用，不是某条删除命令。同一轮还顺手把 `dsh-pocket` 的 link 拆成 registry 版、把它写进 `.dsh-market/state.json` 的 `disabled` 与 `cordis.patch.yml` 的 `disabled: true`，导致插件一直没被加载、中转报 `upstream timeout`。**第五次（2026-11-16 19:35:19）触发者未知**：`@sueleven/dsh-auto-update` 早已移出 `bundles`，`auto-update.log` 最后一条是 2026-11-16T02:14:26Z（本地 10:15）、19:35 没有记录，`.plugin-manager/logs` 最新操作是 11:35:30。但 profile 的 `package.json`、`pnpm-lock.yaml`、`.dsh-hot-reload-state.json` 三者 mtime 同为 **19:34:57**（清空前 22 秒）、`node_modules` 为 19:35:58——存在一个不经 plugin-manager 的 pnpm 调用者在该时刻动了 profile（`dsh-hot-reload` 只 watch lockfile、自己不跑 pnpm，见其 `lib/index.js:3`）。
- **判据**：`%APPDATA%\..\profiles\desktop\node_modules\@sueleven\dsh-auto-update\logs\auto-update.log` 里出现 `dsh-pocket is linked to` 即命中；`git status --short` 出现整批 `D` 或 `.git/HEAD` 不存在即受害。
- **姿势**：① 立刻把 `@sueleven/dsh-auto-update` 从 `dsh.profile.bundles` 移除（它会反复拆 link，`skipped` 里虽有「非 registry 依赖（link:…）」这条，但判定发生在 link 已被改写之后）；② 仓外留一份裸库 `E:/git-meta/dsh-pocket.git`，`.git` 写成 `gitdir: E:/git-meta/dsh-pocket.git` 指针文件（**第五次时该裸库已不存在，只能 `git clone git@gitee.com:yechonghuo/dsh-pocket.git` 重建工作区，恢复后要补回裸库与指针结构**），恢复时用 `git --git-dir=<bare> --work-tree=<dir> -c core.quotepath=false checkout -f HEAD -- .`（**不要用 `git archive | tar -x`**：中文路径会报 `Invalid empty pathname` 并生成 `docs/鎬ц兘` 这类乱码目录）；③ 恢复后核对 `app/.env`（`VITE_UPDATE_URL`，`.gitignore:29` 排除、不入库）、`app/node_modules`、`app/dist`、`app/src-tauri/gen/android` 这四样都不在库里。

- **2026-11-17 第三次复发后的固化**：指针结构已落地（`.git` 是一行 `gitdir: E:/git-meta/dsh-pocket.git`，仓外库 objects 与工作区分离，工作区被清时空目录带不走历史）。恢复不再手敲命令，改跑 `node tools/restore-repo.mjs`（体检）与 `node tools/restore-repo.mjs --repair`（补指针 + 从 HEAD 取回整批缺失文件），判定逻辑的 11 条守卫在 `test/guards/restore-repo.test.js`。**判据**：删掉 `.git` 后 `--repair` 能一行补回且 `HEAD` 与 `status` 行数不变；工作区出现 >20 个 ` D ` 时被识别为「被清空」而不是「正常改动」。
- **连带教训（不动工作区的合并姿势会留下假「清空」）**：用 `git merge-tree` + `commit-tree` + `update-ref` 合并后，远端新增的文件不会落到磁盘，`git status` 会显示成整批 ` D `，看着像被清空，实则是工作区仍停在旧 HEAD 的内容。判据：`git diff --name-status <旧HEAD> <合并提交>` 里 `A` 的数量**正好等于** ` D ` 的数量、`M` 也正好等于 ` M ` 的数量。此时跑一次 `node tools/restore-repo.mjs --repair` 即可补齐；数字对不上才是真丢了未提交的工作，先停手。
- **配套教训**：`gen/android` 里的 Kotlin 拷贝可能是唯一存活的版本（`tools/patch-android-gradle.mjs` 每次从 `app/src-tauri/android/native/` 逐字铺过去，定制项清单以脚本头部注释为单一权威）。事故后若 `android/native/` 少了文件，先去 `gen/android/app/src/main/java/com/yekz/dshpocket/native/` 找。

### 5.18 点抽屉里的会话停在 hero 首页（宿主编译包缓存了旧钩子）

- **现象**：手机上从抽屉点一条会话，顶栏标题变了、URL 也跳了，但画面仍是宿主空态（`data-phase="hero"` 的巨型欢迎语 + 积分面板），会话没打开。
- **根因**：`client/index.jsx` 注册的 `window.__dshPocketOpenSession` 里直接读 `ctx.uiWorkspace`，而该客户端模块的 `inject` 清单（`client/index.jsx:17`）不含 `uiWorkspace`，cordis 的 ctx 代理在**调用时**抛 `cannot get property "uiWorkspace" without inject`。外层 `try/catch` 只包住赋值，钩子内部照样炸。宿主把第三方客户端插件打成合并包按 rev 缓存（`/plugins/??…&rev=…`），改了本地 `client/client.js` 也不会自动刷新。
- **判据**：设备 CDP 里 `String(window.__dshPocketOpenSession).length` 是旧值（298）且调用抛 inject 错误；页面 URL 上没有 `dsh-pocket-pending`；`[data-conversation-session]` 为空。
- **姿势**：① 壳侧不要依赖钩子的返回值——切成功**只认屏幕上的 `[data-conversation-session]`**，钩子只负责触发并吞掉自己的异常；② 6 秒仍没切过去就写 `localStorage['dsh.sessions.current']` + 摘掉 `dsh-pocket-pending` + `location.reload()` 兜底（走宿主自己的「恢复上次会话」路径，不碰内部服务），用 `sessionStorage['__pocketSessionReloadedFor']` 防重复重载；③ 客户端钩子里用 `ctx.inject(['uiWorkspace'], scoped => …)` 可选注入，拿不到就退回 DOM 点 `[data-session-id]`，**不要**把 `uiWorkspace` 加进 `inject` 数组——宿主没有该服务时整块插件会装不上；④ 宿主 rev 缓存不可控时，壳的注入脚本才是唯一可控面。

- **复发（2026-11-21，Node 端同一机制）**：现象是 `dsh: fatal load failure: Error: cannot get property "apiProxy" without inject`，堆栈 `lib/native/history.mjs:142` → `readEvents` → `proxy.mjs:1516` 的请求处理器（`crash-2026-11-20T17-35-05-585Z-host.log`）。这次不是客户端插件而是**插件核心**裸调 `ctx.get('apiProxy')`，而本插件 `inject` 只声明 `connection` / `webServer`；`ctx.get` 抛错时 `?? ctx.apiProxy` 兜底根本来不及执行，异常冒泡到代理请求处理器，宿主把请求期异常判成 fatal 杀掉 dsh web。**判据**：新用例 `test/native-inject.test.js` 构造 `get()` 抛 inject 错的 ctx，直接打三个原生端点，断言 history 回 200 空轮次、send/cancel 回 503 且不冒泡。**姿势**：① `ctx.get(name)` 必须用 try/catch 包住再退回 `ctx[name]`（统一走 `lib/native/service.mjs` 的 `serviceOf`），别指望 `??` 能接住抛错；② 同批 `send.mjs` / `cancel.mjs` 是同款写法，发现一处要全扫一遍；③ 不要把 `apiProxy` 加进插件 `inject` 数组——宿主没这个注入点时整块插件装不上（同本条姿势③）。

### 5.19 冷启动原生聊天页停在网页空态（中继端口未就绪 + WebView 没藏住）

- **现象**：原生模式下冷启动，屏幕显示的是网页那条本地空态页（或网页内容压在聊天页上面）；原生聊天页里一条历史都没有，发消息、流式全都看不到。切一次会话偶尔能出来，冷启动必现。
- **根因**：两条独立的时序缺口。① `NativeChatView.show()` 调 `connect()` 时 `shell.relayPort` 还是 0（NavTarget 要等 Rust 那边落地），旧实现只写了句「本机中继未就绪」就返回，之后没人再叫，历史与 SSE 一次都没发；② `show()` 里 `shell.currentWebView()` 在 WebView 挂载前是 null，藏不掉，等 WebView 建好时也没有第二刀，网页就整张贴在原生页上。
- **判据**：`adb shell dumpsys activity top` 里 content 下的 `RustWebView` 可见标志是 `V`（正常应为 `I`）；设备 `pocket-log.txt` 里没有 `native/history` 与 `native/stream` 的 `[nav] →` 行；`uistate.json` 的 `chatOpen` 却已经是 `true`。
- **姿势**：① 端口未就绪走 `Handler` 轮询重连（`NativeChatView.connectRetry`，700 ms 一次，`close()` 里 `removeCallbacks`），别只报错返回；② WebView 的隐藏要两处：`attachWebView` 里补一刀（`chatView?.open == true` 时设 `INVISIBLE`），`show()` 里再 `post { … }` 一次；③ 验流式前先 `input keyevent 4` 关掉底部弹层——弹层开着时整片消息区被盖住，连拍截图看不出变化会误判成「没流式」。

- **复发（2026-11-21，同一天两轮冷启动）**：第一轮装完机冷启动仍停在空态，日志里 `chatOpen:true` 但零 `native/history` 请求；补了端口轮询后端口有了、请求也发了，画面还是网页——补了 `attachWebView` 那一刀才真正露出原生页。判据与姿势同上。
- **复发（2026-11-26，反向空屏）**：现象是原生聊天页点标题切网页模式，顶栏与底栏都在、正文全空。根因还是 WebView 可见性与当前页不同步，只是方向相反：`writeViewMode` 先 `chatView.close()` 把 WebView 设为 VISIBLE，紧接着 `syncHome()` 读到旧的 `bootstrap.viewMode == "native"`，又把它设成 INVISIBLE；权威刷成 `web` 后 `syncHome()` 只收起首页，没放回 WebView。判据：`adb shell dumpsys activity top` 里 `RustWebView` 标志第二位是 `I`，同时 `nav` 事件已到、壳浮层是 `GONE`；`syncHome()` 的 `if (!show)` 分支里没有 `View.VISIBLE`。姿势：首页退场时，只要原生聊天页没开就把 WebView 设回 VISIBLE，让「首页让位 = WebView 回来」成为同一处不变量；守卫 `test/guards/native-home-wiring.test.js` 钉住该分支。
- **复发（2026-12-05，桌面端同机制）**：现象是桌面点设置页里的「主题色」，左侧本地页被 `dialog::backdrop` 模糊、右侧会话区显示远程握手过渡页，弹窗本身看不见。根因还是「本地 UI 占屏时 WebView 没让位」，只是换成 Tauri 子 WebView：它永远画在本地 DOM 之上，而 `main.js` 的 `openSettings()` / `openThemeColorPicker()` 只切 DOM，只有远程 `dshpocket://settings` 分支才调 `hide_views`。判据：截图分界线在 logical 368，等于竖条 70 + 抽屉 300；`tests.rs` 当时没有任何 `hide_views` / `sessionStage` 守卫。姿势：本地视图与弹窗统一经 `set_shell_context` 写 Rust 权威，非会话视图或弹窗打开就 `hide_views`，返回会话再按 active / 分屏 / 全览恢复；异步新建 WebView 也必须查同一判据，否则自动续会话会晚一拍盖住本地页。

### 5.20 Kotlin 侧 `JSONObject.optString` 把 JSON `null` 读成字符串 "null"

- **现象**：浮窗目标卡底部出现「等：null」，而不是不显示受阻原因。
- **根因**：宿主 `lib/live.mjs` 里 `blockedReason: ... : null` 发的是 JSON `null`；Kotlin `JSONObject.optString("blockedReason", "")` 遇到 value 是 `JSONObject.NULL`，返回的是字符串 `"null"`（四个字符），`isNotEmpty()` 为真，于是拼出「等：null」。这已是同一机制第三次出现：前两次分别由 `RightDrawerView.kt` 的 `str()` 与 `CodeHighlight.kt` 的 `extractCode()` 收拾过。
- **判据**：`grep -n 'optString' app/src-tauri/android/native/*.kt`，凡是直接拿 `optString` 结果做 `isNotEmpty()` 或拼 UI 文案的都是嫌疑点。发 `null` 的宿主侧看 `lib/live.mjs` 的 `blockedReason`。
- **姿势**：宿主侧能不发 `null` 就不发（空串代替），Kotlin 侧每个 `optString` 取值都要过一道 `if (v == "null" || v == "NULL") "" else v`（仿 `RightDrawerView.kt:122-126` 的 `str()`）。两侧都改才算闭环：契约改空串是正解，Kotlin 归一是兜底。守卫 `test/guards/native-shell-bars.test.js` 的「目标受阻原因为 JSON null 时不画「等：null」」用例钉住 `str()` 归一。

### 5.22 可编程 diag 广播落不了盘（接收器排在WebView主线程的队尾）

- **现象**：真机 `am broadcast -a com.yekz.dshpocket.NAVSTATE` 后 files/navstate.json 不落盘，uistate.json 也偶发缺失；diag 包报 [SKIP]。`dumpsys activity broadcasts` 里广播排在 `Active Ordered Broadcast` 队列，`dispatchClockTime` 停在 1970（五分钟都没派发）。
- **根因**：接收器默认跑在 Activity 主线程。原生壳的 WebView 长任务（历史重放 / 大量 setFold）把主线程占住，广播排在队尾迟迟不执行；logcat 只有 ActivityManager Enqueued，没有 receiver 日志也没有异常，所以看起来像 receiver 没注册。NAVSTATE 更重——`onReceive` 里 `callSync("shell.navState")` 同步 JNI 取权威，进一步放大阻塞。
- **判据 / 姿势**：① 发 NAVSTATE / UISTATE 广播后 3 秒内两个 json 都落盘，navstate 含 consistent/authority/lineRelay/ackedSeq；② `mumu diag` 四份齐全无 [SKIP]；③ 纯 JNI 取数的接收器注册到独立 `HandlerThread`（`registerReceiver(r, filter, null, diagHandler)`），碰 WebView / UI 的留主线程（WebView 方法跨线程调用会抛 `A WebView method was called on thread 'dsh-diag'`）；④ 线程在 onDestroy 里 quit。守卫 `test/guards/diag-handler-thread.test.js`。

### 5.21 原生聊天页点开思考/工具行占位了但一片空白（LinearLayout 默认横向）

- **现象**：手机上点折叠页眉展开一轮，摘要页眉在、行占位在，但点开「思考」或「工具」行后详情是一片纸色空白。历史与实时都这样；视觉上像文字与背景同色，实际正文、颜色、可见性都正常。
- **根因**：`Turn.rowsBox = LinearLayout(activity)` 没设 orientation，**默认是 HORIZONTAL**。摘要行 `rowView` 与详情 `detail` 于是被并排放在同一行：`rowView` 占满 1356px，`detail` 被挤到 x=1398（屏幕宽 1440），完全画在屏幕外。文本、颜色、宽度全部正常，只是坐标错了。次生坑：历史 `materialize()` 里 `row.body?.text = ...` 写的是一个 null 引用（`addRow` 不建 body，只有实时 `ensureThought` 才建），所以即使详情在屏幕内，历史思考行展开也是空容器。
- **判据**：给展开的 `detail` 打 `getLocationOnScreen`，`x≈1398`（屏幕外）而非 `x≈35` 即命中；`detail.width` 与 `body.width` 正常、`body.text.length` 正常、颜色非背景色，排除数据/颜色猜测。真机上用 `adb logcat -s DshPocket` 看临时诊断最省事（本坑就是这样定位的）。
- **姿势**：① 所有「上下叠放」的 LinearLayout 必须显式 `orientation = VERTICAL`，不要赌默认值——竖向容器里想横排的那几处（foldRow、rowView）才保留默认横向或显式 HORIZONTAL；② 往只有 `Row` 壳的视图里写正文前，确认 body TextView 真的被 `addView` 过，`?.text =` 静默丢弃是这类空白的高频来源；③ 排查「占位但看不见」按坐标 → 可见性 → 文本长度 → 颜色的顺序，先量 `getLocationOnScreen` 和 measuredW/H，别从配色猜起（本坑先误判成对比度/宽度 0 两轮，靠坐标一锤定音）。

### 5.13 通过工具写源码时，反斜杠转义被吃掉

- **现象**：写好的守卫正则 `/DiffRender\.render\(/` 在文件里变成 `/DiffRender.render(/`，Node 直接 `SyntaxError: Unterminated group`；Kotlin 的 `"\n"` / `'\n'` 变成真实换行，Gradle 报 `Expecting '"'` 与 `Incorrect character literal`。
- **根因**：源码先经过一层 JS 模板字符串再落盘，`\.` 在模板里不是转义序列，只剩 `.`；`\n` 则先变成真实换行再写进文件。JSON→TS→模板三层各吃一层反斜杠。
- **判据**：`npm test` 或 `npm run android` 的报错指向刚写的那几行，读文件看到字面量里出现了真实换行、正则缺反斜杠。
- **姿势**：经工具写含正则或转义字符的源码时，用 `includes('字面串')` 代替正则字面量；必须保留反斜杠时用 `String.fromCharCode(92)` 拼接，或写文件后立刻读回相关行确认。守卫里优先 `includes`，既避开转义也更好读。

### 5.14 源码文本守卫的写死上限与平台假设会造成假失败

- **现象**：`test/guards/chat-diagnostics.test.js` 用 `{0,2000}` 字符上限取 openChatView 函数块，函数实长 2060 字符，匹配结果为 null，两个断言连锁红。`test/artifacts-diff.test.js` 用 `startsWith('/w/')` 判白名单，被测端点内部先做 path.resolve，Windows 上该路径被加上盘符前缀，正常请求也被判 403。
- **根因**：守卫把字符上限、路径前缀写成特定平台或短文本下的值。被测代码变长或换平台后，断言假失败，不是产品代码回退。
- **判据**：报错是「找不到 openChatView」「期望 200 实得 403」，而 `app/src/main.js` 与 `lib/artifacts-diff.mjs` 的源码读起来正确。量出函数块实长 2060 大于上限 2000、或在 Windows 打出 path.resolve 的结果带盘符，即坐实是测试自身缺陷。
- **姿势**：源码文本守卫的长度上限留足余量，并以结构标志（顶格右花括号、下一函数声明）收口，不写刚好够用的数字（与本节早前切片踩坑同类）；路径白名单判断与被测端点用同一个 path.resolve 口径归一化，跨平台才不假红。


### 5.23 抽屉里的状态图标脱离会话行单挂，看起来像悬空

- **现象**：抽屉「进行中区」顶部浮着一枚绿色目标靶心，和下面的会话行有明显空隙，用户认不出它属于哪条会话（2026-11-24 真机截图）。
- **根因**：`2e2ff09` 把 `Glyphs.Target` 作为独立 View 加进 `activePad`，排在 `activeScroll` 之前；目标信号只传布尔值，没有会话归属。守卫 `native-shell-bars.test.js` 旧用例只查「DrawerView 里有 `Glyphs.Target`」，挂在哪都算过，所以没拦住。
- **判据**：`grep -n 'Glyphs.Target' DrawerView.kt` 只应出现在 `activeRow` 里；`activePad` 初始化段不应出现靶心或 `goalGlyph`。真机判据：靶心贴在某条进行中行的任务/智能体计数旁，区顶不再单独占一行。
- **姿势**：有归属的状态图标一律画在归属行内，并透传归属 id（`renderGoal(active, sessionId)`）；行不在列表里就不画，别为了「有个地方放」凭空造一行或把图标挂到区顶。守卫断言落到函数块内（`bodyOf`），不只查全文件出现了某个类名。

### 5.24 历史工具行拿 step 区间当执行时间（同现象第二次）

- **现象**：原生回放里工具行显示 16.0 s、109.9 s，而事件里的 `tool/call → tool/result` 只有 263 ms、89 519 ms。第一次出现是墙钟空档（小时级），这次是 step 区间（含模型推理）。
- **根因**：`lib/native/history.mjs` 的 `endMsFor` 用 `step/start → step/end` 当工具执行时长。目标会话里 `step/start` 之后约 28 s 才落 `assistant/message`，工具调用在推理之后，step 区间几乎全是推理时间。
- **判据**：解码 `session.v4.jsonl.zstd`，对同一 `callId` 比较 `tool/result.time − tool/call.time` 与 `step/end.time − step/start.time`。工具行秒数等于后者，即命中。`job/registered` / `job/settled` 的 `startedAt` / `finishedAt` 才是权威执行时长。
- **姿势**：① 显示值优先用 job 计时，按 `jobId` 配对；② 没有 job 时用调用到结果的墙钟差；③ 结果落到别的 step、或间隔超过 `MAX_TOOL_GAP_MS`，就清零 `endMs`；④ 改 `endMs` 口径必须同时升 JS 与 Kotlin 的 `DURATION_VERSION`，旧缓存页才会重拉一次；⑤ 守卫要断言数值语义，只断言源码出现 `step/start` 这类字符串会放过错口径。

### 5.25 历史行时长被 finishRow 的实时计时覆盖（同现象第三次）

- **现象**：`session-a303b2f3` 的历史回放把 `printf "$DSH_HOME"` 显示为 171.7 s、`src/agent.ts` 显示为 189.3 s；解码事件后 job 计时只有 4 ms / 53 ms。
- **根因**：`NativeChatView.kt` 的 `inflateToolRow` 在 `startMs > 0 && endMs >= startMs` 时把 `row.startedAt` 写成历史事件时刻，并让 `historyDuration` 格式化时长。不到 1 s 时该函数回空串；随后 `applyToolResult` 无条件调 `finishRow`，后者见空串就用 `duration(row.startedAt)` 回填，而 `duration` 的终点是全局 `session.lastFrameMs`。于是历史行显示的是「工具开始到当前帧」的累计秒数。反推五条行得到同一参考时刻 2026-11-25T04:49:12Z，即当时手机的 lastFrameMs，而非任何工具的结束时刻。
- **判据**：对同一 `callId` 反推 `显示秒数 × 1000 + tool/call.time`，若多行收敛到同一个墙钟时刻，且该时刻不等于 job 的 `finishedAt`，即命中。真机上 job 计时的工具行应显示 0.1 s 级或空串，不得出现几十到几百秒的累计值。
- **姿势**：历史行的终点只能来自事件数据，不能走实时帧。给 Row 带上历史终点并在 `finishRow` 里据此收束，或让历史行跳过 live 时长回填；不要改 `lastFrameMs`，它服务实时行。改完用源码守卫钉住历史行与实时行的终点各自来源，并在模拟器上回放同一会话复验。
- **落地（2026-11-25）**：`ChatTurnModel.Row` 增 `isHistory` 与 `endedAt`。`addToolRow` 给历史行打标并写入事件终点。`finishRow` 只对非历史行用 `duration(row.startedAt)`；历史行从 `endedAt` 算，亚秒或没终点留空。守卫 `test/guards/native-history-duration.test.js` 钉住两条终点通道。

### 5.26 并行会话在同一工作区提交，会把刚落地的改动回退

- **现象**：提交后 `git show --stat` 里多出本任务以外的文件，内容是另一个会话刚提交的改动被改回旧版（本轮：`DrawerView.kt` / `SegmentBar.kt` 的受阻红、`native-blocked-color` 守卫、方案文档三处）。
- **根因**：多个会话共用一个工作区。先 `git read-tree HEAD` 建临时索引，另一个会话在这之后提交，再执行 `git commit`。临时索引的树停在旧 HEAD，而提交的父提交是新 HEAD，两者相减就把对方的改动记成本提交的删除。
- **判据**：提交后立刻看 `git show --stat HEAD`，文件清单必须等于本次任务的文件；多出文件且差异是删别人刚提交的行，即命中。提交前比对 `git rev-parse HEAD` 与建索引时的 sha 也能提前发现。
- **姿势**：① 建临时索引后立刻提交，中间不插长操作；② 提交前重取 `git rev-parse HEAD`，与建索引时记下的 sha 不一致就重建索引；③ 提交后必看 `git show --stat HEAD`，一旦回退了别人的行，按对方提交的版本 `git checkout <sha> -- <路径>` 再补一个恢复提交，不 amend 已有他人在上的提交；④ 不用 `git checkout <sha> -- <路径>` 去覆盖别人未提交的工作树内容，恢复只针对已提交的版本；要救未提交的改动先 stash 或另存副本。

### 5.27 打包后清理照跑，`/var/folders` 还是涨到 15 GB

- **现象**：macOS 上每轮发版后可用空间持续下降，`/var/folders/<用户>/T/` 涨到 15 GB。`hubtest-*` 1092 个目录占 7.77 GB，`dltest-*` 155 个占 7.57 GB，另有 `hub-e2e-`、`previewtest-`、`check-*`、`pocket-rev-*` 等共 3133 个。打包末尾的 `tools/clean-build.mjs --collect` 一直在跑，但它只删 `target/debug`、`gen/android/app/build`、`dist/` 陈旧包，从不碰 TMPDIR。
- **根因**：`test/artifacts-hub.test.js` 与 `test/guards/file-download.test.js` 等多处用 `mkdtempSync(path.join(tmpdir(), ...))` 建目录后不回收，其中两个用例各写一个 `ARTIFACT_DOWNLOAD_MAX + 1`（50 MB）的 `big.bin`。发版流程打包前跑 `npm test`，约 156 轮累积成 15 GB。
- **判据**：跑一次 `npm test`，系统 TMPDIR 里本仓前缀目录数净增 0；`du -sh "$TMPDIR"` 降到百 MB 级；`npm run check` 全绿。
- **姿势**：① macOS 上 `npm test` / `npm run test:cov` 走 `tools/run-tests.mjs`，把 `TMPDIR` 指向每次独立的 `dsh-pocket-tests-*` 根，退出前删掉；② 唯一清理流程仍是 `tools/clean-build.mjs`，先看 `process.platform`，macOS 调 `cleanupForPlatform()` 按本仓前缀 + 1 小时门槛清遗留，其它平台跳过；③ `node tools/clean-build.mjs --temp-only` 只做这一步，用来清存量；④ 新增 `mkdtemp` 调用点同步 `TEST_TEMP_PREFIXES`，否则遗留清不掉。
- **落地（2026-11-26）**：实测清理 3133 个目录 / 15.33 GB，TMPDIR 从 15 GB 降到 135 MB，可用空间从 10 GiB 回到 26 GiB。守卫 `test/guards/temp-cleanup.test.js`。

### 5.28 加号 / 指令浮窗底部留白与外壳割裂

- **现象**：2026-11-26 真机截图里，加号浮窗滚到底时最后一行文字（`3D-asset-generation` 的描述）贴着卡片下沿；指令浮窗滚到底时 `/timeline` 说明同样贴边。第一次修复把 8dp 加在 `ScrollView.paddingBottom` 上，底部变成一条独立白带，与外圈不融合。
- **根因**：8dp 留白分散在两处：child 的 `bottomMargin`（被 `ScrollView` 吞掉）与后来加的 `scroller.paddingBottom`（形成内层卡片下的独立带）。顶部把手又占了额外一条，使大框套小框不能四边等距。
- **判据**：截图里底部白带与外圈之间有可见边界或阴影，且顶部多出一条把手；源码里 `container.scroller.addView(panel, ...)` 仍带边距，或 `container.sheet` 没有四边 `setPadding`。
- **姿势**：完整大框套小框，8dp 留白全由外壳 `sheet.setPadding` 四边统一提供；小窗 `LayoutParams` 不带任何边距；收起 `container.grab`，高度计算去掉抓手并加外壳上下各 8dp。不要靠放大溢出视口或单独垫滚动容器来补留白，前者会露出下一行一条边，后者会割裂外圈。守卫 `test/guards/native-inline-surround.test.js`、`test/guards/native-mode-sheet-facts.test.js` 与 `test/guards/native-inline-panel-clipping.test.js` 钉住这套口径。

### 5.29 加号面板的技能行被画成模型品牌图标

- **现象**：原生加号面板的技能列表里，`/claude-handoff` 前画了 Claude 橙花、`/coherence-auditor` 前画了 Cohere 双色点，文字还被图标挤缩进。两个技能与模型无关。
- **根因**：`NativeInlinePanel.buildRow` 的 `hint` 在 `brand` 为空时回退到 `row.label`，`BrandMarks.canonical` 按子串把 `/claude-handoff` 命中 `claude`、`/coherence-auditor` 命中 `cohere`。`letter` 有 `takeIf { brand / mark 非空 }` 守卫，`brandMark` 没有，于是无品牌数据的行也拿到图标。同类第二次：上一次是 `ModelDecorations.groupOf(row.label)` 让命令行继承模型关键词配色，根因同为「模型专用推导在无品牌数据行上回退到 label」。
- **判据**：守卫 `test/guards/model-panel-brand-icon.test.js` 断言 `hasBrandData` 同时包住 `BrandMark` 构造与首字母回退；模拟器上加号面板技能行无图标、不缩进，模型面板图标照旧。
- **姿势**：先判 `brand / mark` 是否存在，再决定是否构造 `BrandMark`。`hint` 回退到 `label` 只在有品牌数据时成立，不能反过来用 label 推导品牌。面板行与模型行共用 `Row` 时，模型专属字段必须带存在性守卫。

### 5.30 发版环境变量：NDK_HOME 变 `/ndk/...`，或 cc-rs 找不到 android clang

- **现象**：发版时两次红灯。① `npm run android` 报 `failed to ensure Android environment: Android NDK invalid. Make sure the NDK_HOME environment variable has correct value.`，`env | grep NDK_HOME` 显示 `NDK_HOME=/ndk/27.0.12077973`。② 门禁 `cargo check --target aarch64-linux-android` 报 `cc-rs: failed to find tool "aarch64-linux-android-clang"`，即使 `NDK_HOME` 正确也失败。两个坑在 2026-11-27 发 0.3.265 时同轮命中。
- **根因**：① shell 在一条 `export A=... B=$A` 里先展开全部右值再赋值，`$ANDROID_HOME` 取到的是旧值（空串），`NDK_HOME` 变成 `/ndk/...`。② `cc-rs` 只认 PATH 上的 `aarch64-linux-android-clang`。NDK 只带带 API 号的 `aarch64-linux-android24-clang`，不带无号版本；Gradle 与 Tauri 构建会自己注入工具链，单独跑 `cargo check` 不会。
- **判据**：`env | grep -E 'NDK_HOME|ANDROID_HOME'` 里 `NDK_HOME` 必须是 `/opt/homebrew/share/android-commandlinetools/ndk/27.0.12077973`，不能是 `/ndk/...`；`cargo check --target aarch64-linux-android` 退出码 0 才算门禁过，不能拿 `cargo test --lib` 代替。
- **姿势**：① 三条 `export` 分三行写，先 `ANDROID_HOME` 再 `NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"`，再补 `ANDROID_NDK_HOME="$NDK_HOME"`；不要把 `NDK_HOME` 写成相对 `$ANDROID_HOME` 的一条 `export`。② 单独跑 `cargo check` 前把 `$NDK_HOME/toolchains/llvm/prebuilt/darwin-x86_64/bin` 加进 `PATH`，并设 `CC_aarch64_linux_android=aarch64-linux-android24-clang`、`AR_aarch64_linux_android=llvm-ar`、`CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=aarch64-linux-android24-clang`。③ 完整命令与位置写在 [发版流程 §1](部署/发版流程.md)；AGENTS.md §3 只留恒真路径与「必须分行」的边界，不复制整套 env。

### 5.31 浅色卡片叠加 elevation 会在圆角外显灰影

- **现象**：原生权限面板截图里，内层纸白卡片的四个圆角各有一块扇形灰影。用户先说「内框圆角下面的颜色不对」，指出上面两个角后说「上面两个脚也有问题」。修图填白只改了截图，界面本身没变。
- **根因**：`NativeInlinePanel.kt` 的 `buildCard` 给内层卡片设 `elevation = 14dp`。卡片底色 `paper` 与外层 `sheet` 的 `paper` 同色，阴影只能投在卡片外沿，圆角处露出扇形灰楔。同类现象第二次：第一次是 `NativeChatView.kt` 的输入框，已在 542 行注释「浅色底上 elevation 会显出一圈灰影」并去掉阴影。
- **判据**：截图里卡片四角有扇形灰块，或源码里 `buildCard` 仍出现 `elevation =`；模拟器打开权限面板目视四角应只有白卡片与 1dp 描边。
- **姿势**：浅色底上的分层靠专用底色与细描边，不靠 elevation。`NativeInlinePanel` 这类模型 / 权限 / 命令 / 加号共用的卡片尤其不能加 elevation，否则一次改动影响所有入口。守卫 `test/guards/native-inline-panel-elevation.test.js` 钉住「不设 elevation、保留 paper 圆角底与 line 描边」。

### 5.32 产物行的点击区把整行行高撑大，行距翻倍

- **现象**：本轮总结卡「本轮产物」五行拉得很开，卡片下半张显得松散。用户问「为什么之前是挺紧凑的」。同一张卡先前的同类现象是文字按钮的圆角块把行高撑大。
- **根因**：`NativeChatView.renderRoundSummary` 的产物行是横向 `LinearLayout`，行高取行内子 View 的最大高度。提交 10d64db 为修误触，把下载点击区从 18dp 方形改成 40dp 方形，于是每行被 40dp 的 `FrameLayout` 顶到 40dp，再加 `lpWrap(GAP_XS)` 的 4dp 行距，行距从 22dp 变成 44dp。设计稿 `design/round-summary-card/b-panel-native.html` 的 `.rc-arts li` 是 24px 行高、动作块 24×24。守卫只断言点击区落在 40–48dp 区间，没有断言行高，所以翻倍没被拦。
- **判据**：`ROUND_SUMMARY_ACT_H_DP` 必须 ≤ 24dp 且与宽度分成两个常量；产物行 `artifactsBox.addView(row, lpWrap(0f))`。守卫 `test/guards/native-round-summary-button-density.test.js` 钉住这两条。截图上五行产物的行距应约等于一行文字高度加 8dp。
- **姿势**：触摸区尺寸与视觉尺寸要分开，且触摸区的「纵向」尺寸受行高约束。要加宽误触余量只加宽，不要用一个常量同时定宽高。

### 5.33 每个组件各写一档灰，四档挤在 4 个色阶内

- **现象**：日间主题的真机上，输入框、用户气泡、工具卡、代码块、行内码是五种不同的灰。用户看截图说「灰色背景色很没有质感」「像粗陋的网页」，又补一句「而且还有多种背景色混搭」。
- **根因**：`Theme.kt` 的 Palette 里并存四套「浮起」口径：`surface2 #F4F2F3`、`composerBox #F0EDEC`、`current`（5% 黑叠白 → 实算 `#F3F3F3`）、`inlineCodeBg`（5% `#1E1E1E` → 实算 `#F4F4F4`）。四者亮度差最大 4 个色阶、色相一个中性一个偏粉一个偏暖，既分不出层级，又互相打架。表头那种更深的块，还是 `surface2` 上再叠一层 5% 黑算出来的复合色。调用点各自挑一档，没有「这个位置该用哪一档」的约定。
- **判据**：`palette.surface2` / `composerBox` / `current` / `inlineCode*` 在 `app/src-tauri/android/native/` 下出现即回退。表面只允许 paper / panel / inset / hover 四档加 line / lineStrong 两档描边；卡片类一律 `Theme.card(...)` 画（填充 + 1dp 描边 + 顶部 26% 内高光）。守卫 `test/guards/native-surface-tokens.test.js` 比对 `Theme.kt` 与 `design/app-design/tokens.css` 的取值，并拦 Theme.kt 之外的灰色字面量。
- **姿势**：色号只有一处出处，档位数写死。判断「分不分得出层级」看 sRGB 相对亮度差，低于 0.02 就是白做。改色只改 Palette，不要在调用点补色；要改观感先改档位。

### 5.34 历史回放把在途工具调用当成已结束（等待消息没有呼吸点与读秒）

- **现象**：等待消息行在等待中既没有呼吸点也没有读秒，折叠行还写着「0 在跑 · 1位」。截图 2026-11-29 12:59，`session-61e0978c` 的 `wait_agent` 从 12:56:37 等到 13:02:27，共 350 s，行上什么都没动。结果到达后还会再多出一张同样的等待消息。
- **根因**：`NativeChatView.addToolRow` 对历史里只有 `tool/call`、没有 `tool/result` 的块也调 `applyToolResult`。空输出照样走结果路径：预览被参数里造出的卡片摘要顶掉（`parseSubagent` 把 `{"timeout_ms":600000}` 当成一条空代理，统计成「1 位」），`finishRow` 立刻收束（隐藏呼吸点，`endMs = 0` 不写时长）；而点亮呼吸点的 `markRowRunning` 只认实时行。结果到达时 `handleToolResult` 在实时轮里找不到这张行，于是新建第二张。
- **判据**：`endMs == 0` 且 output / diff / error 全空，且这是进行中会话尾部轮的最后一块。命中时该行不亮呼吸点、时长空、`isHistory` 为真；同一 `callId` 结果到达后出现两张工具行也是同一条。
- **姿势**：尾部在途块走单独支路。不调 `applyToolResult`，标成非历史行，`startedAt` 取调用事件时刻，点亮呼吸点，登记进 `pendingToolRows[callId]`。`liveTick` 带上在途表并用当前时刻读秒，等待期间没有新帧，`lastFrameMs` 会停在调用那一刻。`handleToolResult` 先按结果里的 `source.callId` / `toolCallId` 认领，认领不到才新建。轮末、关页、换会话、重画历史都清表。预览只在真有结果时用卡片摘要覆盖。守卫 `test/guards/native-history-pending-tool-row.test.js`。

### 5.35 block-end 把实时工具行当成跑完（会话中不读秒，重开才读秒）

- **现象**：用户反馈「只有重新打开会话才会显示读秒，会话中不会显示」。5.34 修好历史回放后，重开会话能看到呼吸点和秒数；但工具正在跑的那几分钟里，实时页面上的行仍是静止的。
- **根因**：`NativeChatView.finishBlocks` 在 `block-end` 时对 `turn.toolRows` 每行调 `finishRow`。`block-end` 只表示这一批参数流完了，工具这时候才开始执行，`tool/result` 还在后面。`finishRow` 把 `streaming` 置假并隐藏呼吸点，`liveTick` 的刷新判据是 `row.streaming`，于是秒表再也不刷这一行。重开会话走 5.34 的在途支路，才重新亮起来。
- **判据**：在 `finishBlocks` 里找到 `finishRow`；或真机上工具调用发出后，行尾时长停在 0、呼吸点灭，而会话总结条还在进行中。区分 5.34：那条只在重开后的历史回放出现，本条只在正在跑的实时页出现。
- **姿势**：工具行的终点是 `tool/result`（`applyToolResult` 收）、轮末或手动停止（`finishToolRows` 收），不是 `block-end`。`block-end` 只折思考与进行中行。建工具行时经 `ensureLiveTicking()` 挂上幂等秒表，不依赖思考行先点亮。`liveTick` 的续排条件不只看 `busy`：快照可能先翻假，但工具行还在 `streaming`，按 `liveToolRunning` 独立续排。守卫 `test/guards/native-live-tool-row-running.test.js`。

### 5.36 别人按文件暂存，把我新文件之外的半截改动带进了 HEAD

- **现象**：安卓构建在别人提交之后解析不到 `AnsiText`。`git show 8bef6bc --stat` 只报 `NativeChatView.kt` 改 5 行加 4 行，提交说明写的是列表条间距；但 HEAD 里已经有一行 `text = AnsiText.render(...)`，而 `AnsiText.kt` 还在本地未入库。
- **根因**：多会话共用同一个工作区。另一个会话改的是同一批 Kotlin 文件，暂存时按文件整份进索引，把我当时未提交的 1 行顺手带进了它的提交。新增文件在我的工作区仍是未跟踪状态，于是 HEAD 出现「有引用、没实现」。
- **判据**：`git log -S "<新符号>" -- <文件>` 查到的提交不是引入该符号的那次；或 `git cat-file -e HEAD:<新文件>` 失败而 HEAD 里的旧文件已经引用它。
- **姿势**：新增文件与它的第一处引用必须落在同一次提交，不要分开提。改到共享文件、又新增了配套文件时，先提配套文件；改用索引写 blob（`git hash-object -w` + `git update-index --cacheinfo`）只隔离别人的 hunk，管不了「别人随后按整文件暂存」。提交后自查一遍 `git cat-file -e HEAD:<新文件>`，以及 `git log -S` 指向自己这次提交。

### 5.37 账本按机器复合键后，调用方没传所属机器，非当前机器的会话全变待查看

- **现象**：用户 2026-11-30 13:28 截图里，打开 App 后 Mac 机器下所有会话行首是实心蓝点，点任意会话后那条恢复空心圈。模拟器 causal 复现：当前机器为 Mac 时 Mac 会话空心、INFINITE 会话蓝点；点开 INFINITE 那条后 Mac 全部变蓝、被点那条变空心。
- **根因**：2026-11-28 的 e8f6bcd 已把 `SessionLedger.awaitingReview` 改成按 `(serverId, sessionId)` 查 `seenAt`，但只改了账本内部。抽屉 `DrawerView.stateIcon` 两处调用仍用 `shell.stateOf(session)`，接口 `ShellActions.stateOf` 与 `NativeShell.stateOf` 都只收 session，`SessionLedger.stateOf` 于是用默认值 `host.currentServerId` 查账本。非当前机器的会话查不到时间戳，被判 REVIEW 画成蓝点。点开会话会切当前机器并 `markSeen`，所以点完就对。
- **判据**：`test/guards/review-key-machine.test.js` 只钉账本内部，挡不住本条。新守卫 `test/guards/review-dot-machine.test.js` 钉住接口签名、壳转发、抽屉两处调用都带 `serverId`。模拟器切机器后，非当前机器的历史会话必须保持空心，不应整片变蓝。
- **姿势**：复合键的语义要沿整条调用链传到底。账本改签名时，往外逐个查调用方，补守卫钉「调用方传参」而不只钉「函数内部用参」。改完 Kotlin 源目录要同步 `app/src-tauri/gen/android/.../native/` 镜像，否则 `test/guards/native-cache-settings.test.js` 的镜像守卫红灯。

### 5.38 两套抽屉各自演进，点会话后底栏按钮从三颗倒退

- **现象**：桌面端点「工作区」是新版抽屉（底栏版本/清理/主题/设置），点一条会话跳到远程页后，抽屉变成旧版（只有版本/刷新/设置），像跑了更老的版本。用户原话「那个更老的版本就很诡异」。
- **根因**：桌面有两套抽屉实现——本地页 `#drawer`（index.html + main.js）与远程注入 `#__pocket_drawer`（lib.rs REMOTE_FACADE_JS），物理上分别是主 WebView 与子 WebView 的 DOM，无法直接共享代码。2026-11-14 的 d4280988 选择「两份实现、视觉逐字对齐」而非合并。之后 89d5479f 给本地抽屉加了日夜切换，远程那份没跟上，就漂移出按钮数差异。设计稿也参与误导：V3 与 desktop-left-rail 都落后于 Kotlin 实现，按稿对齐会漏掉大量功能。
- **判据**：本地 `#drawer` 与远程 `#__pocket_drawer` 各有一套渲染代码；点会话前后底栏按钮数不同；守卫只钉单一实现时漂移不会被发现。
- **姿势**：桌面统一到一个共享资产 `app/src/drawer/`，本地页 import、远程页用 `include_str!` 内联同一份，渲染逻辑只有一处。功能真源是运行中的 Kotlin（DrawerView/FootBarView/LivePanelView），设计稿只作视觉参考并明确标注落后。新增抽屉功能必须同时更新共享资产与守卫 `control_bar_inlines_shared_drawer_*`；禁止再在 main.js 或 REMOTE_FACADE_JS 里各写一套抽屉渲染。

### 5.39 桌面布局代码漏 cfg 门控，Android CI 报 11 个错

- **现象**：4.0.4 推 tag 后 CI 的 Android job 在 `cargo build --target aarch64-linux-android` 挂掉，报 `stage_rect` 未找到、`LogicalPosition` / `LogicalSize` 未声明、`Webview::set_position` / `set_size`、`Window::unminimize` 方法不存在共 11 个错。本机 `cargo test --lib` 与 `npm run build` 全绿，完全看不出来。
- **根因**：桌面端新增的 `report_stage_bounds` 重排块、`setup` 的窗口兜底线程、`on_page_load` 的远程页重铺块用了桌面专有 API，但没加 `#[cfg(desktop)]`。这些函数在 `generate_handler` 里两端都注册，手机目标照样编译；`stage_rect` 与 `LogicalPosition` 本身被 `#[cfg(desktop)]` 挡住，调用方没挡就炸。
- **判据**：推 tag 前跑 Android 交叉编译门禁（环境变量按发版流程逐行导出）：`cd app/src-tauri && cargo check --target aarch64-linux-android`。Rust 守卫 `desktop_only_layout_apis_are_cfg_gated` 钉住三处门控不丢。CI 的 Android job 红灯时，先跑这条本地复现，不要猜是缓存或 Secret。
- **姿势**：凡在两端共用的 `.setup()` / `.on_page_load()` / `#[tauri::command]` 里调用 `stage_rect`、`LogicalPosition`、`LogicalSize`、`set_position`、`set_size`、`unminimize`，调用处必须紧邻 `#[cfg(desktop)]`；手机分支只留该做的事（`report_stage_bounds` 仍存矩形）。新增桌面 API 时同步跑交叉编译，别只跑 `cargo test --lib`。

### 5.40 CI 的 hdiutil verify 偶发 Resource temporarily unavailable

- **现象**：4.0.5 的 macOS job 里 `hdiutil create` 已打印 `created: .../dist/dsh-pocket-macos-arm64.dmg`，紧接着 `hdiutil verify` 报 `unable to recognize ... as a disk image. (Resource temporarily unavailable)`，job 红灯；本机从同一目录跑 create + verify 成功。
- **根因**：GitHub macOS runner 上 create 返回后镜像尚未完全落盘，紧接 verify 会撞上资源竞争。不是 dmg 生成失败，也不是产物缺失。
- **判据**：日志里 `created:` 已出现、`verify` 报 EAGAIN 类错误即可确认；本机 `cd <repo> && hdiutil create ... && hdiutil verify ...` 能过，说明不是确定性的产物问题。
- **姿势**：保留 verify（不放宽校验），包一层三次退避重试：`for attempt in 1 2 3; do hdiutil verify <dmg> && break; sleep $((attempt * 3)); done`，三次仍失败才 exit 1。别把 verify 删掉换成 `test -s`，那会把坏包当成功发布。

### 5.41 CI 的 sdkmanager 安装 SDK 包偶发失败

- **现象**：4.0.6 的 Android job 在「安装 Android SDK 包」失败，其余 Windows job 通过；同一脚本在 4.0.5 通过。
- **根因**：runner 从 Google 下载 `platforms;android-35` / `ndk;27.0.12077973` 时偶发网络失败，不是仓库代码或配置变化。
- **判据**：失败步骤是「安装 Android SDK 包」而非「构建 APK」，且上一版同一步通过，即可按抖动处理。
- **姿势**：给 `sdkmanager --install` 包三次退避重试（间隔 5 / 10 秒），三次仍失败才 exit 1；不要因此删包或换 NDK 版本，跨仓协议会漂。

### 5.42 统一入口与 Tauri 命令体互调成环，点链接闪退

- **现象**：安卓真机上点会话里任何 http 链接，App 当场闪退，没有提示、没有日志页、连「打不开这个链接」都来不及画。桌面端同样点链接也崩。
- **根因**：`native_bridge.rs` 的 `Method::OpenExternal` 调 `crate::open_external`，而 `lib.rs` 里那条 `#[tauri::command] fn open_external` 的命令体又转回 `shell_api::shell_dispatch("shell.openExternal")`，两者互相调用、环上没有出口。发布档 `panic = "abort"`，栈溢出 Rust 拦不住，进程被系统直接杀掉。`df28a88d`（统一壳接口）把命令体从 `opener().open_url()` 改成转调统一入口时引入。
- **判据**：`cargo test --lib open_external` 里 `open_external_dispatch_does_not_recurse_into_the_command` 钉住两件事：分发分支只调 `open_external_inner`、不出现 `crate::open_external(`；`open_external_inner` 体内必须真的调 `open_url`（防「不递归」靠什么都不做换来的）。症状侧判断：`crash.txt` 有栈溢出记录、且闪退发生在点链接瞬间，而不是导航或渲染。
- **姿势**：命令体与 JNI 分发分支是同一能力的两个入口，真实现必须下沉成 `*_inner`，两边都调它，任何一边都不许调另一边。`shell_dispatch` 只能从命令体一侧进入。新增共用能力时先画出「谁调谁」再动手；`s2_shared_commands_route_through_shell_dispatch` 只保证命令体走统一入口，不保证统一入口不回头调命令体，所以另加了这条守卫。

### 5.43 会话里的交付文件路径点不动：裸绝对路径交给了只认 scheme 的 openExternal

- **现象**：会话里点交付文件链接（如 `[dsh-pocket-android-arm64.apk](/Users/.../dist/dsh-pocket-android-arm64.apk)`），弹「打不开这个链接」。修好闪退（§5.42）后这个现象才暴露：不崩了，但也没预览、没下载。
- **根因**：`handleChatLink` 先判 `http(s)/mailto/tel` scheme，再判「绝对路径 + isPreviewable」，两者都不中就落到 `shell.openExternal(raw)`。`.apk` 不在 `PREVIEW_EXTENSIONS` 里，裸路径又没有 scheme，系统 `ACTION_VIEW` 解析不了。也就是说非预览的本地文件当时没有任何一条可走的路。
- **判据**：`test/guards/artifact-link-routing.test.js` 钉住四条出口（外链 / 图片 / 文本 / 下载）都在、图片判定排在文本之前、裸绝对路径分支不再出现 `openExternal(raw)`、取字节只有 `NativeShell.fetchImageBytes` 一份。真机判据：点 apk 产物行弹「下载文件」确认框，点「下载」后 logcat 出现 `[artifact] 下载入队` 且 DownloadManager 回 SUCCESS。
- **姿势**：聊天链接、右侧抽屉产物行、底栏产物行三个入口必须同一套分流——图片先看图，代码看文本，其余先确认再下载。两条硬约束：① 判顺序先图片后文本，png 塞进文本查看器是乱码；② 图片是二进制，不能走 `fetchFile`（按文本回包，UTF-8 过一遍就废），要按下载端点取原始字节。取字节与下载确认都收敛在 `NativeShell` 一处，View 只按类型分流，别在各处复制 URL 拼法。

### 5.44 LinkMovementMethod 抢走长按选择，助手正文整段不能复制

- **现象**：原生会话页用户气泡与工具 IO 能长按复制，助手回答与思考正文长按没反应，弹不出系统的选择 / 复制菜单。
- **根因**：`Markdown.renderInto` 的 `flushOut()` 用 `Theme.text` 建 TextView，从不设 `setTextIsSelectable(true)`；含链接的段落还挂 `LinkMovementMethod`，它会在 `onTouchEvent` 里消费长按手势。表格单元格同样只是 `Theme.text`。用户气泡走 `Theme.selectableText`，所以只有那一条路径能复制。
- **判据**：`test/guards/chat-text-selectable.test.js` 钉住正文段落用 `Theme.selectableText`、`enableLinks` 不出现 `LinkMovementMethod` 且保留点击与选择区判断。真机判据：长按助手正文弹选择菜单，点正文链接仍能打开，选择文字后抬手不会误开链接。
- **姿势**：正文一律用 `Theme.selectableText`。链接点击用 `OnTouchListener` 手动命中 `ClickableSpan` 后触发，DOWN / UP 都不消费，交给 TextView 自己的选择逻辑；`ACTION_DOWN` 时看 `selectionStart != selectionEnd`，已有选择区就放弃本次点击，避免复制时抬手误开链接。listener 的 `v` 参数是 `View`，没有 `selectionStart`；要读选择区就用闭包里捕获的 `tv: TextView`（2026-12-05 复发：`Markdown.kt` 误写 `v.selectionStart` 导致 Kotlin 编译失败、APK 打包卡在发版门禁，改用 `tv.selectionStart` 修复）。

### 5.45 更新弹 chooser 真机仍直接开 Chrome，因为候选里没有目标浏览器

- **现象**：`fae6cffb` 把安卓更新入口改成 `Intent.createChooser` 后，真机点「立即更新」仍直接开 Chrome，用户装了夸克却不在候选列表里。
- **根因**：chooser 只列出已注册 `ACTION_VIEW` + `http(s)` 且处理过该链接的浏览器。GitHub Release 的 APK 直链带两次跨域 302 与 `Content-Disposition: attachment`，部分 ROM 会过滤这类意图，导致系统默认浏览器（Chrome）被静默选中，目标浏览器根本不出现在候选里。这不是改错链路：安卓主路径就是 Kotlin `UpdateDialog.kt`（`DrawerView.kt` / `SettingsView.kt` → `shell.checkUpdate` → `UpdateDialog.show`），`app/src/update.js` 属桌面/本地页。
- **判据**：`test/guards/update-chooser.test.js` 钉住「立即更新」调 `openExternalChooser`、普通外链仍走 `openExternal`；`test/guards/update-link.test.js` 钉住弹窗显示 `info.url` 且有「复制链接」按钮写剪贴板。真机判据：弹窗能直接看到下载地址，点「复制链接」后到夸克粘贴能打开；chooser 候选里没有目标浏览器时仍有可用退路。
- **姿势**：不要写死任何浏览器包名，也不要把 chooser 当成唯一出路。更新弹窗必须同时摆出完整网址并给一键复制，用户可自己选浏览器打开。Kotlin 复制沿用 `CrashView.kt` 的 `ClipData.newPlainText` + `shell.flash` 写法，不新增 JNI 命令。

### 5.46 想把 resources.arsc 也压缩省 444 KB：Android 11+ 直接拒装

- **现象**：尝试把 `resources.arsc` 从 ZIP 存储改为 deflate（zlib 压缩后 544,560 → 100,452 B），`zipalign -p 4` 对齐并用同一把 keystore 签名后，`adb install -r` 报 `Failure [-124: Failed parse during installPackageLI: Targeting R+ (version 30 and above) requires the resources.arsc of installed APKs to be stored uncompressed and aligned on a 4-byte boundary]`。
- **根因**：Android 11（API 30）起，targetSdk ≥ 30 的 APK 强制要求 `resources.arsc` 未压缩且 4 字节对齐。本仓 targetSdk=37，这条是安装期硬校验，AGP 与编译器都不会替你绕过。
- **判据**：`unzip -lv` 看 `resources.arsc` 的 method 必须是 `Store`（0），且 offset 4 对齐；任何把它改成 deflate 的构建配置都会在真机安装时报 -124。
- **姿势**：别对 `resources.arsc` 开压缩。它那 544 KB 是合规底线，不是优化空间。要减包只能从 so（`jniLibs.useLegacyPackaging=true` 可压）、DEX（R8）与字体入手。参考：Stack Overflow 该错误码讨论与 Apktool issue #2922 均有真机复现。

### 5.47 表格折行按钮一点表格消失：重建视图 + wrap_content 父容器下的 MATCH_PARENT

- **现象**：4.0.11 给会话表格加「自动折行 / 横向滚动」切换后，点按钮文案变了，表格从屏幕上消失；再点切回，表格也不回来。模拟器 `uiautomator dump` 里只剩操作栏，TableLayout 节点没了或高度为 0。
- **根因**：两个问题叠在一起。① 切换用 `removeViewAt(index)` + `buildTableBody()` 重建表格；实时正文流式重绘会 `removeAllViews` 清空容器，旧 `tableHost` 引用失效，`indexOfChild` 返回 -1，`removeViewAt(-1)` 抛异常，只剩按钮文案更新。② 横滑态用 `HorizontalScrollView` 包 TableLayout，子表格没显式高度，HSV 默认给 `MATCH_PARENT`；父链是 `WRAP_CONTENT` 时测量规格为 `UNSPECIFIED`，`MATCH_PARENT` 高度算成 0。
- **判据**：`test/guards/table-viewer.test.js` 钉住切换时不出现 `removeViewAt` / 可变 `tableHost`，必须 `requestLayout` 且表格显式 `WRAP_CONTENT` 高度。模拟器判据：点「自动折行」→ 文案变「横向滚动」，TableLayout 仍在 UI 层级且高度非零；再点切回同样可见。
- **姿势**：视图建一次，切换只改 `TableRow.LayoutParams.weight` 并 `requestLayout`，不要销毁重建。横滑容器常驻，子表格显式 `WRAP_CONTENT` 高。`WRAP_CONTENT` 父容器下别指望 `MATCH_PARENT` 量出高度——这条在竖脊等多处已踩过，表格这里又踩一次。
- **复发（2026-12-06，方案 B 首次实现）**：横滑态把 `width=0` 且 `weight=0`，真机表格塌成一条竖线。两个坑：① 折行与横滑必须分别处理——折行态 `width=0 + weight>0`，横滑态 `width=WRAP_CONTENT + weight=0` 并把 `isStretchAllColumns=false`；不能统一写 `width=0`。② 列宽权重上限 3.5 太低，两列都被截顶时退化成均分，自适应失效；改成按字符宽除以 8 等比缩放，clamp 到 `0.5–6`。守卫 `table-viewer.test.js` 增加横滑态正宽度与权重缩放断言。判据：模拟器点「自动折行」→「横向滚动」，每列按内容宽度铺开且表格不塌；再点切回，短列窄、长列宽。
- **复发（2026-12-06，4.0.16 发版后用户实测）**：横滑态表格滚不动，抽屉先滑出来。根因：Activity 的 `dispatchTouchEvent` 在 ACTION_MOVE 判成横向就 `swipeTook=true` 并 `cancelWebViewTouch`，HorizontalScrollView 收不到 MOVE。姿势与图片条一致：横滚容器在 ACTION_DOWN 同步调 `shell.lockSwipe(true)`（MOVE 再报就晚），且只在横滑态锁、折行态放行。参数链 `renderInto → buildTable → onLockSwipe`，会话正文与历史正文两条路径都要传。守卫 `table-viewer.test.js` 钉住这条链。判据：横滑表格能左右滚，抽屉不动；折行态上下滚正文照常。

### 5.48 命令面板复用了加号面板的高度与三按钮，回到底部按钮还压在上面

- **现象**：2026-12-07 用户截图里，输入 `/` 拉起的命令窗口只露出搜索框与两三行，下面的图片/拍照/文件三颗按钮把列表挤没了；圆形的回到底部按钮还悬在消息区上方。命令窗口几乎看不见，三按钮与当前意图无关。
- **根因**：加号面板与 `/` 命令面板共用同一个 `NativeInlinePanel`，但 `openAttachSheet(query)` 从不区分触发方式：顶部三按钮总是传进去，高度下限固定 96dp，没有按屏幕可用空间放大。回到底部按钮的显隐只看 `stickToBottom`，与面板开合无关，所以面板展开时它仍可见。
- **判据**：`test/guards/native-command-panel.test.js` 钉住三条——layoutSheet 的 floor 参考 `available`、命令态传空 `topActions`、面板开合经 `syncInlineChrome` 把 `toBottomBtn` 设为 GONE。模拟器里点 `+` 三按钮照旧，输入 `/` 只列命令、面板高度约可用空间六成、回到底部按钮消失。
- **姿势**：同一块面板服务多个入口时，入口语义要显式传进面板配置，由配置决定哪些 chrome 出现；高度下限按可用空间取比例，不要写死 dp 值。浮层按钮的显隐要接面板开合回调，关闭后按业务状态恢复，别只在滚动回调里管。

### 5.49 影子条逐行对齐：两处 View 不在同一父容器，公式重算必漂移

- **现象**：2026-12-07 做「进行中会话影子条」时，抽屉进行中区的行高会被任务条与在跑子代理树撑大（带 4 行子树的会话行高 120dp，只带任务条的 38dp）。若影子条自己按 28+10+20×N 的公式重算一遍，子树数量一变就跟抽屉对不上；自滚偏移更是量不出来。
- **根因**：影子条挂在 `NativeShell.host` 的正文层，抽屉行在 `DrawerView` 自己的容器里，两者不在同一父坐标系。任何「各算一遍」的几何都会因子树撑高、自滚、主题重绘而漂移。这是铁律 3「一个事实只有一个家」在几何上的体现。
- **判据**：`test/guards/session-shadow-rail.test.js` 钉住四条——DrawerView 必须 `getLocationOnScreen` 量真实行框并发布 `ActiveRowGeometry`；SessionShadowView 不得出现 28f/38f/ACTIVE_DP 等行高常数；段集合读 `shell.activeSessions()`；applyShift 的 targets 含 shadowView。模拟器判据：抽屉打开后逐格与进行中行水平对齐，子树撑高与自滚都跟随。
- **复发（2026-12-07 模拟器实测）**：第一版在 `renderActive` 里用 `activeList.post { 量几何 }`，真机日志是 `listed=1 measured=1 @0/0`——`post` 跑在子 View 布局之前，`getLocationOnScreen` 与 `child.height` 都是 0，影子条退化成两段合并色块，跟进行中 4 行对不上。判据：几何日志里 height 必须 nonzero；守卫新增 `addOnLayoutChangeListener` + 下一帧 `activeList.post` 断言，并挡住滞后回调用旧列表覆盖新几何（`listed !== activeListed`）。
- **姿势**：几何只在一处量。DrawerView 在 `activeList.addOnLayoutChangeListener` 里再 `post` 到下一帧量每行屏幕 y 与高度，经 `ShellActions.publishActiveRowGeometry` 发布；影子条照抄这份屏幕坐标，用自身 `getLocationOnScreen` 相减求相对偏移（吃 translationX 后正好抵消）。进行中区 `activeScroll` 的滚动回调也必须重发几何：行 y 随滚动变，只在布局后量一次会滚动后错位。显隐收口在 `applyVisibility()`：竖屏 + 有段就画；抽屉发布空行时两份段都清，不回退自排段。Kotlin 编译时 `ActiveRowGeometry` 必须是 public（否则 public 接口暴露 internal 类型报错），递归 lambda 要显式标注 `Runnable` 类型。

### 5.50 网不稳时影子条残留并错位：集合开了离线例外，空几何又回退自排段

- **现象**：2026-12-11 用户截图里，抽屉「进行中」区整块消失，竖缝影子条还在，色段浮在没有对应行的位置。
- **根因**：两处叠加。① `shadowSessions()` 曾按 `includeOffline = true` 取集合，抽屉按滤离线的 `activeSessions()` 取，网断时两处集合分叉。② 抽屉发布 `emptyList()` 后，影子条清了 `geometry`，却由 `geometry.ifEmpty { selfGeometry }` 回退到按固定 108dp 顶部基准排出的段，于是不退场且位置错。
- **判据**：`test/guards/session-shadow-rail.test.js` 钉住集合同源、空发布同时清 `selfGeometry`、兜底从底边按抽屉常量反推；模拟器断网后条与抽屉同时消失，恢复后逐格对齐。
- **姿势**：一个集合只留一份判定，删掉 `shadowSessions` 与 `includeOffline` 重载。显隐与绘制共用 `effectiveRows()`，空发布让两份段都空。兜底段从底边反推：屏幕高减去导航栏、抽屉底栏 `FOOT_DP`、1dp 分隔线与 `ACTIVE_GAP_DP`，再按 `activeRowDp` 往上累加。抽屉 companion 常量改为包内可见，避免影子条复制数字。
