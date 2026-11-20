# 踩坑与改动检查清单

规则：**同一个坑踩到第二次，必须在这里加一条。** 每条写清四件事——现象、根因、怎么判断、正确姿势。

本文件初始化时从 README FAQ、本地联调与发版流程回填了一批已经踩过两次以上的坑；之后只增不减，除非某条被代码彻底消除（删掉时在提交信息里说明）。

## §1 构建与本地联调

### §1.1 改了 `client/`，页面一点变化都没有

- **现象**：源码改了、`dsh web` 也重启了，手机看到的还是旧界面。
- **根因**：DSH 加载的是打包产物 `client/client.js`，不是 `client/index.jsx`；忘了 `node client/build.mjs`。
- **判据**：页面引用的 `client.js?rev=<sha1前12位>` 与 `shasum -a 1 client/client.js | cut -c1-12` 不一致。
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

### §2.1 cloudflared 报 `error 1033` / 公网打不开，局域网正常

- **现象**：隧道进程在跑、URL 有了，但访问返回 1033 或超时。
- **根因**：本机代理 / VPN 的 TUN 或 `HTTP(S)_PROXY` 环境变量劫持了 cloudflared 到 Cloudflare 边缘的连接。
- **判据**：`env | grep -i proxy` 有值，或 VPN/TUN 正在接管全局流量；临时关掉后恢复。
- **姿势**：v2.11.1 起启动 cloudflared 时会剥离代理变量；仍有问题就关 TUN / 换网络，别去改隧道配置。

### §2.2 Linux 上一直下载 cloudflared 失败

- **现象**：设置页提示下载失败，公网入口起不来。
- **根因**：安装包只带部分平台二进制；Linux 自动下载依赖 GitHub / 镜像可达性。
- **判据**：`$DSH_HOME/dsh-pocket/bin/cloudflared` 不存在或不可执行。
- **姿势**：从官方 release 手动装，设置页填 `cloudflaredPath`（或设 `DSH_POCKET_CLOUDFLARED`）。

### §2.3 自建 relay 部署后 502 / 404，而不是 503

- **现象**：nginx 通了，但返回 502/404。
- **根因**：`server/` 与 `lib/relay-protocol.mjs` 的相对位置被破坏，relay 进程起不来；或 nginx upstream 端口不对。
- **判据**：`journalctl -u dsh-pocket-relay` 有 import 失败；Mac 未注册时正确行为应是 **503**。
- **姿势**：按 `server/README.md` 保持 `lib/` 与 `server/` 同级上传；先看 503 再看 502。

## §3 性能与连接

### §3.1 页面越用越卡，新请求一直排队

- **现象**：打开多个会话后，点按钮很久才响应，Network 里请求 pending。
- **根因**：DSH 每个会话一条 EventSource；HTTP/1.1 同域最多 6 条连接，长连接占满后普通请求排队。
- **判据**：Network 面板有 6 条 pending 的 `text/event-stream`，其余请求 stalled。
- **姿势**：确认 SSE 合流开启（`DSH_POCKET_SSE_MUX` 不为 `0`），页面应只有一条 `/__dsh-pocket/sse-mux` WS；详见 [启动慢与 SSE 合流](性能/2026-11-13-启动慢与SSE合流.md)。

### §3.2 通知有时弹两次 / 有时完全不弹

- **现象**：同一条任务完成，有时两条通知，有时没有。
- **根因**：页面通知与本机系统通知是两条通道，靠「15 秒 focus 心跳」「20 秒页面权限心跳」互斥；局域网 http 非安全上下文拿不到 Notification 权限。
- **判据**：看 `notify` 日志里选的通道；http 页面显示权限 denied。
- **姿势**：不要用「有页面在轮询」当「能弹通知」的判据；按 `lib/notify.mjs` 的 `PAGE_ALIVE_TTL_MS` 规则改。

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

### §4.7 嵌入模式的 iframe 里登录成功，还是绕回登录页

- **现象**：手机上开「嵌入模式」，在 iframe 的登录页输对密码，页面刷新一下又回到登录页；直连同一地址（不在 iframe 里）却正常。
- **根因**：面板页在 `tauri.localhost`，iframe 指向 `http://192.168.x.x:3081`，两者**跨站**，`SameSite=Lax` 的登录 cookie 不会被带上；改 `SameSite=None` 必须同时 `Secure`，局域网明文 http 会被 Chromium 直接拒收。这不是密码错，也不是插件鉴权坏。
- **判据**：DevTools 里 iframe 请求的 `Cookie` 头为空；`Set-Cookie` 带 `SameSite=Lax`（或 `None; Secure` 在 http 上被标黄/丢弃）；把同一页面用新标签直接打开（同站）就正常。
- **姿势**：不要试图在 http 局域网上调 cookie 属性。让面板与被嵌入的机器同 site：App 用 Rust 本机反代把两者都放到 `127.0.0.1` 的不同端口（IP 做 site 时端口不算），见 `app/src-tauri/src/embed_proxy.rs` 与 `docs/ARCHITECTURE.md` §3 app/；公网 https 线路不进 iframe 池，列表里标「嵌入不可用」。

### §4.8 Tauri 2 配置里写 `dangerousRemoteDomainIpcAccess` 直接启动失败

- **现象**：为了给 `http://127.0.0.1:<port>` 的面板页开 IPC，往 `tauri.conf.json` 的 `app.security` 里加 `dangerousRemoteDomainIpcAccess`，App 起不来（配置解析报 unknown field）。
- **根因**：那是 Tauri **v1** 的键；v2 的 `SecurityConfig` 用 `deny_unknown_fields`，且 v2 改成了「capability + remote URL 模式」。照 v1 文档抄必然踩。
- **判据**：`tauri-utils` 的 `SecurityConfig` 里没有该字段；错误信息是 `unknown field 'dangerousRemoteDomainIpcAccess'`。
- **姿势**：v2 用 `src-tauri/capabilities/*.json` 的 `remote: { urls: ["http://127.0.0.1:*"] }` + `local: false` + 显式 permissions，并且每个 App 命令要在 `src-tauri/permissions/*.toml` 里 `commands.allow` 列出（漏一个就那一块功能全瘫）；`test/guards/embed-proxy.test.js` 已锁住「能力只匹配 loopback」与「权限覆盖 generate_handler 全部命令」。

### §4.9 Windows 上打安卓包：符号链接被拒 + 打好的 APK 被清理脚本删掉

- **现象**：Windows 上 `npm run android` 走两步才死。第一步 `cargo: 无法将"cargo"项识别为...`（在 bash/PowerShell 的 PATH 里没有 `%USERPROFILE%\.cargo\bin`）。补上后第二步 `failed to build Android app: Failed to create a symbolic link ... Creation symbolic link is not allowed for this system.` 更糟的是：`tools/clean-build.mjs --collect` 随后仍跑完并 `removed app/src-tauri/gen/android/app/build (0.17 GB)`，刚打好的 APK 一起没了。
- **根因**：`tauri android build` 把 `target/<abi>/release/lib*.so` 符号链接进 `gen/android/app/src/main/jniLibs/<abi>/`，Windows 建符号链接要管理员权限或开发者模式。`clean-build.mjs --collect` 的白名单只认 `apk/universal/release/app-universal-release.apk`，`assembleArm64Release` 产出在 `apk/arm64/release/`，不在名单里被静默跳过，然后整个 `build/` 目录被删。
- **判据**：构建日志出现 `Creation symbolic link is not allowed`；`gradlew` 能编译 Kotlin 但卡在 rust 任务；`dist/` 里 APK 的 `LastWriteTime` 早于本轮构建时间。
- **姿势**：跳过 gradle 的 rust 任务，产物自己搬。
  ① `cargo build --release --target aarch64-linux-android --lib` 或先跑一次 `npm run android` 让它编出 `.so`；
  ② `Copy-Item app/src-tauri/target/aarch64-linux-android/release/libdsh_pocket_app_lib.so app/src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a/`；
  ③ 在 `app/src-tauri/gen/android` 跑 `.\gradlew.bat assembleArm64Release -x rustBuildArm64Release --console=plain`（`-x` 必须，否则 rust 任务会去 `require('.../src-tauri/tauri')` 报 MODULE_NOT_FOUND）；
  ④ **先** `Copy-Item .../apk/arm64/release/app-arm64-release.apk dist/dsh-pocket-android-arm64.apk`，**再**单独跑 `node tools/clean-build.mjs` 清理。顺序反了就要重打一遍（25 s，不致命但会白等）。
