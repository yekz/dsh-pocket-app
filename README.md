<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle" style="vertical-align: middle; margin-right: 12px;">DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv2-blue.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  中文 · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket：手机端会话流与 Agent 进度" width="100%">
</p>

> 原生复刻 DSH 完整会话流，重绘每一种工具卡。进行中的会话与当前会话的进度，一眼看清。

## 导航

- [设计理念](#设计理念) · [截图](#截图) · [下载](#下载) · [首次使用](#首次使用)
- [相关仓库](#相关仓库) · [开发](#开发) · [安全](#安全) · [遇到问题](#遇到问题)

## 设计理念

### 把 DSH 整个搬进原生，不是套一层壳

我们重做了 DSH 的完整会话流。每一种工具卡都用原生 View 重绘：读写文件、搜索、执行命令、提问、任务树、MCP 调用、diff 高亮、代码高亮、ANSI 输出、图片卡。从第一行流式输出到最后一条工具结果，全程原生渲染。手机端跑的是原生壳：会话流与工具卡都由 Kotlin View 绘制，不经过 WebView。

### 进度可视化，一眼看清

所有进行中的会话，在会话全览与抽屉里就能看到大概进度。当前会话里，任务清单、子代理树、目标、团队共享任务四份读数同屏呈现，总结条与底栏浮窗各有侧重。不用点进去，不用等刷新，进度自己走到眼前。

### 其他亮点

- **多机分屏与会话全览。** 桌面端把每台电脑各放进一格原生子窗口，横向排开，边界可拖。一键把所有进行中的会话铺成自动网格。
- **多电脑地址簿。** 一台电脑最多三条线路：内网、中转、Tailcat，各自带访问密码与延迟读数。内网优先，回家自动切回。
- **安卓原生壳。** 顶栏、抽屉、设置、聊天页用 Kotlin View 绘制。五类通知各有开关与独立渠道，锁屏也能收到。
- **一键切换原生模式与网页模式。** 同一会话在原生 View 与网页之间随时切换。原生看工具卡与进度，网页看完整页面与扩展能力。
- **不收集任何用户数据。** 本 App 没有埋点、统计或遥测。会话内容、地址簿与访问密码只存在你的手机和电脑上。远程访问只走你配置的局域网、自建中转或 Tailcat 直连。
- **多台机器，一处管理。** 地址簿可添加任意多台电脑。每台电脑独立保存线路、访问密码与工作区列表。切换电脑不用重新扫码，会话、进度与文件入口跟着一起切。

## 截图

### 手机端

<table>
<tr>
<td><img src="docs/assets/screenshots/mobile-task-tree.webp" alt="任务树" width="180"><br>任务树与目标进度</td>
<td><img src="docs/assets/screenshots/mobile-code-diff.jpg" alt="代码 diff 高亮" width="180"><br>代码 diff 高亮</td>
<td><img src="docs/assets/screenshots/mobile-credits-status.jpg" alt="积分与额度" width="180"><br>OpenCode 额度与积分汇总</td>
<td><img src="docs/assets/screenshots/mobile-web-mode.jpg" alt="网页模式会话流" width="180"><br>网页模式</td>
</tr>
<tr>
<td><img src="docs/assets/screenshots/mobile-diff.webp" alt="差异统计" width="180"><br>文件差异与交付文件</td>
<td><img src="docs/assets/screenshots/mobile-web-design.jpg" alt="网页模式多机设计台" width="180"><br>网页模式设计台</td>
<td><img src="docs/assets/screenshots/mobile-web-diff.jpg" alt="网页模式 git 差异" width="180"><br>网页模式差异</td>
<td><img src="docs/assets/screenshots/mobile-workspaces.webp" alt="工作区抽屉" width="180"><br>工作区抽屉与多机切换</td>
</tr>
</table>

### 桌面端

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="多机分屏" width="100%"><br>多机一键分屏</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="会话全览" width="100%"><br>会话全览与工作区列表</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="会话页" width="100%"><br>会话页与工具执行过程</td>
</tr>
</table>

## 下载

桌面包按构建机分开发布。每个平台去对应 release 取当次构建的安装包。

| 平台 | 版本 | 安装包 |
| --- | --- | --- |
| Android（arm64） | 4.0.7 | [dsh-pocket-android-arm64.apk](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-android-arm64.apk) |
| macOS（Apple Silicon） | 4.0.7 | [dsh-pocket-macos-arm64.dmg](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-macos-arm64.dmg) |
| Windows（x64） | 4.0.7 | [dsh-pocket-windows-x64-setup.exe](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-windows-x64-setup.exe) |

全部 release 见 [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases)。更新经 Tauri updater 验签。

## 首次使用

1. 在电脑上的 DSH 设置里打开「手机访问」，页面显示局域网地址与二维码。
2. 手机与电脑连同一个 WiFi，在 App 里点「添加电脑」，扫这个二维码。
3. 线路与访问密码一次配齐。地址簿里出现这台电脑，内网不通时自动退回 Tailcat 或中转。

## 三个诚实的答案

**网页不是能用吗，为什么要做 App？** 能用，但在外面用一次心疼一次。走公网时每开一次页面都要重新拉整页。换电脑就是一次整页导航，地址簿、会话、线路全要重来。原生壳把会话页、抽屉、设置换成原生 View，换电脑只换中继目标、重拉数据。

**为什么没有 iOS 版？** 因为写它的人用安卓。构建脚本还留着（`npm run ios`），但没进过发版流程。有人愿意真机跑通，欢迎提 PR。

**为什么不用一套代码打包多端？** 一开始就是那么干的，后来发现壳与页面挤在同一 WebView 主线程里互相拖。安卓改成原生 Kotlin，桌面继续用 Web 壳，两边共用同一份 Rust 业务函数收敛授权。

## 相关仓库

| 仓库 | 负责什么 |
| --- | --- |
| dsh-pocket-app（本仓） | 桌面 Tauri 壳与 Android 原生壳：会话页、多电脑地址簿、内网优先与自动回切、工作区抽屉、通知 |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH 宿主插件：设置页「手机访问」、本机代理、密码与限速、局域网与公网入口 |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | 自建中转服务端：公网转发、注册鉴权、nginx 与 systemd 部署脚本 |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | 积分与界面插件：连接器余额与积分汇总、侧栏胶囊、样式收口 |

## 开发

需要 Node ≥ 22、Rust 工具链。安卓端另外需要 JDK 17 与 Android SDK / NDK。工程契约见 [AGENTS.md](AGENTS.md)。

```sh
cd app
npm install
npm run dev            # 只起前端（vite）
npm run desktop        # 桌面 App 开发模式（tauri dev）
npm run mac            # macOS .app（只能在 Mac 上打包）
npm run win            # Windows NSIS（只能在 Windows 上打包）
npm run android        # Android APK（aarch64）
```

验证与发版：

```sh
cd app && npm run build
cd app/src-tauri && cargo test --lib
```

> 三条 `export` 必须分三行写。同一行里 `$ANDROID_HOME` 在赋值前展开，`NDK_HOME` 变成 `/ndk/...`，Tauri 报「Android NDK invalid」。mac 与 android 构建不能并行。详见 [发版流程](docs/部署/发版流程.md)。

## 贡献

先查现有 issue，再开新 issue 说明打算改什么。改动前按 [AGENTS.md](AGENTS.md) §7 过三道闸，改动后跑 `npm run build` 与 `cargo test --lib`。涉及原生视图的改动按铁律 21 在模拟器里走一遍主路径。

## 安全

- 地址与访问密码存在应用配置目录的 `servers.json`，权限 `0600`（仅当前用户可读）。
- 探活只判线路通不通，不校验密码：密码错了会看到登录页，不会被当成离线反复切换。
- 连接时把密码拼进 `?token=`，服务端换成 cookie。介意的话可在地址簿留空，进页面后手输。
- 清理缓存只删手机本地副本，不碰电脑上的文件与会话。

安全审计见 [docs/安全/](docs/安全/)。

## 遇到问题

去 [GitHub Issues](https://github.com/yekz/dsh-pocket-app/issues) 提 issue。带上复现步骤、手机型号与 Android 版本。原生壳问题再加一段：

```sh
adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt
```

## License

[GPL-2.0](LICENSE)。
