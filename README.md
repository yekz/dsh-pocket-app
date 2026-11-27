<p align="center">
  <img src="docs/assets/banner.jpg" alt="DSH Pocket" width="100%">
</p>

<h1 align="center">DSH Pocket</h1>

<p align="center"><a href="README.en.md">English</a> | <a href="README.md">中文</a></p>

<p align="center"><a href="https://trendshift.io/repositories/166736?utm_source=trendshift-badge&amp;utm_medium=badge&amp;utm_campaign=badge-trendshift-166736" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/166736/daily?language=JavaScript" alt="shaobeichen%2Fdsh-pocket | Trendshift" width="250" height="55"/></a></p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-pocket"><img alt="npm" src="https://img.shields.io/npm/v/dsh-pocket?color=4d6bfe&label=npm"></a>
  <a href="https://www.npmjs.com/package/dsh-pocket"><img alt="downloads" src="https://img.shields.io/npm/dm/dsh-pocket?color=4d6bfe"></a>
  <a href="https://github.com/shaobeichen/dsh-pocket/actions"><img alt="CI" src="https://github.com/shaobeichen/dsh-pocket/actions/workflows/release.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: GPL-2.0" src="https://img.shields.io/badge/license-GPL--2.0-red.svg"></a>
  <a href="https://github.com/shaobeichen/dsh-pocket/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/shaobeichen/dsh-pocket"></a>
  <a href="https://awesome-dsh-plugin.com/zh/"><img alt="Awesome DSH Plugin" src="https://awesome-dsh-plugin.com/badge.svg"></a>
</p>

> 把 **DeepSeek Harness 装进你的口袋**：一个包、一个设置页，手机扫二维码就实时看到电脑上的同一个界面——人在外面也能用。

<p align="center">
  ⭐ 顺手留颗 Star，作者能高兴一整天 &nbsp;·&nbsp; <a href="https://github.com/shaobeichen/dsh-pocket">行，给你一颗 Star</a>
</p>

## 这是什么

**你不在电脑前，也想用电脑上的 DeepSeek Harness。**

- 下班路上，agent 在电脑上跑任务，你想掏出手机看看它干到哪了、结果如何
- 出门在外，突然想让电脑上的 agent 查点资料、写段代码，但没有远程桌面、没有 SSH
- 电脑在宿舍/办公室，你人在外面，想随时"操控你的 DeepSeek Harness"——发任务、看输出、点审批

DSH Pocket 就是干这个的：**装上它，手机扫个码，就能实时看到并操控电脑上的 DeepSeek Harness 界面**——人在外面也能用。

实际效果——手机上的界面就是电脑上的界面，实时同步：

<p align="center">
  <img src="docs/assets/interface.jpg" alt="手机上的 DSH 界面" width="100%">
</p>

## ✨ 特性