- **连带发现（比上面更坑）**：`test/guards/native-*.test.js` 那类「读源码断言字符串」的守卫，在 Kotlin **根本编译不过**时照样全绿。本轮 `DrawerView.kt:162` 把 `dp()`（Int）直接喂给 `Theme.rounded(radiusPx: Float, strokeDp: Float)`，守卫断言的正是同一行字符串，于是测试 560 条全绿、包一个都打不出来，靠真编译才暴露。姿势：动 Kotlin 必跑一次真编译 `.\gradlew.bat :app:compileArmReleaseKotlin`（**任务名带 ABI**，写 `compileReleaseKotlin` 会 `Ambiguous matches: compileArmReleaseKotlin / compileUniversalReleaseKotlin`）。另外两条本机前置：`JAVA_HOME=E:\android-dev\jdk-17.0.21.0.2+1`（`java` 不在 PATH），以及 `npm` 要在 PATH 里——`assembleRelease` 不带 ABI 时会去建 x86 / armv7，`BuildTask.kt` 用 `Command.create("npm", …)`，缺了就报 `A problem occurred starting process 'command 'npm.bat''`，`-x` 掉那些 `rustBuild*` 任务即可。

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

- **第三次（2026-11-14）**：长原因不挤地址了，但把 `ms` 放在第三列没锁 `white-space`——窄屏下「73 ms」被折到地址下面，用户原话「换行了 太丑了」。**判据**：`test/guards/foot-drawer.test.js` 断言 css 里不再有 `.line-tail`、`.line-ms` 必须 `white-space: nowrap`、`.line-note` 有 `grid-column: 2` 与 `color: var(--off)`。**姿势**：三列 = 「标签 / 地址 / 结果」，结果列只放短结论（`16 ms` / `通` / `不通`）且永不折行，地址列 `minmax(0,1fr)` 自己省略；长原因永远另起一行，不要塞回数据行里。内网、公网各一行，两条都要显示（只显示当前生效那条，用户会问「另一条呢」）。

### 5.5 工作区抽屉里一台电脑都没有会话（「这台电脑还没有会话」）

- **现象**：机器卡片显示已连上，点「工作区」抽屉里却只有机器名和「这台电脑还没有会话」；`curl 'http://127.0.0.1:3081/__dsh-pocket/sessions?token=<PIN>'` 回 200 但 `{"workspaces":[]}`。
- **根因**：`lib/sessions.mjs` 的 `hostSessionsSource(ctx)` 在插件 `apply` 期间就把 `ctx.sessionController` / `ctx.workspaceRegistry` 抓进闭包，而插件 `inject` 只声明了 `connection` / `webServer`——这两个服务当时根本没挂上，闭包里是 `undefined`，取数于是永远返回空（连工作区注册表也为空，这正是与「过滤规则把会话藏了」区分开的关键判据）。
- **判据**：端点 200 且 `workspaces` 为空数组 → 服务没解析到；若 `workspaces` 有值而 `sessions` 为空，才去看归档/空会话/子代理的过滤规则。
- **姿势**：宿主服务一律**按需解析**（`ctx.get(name)`，老宿主退回 `ctx[name]`），不要在 `apply` 阶段留引用；`test/sessions-source.test.js` 里有「服务晚于 apply 挂上也能取到」的用例守着。

### 5.7 页面停在空态，点哪都没反应（启动期 ReferenceError）

**现象**：App 打开就停在「还没有打开的会话 / 选择电脑」，点按钮、滑手势全无反应，像整个页面死了，但顶栏和布局都正常渲染。

**根因**：`app/src/main.js` 里把 `platformClass()` 写进了 `renderDrawer()` 的函数体，而设置页卡片 `buildCard()` 在启动时的 `render()` 里就要调用它 → 模块求值阶段抛 `ReferenceError: platformClass is not defined`。`await refresh()` 因此 reject，它之后的代码（事件监听、按钮绑定、`pocket://sessions` 订阅）一条都没执行，页面只剩静态 HTML。

**判据/姿势**：桌面浏览器打开 `app/index.html`（或临时桩掉 `window.__TAURI__`）就能在 console 看到那条 ReferenceError；启动路径上的辅助函数一律放模块顶层，别缩在渲染函数里。守卫 `test/guards/mobile-ia.test.js` 里有一条断言钉住 `platformClass` 必须是模块级定义。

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

- **二次复发（2026-11-20 17:54，同日再崩一次）**：上一轮只给 `ctx.get(name)` 包了 try/catch，回退那行 `service.mjs:22` 的 `ctx?.[name]` 仍是裸属性访问——**cordis ctx 是 Proxy，属性访问与 get() 一样抛 inject 错**（堆栈 `service.mjs:22` → `history.mjs:144` → `proxy.mjs:1516`，`crash-2026-11-20T17-54-06-516Z-host.log`）。**根因是测试形状失真**：最初 `test/native-inject.test.js` 的假 ctx 只在 `get()` 上抛、属性访问能返回 undefined，于是回退那行成了漏网之鱼。**判据/姿势**：① 假 ctx 必须做成真 Proxy（`cordisLikeCtx()`）——`get()` 与**任意属性访问**都抛 inject 错，只模拟一半等于没测；② `serviceOf` 的两道取值（get 与属性访问）**各自**都要 try/catch，缺一仍崩；③ 单点修复后必须全量跑同族端点，不能只跑改过的那个。

### 5.19 横屏：抽屉一参与视口宽度，页面就重排成白洞；抽屉要覆盖在正文上

