# DSH Pocket App（Tauri v2）

把电脑上的 DSH 装进口袋：一台手机/桌面客户端，管理多台电脑，**内网优先、公网兜底、回家自动切回内网**。

## 它能做什么

- **地址簿**：一台电脑最多两套入口 —— 内网（`http://192.168.x.x:3081`）与公网（`https://xxx.trycloudflare.com`），各自带访问密码。
- **连接策略**：点「连接」先探内网；内网不通自动走公网；连着公网时后台每 10 秒回探内网，通了自动切回。
- **扫码添加**：扫电脑上 DSH「手机访问」里的二维码，内网 + 公网地址和密码一次配齐（载荷 `dshpocket://add?v=1&…`，由插件 `buildAddPayload()` 生成）。旧的 `http://…/?token=…` 二维码也能识别。
- **连接控制条**：打开远程页面后右下角有一个小条：当前线路 + 切到内网/公网 + 回列表。

## 目录

```
app/
  index.html  src/main.js  src/style.css     前端（地址簿、扫码、连接）
  src-tauri/src/lib.rs                        Rust：持久化、探活、连接、后台回切、注入控制条
  src-tauri/tauri.conf.json                   打包配置（桌面 + 移动端共用）
```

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