| 特性                    | 说明                                                                                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 📶 局域网扫码           | 装好即用：设置 → 手机访问，打开就有局域网二维码，手机连同一 WiFi 扫码即开（自动识别本机局域网 IP，**WSL 环境自动取 Windows 物理网卡 IP**）                                         |
| 🚪 局域网开关           | 设置页可**一键关闭/开启局域网访问**（切换时弹窗提醒）：关闭后局域网二维码/链接立即失效，仅公网可用                                                                                 |
| 🌐 公网扫码（人在外面） | 点「开启公网访问」→ **自建中转** → 出公网二维码，4G/任何网络都能访问；地址按实例标识固定，重启不变                                                                               |
| 🛰️ 自建中转             | 电脑主动出一条出站 WSS 连接，服务器只做字节转发，域名、带宽、延迟全在自己手上（见下方说明；服务器需 Node 22，常驻内存约 60MB）                                                   |
| ⚡ Tailcat 直连         | 两台设备打洞直连，不经过中转服务器；设置页开关、配对与吊销                                                                                                                       |
| 🔐 访问密码             | 公网与局域网各有独立密码，默认随机生成；局域网可在设置页一键关闭                                                                                                                 |
| 🔑 自定义密码           | 公网/局域网密码都可在设置页设成固定的 8–64 位密码（英文字母大小写或数字）                                                                                                           |
| 🧘 会话保持             | 手机输一次密码后**长期免输**（登录状态绑定电脑上的 dsh web 进程：只要它不重启，手机不用再输；**dsh web 重启/更新后需重新输入一次**）                                               |
| ⚡ 实时同步             | 流式输出走 WebSocket 全透传——**电脑上在输出，手机上同步在滚**，可双向操作；内置心跳保活（防路由器 NAT/省电机制静默断链，断线自动重连）                                             |
| 📱 移动端适配           | 窄屏自动变抽屉布局（移植 dsh-web-mobile，MIT）：侧栏抽屉、会话全宽、状态栏安全区、触控优化                                                                                         |
| 🧭 可选右边栏           | 手机端显示原生右边栏入口；普通手机可在设置中关闭以保持紧凑，折叠屏展开后可更方便地同时使用终端底栏和右边栏                                                                         |
| 📁 文件浏览             | 移动端「文件浏览」入口需要宿主提供 explorer 面板（dsh-web-ui 组件）；官方 DSH 未内置时入口自动隐藏，不会出现"点了没反应"                                                           |
| 🗜️ 传输压缩             | 大 JSON 响应自动 gzip/brotli（长会话 17MB → ~1MB，brotli 质量 6：快且省流量），手机加载更快、更省流量                                                                              |
| 🔔 任务通知             | 任务完成、失败终止、Agent 等你回答时弹通知（浏览器 vs 系统通知自适应：页面在前台就不打扰、手机锁屏就推系统通知）；设置页可一键关闭                                                                                 |
| 🔁 隧道自动恢复         | DSH 重启后自动重新拉起之前开着的公网隧道，无需手动重开                                                                                                                             |
| 🧩 零依赖安装           | 一个 npm 包、一个设置页，没有核心/适配器要分开装；无需账号、无需服务器                                                                                                             |

## 🚀 怎么用

**入口在哪**：安装完成并重启 `dsh web` 后，打开 **设置**，左侧边栏就能看到 **「手机访问」** 入口（和「通用设置」「模型」同级）：

<p align="center">
  <img src="docs/assets/entry.jpg" alt="手机访问入口" width="70%">
</p>

**前提**：电脑上已装好 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。如果终端提示 `dsh: command not found`（找不到 dsh 命令），先安装：

```sh
npm install -g @deepseek-ai/dsh     # 全局安装；验证：dsh --version
# 不想全局装？每次命令前加 npx：npx @deepseek-ai/dsh <命令>
```

```sh
# 1. 装插件（一个包全都有）
dsh plugin --profile web add dsh-pocket -w

# 2. 重启 dsh web
npx @deepseek-ai/dsh web
```

### 局域网（同一 WiFi）

设置 → **手机访问** → 手机扫「📶 局域网」二维码 → 打开链接**输入局域网密码**（显示在设置页局域网区块，点「刷新」可换新，或点「自定义」设成自己固定的 8–64 位密码——英文字母大小写或数字）→ 打开的就是电脑上的 DSH，实时同步。

> 「**局域网访问**」开关默认**开**：可一键**关闭/开启**（切换时弹窗提醒）——关闭后局域网二维码/链接立即失效（手机打不开），**公网不受影响**；想恢复时再点「开」即可。
>
> 局域网密码**默认开启**（安全优先）。如果只有自己用、嫌每次输密码麻烦，可在设置页局域网区块把「局域网访问密码」切到**关**——之后局域网扫码直连、无需密码（仅同一局域网设备可访问；**公网始终要密码**，不受影响）。
>
> 手机登录一次后**长期免输**：只要电脑上的 dsh web 不重启，再次打开手机不用再输入（**dsh web 重启/更新后需重新输入一次**）。
>
> 高级选项：自动识别在 Tailscale/VPN 等场景下可能选不到可达地址。可在「局域网地址」下拉框手动选择已检测到的 IP；一般不需要修改。