- **现象 A（0.3.104 前）**：横屏写 `width=1280` + 算出来的 `initial-scale` 指望缩放把 1280 CSS 塞进可用宽度，结果左侧黑带、抽屉打开时正文整块被推出屏幕、切回竖屏留一条被裁的侧栏残片。
- **现象 B（0.3.114）**：把可用宽度拼进 `meta[viewport]` 的 `width` 后，878 CSS 宽的横屏设备抽屉一开，抽屉与正文之间露出一条约 320 CSS 宽的**纯白带**（抽屉关着没有）；640 CSS 宽设备因 `coerceAtLeast(320f)` 兜底恰好互补，掩盖了问题。
- **现象 C（0.3.117，真机 m02204）**：改成物理收窄 WebView 宽度后，横屏左侧出现约 30–40% 宽的**纯白空洞**，正文被挤成右侧窄列，抽屉展开时同样留浅色空带；比 0.3.114 更坏。
- **现象 D（0.3.119，真机 m02419，横竖屏都可能）**：屏幕最左约 320 CSS px 纯背景色、宽度恰好等于抽屉宽；其后是页面侧栏与正文。原生抽屉开合都不改变这条空白（关掉抽屉也留着）。
- **现象 E（0.3.127，真机 m02932，横屏转进去就有）**：页面只占屏幕左侧约四成，右侧约六成是**一片均匀的窗口底色**（不是页面背景，比页面底色更亮、带内无任何像素低于 248）；页面自己的滚动条出现在四成处，说明文档宽度就只有那么宽。原生竖轨仍在屏幕最右缘，与页面之间隔着一整片空。
- **根因**：五条。① Android WebView 对**页面加载后动态改出来的 `<meta viewport>` 一律不重新应用**（`initial-scale` 与 `width` 都不算），所以靠 meta 缩视口无效；② **抽屉一参与视口宽度，DSH 页面就得重排**，而布局模式只按方向判（`syncLand` 里 `matchMedia('(orientation: landscape)')` → `?dsh-layout=desktop`），窄视口里的电脑版布局把正文推到右侧、左边留白；③ 页面注入脚本 `syncLand` 监听 `resize`，视口一变就把 meta 抢回 `width=1280`，与壳互相打架；④ 页面立面自己那套「停靠让位」还活着：转入横屏时 `syncLandDock` 调 `openDrawer()` → `html.pd-dock` → 页面骨架 `padding-left:var(--pd-w)`（`min(80vw,320px)`），而原生壳已经把 `#__pocket_drawer` 设成 `display:none` 另画覆盖层，那条内边距就是纯空白；原生壳开关抽屉只调 `__pocketDrawer.sync()`，**不摘 `pd-dock`**，空白于是永久留在页面上；⑤ 转屏之后 WebView 停在**旧方向的宽度**上：实测那一刻祖先链（`ContentFrameLayout` → `DecorView`）都已是整窗 3840，症结在 WebView 自己——**把 `layoutParams.width` 写回同一个值不会触发一次尺寸变化**，`wv.width` 便一直留着竖屏那一版（2160），右边那截没人画——这正是现象 E。
- **判据**：横屏模拟器（MuMu `wm density 450` → 853 CSS，或 526 → 730 CSS）打开抽屉：抽屉覆盖在正文之上（0–约 1200px 奶油色 236），其后整屏被压暗到约 142（`#66000000` 叠在 236 上 = 236×0.6），纯白段点数 **0**；关掉抽屉后正文铺满全宽、无空带。`logcat` 里 `rail: setMargin 请求 left=0 right=90 width=3750 当前 width=… 窗口宽=3840`（density 450；right 只等于竖轨 32dp，不含抽屉），**width 恒等于「窗口宽 − 竖轨」**；若同一个 `right` 下 width 明显小于该值，就是现象 E。转屏路径（竖屏 → 横屏）要单独验：`logcat` 里 `rail: 应用后 … wv宽=2055` 之后必须能追到 `rail: setMargin 请求 … 窗口宽=3840` 且 `wv.width` 最终 3735，否则自愈没生效。
- **姿势**：① 横屏抽屉走**覆盖式**——抽屉是浮层，背景压一层 `#66000000` scrim，正文**不缩宽、不平移**（`NativeShell.applyShift` 横屏分支只做 `setMargin(0, railPx(), 0L)`）；视口宽度只让竖轨，抽屉开合不改变布局宽度，页面因此不重排；② `setMargin` 写的是 `layoutParams.width`；宿主每轮布局的重置由 `attachWebView` 里既有的 `addOnLayoutChangeListener` 重放 `applyRailSpace→applyShift` 兜住；③ meta 横竖屏都只写 `width=device-width, initial-scale=1`，不拼任何数字宽度；④ 壳在页面里立 `window.__pocketNativeViewport=1`、`documentElement[data-pocket-native=1]`，注入脚本 `syncLand` 据此跳过 meta 抢写、CSS 的 `width:calc(100vw - var(--bar-rail))` 双扣规则据此豁免；⑤ 不调页面闭包里的 `syncLand()`（远程页上全局取不到，原地切会话 / 导航赶在文档就绪前都会等空）；⑥ 防重复注入的短路（`lastViewportKey`）要跟 URL 绑定，否则本地页 → 远程页导航之后新文档永远等不到注入；⑦ 切换视口形态时清一次 `window.scrollX`，否则上一份视口的横向滚动位置会被浏览器保留，切回来只看得到页面中间一段；⑧ 原生壳接管时页面立面**不许再让位**：`docked = isLand() && !nativeShell()`（`nativeShell()` 读 `data-pocket-native`，横竖屏都打），移动端 CSS 再把 `html.pd-dock` 下两条 `padding-left` 归零，`__pocketDrawer.sync()` 里顺手摘掉遗留的 `pd-dock`/`pd-open`——三层任缺一层，转屏后就会留一条等于抽屉宽的空白；⑨ 宽度基准只认**窗口实宽**（`windowWidthPx()` 取 `decorView.width`，取不到才回落 `displayMetrics.widthPixels`），**不许读父容器**——转屏那一轮父容器宽度还是旧的；⑩ 短路条件不许只比 `layoutParams.width`（宿主回填过旧宽度后它会一直「等于目标」，再算也进不来），要跟 `wv.width` 实宽比；⑪ 落位后 250 ms 再核对一次（`healRailWidth`，最多 4 轮）：`wv.width` 与「窗口宽 − 竖轨」差超过 2 px 就重算，放弃时打一条 `rail: 自愈 4 轮后仍是 …`；⑫ 核对里必须**先把宽度顶掉 1 px 再写回目标值**——只写同一个宽度不会触发布局，实测连续写 4 轮 `wv.width` 一动不动（2055），顶 1 px 之后下一轮立刻变成 3735；祖先链不用动，实测它们本来就是整窗宽。

### 5.20 发布脚本把上一版安装包当成新版传上去

- **现象**：`0.3.97` 打完包、`clean-build --collect` 也打印 `collected dsh-pocket-windows-x64-setup.exe`，但 `dist/` 里那个 exe 的字节数与修改时间跟上一版 `0.3.96` 一模一样。
- **根因**：`tools/clean-build.mjs` 用 `readdirSync(nsisDir).find(f => f.endsWith('.exe'))` 取安装包，而 NSIS 输出目录会攒下历史版本（`DSH Pocket_0.3.96_x64-setup.exe` 与 `0.3.97` 并存），按目录序返回时先命中旧的那个。tauri 不会清理旧包。
- **判据**：`dist/` 里 exe 的 `LastWriteTime` 应晚于本次打包开始时间；或直接看脚本打印的文件名与版本号对得上。
- **姿势**：取 `*.exe` 时按 `statSync().mtimeMs` 倒序取最新，并把命中的文件名打进日志（`collected … (DSH Pocket_0.3.97_x64-setup.exe)`）——只打印固定别名的话，选错了也看不出来。

### 5.21 上游 keep-alive 池里的半死连接让转发永久挂住，中转 30 秒后报 `relay error: upstream timeout`

- **现象**：手机连本机的公网中转页，正文只有一行 `relay error: upstream timeout`；在 App 里点切到本机也切不过去（画面停在另一台设备）。`curl https://<slug>.dsh-pocket.chonghuo.vip:8443/?token=<公网 PIN>` 精确复现：**30.056 s、HTTP 502、body 30 字节**。
- **根因**：代理到上游 `dsh web` 的 keep-alive 池（`lib/proxy.mjs:1069` `upstreamAgent`）里留着对端已静默关闭的 socket。复用它的请求永远等不到响应头，而 `:1332` 这个唯一转发点**原本没有任何响应头超时**（`:1576` 只处理 `error`），于是一路挂到 relay 自己的 `UPSTREAM_HEADER_TIMEOUT_MS = 30_000`（`lib/relay-client.mjs:41`）才被掐断，回的就是那行 `relay error: upstream timeout`（`:497` → `server/relay.mjs:648`）。迷惑点在于**认证失败（错 PIN）永远是 200 登录页、几毫秒返回，认证成功一进转发就挂**——很容易被误读成「公网 Host 分支坏了」或「手机选错了设备」。
- **判据**：`curl --noproxy '*' -H "Host: 192.168.1.37:3081" "http://192.168.1.37:3081/?token=<局域网 PIN>"` 挂住 ≥8 s；而 `POST /pocket-login` 用同一个 PIN 是 302 / 3 ms；带着登录返回的 `dsh_pocket_token` 再 `GET /` 又挂住。受控探针（全新 agent 池 + 真上游 52071）全部 2–17 ms 正常 → 排除代理逻辑与上游，锁定运行态连接池。
- **姿势**：① 转发处加 `upstreamHeaderTimeoutMs`（默认 8000），超时先 `dropIdleUpstreamSockets()` 清空同源空闲 socket 再 `proxyReq.destroy()`；② 只对无 body 的 `GET` / `HEAD` 重发一次（`req` 流已消费，重放 POST body 会发出空体）；③ 重发仍失败立刻 502 并带 `x-dsh-pocket-upstream-header-timeout: 1`，别让调用方自己超时；④ 探测脚本不要写成 `Start-Process curl.exe -ArgumentList '...'`——含空格的 `-w` 值会被拆成多个参数、`%{time_total}` 变成 URL，请求跑到公网 nginx 回 400，整组测试作废。

### 5.22 这台机器上 `npm run android` 打不出包（四个连环卡点）

- **现象**：`app` 里 `npm run android` 连续失败四次，报错依次是 `构建缺少 VITE_UPDATE_URL`、`Failed to create a symbolic link … not allowed for this system`、`'npm' 不是内部或外部命令`（gradle 的 `rustBuild*` 任务里）、`Failed to create MD5 hash for … baseline-prof.txt (系统找不到指定的文件)`。
- **根因**：① `app/vite.config.mjs:21` 强制要求 `VITE_UPDATE_URL`，而 `app/.env` 在仓库里不存在（被 .gitignore 排除），clone 后直接构建必失败；② 本机 `Administrator` 不在管理员组、Windows 开发者模式未开，Gradle 解压 AAR 时要建符号链接就被拒；③ Tauri 的 `BuildTask.kt:26` 用 `Command.create("npm", …)`，Windows 上只有 `npm.cmd`；④ AGP 9.3.1 + Gradle 9.6.1 的 `expandUniversalReleaseArtProfileWildcards` 要求 `app/src/main/baselineProfiles/baseline-prof.txt` 存在，即使没配 baselineProfile 也要。
- **判据**：`cd app/src-tauri/gen/android && .\gradlew.bat assembleUniversalRelease -x rustBuild* --no-daemon` 打出 APK；产物 `app/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk` 的 `LastWriteTime` 晚于本次开始时间。
- **姿势**：① `app/.env` 写 `VITE_UPDATE_URL=https://dsh-pocket.chonghuo.vip/update.json`（正式站确实有这个清单，见 `tools/deploy-server/nginx.conf` 的 `location = /update.json`）；② 用 `-x rustBuildArm64Release -x rustBuildUniversalRelease -x rustBuildArmRelease -x rustBuildX86Release -x rustBuildX86_64Release` 跳过调 npm 的 rust 任务，Rust 侧先单独 `cargo build --release --target aarch64-linux-android`；③ 手写一个空 `baseline-prof.txt`；④ 手工把 `app/dist/*` 拷进 `gen/android/app/src/main/assets`、把 `libdsh_pocket_app_lib.so` 拷进 `jniLibs/arm64-v8a/` 之后再跑 gradle。`gen/` 里这三样（assets、jniLibs、baselineProfiles）都是手工 stage 的，`preandroid`（`tools/patch-android-gradle.mjs` 重铺）会把它们冲掉，长期应写进那个脚本。

