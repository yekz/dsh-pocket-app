# DSH Pocket App

> 电脑上跑着 DSH，手机和桌面都能连上它。一个客户端管多台电脑：内网优先，中转与 Tailcat 兜底，回到家自动切回内网。

这是 [DSH Pocket](../README.md) 插件的配套客户端。插件负责把电脑上的 `dsh web` 安全地代理出去，App 负责把这些地址收进一个地址簿，并把会话页按 App 的方式重新画一遍。

插件 fork 自 [shaobeichen/dsh-pocket](https://github.com/shaobeichen/dsh-pocket)，改造后由本仓库独立维护。

<p align="center">
  <img src="../docs/assets/pocket-settings-zh.png" alt="App 设置页" width="80%">
</p>

## ✨ 亮点

1. **会话页按 App 的方式重画了对话。** 网页端几乎每一种工具卡都有对应的原生版式：读写文件、搜索、执行命令、提问、任务树、MCP 调用、发送消息。另外做了 diff 高亮、代码高亮、ANSI 输出、图片卡这些 App 侧的可视化适配，不是把网页塞进 WebView 就完事。
2. **进度一眼看到。** 任务清单、子代理树、目标、团队共享任务四份读数同时在会话页总结条和底栏浮窗里，进行中、等你回答、刚有动作都能分辨。抽屉里每台电脑下面直接挂子代理树，有几个在跑就列几行。
3. **多机分屏。** 桌面端把每台电脑各放进一格原生子 webview，横向排开。格子边界可以拖，窗口缩放自动按比例保住布局。
4. **会话全览。** 一键把所有正在跑的会话铺成自动网格：列数取 `ceil(sqrt(n))`，行数等分，上限 12 格。新出现的 running 会话自动补格，已经结束的格子才允许手动关。
5. **随时切回网页模式。** 原生壳不是单选题。点顶栏的线路读数就能切回 DSH 网页原版，两种模式共用同一份连接、会话与通知状态，权威记在 Rust 侧的设置里，重启后仍在。
6. **多电脑地址簿。** 一台电脑最多三条线路：内网、中转、Tailcat，各自带访问密码，各自记延迟。抽屉与设置页统一用内网 / 中转 / Tailcat 三个名字。
7. **内网优先，回家自动切回。** 先探内网，不通再按优先级退到 Tailcat 或中转。连着外网时后台持续回探内网，内网恢复就自动切回去，不用手动点。手机没连 WiFi 时不再白探内网。
8. **扫码添加。** 扫电脑上「手机访问」里的二维码，线路与密码一次配齐，载荷是 `dshpocket://add?v=1&…`。旧的 `http://…/?token=…` 二维码也认。
9. **工作区抽屉与会话审批。** 会话页底栏的「工作区」打开抽屉，按电脑 → 项目 → 会话三级挑。等待回答、计划评审、待审批三种等待态在会话行上直接标出来。
10. **通知。** 五类事件（等你回答、计划评审、待审批、完成、失败）各有开关与独立通知渠道，锁屏也能收到，正文带会话标题和失败原因。

## 🙃 三个诚实的答案

**网页不是能用吗，为什么要做 App？**

能用，但在外面用一次心疼一次。

一是流量。走公网时每开一次页面都要把整页重新拉一遍，流量和等待一起上去。

二是换电脑。网页上切到另一台电脑就是一次整页导航，地址簿、会话、线路全要重来一遍。在外面临时想看另一台机器上的任务，来这么一下就很劝退。

原生壳把会话页、抽屉、设置都换成原生 View，换电脑只换中继目标、重拉数据，不再重载整页。这才是做 App 的真正理由。

**为什么没有 iOS 版？**

因为写它的人用安卓。这不是架构决定，是个人决定。iOS 的构建脚本还留着（`npm run ios`），但没进过发版流程，别指望它一次就成。哪天有人愿意真机跑通，欢迎提 PR。

**为什么不用一套代码打包多端？**

一开始就是那么干的。后来发现这个壳并不轻：真机上壳与页面挤在同一个 WebView 主线程里，注入脚本和 DSH 自己的流式渲染互相拖，抽屉打开后正文跟着卡。既然主要给自己用，就干脆让 AI 把安卓原生写出来，桌面端继续留在 Web 壳里，两边共用同一份 Rust 业务函数收敛。所以你会看到一个有点混搭的仓库：同一个功能，手机上是 Kotlin，桌面上是 HTML。

## 🚀 构建

```bash
cd app
npm install

npm run dev            # 只起前端（vite）
npm run desktop        # 桌面 App 开发模式（tauri dev）

npm run mac            # macOS .app
npm run mac:dmg        # macOS dmg
npm run win            # Windows NSIS 安装包
npm run android        # Android APK（aarch64）
```

桌面端需要 Rust 工具链。安卓端另外需要 JDK 17 与 Android SDK / NDK，首次准备：

```bash
export JAVA_HOME=$(/usr/libexec/java_home -v 17)
export ANDROID_HOME=$HOME/Library/Android/sdk
export NDK_HOME=$ANDROID_HOME/ndk/27.0.12077973

npm run tauri android init
npm run android
```

Rust 需要的 Android target：

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

> 三条 `export` 必须分三行写。写在同一行时 `$ANDROID_HOME` 会在赋值前展开，`NDK_HOME` 变成 `/ndk/...`，Tauri 报「Android NDK invalid」。mac 与 android 构建不能并行。

## 📁 目录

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

安卓原生壳的源码在 `src-tauri/android/native/`。`src-tauri/gen/android/` 是生成目录，被 `.gitignore` 排除，不要在那里改代码。

## 🤖 安卓原生壳怎么工作

壳只读数据、只画 View。数据全部来自 Rust：`native_bridge.rs` 用 JNI 暴露 `shell.*` 命令，状态与快照变更用 `NativeShellSink.onEvent` 推回主线程。壳方法背后的实体是 `lib.rs` 里的 `*_inner` 函数，IPC 与 JNI 转发到同一实现，不复制第二份。

同步机制：`npm run android` 的 `preandroid` 先跑 `tools/patch-android-gradle.mjs`。这个脚本把 `android/native/`、`android/tailcat/` 的 Kotlin 逐字铺进 `gen/android/`，并补签名、明文 http、权限、通知渠道、proguard 等本地定制。定制项清单以脚本头部注释为准，`gen/` 下次生成会被覆盖，改动必须落在 `android/` 真源。

发版前要在模拟器走一遍改动主路径，并看 `adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt`。编译过、单测绿都不算完成，这是 [AGENTS.md](../AGENTS.md) 铁律 21。macOS 用 Android Studio 模拟器（AVD），Windows 实测机用 MuMu。有无设备一律看 `adb devices`。

## 🔐 安全说明

- 地址与访问密码存在应用配置目录的 `servers.json`，权限 `0600`（仅当前用户可读）。
- 探活只判线路通不通，不校验密码：密码错了会让你看到登录页，而不是被当成离线反复切换。探测走插件留的廉价探针，不转发上游、不拉整页 HTML。
- 连接时把密码拼进 `?token=`，服务端换成 cookie。密码会出现在一次导航里，介意的话可以在地址簿里留空，进页面后手输。
- 清理缓存只删手机本地副本，不碰电脑上的文件与会话。

## 🐛 遇到问题

把这份代码丢给你的 AI，让它读一遍、想想怎么解，顺便帮你提个 issue，就感激不尽了。带上复现步骤、手机型号与 Android 版本，原生壳的问题再加一段 `adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt`。

## 📄 License

[GPL-2.0](../LICENSE)，与插件本体一致。