### 公网（人在外面）

同一页点「**开启公网访问**」→ **每次都会先弹出安全免责声明**，勾选「我已知情」后才能开启（公司/涉密网络请先确认合规）→ 等中转链路建立 → 手机扫「🌐 公网」二维码 → 打开链接**输入访问密码** → 人在外面（4G/公司网）也能访问。公网地址按实例标识固定，重启不变。

> 更新到新版本：`dsh plugin --profile web update dsh-pocket --latest -w`（跨大版本时 `--latest` 是必须的，`^0.x` 范围不会自动升到 1.x）。

### 自建中转

公网访问走自己的服务器中转。链路是：

```
手机 ──https──▶ 你的服务器 nginx ──▶ relay(127.0.0.1:8790) ──┐
                                                            ├─(一条出站长连接)─▶ 电脑上的 dsh-pocket
电脑 ────wss─────────────────────────────────▶ relay(127.0.0.1:8791) ─┘
```

**电脑只出站连服务器**，服务器不需要反过来连你电脑，家里没公网 IP、没开端口也能用。协议用二进制帧（与 dsh-mobile-plugin 一致），大响应不做 base64，7.7MB 的首屏不会被撑大；静态资源在服务器 nginx 上带认证维度缓存，第二次启动几乎不消耗你自己的上行。

1. 服务器上按 [`server/README.md`](./server/README.md) 起 relay + nginx（一条 `systemctl`、一个 server 块；relay 只监听 `127.0.0.1`，只有 nginx 那个端口需要放行）
2. 回设置页 → 公网区块 → 模式选「**自建中转**」→ 填中转地址和密钥（与服务端 `RELAY_SECRET` 一致，≥32 字符）→ 保存

   地址可以带端口：`wss://pocket.example.com/_relay/connect`，或者域名 443 已被别的应用占着时用 `wss://pocket.example.com:8443/_relay/connect`（nginx 里 `listen 8443 ssl`，其余不变）
3. 点「开启公网访问」→ 二维码里的公网地址就是你的域名

几点取舍先讲清楚：

- **认证仍在电脑上**：PIN、cookie、`Host → loopback` 改写、页内 polyfill 注入都还是 `lib/proxy.mjs` 做的，中转只搬字节、不存内容（除了静态资源的 nginx 缓存）
- **公网密码不自动轮换**（地址固定），建议配「自定义密码」主动管理
- **出口带宽就是天花板**：DSH 冷启动首屏 gzip ≈ 7.7MB，服务器 5Mbps 出网要 12 秒左右；缓存命中后只剩增量
- 密钥只存本机 `settings.json`（仅本机可读），设置页不回显；中转地址/密钥都可随时改，改完重开公网即可
- **同一域名 + 非 443 端口是支持的**：`buildUpstreamHeaders` 会照实带 `host:port`，dsh-pocket 判公网时自动剥掉端口，所以 `dsh-pocket.example.com:8443` 一样走 PIN 保护

### 任务通知

Agent 跑完之后不必盯着屏幕——**任务完成 / 任务失败终止 / Agent 等你回答**三种情况会推通知。设置 → **手机访问** → 「任务通知」开关（**默认开启**，可关）。

推送会自己挑通道，尽量只在该打扰你的时候打扰：

- **页面在前台**：不弹（你正看着，弹了反而烦）
- **页面在后台、但浏览器给过通知权限**：页面自己弹一条，点一下回到 DSH
- **Android App 里**：走 App 的原生通知（通知栏，点一下回到 App）。Android 的系统 WebView 没有 Web Notification，页面那条路在 App 内是走不通的，所以 App 单独接了一条原生通知通道
- **没有页面在看着**（手机锁屏、浏览器关掉了）：由电脑弹**系统通知**——macOS 走通知中心，Linux 走 `notify-send`