### 5.23 改了插件代码，真机上那个功能就是不出现（宿主进程加载的是旧插件模块）

- **现象**：抽屉「进行中」行的任务进度条在 0.3.105 真机上一次都没画出来，会话行与底栏都是空的；同一时刻 `/__dsh-pocket/sessions` 的行对象里也没有 `tasks` 字段。
- **根因**：`lib/sessions.mjs` 的 `listTasks` 是当天 21:12 才写进磁盘的，而宿主进程（DeepSeek Harness 桌面端，pid 48884）19:56 就启动了，插件 ESM 模块在启动时已加载进内存。`~/.dsh/profiles/desktop/node_modules/dsh-pocket` 虽然是指向源码的软链，**改磁盘文件不会热替换已加载的模块实例**。于是插件跑的是旧 `rowOf`，行对象天然没有 `tasks`，原生侧 `session.tasks == null` 就不画条——看起来像原生写错了。
- **判据**：`ps -o lstart= -p <宿主pid>` 早于 `stat -f %Sm lib/sessions.mjs`；且此时会话端点的行里缺新字段。软链 `readlink -f` 指向源码**不能**证明运行态是新的。
- **姿势**：① 判断「新代码生效没有」先比宿主启动时间与文件 mtime，别先怀疑原生；② 改 `lib/**` 或 `client/**` 之后必须重启宿主——`npm run check` 与 `cargo test` 都碰不到运行态；③ 别拿端点 401 当链路故障，`x-dsh-pocket-app` 与 `?token=` 都可能被拒，那只说明取不到读数；④ 与 §5.18 同族：客户端的 rev 缓存、服务端的模块加载，两处都能让「改完看不见」。

### 5.24 抽屉跟手「发涩、拖到一半拖不动、松手往回跑」（拿被推开的坐标系量位移）

- **现象**：0.3.105 与 0.3.106 真机上都报「左右面板拖拽打架」；右面板更明显，拖到一半就停住，松手回弹。左边看着像跟不上手指。
- **根因**：`NativeShell.dragBy` 每帧调 `pushDrawer(px + width)`，`applyShift` 把 `webView.translationX` 设成 `leftPx - rightPx`——正文（含 WebView）跟着抽屉一起被推开。注入脚本却用 `ev.touches[0].clientX` 求位移，而 `clientX` 是**视图内坐标**，视图一平移，同一根手指对应的 `clientX` 就反向缩水。设手指走 `F`、已推开 `s`，页面读到 `dx = F − s`，面板跟到 `s = F/2`：跟手只剩一半速度。右面板宽 320dp，要拖到 640dp 才够 1/3 阈值，屏幕没那么宽，于是「拖到一定程度就拖不动」，松手回弹。
- **判据**：把 `dx` 临时改成 `screenX` 之差即恢复 1:1；或拖动时用 `adb shell input swipe` 走固定像素，面板位移恰好是一半。
- **姿势**：① 跟手位移一律取 `screenX/screenY`（屏幕绝对坐标），`clientX/clientY` 只在视图不动的前提下才等价；② 凡是「一边动、另一边跟着平移」的布局，都别用视口坐标算反馈量——这类正反馈在真机上表现为发涩，在代码里看不出来；③ 与 §5.23 一样属于「代码看起来对、真机手感不对」那一族，改完必须真机滑一遍，`cargo test` 断言不了手感。

### 5.25 左右面板「打架」：改到同一套也不够，判定必须搬到 Activity 那一层

**现象**：往右拉左抽屉、往左拉右面板时，两块板一起动、或一块动了另一块回弹；右侧拖到一半拖不动、松手往回跑。

**根因**：手势判定写在注入到页面的 JS 里，页面又活在 WebView 里。两件事同时不成立——① 页面看不到壳绕过它直接开关面板（底栏 ☰、左缘接管条、返回键、原生互斥），两份开合状态一岔开，方向判断就错；② 拖动期正文被壳平移（`applyShift`），页面量到的客户端坐标随之缩水，手指走一份只读到半份。第一版还左右各写一套 `touchstart/touchmove/touchend`，互斥全靠人写 if，漏一条就是两块板一起动。

**判据**：面板露出一半时松手，露出的那块回弹、另一块不能跟着动；手指滑 100px，面板位移就是 100px。代码里读 `dispatchTouchEvent` 是否在，`REMOTE_FACADE_JS` 里是否还有算面板位移的活监听。

**姿势**：① 判定与跟手放到 `MainActivity.dispatchTouchEvent`，用 `rawX`（屏幕绝对坐标）算位移，`ACTION_DOWN` 先透传、判成横向才接管并给 WebView 补 `ACTION_CANCEL`；② 出哪块板由「已露出的像素量」定，不用布尔推；③ 页面侧在有原生接管时（`NATIVE_PANELS`）把那套监听整体关掉，只留「这一指落在横向可滚元素里」的上报，且必须在 `ACTION_DOWN` 同步报——晚一帧壳已经吃掉了；④ 落在已开面板自身、多指、可横滚元素这三种不接管，否则面板里滚不动、缩放打架、表格拖不动。

**复发（0.3.109 之后）**：搬到原生后手感对了，但出现「滑一阵忽然整屏不响应，左右多滑几次又自己好」。根因是**跨手势残留的锁**：`lockSwipe` 只由页面上报来复位，而落在原生顶/底栏或面板上的起手页面根本收不到 `touchstart`，锁就一直是 true。姿势补两条——⑤ 锁横滑做成一次性：`ACTION_DOWN` 在把事件交给 WebView **之前**复位（页面在 `super` 分发里才上报），`ACTION_UP`/`ACTION_CANCEL` 再复位一次；⑥ 起手按面板真实 `translationX` 对齐一次露出量与开合（`syncPanelVisibility`），动画被打断或分支中途 `return` 造成的错位由下一次起手自愈，不靠人记得去重置。判据：连续滑 20 次不应出现一次「滑了没反应」。

### 5.26 源码字符串守卫的字面量跟着实现签名漂移，改一处红一片

**现象**：改了一个 Kotlin 函数签名（或多加一个 `.toFloat()`），`npm run check` 立刻红，报的却是 `test/guards/native-*.test.js` 里「点过的终态会话要能降回 IDLE」「点进行中区那行要记 ack」这类行为断言。看着像功能坏了，实际功能是对的。

**根因**：`test/guards/native-*.test.js` 用「读源码 + 正则/`includes` 匹配字符串」来钉原生行为。断言里写的是调用的**字面形状**（`wasActioned(session.id)`、`Theme.rounded(p.clayWash, dp(ACTIVE_RADIUS_DP), ...)`），实现一变（参数从 1 个变 2 个、`dp()` 后面补 `.toFloat()`），字面量对不上就红——红的不是行为，是拼写。

**判据**：失败信息是 `AssertionError: <中文行为描述>` 且报在 `test/guards/native-*.test.js`，同时肉眼看实现里的行为仍成立；`grep` 到断言里的调用写法与实现里的调用写法不一致，就是这一类。

**姿势**：① 断言钉行为语义，不钉实现的字面形状；真有签名变化时，改断言去匹配**真实调用**（`shell.includes('wasActioned(session.id, session.updatedAt)')`），绝不为迁就断言把实现退回错的样子——`updatedAt` 是「新一轮作废旧 ack」的依据，退掉就是功能退化；② 守卫绿不等于能编译（见 §5.1 那条「Kotlin 编译不过守卫照样绿」），动了原生必须两道都跑：`node --test test/guards/native-*.test.js` 加 `:app:compileArmDebugKotlin`；③ 编译报 `Argument type mismatch: actual type is 'SessionRow', but 'String' was expected` 时，先 `grep -n 'wasActioned\|markActioned'` 全文件扫一遍调用点，签名一改往往漏一处（本轮就漏在 `renderActive` 的过滤条件里）。

