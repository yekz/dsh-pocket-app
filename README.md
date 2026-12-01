<h1 align="center"><img src="https://raw.githubusercontent.com/yekz/dsh-pocket-app/main/app/app-icon.svg" alt="DSH Pocket 图标" width="48" height="48" align="absmiddle"> dsh-pocket-app</h1>

> DSH Pocket 的桌面与安卓客户端。电脑上跑着 DSH，手机和桌面都能连上它。一个客户端管多台电脑：内网优先，中转与 Tailcat 兜底，回到家自动切回内网。

## 功能亮点

- **安卓端**：原生渲染完整的 DSH 会话流式输出；绝大多数工具调用配有专属原生工具卡，而非网页套壳。工作流任务、子代理与目标进度可视化，运行状态一目了然。
- **macOS / Windows 端**：统一管理多台电脑。支持一键分屏并排显示，也可一键自动自适应切分窗口，同时呈现所有进行中的会话。

**手机端**

<p align="center">
  <img src="docs/assets/screenshots/mobile-task-tree.webp" alt="手机端任务树" width="240">
  <img src="docs/assets/screenshots/mobile-diff.webp" alt="手机端差异统计" width="240">
  <img src="docs/assets/screenshots/mobile-unread.webp" alt="手机端会话未读状态" width="240">
</p>

<p align="center">
  <img src="docs/assets/screenshots/mobile-theme-colors.webp" alt="手机端主题色" width="240">
  <img src="docs/assets/screenshots/mobile-repo-audit.webp" alt="手机端四仓文档核查" width="240">
  <img src="docs/assets/screenshots/mobile-context-stats.webp" alt="手机端上下文与会话统计" width="240">
</p>

<p align="center">
  <img src="docs/assets/screenshots/mobile-model-picker.webp" alt="手机端模型选择" width="240">
  <img src="docs/assets/screenshots/mobile-workspaces.webp" alt="手机端工作区抽屉" width="240">
</p>

**桌面端**

<p align="center">
  <img src="docs/assets/screenshots/desktop-split-screen.webp" alt="桌面端多机分屏" width="100%">
</p>

<p align="center">
  <img src="docs/assets/screenshots/desktop-dashboard.webp" alt="桌面端会话全览" width="100%">
  <img src="docs/assets/screenshots/desktop-session.webp" alt="桌面端会话页" width="100%">
</p>

## 相关仓库