> **手机第一次用请点一次「允许通知」**（设置页里有按钮）。浏览器只在**安全上下文**给通知权限：本机 `localhost`、公网隧道（https）都可以；**局域网 http 地址拿不到权限**，这种情况下通知会退回由电脑弹系统通知——所以「手机锁屏也能收到」这件事在局域网直连时是靠电脑那条通道实现的。
>
> **Android App 一打开就会主动请求通知权限**：Android 13 起通知是运行时权限，App 首次启动会直接弹系统权限框，点了允许就能收到。如果之前误点过拒绝，系统不会再弹框——这时设置页那个按钮会直接把你送到系统的通知设置页。
>
> 通知的正文带**会话标题**和失败原因，方便一眼分辨是哪件事；子代理的结束不打扰你，只通知主会话。

## ⚠️ 安全（必读）

- **DSH 能执行你电脑上的代码**。**局域网**二维码/URL 配上独立密码才是钥匙（密码**默认开启**，可关——关闭后局域网扫码直连，仅同一网络设备可访问），**请勿把局域网二维码、URL 或密码发给别人**
- **开启公网访问前必须阅读并勾选免责声明**（每次开启都会弹框；服务端强制校验，无法绕过）：公网 = 把能执行代码的 DSH 暴露到互联网，请使用强密码、用完即关、涉密网络勿用
- **公网**默认有随机密码保护；地址按实例标识固定，重启不变。密码泄露立即改密码即可作废；**自定义密码可设为 8–64 位英文字母或数字**
- 手机登录状态与电脑上的 dsh web 进程绑定：**电脑 dsh web 一直开着就不用重复输入；重启/更新后需重新输入一次**
- **登录限速**（防暴力破解）：同一 IP 连续输错 **5 次**锁定 **60 秒**；全局失败超阈值时短暂全锁（防换 IP 分布式扫描）；输对密码后计数清零
- 公网 URL 按实例标识固定，**重启不变**；密码不自动轮换，请配合自定义密码主动管理
- **公网判定是 fail closed**（issue #66）：除本机（loopback）和局域网私网地址外，**一切陌生域名（包括你自建隧道/反向代理指向本机端口的固定域名）一律按公网处理、强制公网密码**——不存在「换域名绕过密码」的口子
- **自建中转同样按公网处理**：中转进来的请求 `Host` 会被 relay 强制改写成你配置的域名，因此照样走公网密码与限速，不存在「自建中转就不用密码」的口子
- 局域网模式不暴露公网，只有同一网络内的设备能访问
- 适合个人自用；公网密码存本机 `$DSH_HOME/dsh-pocket/token`，局域网密码存 `$DSH_HOME/dsh-pocket/token-lan`（设置页手动刷新），开关/自定义标记存 `$DSH_HOME/dsh-pocket/settings.json`
- **CLI 模式（命令行直跑 `dsh-pocket`）也有密码**（issue #90 修复前这条路是无认证的）：默认随机生成，打印在终端、并已内嵌进二维码（**扫码体验不变**），手动敲地址时需要填写，本机访问免密。`--pin <值>` 或 `DSH_POCKET_PIN=<值>` 自定义；`--no-auth` 可关闭，**不推荐**——那等于把能执行代码的 DSH 裸暴露给任何能连上该端口的人

## 💻 DSH Desktop（桌面版）

- 桌面版里 dsh-pocket 的**扫码同屏**正常可用；**更新/重启由桌面版管理**（插件内这两项自动停用）
- ⚠️ 桌面端 **advanced 模式**暂不支持手机访问（该模式禁用网页布局、手机拿不到 layout 服务，会白屏）——请切回 **compatibility** 模式后重启；advanced 模式下手机打开会看到明确的提示层

## 🩹 常见问题（别踩的坑）