**复发（2026-11-17，第二次）**：第一次是 `Theme.rounded` 的 `radiusPx: Float` 要求补 `.toFloat()`，第二次是 `wasActioned` / `markActioned` 从收 `SessionRow` 改成收 `(sessionId, stamp)`。两次都是实现先改、守卫后红，解法都是「让断言跟上真实调用」。

### 4.10 工作区 `.git` 只剩 objects/refs 时，仓库是「可修」不是「没了」

> 复发 ×2（2026-11-17 两次，同一天内）。第二次的现实后果：本机唯一一份未提交改动（0.3.119 左侧白条修复）差点随 `reset --hard` 丢光。**先备份工作区改动，再修仓库**是第二次才补上的顺序，见第 5 条。

**现象**：`git status` 报 `fatal: not a git repository`，但 `.git/objects` 与 `.git/refs` 都在。

**根因**：`.git` 顶层缺 `HEAD`、`config`、`index`。三者任一缺失，Git 就不认这个目录是仓库，报错看起来像整个仓库被删。

**判据与姿势**：
1. 先看 `.git` 顶层：只剩 `objects`、`refs`、`packed-refs`、`ORIG_HEAD` 就是这种情况，**对象库完好，别重新 clone**。
2. 复制 `.git` 到临时目录，补一个 `HEAD`（`ref: refs/heads/main`）和最小 `config`（`[core]` + `[remote "origin"]`），就能读历史，确认 `refs/heads/main` 指向的提交仍在。
3. 确认无误后回写真实目录：`HEAD`、`config`（origin/镜像两个 remote + `user.name`/`user.email`，缺身份会 `unable to auto-detect email address`），再 `git reset --quiet` 重建 `index`。`git status` 恢复成「只有真实改动」即修好。
4. `tools/publish-update.json`、`~/.dsh/pocket-app.keystore` 这类被 `.gitignore` 的本地文件不会随仓库恢复，逐项重建。
5. **修仓库之前先把工作区里未提交的文件抄到 `.tmp/preserve/`**（这次是 `app/src-tauri/src/lib.rs`、`app/src-tauri/android/native/NativeShell.kt`、新增守卫、`docs/CHANGE_CHECKLIST-PITFALLS.md`、四个版本文件）。重建仓库的 `git reset --hard origin/main` 会把工作区按远端覆盖，没抄出来的改动直接消失。
6. 恢复备份时逐文件比 `git diff --no-index` 再看能不能整文件覆盖：远端可能已在你缺失的这段时间里改了同名文件（这次远端把 `NativeShell.kt` 加了 `activeSessions()` 与 `renderActive`，整文件覆盖会把它删掉）。差异只有自己那几处时才整文件覆盖，双方都动过就按 hunk 手抄。

### 5.27 本机回环中继把 `Host: 127.0.0.1` 透传给上游，等于给电脑侧开了免登录入口

**现象**：手机上页面经本机中继（`app/src-tauri/android/native/LineRelay.kt`）访问电脑，登录状态时有时无；有条线路永远进得去，有条线路一直 401。把中继换成直连，两条都正常。

**根因**：电脑侧按 **Host** 判来源（`lib/proxy.mjs` 的 `classifyHost` / `policyHost`），`127.0.0.1` 与 `localhost` 被判成 loopback，落在「本机访问免密」那一支。中继自己监听 127.0.0.1，如果请求头原样透传，上游看到的就是 loopback——于是这条路径既是**绕过**（本该要密码的线不问了），也解释了「换线后有的 401 有的不 401」：401 的那条走了带 token 的 cookie 校验，免密的那条根本没校验。

**判据与姿势**：
1. 中继改写请求头时必须把 `Host` 写成**上游自己的** `host[:port]`（`LineRelay.rewriteRequest` 里那条 `"host" ->`）。判据：上游日志里看到的是 `192.168.x.x:3081` / `<slug>.dsh-pocket.chonghuo.vip:8443`，不是 `127.0.0.1:<中继端口>`。
2. 顺带补两样：每请求重写 `token=<当前线路的密码>`（换线后旧 cookie 已作废），以及把上游响应里指向自己绝对地址的 `Location` 改回相对路径（否则浏览器一离开回环口，页面又绑死在当前线路上）。
3. 这条坑与 `docs/待办.md` 里那条「Host 头伪造绕过公网密码」是同一个机制的第二次出现：那边是**客户端**伪造 Host，这边是**自己的中继**无意中伪造。测 Host 相关的逻辑时先问一句「这次请求的 Host 是谁写的」。

### 5.30 中继给每个请求都补 `?token=`，上游的「种 cookie + 302」永远收敛不了

- 现象：页面停在 `http://127.0.0.1:47821/` 时报 `net::ERR_TOO_MANY_REDIRECTS`，整页白屏。
- 根因：`lib/proxy.mjs` 对带 `?token=` 的请求先种 cookie 再 302 到干净地址（`maybeSeedAuthCookie` + 302）。`LineRelay.withToken()` 无条件把 token 补回每个请求，302 后又被补一次，循环到浏览器放弃。
- 判据：① 中继只在请求**没有** `dsh_pocket_token` cookie 时才补 token，有 cookie 时反而把 token 摘掉；② 换线时由 `LineRelay.resetTokenCookie()` **删掉**这个 cookie（`Max-Age=0`），下一次请求重新走 `?token=` 让上游自己种；③ 守卫 `test/guards/line-relay-port.test.js` 断言 `withToken(path, token, hasCookie)` 与 cookie 名和 `lib/proxy.mjs` 的 `TOKEN_COOKIE` 一致。
- **复发形态（2026-11-18，同一个坑的第二种写法）**：为了「换线不用再跳一次」，我写了 `seedTokenCookie(t)` 把**明文 PIN** 直接塞进 cookie。但上游 cookie 里存的是 `cookieFor(token, sessionKey)` = `sha256(口令:sessionKey)`（`lib/proxy.mjs:366`），`authCheck` 只拿哈希比对，明文永远对不上——每个请求都算一次失败，页面停在 DSH Pocket 登录页并显示「尝试次数过多，请 60 秒后再试」。判据：读到的是登录页而不是 401 页、诊断面板「页面地址」已经是 `127.0.0.1:<port>`；姿势：**不要自己造这个 cookie**，只删不写，让 `?token=` 那条路去种。
- 同批还补了一条缓存侧的同型隐患：`PluginCache` 命中前必须核对条目格式（`v2`）与记录字节数，老版本或半截条目一律删掉重下——半个 bundle 被当成命中，页面就是白屏，界面上看不出任何原因。

### 5.31 旧 Android WebView 缺 ES2022–ES2024 的 API，DSH 页面在 boot 阶段就崩

- 现象：手机上（真机与 MuMu 模拟器都一样）点会话后顶栏标题变了、WebView 正文停在 hero「选择一个工作区」，点工作区也一直「正在加载工作区」。**浏览器控制台看不到任何报错**——因为页面根本没起来，报错死在原生壳的 WebView 里。
- 根因：Android System WebView 版本跟着系统走，国产机与模拟器常年停在 Chrome 9x–10x。DSH 客户端用到 `Promise.withResolvers`（Chrome 119+）、`Array.prototype.toSorted/toReversed/toSpliced/with`（110+）、`Array.prototype.findLast`（97+）、`Object.groupBy`/`Map.groupBy`（117+）、`AbortSignal.prototype.throwIfAborted`（112+）——缺任意一个，页面主脚本第一行就抛 `TypeError: xxx is not a function`，后面的插件都注册不上。
- 判据（真机 logcat 的 `[WEB]` 行，靠 `lib/proxy.mjs` 的 `WEB_ERROR_CAPTURE` 抓）：
  - `Uncaught TypeError: Promise.withResolvers is not a function @ http://127.0.0.1:47821/:344`
  - `unhandledrejection TypeError: rows.toSorted is not a function`
  - `Uncaught TypeError: e is not iterable`（插件 combo 包，前面某个 API 缺失导致构造参数是 undefined）
- 姿势：**不要按「某个 API 缺」一个个补**，一次把 ES2022–ES2024 里 DSH 用到的整组补进 `lib/proxy.mjs` 的 `RANDOM_UUID_POLYFILL`（代理注入每个 HTML 的 `<head>`，页面自己的脚本之前执行）；`app/src-tauri/src/lib.rs` 的 `WEBVIEW_POLYFILL_JS` 只作兜底（页面可能命中 WebView 缓存、没经过代理）。补丁只在 `=== undefined` 时安装，原生有就不覆盖。
- 排障顺序：先用「诊断日志 → 网页错误」按钮看 `[WEB]` 行，再猜；没有这层捕获就只能看到「白屏/不动」，猜不出来。守卫 `test/polyfill.test.js` 逐个 API 在删掉原生的上下文里跑一遍，断言行为而不只是字符串存在。

