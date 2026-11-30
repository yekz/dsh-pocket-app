<p align="center">
  <img src="docs/assets/banner.jpg" alt="DSH Pocket" width="100%">
</p>

<h1 align="center">DSH Pocket</h1>

<p align="center"><a href="README.en.md">English</a> | 中文</p>

<p align="center"><sub>GPL-2.0 · Node ≥ 22 · 当前版本见 <code>package.json</code></sub></p>

> **把 DeepSeek Harness 装进口袋。** 一个 DSH 宿主插件，一个设置页。手机扫一下二维码，看到的就是电脑上正在跑的那个界面：能实时看，也能直接操作。

## 这是什么

**你不在电脑前，也想用电脑上的 DeepSeek Harness。**

任务在电脑上跑着，人在路上，想看一眼它干到哪了。临时想让 agent 查点资料、写段代码，手边既没有远程桌面，也没有 SSH。电脑在宿舍或办公室，你想随时发任务、看输出、点审批。

DSH Pocket 只做一件事：把本机的 `dsh web` 安全地代理出去。手机打开的就是电脑上那个界面，实时同步，双向操作。装上插件重启 `dsh web`，设置里会多出一个「手机访问」，二维码、密码、隧道、通知都在这一页。

<p align="center">
  <img src="docs/assets/interface.jpg" alt="手机上的 DSH 界面" width="100%">
</p>

## ✨ 亮点

1. **一个包，一个设置页。** 没有核心与适配器要分开装，不需要账号，也不用先准备服务器。移动端适配、二维码、密码、隧道、通知、端口，全在这一页里。
2. **扫码即用，局域网零配置。** 自动识别本机局域网地址。WSL 环境下自动取 Windows 物理网卡的 IP，不会给出一个手机根本连不上的地址。
3. **三条连接线路，按场景选。** 同一 WiFi 走局域网直连。人在外面走自建中转。不想自己搭服务器，就用 Tailcat 打洞直连。
4. **认证始终在电脑上。** 中转只搬字节，密码、cookie、`Host → loopback` 改写都由本机代理完成，服务器不存内容。公网判定是 fail closed：认不出的 Host 一律按公网处理，没有「换个域名绕过密码」的口子。
5. **登录限速挡暴力破解。** 同一 IP 在 60 秒内失败 5 次锁定 60 秒。1 分钟内全局失败超过 50 次，短暂全锁，用来挡住换 IP 的分布式扫描。
6. **传输层做了功课。** 大 JSON 响应流式 gzip/brotli 压缩，长会话历史不再吃满上行。页面的多条 EventSource 合并成一条 WebSocket，绕开 HTTP/1.1 每域 6 条连接的上限。
7. **任务通知挑时机打扰。** 等你回答、计划评审、待审批、完成、失败五类事件，每类单独开关。页面在前台不弹，手机锁屏才推系统通知。
8. **配套 App 可选。** 桌面端 mac / windows 是 Tauri 壳，安卓是原生 Kotlin 壳，支持多电脑地址簿、分屏与会话全览。不装 App 也能用浏览器，见 [app/README.md](app/README.md)。

## 🚀 快速开始

**前提**：Node ≥ 22。电脑上已装 DeepSeek Harness，`dsh web` 能跑起来。没装过 dsh 就先装：

```sh
npm install -g @deepseek-ai/dsh    # 验证：dsh --version
```

```sh
# 1. 装插件（一个包全都有）
dsh plugin --profile web add dsh-pocket-plugin -w

# 2. 重启 dsh web
npx @deepseek-ai/dsh web
```

重启后打开 **设置**，左侧会多出 **「手机访问」** 入口，和「通用设置」「模型」同级：

<p align="center">
  <img src="docs/assets/entry.jpg" alt="手机访问入口" width="70%">
</p>

手机和电脑连同一个 WiFi，扫页面上的 **「局域网」** 二维码，输入设置页显示的局域网密码，打开的就是电脑上的 DSH。

升级到新版本：

```sh
dsh plugin --profile web update dsh-pocket-plugin --latest -w
```

> 命令末尾的 `-w` 是 pnpm 9 对 workspace 根的限制。装完或升完必须重启 `dsh web`，运行中的进程不会热加载新代码。

## 🔌 三种连接方式

| 线路 | 链路 | 什么时候用 | 需要什么 |
| --- | --- | --- | --- |
| **局域网直连** | 手机 → `http://<电脑局域网 IP>:3081` | 同一个 WiFi | 局域网密码，可关 |
| **自建中转** | 手机 → 你的服务器 nginx → relay → 出站 WSS → 电脑 | 人在外面，有服务器或域名 | 一台 Node 22 服务器 |
| **Tailcat 直连** | 手机与电脑打洞直连 | 人在外面，不想自己搭服务器 | 设置页开关 + 一次性配对 |

### 自建中转

电脑主动出一条出站 WSS 连接到你的服务器。服务器只做字节转发，域名、带宽、延迟都在自己手上。家里没有公网 IP、没开端口也能用。

1. 服务器上按 [`server/README.md`](./server/README.md) 起 relay 与 nginx。relay 只监听 `127.0.0.1`，对外只需要 nginx 那一个端口。
2. 回设置页的公网区块，模式选「自建中转」，填中转地址和注册密钥（与服务端 `RELAY_SECRET` 一致，至少 32 字符），保存。
3. 点「开启公网访问」，二维码里的地址就是你的域名。

中转地址按实例标识固定，重启不变。地址可以带端口，例如 `wss://pocket.example.com:8443/_relay/connect`。

### Tailcat 直连

两台设备打洞直连，不经过中转服务器。打洞客户端在 App 里，电脑端起助手进程。设置页负责开关、配对与吊销。配对窗口是一次性的，配对成功后旧码立即作废。

