# DSH Pocket App（Tauri v2）

把电脑上的 DSH 装进口袋：一台手机/桌面客户端，管理多台电脑，**内网优先、中转/Tailcat 兜底、回家自动切回内网**。

## 它能做什么

- **地址簿**：一台电脑最多三条线路 —— 内网（`http://192.168.x.x:3081`）、中转（`https://xxx.dsh-pocket.vip:8443`）、Tailcat 直连（`tc...`），各自带访问密码。
- **连接策略**：点会话先探内网；内网不通按线路状态选中转或 Tailcat；连着外网时后台回探内网，通了自动切回。线路名统一为内网 / 中转 / Tailcat。
- **扫码添加**：扫电脑上 DSH「手机访问」里的二维码，线路与密码一次配齐（载荷 `dshpocket://add?v=1&…`，由插件 `buildAddPayload()` 生成）。旧的 `http://…/?token=…` 二维码也能识别。
- **工作区抽屉**：会话页底栏的「工作区」打开抽屉，按电脑 → 项目 → 会话三级挑会话；换电脑、进设置都在抽屉里。Android 原生壳有自己那份抽屉，桌面用本地页那份。

## 目录

```
app/
  index.html  src/main.js  src/style.css     本地页（会话页、设置页、工作区抽屉）
  src-tauri/src/lib.rs                       Rust：持久化、探活、选线、会话聚合、注入立面
  src-tauri/src/native_bridge.rs             JNI 桥：shell.* 命令与 onEvent 事件
  src-tauri/android/native/                  安卓原生壳 Kotlin 真源（78 文件）
  src-tauri/android/tailcat/                  tailcat 自研网络栈 Kotlin 真源
  src-tauri/tauri.conf.json                   打包配置（桌面 + 移动端共用）
```

安卓原生壳的源码在 `src-tauri/android/native/`。`src-tauri/gen/android/` 是生成目录，被 `.gitignore` 排除，不要在那里改代码。

## 安卓原生壳

安卓端不用注入的 Web 壳。顶栏、工作区抽屉、设置页、添加/删除电脑、更新提示都交给 Kotlin View，直接画在 `window.decorView` 上。原因是真机上壳与页面共用一个 WebView 主线程时，注入脚本与 DSH 自身的流式渲染互相拖慢，抽屉打开后正文跟着卡住。桌面端保持 Web 壳，两套壳靠同一份 Rust 业务函数收敛。

壳只读数据、只画 View。数据全部来自 Rust：`native_bridge.rs` 用 JNI 暴露 `shell.*` 命令，状态与快照变更用 `NativeShellSink.onEvent` 推回主线程。壳方法背后的实体是 `lib.rs` 里的 `*_inner` 函数，IPC 与 JNI 转发到同一实现。

同步机制：`npm run android` 的 `preandroid` 先跑 `tools/patch-android-gradle.mjs`。这个脚本把 `android/native/`、`android/tailcat/` 的 Kotlin 逐字铺进 `gen/android/`，并补签名、明文 http、权限、通知渠道、proguard 等本地定制。看定制项清单以这个脚本头部注释为准，不要在文档里复制一份。`gen/` 下次生成会被覆盖，改动必须落在 `android/` 真源。

发版前要在模拟器走一遍改动主路径，并看 `adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt`。这是 AGENTS.md 铁律 21：编译过、单测绿都不算完成。macOS 用 Android Studio 模拟器（AVD），不用 MuMu；Windows 实测机用 MuMu（`tools/mumu.mjs`、`127.0.0.1:16384`）。有无设备一律看 `adb devices`。

## 开发

```bash
cd app
npm install
npm run dev            # 仅前端
npm run tauri dev      # 桌面 App（需要 Rust）
```

## 打包

```bash
# macOS / Windows
npm run tauri build

# Android（需要 JDK 17、Android SDK/NDK）
npm run android
```

Android 首次准备：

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

## 安全说明

- 地址与访问密码存在应用配置目录 `servers.json`，权限 `0600`（仅当前用户可读）。
- 探活只看「端口是否通」，不校验密码：密码错了会让你看到登录页，而不是被当成离线反复切换。
- 连接时把密码拼进 `?token=`，服务端换成 cookie；密码会出现在一次导航里，介意的话可以在地址簿里留空，进页面后手输。