### 5.32 中继把 `Connection: Upgrade` 改写成 `keep-alive`，WebSocket 永远建不起来

- 现象：页面能正常加载、静态资源也下得来（HTTP 全通），但点工作区一直显示「正在加载工作区…」，点会话也打不开。诊断面板速率有几 KB/s 的 HTTP 往返，看不出断。
- 根因：`LineRelay.rewriteRequest` 为保活把所有 `connection` 头统一改写成 `keep-alive`。WebSocket 的握手靠 `Connection: Upgrade` + `Upgrade: websocket`，被改写后上游按普通请求处理，永远不回 `101`，浏览器就一直等——HTTP 能通、WS 全废，表现成「页面活着但什么都不工作」。
- 判据：① `rewriteRequest` 遇到 `connection` 里带 `upgrade` 时必须原样透传那一行，只有普通请求才补 `keep-alive`；② 守卫 `test/guards/line-relay.test.js` 的「中继转发 WebSocket 升级请求时必须原样保留 Connection: Upgrade」；③ 排障顺序：HTTP 通但功能全废，先怀疑握手头被改写，别先怀疑证书或路由。
### 5.33 用 `uiWorkspace.connectWorkspace` 去「把工作区连上」，结果它新建了一条空会话

现象：跨电脑/跨工作区点会话，抽屉里冒出一条标题就是 `session-<uuid>` 的空条目；点开会话落到首页或空页面。诊断日志里有 `sessions.retain: unknown session`、`cannot get required service "remote" in inactive context`。

根因：`uiWorkspace.connectWorkspace(workspaceId)` 的语义是「在这个工作区**新建**一条空白会话」，不是「加载这个工作区的会话目录」。DSH 的 `sessions.retain` 只在本机会话目录里查，目录没拉到就判未知会话。

判据/姿势：要让某条会话能被 `openSession` 打开，先把目录拉新——`sessions.refresh()`（`dsh-api-session-controller` 的 `refreshList`，复用 in-flight 拉取），再 `openSession`。不要在开会话的路径上调 `connectWorkspace`。同一条链上壳侧要 300ms 重试到目录就绪（页面重载后插件包要十几秒才跑完）。


### 5.34 导航前后关掉 Chrome 预开的空闲连接，页面报 `net::ERR_EMPTY_RESPONSE`（两次复发）

现象：点任何会话都停在 WebView 的「网页无法打开 / 位于 `http://127.0.0.1:47821/?token=…&dsh-pocket-nav=…&dsh-pocket-pending=…` 的网页无法加载，因为：`net::ERR_EMPTY_RESPONSE`」。用 `adb shell curl` 请求同一个 URL 却正常返回 200 过渡页，`pocket-log.txt` 里也只有过渡页那次 `[nav] ← 200 handshake=transition`，后续 hop 请求根本没出现。

- 第一次（0.3.186）：任何会话都打不开。
- 复发标记（2026-11-20，0.3.194）：用户报「早上打开 APP 就变成这样，去电脑端发一条消息又恢复」，非休眠、反复出现。冷启动首屏导航命中同一症状。

根因：Chrome 会预先开好一条空闲连接，过渡页的 `meta refresh` 正好复用它。谁在复用之前把这条连接关掉，页面就拿到零字节，浏览器报这个错。两个版本关连接的位置不同：

- 0.3.186 是 `LineRelay.serve` 在导航这拍调 `closeOthers(link)`，把别人的连接全关。
- 0.3.194 把断连挪到 `applyNav` / `applyRelayTarget` 的 `LineRelay.dropConnectionsAll()`。这两个是 Rust `push_event` 异步投递到 Kotlin 的事件，和首个导航请求并发——第一次修法只是把竞态从「请求中途」挪到「事件那一拍」，没消除它。

判据/姿势：断连接既不能塞在 `serve` 的请求处理中途，也不能在异步 nav 事件那一拍立刻做。正确做法是两段式：事件侧只登记「目标变了，待断」（`LineRelay.scheduleDropAfterNav()`），等首个导航响应写完（`cout.flush()` 之后）再 `maybeFlushDropAfterNav(nav, client)` 断旧连接，并排除刚写完的那条导航连接（关它会触发 RST 丢响应字节）；若一直没导航到达，用 `DROP_FALLBACK_MS`（3 s）定时器兜底，别让旧连接永久挂着。旧页面自己的连接随导航销毁，不需要代理代为关闭。守卫 `test/guards/relay-nav-target.test.js`、`test/guards/nav-unidirectional-flow.test.js`、`test/guards/nav-drop-after-response.test.js` 三处钉住「serve 里无 `closeOthers`、事件侧只登记、断连点在响应 flush 之后且有兜底」。

### 5.35 换电脑时 `WebView.clearCache(true)`：修好了旧 HTML，代价是每次切机器都重下十几秒

现象：跨电脑切会话要等十几秒才出内容，用户反复报「在有缓存的情况下还是要等好多秒」。

根因：为修「换机器后拿到上一台的旧 HTML（指向上一台的插件 rev）」，`openSession` / `newSession` 在跨机器时调 `clearCache(true)`。这把整个 WebView 的 HTTP 缓存（2 MB 壳 + 7.9 MB 插件包）一次清空，换一次机器就重下一遍。

判据/姿势：区分文档用「每次导航的一次性参数」——`NAV_BUST_PARAM = "dsh-pocket-nav"` 让文档 URL 每次都不同，旧文档不可能被复用；插件包按机器分键缓存在 `PluginCache`，跨机器也命中。两条都在时就不需要 `clearCache(true)`。守卫 `test/guards/relay-cookie-secure.test.js` 与 `test/guards/session-switch-ux.test.js` 钉住「换电脑不许整片清缓存」。

### 5.36 「切电脑第一次点只到首页，第二次才进会话」：补开会话的重试窗口比页面 boot 还短

现象：跨电脑点会话，第一次停在该电脑的工作区首页，再点同一条立刻进会话。

根因：`open_session_js` 是注入式补跳，靠 `left` 轮询等页面「服务装好 + 会话列表里有这一条」。窗口原为 300 ms × 66 ≈ 20 s。走中继冷启动时 55 个插件的 bundle（7.9 MB）要十几秒才跑完，页面 `__dshPocketReady` 迟迟不为真，20 s 先耗尽 → 脚本放弃并揭盖，用户看到首页。第二次点击走同机注入路径，页面已经 boot 完，于是成功。

判据/姿势：窗口要盖住最慢的冷启动，并且「开出来就停」——`left = 200`（300 ms × 200 = 60 s），`opened()` 为真立刻 reveal 返回。验证不靠点坐标：`adb shell am broadcast -a com.yekz.dshpocket.OPEN --es server <id> --es session <sid>` 点名开会话，`-a com.yekz.dshpocket.UISTATE` 落 `files/uistate.json` 读当前电脑/会话/URL。

### 5.37 Windows 上 `cargo test --lib` 启动即 0xc0000139：test harness 缺 v6 manifest，而不是代码崩

现象：`cargo test --lib` 编译通过，运行测试二进制时报 `exit code: 0xc0000139, STATUS_ENTRYPOINT_NOT_FOUND`。合并触发重编后又复发一次，两次都误以为是本机环境坑。

根因：Tauri 通过 `cargo:rustc-link-arg-bins` 把 v6 common-controls manifest 链到 bins（`TaskDialogIndirect` 等），但 `cargo test --lib` 的 test harness 不是 bin，拿不到 manifest，加载器退回 comctl32 v5，加载期就找不到入口。第一次尝试用 `cargo:rustc-link-arg-lib=resource.lib` 补 manifest，看似三目标全绿，其实是 target 缓存假象——`cargo:rustc-link-arg-lib` 不是 Cargo 可识别指令，会被静默忽略，重编后立刻复发。重复链 `resource.lib` 到所有 target 又会让 bins 触发 `CVT1100: 资源类型: VERSION`（同一份资源链两次）。

判据/姿势：① 判断 build script 指令是否生效，读 `target/debug/build/<crate>-<hash>/output`，里面没有你发的那行指令就是被忽略了；② 断言"绿"之前 `touch build.rs` 强制 build script 重编，排除缓存假象；③ 给 test harness 补 v6 依赖用链接器参数 `/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'`（`app/src-tauri/build.rs` 的 `link_test_manifest_on_windows()`），它只生成外部 `.exe.manifest`，不引入 resource.lib，不会和 bins 资源冲突；④ 该函数用 `CARGO_CFG_TARGET_OS` 判断而非 `cfg!(target_os)`，后者是 build script 的编译主机，交叉编译 Android 时也等于 windows。

### 5.38 源码文本守卫的固定字符切片：同一文件里切短了两次，断言目标落在切片外