| 现象                                        | 原因与解决                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dsh: command not found` / 提示 DSH 未定义  | dsh CLI 没装：`npm install -g @deepseek-ai/dsh`，或命令前加 `npx @deepseek-ai/dsh`                                                                                                                                                                                                                                                                      |
| `ERR_PNPM_ADDING_TO_ROOT`                   | pnpm 9 对 workspace 根的限制：安装/更新命令**末尾加 `-w`**（`--workspace-root`）                                                                                                                                                                                                                                                                        |
| 装完/更新了但界面没变化                     | **必须重启 `dsh web`** 才生效；运行中的进程仍加载旧代码                                                                                                                                                                                                                                                                                                 |
| `listen EADDRINUSE ... :3081`               | 旧 dsh-pocket 进程还占着端口：macOS/Linux `lsof -ti :3081 \| xargs kill -9`；Windows `netstat -ano \| findstr :3081`（找 LISTENING 的 PID）→ `taskkill /PID <PID> /F`，后重试                                                                                                                                                                           |
| 想换端口（issue #70）                       | 插件模式：在 `$DSH_HOME/dsh-pocket/settings.json` 写 `"proxyPort": 3082` 后重启 `dsh web`。端口被占会自动顺延，实际端口以设置页显示为准。CLI 模式：`dsh-pocket --port 3082`，端口被占才报 `EADDRINUSE`                                                                                                                                                                        |
| 想给访客一个临时密码                        | 暂不支持：issue #69 的「临时访问 PIN」功能已在 2.6.x 移除（撤销时会崩）。现在分享访问：把主密码或 `?token=<主密码>` 链接发给对方，用完在设置页点「刷新」换掉即可                                                                                                                                                                                        |
| 自建中转连不上                              | 先看服务器 `curl https://<你的域名>/health` 是否 200，再按 [`server/README.md`](./server/README.md) 检查 nginx 头改写与 relay 进程；Mac 未注册时服务器应回 503                                                                                                                                                                                          |
| 版本停在 0.x 升不上去                       | `^0.x` 范围不允许升到 1.x：更新用 `--latest`（`dsh plugin --profile web update dsh-pocket --latest -w`）                                                                                                                                                                                                                                                |
| 公网能连但一直要密码                        | 确认手机用的是设置页当前二维码里的地址与密码；自建中转下 `Host` 被 relay 改写成你的域名，一律按公网处理                                                                                                                                                                                                                                                     |
| 点「重启 dsh web」后页面提示进程在后台运行  | 自重启的新进程是 detached 后台进程（不挂终端），是页内更新的标准做法；停止它：macOS/Linux `lsof -ti :3080 \| xargs kill -9`；Windows `netstat -ano \| findstr :3080` → `taskkill /PID <PID> /F`（日志在 `$DSH_HOME` 下 `dsh-pocket-restart-*.log`）                                                                                                     |

## ⚠️ 公网与中转常见问题（必读）

**自建中转**：手机 → nginx（TLS）→ relay → 出站 WSS → 电脑上的插件。排查顺序如下。

1. 服务器 `curl https://<你的域名>/health` 应为 200；Mac 未注册时应为 503。
2. 502 / 404 表示 relay 进程没起来或 `server/` 与 `lib/relay-protocol.mjs` 的相对位置被破坏。看 `journalctl -u dsh-pocket-relay`。
3. 公网能连但一直要密码：确认用的是设置页当前二维码里的地址与密码。中转进来的请求一律按公网处理。
4. 版本不匹配：手机 App、插件、relay 三者要在兼容范围内；升级后先关再开公网访问。
5. 企业防火墙拦出站 WSS 时，改用 Tailcat 直连，或让 IT 放行 443。

**Tailcat 直连**：在设置页打开开关后按提示配对；配对窗口一次性，成功后旧码立即作废。吊销客户端后需重新配对。