## 🔐 安全模型

DSH 能执行你电脑上的代码，所以这里的默认值是「先关上门」。

- **公网入口默认关闭**，每次开启前必须勾选安全免责声明，服务端会校验这个字段，前端绕不过去。
- **局域网默认要求密码**，可以在设置页关掉，关掉后同网段设备直连，公网不受影响。
- **公网永远要密码**。密码是 8–64 位英文字母或数字，默认随机生成 16 位。
- **登录状态**是 30 天的 cookie，与电脑上的 `dsh web` 进程绑定：进程不重启就不用再输，重启或更新后需要重新输入一次。
- **秘密只存本机**：`$DSH_HOME/dsh-pocket/token`、`token-lan`、`settings.json`，文件权限 `0600`，设置页不回显密钥。
- **限速**：同一 IP 60 秒内失败 5 次锁 60 秒，全局 1 分钟失败超过 50 次短暂全锁，登录成功后计数清零。

> 别把局域网二维码、公网地址或密码发给别人。用完就把公网访问关掉。涉密网络不要开公网。

## 🗂 架构

```
手机（浏览器 / 配套 App）
  │
  ├─ 局域网   http://<电脑 IP>:3081
  │
  └─ 公网     自建中转 wss  或  Tailcat 打洞
  ▼
电脑
  lib/proxy.mjs   改头反代 + 密码 + 限速 + 压缩 + 页面注入
        │
        ▼
  dsh web          127.0.0.1:3080

  电脑同时主动出一条出站 WSS 给 server/relay.mjs（部署在你的服务器上）
```
浏览器里的设置页与移动端适配（`client/`）通过 WebSocket RPC 调本机插件（`lib/`）。插件把请求代理给 `dsh web`，并按需开自建中转或 Tailcat 直连。`bin/` 是等价的独立 CLI，`server/` 是部署在服务器上的中转端。

| 模块 | 职责 |
| --- | --- |
| `lib/index.js` | 插件入口：起代理、注册 RPC、密码管理、局域网总开关、桌面端适配 |
| `lib/proxy.mjs` | 反向代理核心：Host 与 Origin 改写、密码与限速、流式压缩、页面注入 |
| `lib/service.mjs` | 服务生命周期：端口自适应、中转与 Tailcat、状态快照（含二维码） |
| `lib/relay-client.mjs` + `server/relay.mjs` | 自建中转：出站 WSS、注册与心跳、二进制帧转发 |
| `lib/tailcat-wiring.mjs` | Tailcat 打洞直连：开关、配对窗口、吊销 |
| `lib/sse-mux.mjs` | SSE 合流：把页面多条 EventSource 并成一条 WebSocket |
| `lib/notify.mjs` | 任务通知：五类事件与通道选择 |
| `lib/native/*` | 原生壳端点：会话、历史、流、能力、排队、产物 |
| `client/` | 设置页「手机访问」与移动端适配 |
| `bin/dsh-pocket.mjs` | 独立 CLI：打印地址与二维码 |

## 🛠 开发

```sh
npm install
node client/build.mjs   # 改了 client/ 之后重新打包
npm test                # 单元测试 + 守卫
npm run check           # 提交前总检
```

参与开发先读 [AGENTS.md](./AGENTS.md)：工程铁律、架构地图、待办、测试体系与踩坑清单都在那里。想在改完后先在本机试，见 [本地联调](./docs/开发/本地联调.md)。

## ❓ 常见问题

| 现象 | 原因与解决 |
| --- | --- |
| `dsh: command not found` | 先装 CLI：`npm install -g @deepseek-ai/dsh`，或命令前加 `npx @deepseek-ai/dsh` |
| `ERR_PNPM_ADDING_TO_ROOT` | pnpm 9 对 workspace 根的限制，安装与更新命令末尾加 `-w` |
| 装完或升完界面没变化 | 必须重启 `dsh web`，运行中的进程仍加载旧代码 |
| `listen EADDRINUSE ... :3081` | 旧进程还占着端口，先结束它。想换端口就在 `$DSH_HOME/dsh-pocket/settings.json` 写 `"proxyPort": 3082` 再重启，端口被占会自动顺延，实际端口以设置页为准 |
| 公网能连但一直要密码 | 确认手机用的是设置页当前二维码里的地址与密码。自建中转下 `Host` 被 relay 改写成你的域名，一律按公网处理 |

## 🐛 遇到问题

先翻上面的常见问题，再翻 [踩坑清单](./docs/CHANGE_CHECKLIST-PITFALLS.md)：同一个坑踩过两次以上才会写进去，命中率不低。

还是没有答案？**把这份代码丢给你的 AI**，让它读一遍、想想怎么解，顺便帮你把 issue 提上来，就感激不尽了。顺手提个 PR 更感激。

提之前请带上：复现步骤、系统与 Node 版本、完整的报错原文。只写「用不了」的话，再聪明的 AI 也只能猜。

## 🤝 来源与致谢

> **关于这个包**：`dsh-pocket-plugin` fork 自 [shaobeichen/dsh-pocket](https://github.com/shaobeichen/dsh-pocket)，在其基础上改造，由本仓库独立维护，不是上游的官方版本。上游的徽章与发布资产不适用于本包。仓库地址：<git@github.com:yekz/dsh-pocket-plugin.git>。

- 移动端适配移植自 `dsh-web-mobile`（MIT 许可，与 GPL 兼容），版权声明保留在 `client/mobile/LICENSE.dsh-web-mobile`。
- 公网访问支持自建中转与 Tailcat 直连，不依赖第三方隧道二进制。

## 📄 License

[GPL-2.0](./LICENSE)。可自由使用、修改、分发，修改版必须以同样许可开源并保留版权声明。授权条款以 `LICENSE` 全文为准。