现象：改 `LogView.kt` 去掉 ALL 按钮后加守卫 `test/guards/level-files.test.js`。同一个文件里两次断言失败都是 `AssertionError`，报「切档后重新拉 ERROR 文件」这类。看源文件实现明明有 `reload()`，守卫却说找不到。两次都是把切片从 `slice(i, i+500)` 放宽到 `i+900` 才绿。

根因：守卫靠 `indexOf('private fun reload(')` 定位再截固定字符数，切片只覆盖前 500 字符。`reload()` 与 `setWebOnly()` 函数体都超过 500 字符，断言的 `shell.logLevel` / `reload()` 落在切片外。源码没错，是守卫的取样窗口太短。

判据/姿势：源码文本守卫靠固定切片取样，改源码时函数一长就漏。① 切片长度按函数体估算，宁可宽到 900–1200，别卡 500；② 断言前先读实际源码，确认目标确实在切片内；③ 更稳的做法是定位到下一个函数声明为止（`slice(i, nextFnIndex)`），但纯文本守卫图省事用放宽长度也可接受。守卫红灯先看「断言目标是不是根本没被切进来」，再怀疑实现。

### 5.39 隧道抖动时掐断正在传历史的 WebSocket，会话页红「Remote stream WebSocket closed」

现象：打开会话加载历史时整页红字「历史加载失败：api gateway: Remote stream WebSocket closed (gateway/internal)」，顶栏中转延迟显示正常（如 19ms）。用户直觉「服务器是阿里云，国内链路就算慢也该稳定」——链路只是抖动背景，不是根因。

根因：会话历史走 `/api/remote.mux` 文本 WS（`lib/relay-client.mjs:784` 注释已写明）。中转隧道因心跳超时（PONG_TIMEOUT 45 s）/网络抖动/电脑重启换 IP（192.168.1.37→.46）断开时，两处让失败不可恢复：

- `server/relay.mjs` 的 `tunnel.dropAll` 对 ws 流直接 `socket.destroy()`，`lib/relay-client.mjs` 的 `dropAllStreams` 对 ws 流 `s.ws.terminate()`——都不发 close 帧。浏览器只看到 1006 异常关闭，DSH gateway 报 "Remote stream WebSocket closed"。
- `app/src/history-agent.js` 后台历史刷新失败后静默 catch，不重试。红字一直挂到用户重开会话重新拉历史才消失（表现为「发条消息/重开又恢复」）。

判据/姿势：

1. 隧道断开时对 ws 流先发明确 close 帧，让浏览器知道该重试。server 侧 `s.browser.close(1011, 'relay tunnel closed')`，relay-client 侧 `s.ws.close(1011, 'relay tunnel closed')`；只有 WS 握手未完成、没有可靠 close 通道时才 `terminate()`。
2. 历史刷新失败按退避重试（`createHistoryAgent` 的 `retryDelays`，默认 500/1500/3000 ms），全部失败才保留缓存；重试是 fire-and-forget，不挡首屏与发消息。
3. 守卫：`test/relay-e2e.test.js`「隧道断开时浏览器侧 WebSocket 收到明确 close 帧（非 1006）」断言 close code=1011；`test/history-agent.test.js`「历史刷新失败后按退避重试，恢复时注入历史」断言重试到成功并注入。
4. 别顺着日志噪音改：chat-scroll 轮询超时（`chat.jsx:98-99` 找不到聊天容器）、`Session reference released`（DSH harness 会话引用）、`resource failed blob:`（WebView blob 失效）都是错误页的伴随现象，不是根因。
5. 安全：本次只动 ws 关闭帧语义与前端重试，不碰 Host 判定 / 鉴权 / 密钥 / 头部重建 / TLS / 缓存；两份安全审计（`docs/安全/2026-11-12-源码安全审计.md`、`2026-11-12-自建中转安全审计.md`）已读，无新漏洞面，F5 的 1012 顶替语义保留。

### 5.40 手机「会话产物」抽屉落点是原生 RightDrawerView.kt，不是 facade JS；真实 diff 要透传坐标

现象：给产物里的代码 / Markdown 文件加 App 内预览，改 `app/src-tauri/src/lib.rs` 里的 `REMOTE_FACADE_JS`（约 :8503-8610）在手机上毫无效果；点产物文件名不是下载，而是跳出 DSH 网页。

根因：

- Android 构建里 facade JS 被 `NATIVE_SHELL_CSS`（`lib.rs:7375`）`display:none` 隐藏。手机上真正画产物的是原生 `RightDrawerView.kt:artifactRow()`；Rust 侧 `push_event(KIND_ARTIFACTS)` → `NativeShell.kt` → `rightDrawer.renderArtifacts`。改网页侧等于改了一个不显示的副本。
- 点产物原来走 `row.setOnClickListener { shell.openExternal(url) }` → Rust `open_external`（tauri_plugin_opener）→ `ACTION_VIEW` → 浏览器，所以表现为「点下载打开网页」，根本没下载。
- 产物 changed 项只有 `added/deleted` 行数，没有 diff 文本（`lib/artifacts.mjs:parseChangesSummary`）。真实 diff 在宿主 `/api/changes.diff`，必须带 `sessionId + seq + index` 三样坐标，而旧产物快照只有 path/name/source/added/deleted，缺坐标。

判据/姿势：

1. 落点先判环境：`cfg(mobile)` / `NATIVE_SHELL_CSS` 决定 facade 是否显示。手机上改原生抽屉，别改被隐藏的 facade。
2. 可预览文件（md / 代码 / txt / log / diff…）走 App 内 WebView 预览页（`lib/artifact-preview.mjs` 自包含 HTML，markdown-it + highlight.js + DOMPurify）；其他文件走 `android.app.DownloadManager`，不用 `openExternal`。
3. diff 坐标在 `parseChangesSummary` 用 `forEach((f, index))` 补 `sessionId/index`，随产物快照透传；`Artifact` 数据类加 `sessionId:String` / `index:Int`；预览页把 `sessionId/seq/index` 拼进 URL；插件新增 `CHANGES_DIFF_PATH` 代理端点转发宿主 `workspaceChanges.diff`，带 token 鉴权 + 路径白名单 + no-store + 不记 token 日志。
4. 安全：渲染 HTML 必须过 DOMPurify（审计里客户端 0 处 innerHTML）；diff 端点在统一 authCheck 之后短路，坐标校验 `/^\d$/`，结果 path 过 isAllowed 白名单。
5. 守卫：`test/guards/artifact-preview-native.test.js` 钉 Kotlin 落点 + 字段 + URL 坐标；`test/artifacts-diff.test.js` 钉端点鉴权 / 白名单 / no-store；`test/artifacts-preview-diff.test.js` 钉双模式切换与 hunks 渲染；`test/guards/remote-facade.test.js` / `artifacts-wiring.test.js` 钉 facade 与快照接线。
6. 改动数红绿：RightDrawerView.kt:artifactRow() 把 changed 项的 +N / −N 拆成 SpannableString 两段，新增用调色板正绿 p.diffAdd、删除用正红 p.diffDel（Theme.Palette 的 light/dark 各定义，不写死字面量、不复用带灰度的 done/off）；delivered 与无增删保持单色。守卫 test/guards/artifact-count-colors.test.js。

### 5.41 产物预览空白页：改动文件路径相对 summary.cwd，不是插件进程 cwd

现象：MuMu 点产物里的改动文件，App 内预览页全白，或只显示 `{"error":"not-found"}`。交付文件正常，只有 changed 项出问题。

根因：宿主 `@deepseek-ai/dsh-workspace-changes` 的 `changes.summary.files[].path` 相对 `summary.cwd`（`recorder.ts:394` 写 cwd，`paths.ts:96 durablePathOf` 用 `relative(cwd, absolute)`）。旧 `parseChangesSummary` 原样带出相对 path，`buildArtifactList` 的 `path.resolve(rawPath)` 按**插件进程 cwd**（`/Users/kezhong/.dsh/profiles/desktop`）解析成不存在的路径 → preview/diff handler `fsp.stat` 失败 → 400 not-found → 独立 WebView 无 `onReceivedHttpError` → JSON 当页面渲染成空白。第二层：`fileReadRoots` 默认根不含会话工作区，即使路径对了也会 403 path-outside-workspace。

判据/姿势：