**公网仍不通**：先扫局域网码确认插件与 dsh web 本身正常，再逐项查中转或直连线路。网络实在不通时可手机开热点、电脑连热点扫局域网码，功能完全一致。

## 🗂 架构（单包）

| 文件                 | 说明                                                                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lib/index.js`       | 插件入口：自动起代理 + 注册 RPC + 访问密码管理 + 局域网访问总开关 + 桌面端环境适配                                                                                                 |
| `lib/settings.mjs`   | 设置持久化：局域网访问总开关（默认开启）+ 局域网密码开关（默认开启）存 `$DSH_HOME/dsh-pocket/settings.json`                                                                        |
| `lib/service.mjs`    | 服务：代理生命周期（端口自适应）、自建 relay 与 Tailcat、状态快照（含二维码）                                                                                                       |
| `lib/proxy.mjs`      | 改头反向代理：Host/Origin → loopback，HTTP + WebSocket 透传 + polyfill 注入 + gzip/brotli 压缩 + 按 Host 区分的访问令牌认证（公网必验；局域网按开关）+ 局域网关闭时拦截局域网 Host |
| `lib/tailcat-wiring.mjs` | Tailcat 直连隧道：开关、配对窗口、吊销与状态上报                                                                                                                                 |
| `lib/relay-client.mjs` | 自建中转客户端：出站 WSS、注册/心跳/重连退避、HTTP 与 WebSocket 转发（含背压）                                                                                                     |
| `lib/relay-protocol.mjs` | 中转线协议：9 字节帧头 + 二进制帧编解码（与 dsh-mobile-plugin v2 一致）                                                                                                           |
| `lib/relay-headers.mjs` | 中转头处理：逐跳头剥离、`Host` 重建、`cf-connecting-ip` 派生                                                                                                                       |
| `server/`            | 服务端部署件：`relay.mjs`（Node 单进程）+ nginx server 块 + systemd unit + 部署说明                                                                                                |
| `lib/web-rpc.js`     | loopback RPC：`pocket.status` / `tunnel.start` / `tunnel.stop` / `lan.setEnabled` / `pocket.version` / `pocket.update` / `pocket.restart`                                                                      |
| `client/`            | 设置页「手机访问」+ 移动端适配（dsh-web-mobile 移植）                                                                                                                              |
| `bin/dsh-pocket.mjs` | CLI：局域网/公网模式，打印 URL + 二维码                                                                                                                                            |

## 🛠 开发

```sh
npm install
node client/build.mjs   # 改 client/ 后重新打包
npm test                # 代理 / 认证 / 压缩 / 隧道 / 中转 / 服务 / RPC / 设置
```

参与开发先读 [AGENTS.md](./AGENTS.md)：工程铁律、架构地图、待办、测试体系与踩坑清单都在那里。

**改完想在本机先试？** 不用发版：把插件换成指向本地仓库的软链，重启 dsh web 就是本地代码。完整步骤（含怎么换回 npm 官方版本）见 [本地联调](docs/开发/本地联调.md)。

## 🤝 致谢

- 移动端适配移植自 [mexiaosqwq/dsh-web-mobile](https://github.com/mexiaosqwq/dsh-web-mobile)（MIT）
- 公网访问支持自建 relay 与 Tailcat 直连，不依赖第三方隧道二进制

## 📄 License

[GPL-2.0](LICENSE) —— 自由软件许可：可自由使用、修改、分发，但**修改版必须同样以 GPL 开源**并保留版权声明；商用同样适用。

> 说明：移动端适配部分移植自 [dsh-web-mobile](https://github.com/mexiaosqwq/dsh-web-mobile)（MIT 许可，兼容 GPL），其版权声明保留在 `client/mobile/LICENSE.dsh-web-mobile`。

---

**有问题？欢迎反馈**：遇到 Bug、有想法、想提需求，请到 [GitHub Issues](https://github.com/shaobeichen/dsh-pocket/issues) 告诉我们 🙏