| 仓库 | 负责什么 | GitHub 页面 |
| --- | --- | --- |
| dsh-pocket-app（本仓） | 桌面 Tauri 壳与 Android 原生壳：会话页、多电脑地址簿、内网优先与自动回切、工作区抽屉、通知 | [github.com/yekz/dsh-pocket-app](https://github.com/yekz/dsh-pocket-app) |
| dsh-pocket-plugin | DSH 宿主插件：设置页「手机访问」、本机代理、密码与限速、局域网与公网入口、移动端样式适配 | [github.com/yekz/dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) |
| dsh-pocket-relay | 自建中转服务端：公网 HTTPS/WSS 转发、注册鉴权、nginx 与 systemd 部署脚本 | [github.com/yekz/dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) |
| dsh-connect-credits | 积分与界面插件：汇总各连接器余额与积分、侧栏胶囊、输入框与会话页的样式收口 | [github.com/yekz/dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) |
## 亮点

1. **会话页按 App 的方式重画。** 网页端几乎每种工具卡都有对应的原生版式：读写文件、搜索、执行命令、提问、任务树、MCP 调用、发送消息。另做 diff 高亮、代码高亮、ANSI 输出、图片卡这些 App 侧适配，不是把网页塞进 WebView。
2. **进度一眼看到。** 任务清单、子代理树、目标、团队共享任务四份读数同时在会话页总结条和底栏浮窗里。抽屉里每台电脑下面直接挂子代理树。
3. **多机分屏。** 桌面端把每台电脑各放进一格原生子 webview，横向排开，边界可拖。
4. **会话全览。** 一键把所有正在跑的会话铺成自动网格，列数取 `ceil(sqrt(n))`，上限 12 格。新 running 会话自动补格，结束的格子才允许手动关。
5. **随时切回网页模式。** 点顶栏线路读数即可切回 DSH 网页原版。两种模式共用同一份连接、会话与通知状态，权威记在 Rust 侧设置里。
6. **多电脑地址簿。** 一台电脑最多三条线路：内网、中转、Tailcat，各自带访问密码与延迟读数。
7. **内网优先，回家自动切回。** 先探内网，不通再按优先级退到 Tailcat 或中转。连着外网时后台持续回探内网，恢复后自动切回。手机没连 WiFi 时不白探内网。
8. **扫码添加。** 扫电脑上「手机访问」里的二维码，线路与密码一次配齐，载荷是 `dshpocket://add?v=1&…`。旧的 `http://…/?token=…` 二维码也认。
9. **工作区抽屉与会话审批。** 底栏「工作区」按电脑 → 项目 → 会话三级挑。等待回答、计划评审、待审批三种等待态在会话行上直接标出。
10. **通知。** 五类事件（等你回答、计划评审、待审批、完成、失败）各有开关与独立通知渠道，锁屏也能收到。
11. **安卓原生壳。** 顶栏、抽屉、设置、聊天页用 Kotlin View 绘制，性能不再受 WebView 流式渲染拖累。

## 三个诚实的答案

**网页不是能用吗，为什么要做 App？** 能用，但在外面用一次心疼一次。走公网时每开一次页面都要重新拉整页。换电脑就是一次整页导航，地址簿、会话、线路全要重来。原生壳把会话页、抽屉、设置换成原生 View，换电脑只换中继目标、重拉数据。

**为什么没有 iOS 版？** 因为写它的人用安卓。构建脚本还留着（`npm run ios`），但没进过发版流程。有人愿意真机跑通，欢迎提 PR。

**为什么不用一套代码打包多端？** 一开始就是那么干的，后来发现壳与页面挤在同一 WebView 主线程里互相拖。安卓改成原生 Kotlin，桌面继续用 Web 壳，两边共用同一份 Rust 业务函数收敛授权。

## 构建

```sh
cd app
npm install

npm run dev            # 只起前端（vite）
npm run desktop        # 桌面 App 开发模式（tauri dev）
npm run mac            # macOS .app
npm run mac:dmg        # macOS dmg
npm run win            # Windows NSIS 安装包
npm run android        # Android APK（aarch64）
```

桌面端需要 Rust 工具链。安卓端另外需要 JDK 17 与 Android SDK / NDK：

```sh
export JAVA_HOME=$(/usr/libexec/java_home -v 17)
export ANDROID_HOME=$HOME/Library/Android/sdk
export NDK_HOME=$ANDROID_HOME/ndk/27.0.12077973

npm run tauri android init
npm run android
```

Rust 需要的 Android target：

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

> 三条 `export` 必须分三行写。写在同一行时 `$ANDROID_HOME` 在赋值前展开，`NDK_HOME` 变成 `/ndk/...`，Tauri 报「Android NDK invalid」。mac 与 android 构建不能并行。

Windows 构建环境（本机实测口径）：

```sh
JAVA_HOME=E:\android-dev\jdk-17.0.21.0.2+1
ANDROID_HOME=E:\android-dev\sdk
NDK_HOME=E:\android-dev\sdk\ndk\27.0.12077973
```

另需把 `%JAVA_HOME%\bin` 与 `%ANDROID_HOME%\platform-tools` 加进 PATH。Windows 上 Tauri 创建 JNI 符号链接需要管理员权限或开发者模式，否则打包会在建链接时中断（Rust 编译本身可通过）。

发版流程见 [docs/部署/发版流程.md](docs/部署/发版流程.md)。安装包走 GitHub Release，更新经 Tauri updater 验签。

## 目录

```
app/
  index.html  src/main.js  src/style.css     本地页（会话页、设置页、工作区抽屉）
  src-tauri/src/lib.rs                       Rust：持久化、探活、选线、会话聚合、注入立面
  src-tauri/src/line.rs                      三条线路的统一抽象（内网 / 中转 / Tailcat）
  src-tauri/src/native_bridge.rs             JNI 桥：shell.* 命令与 onEvent 事件
  src-tauri/android/native/                  安卓原生壳 Kotlin 真源
  src-tauri/android/tailcat/                 Tailcat 网络栈 Kotlin 真源
  src-tauri/tauri.conf.json                  打包配置（桌面与移动端共用）
```

安卓原生壳源码在 `app/src-tauri/android/native/`。`app/src-tauri/gen/android/` 是生成目录，被 `.gitignore` 排除，不要在那里改代码。

## 安卓原生壳怎么工作

壳只读数据、只画 View。数据全部来自 Rust：`native_bridge.rs` 用 JNI 暴露 `shell.*` 命令，状态与快照变更用 `NativeShellSink.onEvent` 推回主线程。`lib.rs` 里的 `*_inner` 函数是实体，IPC 与 JNI 转发到同一实现，不复制第二份。

`npm run android` 的 `preandroid` 先跑 `tools/patch-android-gradle.mjs`。该脚本把 `android/native/`、`android/tailcat/` 的 Kotlin 逐字铺进 `gen/android/`，并补签名、明文 http、权限、通知渠道、proguard 等定制。改动必须落在 `android/` 真源，`gen/` 下次生成会覆盖。

发版前要在模拟器走一遍改动主路径，并看 `adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt`。编译过、单测绿都不算完成，这是 [AGENTS.md](AGENTS.md) 铁律 21。macOS 用 Android Studio 模拟器（AVD），Windows 实测机用 MuMu。有无设备一律看 `adb devices`。

## 安全说明

- 地址与访问密码存在应用配置目录的 `servers.json`，权限 `0600`（仅当前用户可读）。
- 探活只判线路通不通，不校验密码：密码错了会看到登录页，而不是被当成离线反复切换。探测走插件的廉价探针，不转发上游、不拉整页 HTML。
- 连接时把密码拼进 `?token=`，服务端换成 cookie。密码会出现在一次导航里，介意的话可在地址簿留空，进页面后手输。
- 清理缓存只删手机本地副本，不碰电脑上的文件与会话。

## 遇到问题

把这份代码丢给你的 AI，让它读一遍、想想怎么解，顺便提个 issue。带上复现步骤、手机型号与 Android 版本，原生壳问题再加一段 `adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt`。

## License

GPL-2.0。