1. `parseChangesSummary` 用 `summary.cwd` 解析相对 path 成绝对路径，绝对路径原样保留；无 cwd 时保持原样交给 buildArtifactList。
2. `createArtifactsHub` 收集见过的 `summary.cwd` 到 `workspaceRoots`，经 `getWorkspaceRoots()` 暴露；`fileReadRoots(ctx, payload, extraRoots=[])` 并入这些根；`lib/index.js` 的 fileDownload / changesDiff 两处 isAllowed 都注入 `artifactExtraRoots()`。不放宽越界（isFileReadAllowed 仍 realpath + relative 判 inside），token 鉴权与 no-store 不变。
3. 端到端回归用例 `test/artifacts-hub.test.js`「预览全链」：hub.snapshot → 相对 path 解析成真实文件 → 白名单放行 → preview handler 返回 200 正文，钉死整条链，防止再退化成空白页。
4. 验证限制：lib/ 改动要重启 DSH Desktop 才加载。运行中旧进程仍返回错误 path，MuMu 点产物仍是 not-found。不能为验证而重启当前 GUI 宿主；用进程内 handler 级测试覆盖完整链，真机端到端留待用户重启 DSH 后确认。

### 5.42 产物预览：无高亮 / 无 diff 按钮 / 四周边距 / 返回按钮

现象：产物能打开后，代码正文全黑无着色；changed 项没有「看文件/看 diff」切换；代码面板四周有 14px/24px 留白；header 带一个「返回」按钮。

根因：①highlight.js 只产出 `hljs-*` 类名，`PREVIEW_CSS` 里只有 diff 红/绿两条规则，没有 github 主题的 keyword/string/comment 着色。②changed 项的 sessionId 来自产物快照，但壳拉 SSE 的 URL 不带 `?session=`，build 收到空 id → Kotlin 的 `a.sessionId.isNotEmpty()` 不成立 → diff URL 不带坐标 → 按钮不渲染。③`.pv-body` padding 写死 `calc(60px+safe-top) 14px 24px`。④header 写死 `<button id=pv-close>`。

判据/姿势：

1. token 着色：把 github 主题关键 `hljs-*` 颜色规则内联进 `lib/artifact-preview.mjs` 的 `PREVIEW_CSS`（keyword/string/comment/title/number/attr/built_in 等）。守卫 `test/artifacts-preview.test.js` 断言每条 token 类名有 color 规则。
2. sessionId 传播：`createArtifactsHub` 注入 `resolveSession`；`build` 在 sessionId 为空时调它解析真实当前会话（`lib/index.js` 传 `resolveCurrentSession`），解析出的 id 填进 changed 项并作为缓存 key（snapshot 双键缓存，带 id 的请求命中同一份）。Kotlin 拿到 sessionId 才能拼 diff 坐标、显示切换按钮。用例 `test/artifacts-hub.test.js`「resolveSession 解析真实会话」钉死。
3. 去掉 `.pv-body` 左右/底 padding。顶部避让**不要写死在 CSS 里**——预览 WebView 的 `topMargin=statusBar` 已经让出状态栏，CSS 再算一次会双重避让（见 §5.43）。
4. 去掉 header 的返回按钮及对应 listener/CSS，靠右滑边缘（`sx<60 && dx>60`）与系统返回键关闭。用例「无返回按钮、无左右/底部 padding」钉死。
5. 验证：预览 HTML 是静态自包含页，用 ego 打开真实生成文件量测——关键字 rgb(215,58,73)、字符串/注释着色正确、`closeBtn=false`、边缘右滑 `__CLOSED__=true` 而中间滑动不关。真机复验见 §5.42b（2026-11-20 19:08 MuMu 已点产物确认）。`npm run check` 相关读数见该条。

### 5.43 产物预览顶部样式：状态栏白底白字 + 标题上方一大段空白

现象：真机点产物打开预览页后，系统状态栏是白底白字看不清；标题（`cssom-script.js`）上方有约 200px 空白，不贴顶。

根因：预览 WebView 是独立覆盖层，配置没对齐主壳。①`NativeShell.kt showArtifactPreview` 的 `settings.loadWithOverviewMode=true`（主壳 `MainActivity.kt:427` 是 false）→ 页面被缩放，标题顶下去。②顶部避让算了两遍：Kotlin `web.topMargin=statusBar` + CSS `.pv-bar{position:fixed;height:calc(44px+safe-top)}`、`.pv-body{padding:calc(60px+safe-top)}` → 空白叠加。③`outer` 背景写死浅色 `#FAF9F7` 且 `fitsSystemWindows=false`，状态栏透出浅底但图标是白色 → 白底白字。④`lib/artifact-preview.mjs:68` 注释自称「原生会注入 --pv-safe-top」但代码从未注入（注释与实现漂移，铁律 7）。

判据/姿势：

1. 预览 WebView 对齐主壳：`loadWithOverviewMode=false`、`useWideViewPort=true` 保留。守卫 `test/guards/artifact-preview-native.test.js`「对齐主壳配置」钉死。
2. 状态栏配色自己管：进入预览按系统 `uiMode` 明暗设 `window.statusBarColor` 与 `isAppearanceLightStatusBars`，`outer` 背景跟随明暗；保存原配色到 `previewStatusBarRestore`，`closeArtifactPreview` 里 `invoke()` 还原。守卫「关闭预览恢复状态栏配色」钉死。
3. 顶部避让只留原生一份：CSS 去掉 `--pv-safe-top`、`position:fixed`、`calc(60px...)`，`pv-bar`/`pv-mode` 改普通流布局，`pv-body{padding:0}`，让标题贴顶。守卫 `test/artifacts-preview.test.js`「普通流布局，不做双重避让」钉死。修正 `lib/artifact-preview.mjs:68` 漂移注释。
4. 真机验证（2026-11-20 19:08 MuMu）：点 `测试体系.md` 出预览页；状态栏深色底白字可辨、标题紧贴顶栏无空白、正文 Markdown 正常渲染；从边缘右滑关闭回到抽屉、状态栏配色还原宿主；`npm run check` EXIT=0 1431/1430/0/1。

### 5.44 手机设计台内嵌页打不开：回环中继 A 槽停在 127.0.0.1，被设计台当本机预览

现象（用户截图 sha256:b8441222，2026-11-20）：手机 App 里打开设计台，内嵌预览报「位于 `http://127.0.0.1:53999/A-卡片堆叠.html` 的网页无法打开：`net::ERR_CONNECTION_REFUSED`」。Web GUI 里 preview_page 重开同一文件正常（200，7002 字节），只有走 app 本地中继的手机端失败。

根因：`dsh-design-studio`（`~/.dsh/profiles/desktop/node_modules/dsh-design-studio/lib/client.js`）的 `LOCAL_HOST` 正则（:5577）只认 `127.0.0.1` / localhost / ::1。手机经本地中继加载 DSH 页面时，`location.hostname` 正是 `127.0.0.1:47821` → `away(src)`（:5579）判 false → 不走服务端打包的 srcDoc 分支，直接把 `src=http://127.0.0.1:53999/...`（电脑本机预览端口）塞进 iframe。手机上的 127.0.0.1 指向手机自身 → ERR_CONNECTION_REFUSED。真机日志 `pocket-log.txt` 只记原生层（导航/中继），WebView 内部错误看不到，靠 above 代码链定案。

判据/姿势：

1. A 槽回环 IP 从 127.0.0.1 挪到 127.0.0.2（B 槽同步挪到 127.0.0.3，保住双机 cookie 按 host 隔离，RFC 6265）。位置：`app/src-tauri/src/lib.rs:1445/1447`、`app/src-tauri/android/native/LineRelay.kt:19/21`（含 gen 副本）、`NativeShell.kt:484` 的 onRelay 白名单、`view_state.rs` 注释。端口 47821/47822 不变，`relay_ip_for_port` 按端口推 IP 无需改。
2. `away()` 生效条件：`src` host 是 127.0.0.1（LOCAL_HOST.test=true）且 `location.hostname` 不是（127.0.0.2 → false）。本地文件设计 `fileTarget && sid` → `rem` 非空（:9832）→ 走 srcDoc 打包（:6200），不再塞裸预览端口；开发服务器预览仍会提示「在别的设备打开」（无法打包），属预期。
3. 改动在 `127.0.0.0/8` 整段回环内，不碰鉴权/隧道/relay。守卫 `test/guards/line-relay.test.js`、`test/guards/multi-webview.test.js` 钉死两槽 IP 字面量；Rust 新增 `relay_slots_use_distinct_loopback_ips` 钉死 IP 映射与不同 host。
4. 验证：`cargo test --lib` 198 passed；`npm run check` 1430 passed；打包 APK 后 MuMu 真机 `pocket-log.txt` 见 `[nav] → http://127.0.0.2:47821/?token=... 经 lan 192.168.1.46:3081`，SSE /sidebar/ws 在 127.0.0.2 上连通，无 ERR_CONNECTION_REFUSED。当前手机停在会话通知页，未目视设计台预览渲染（留真机清单）。
