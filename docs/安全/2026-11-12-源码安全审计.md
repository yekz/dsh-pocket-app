# dsh-pocket 安全审计（v2.12.0，2026-11）

审计对象：`dsh-pocket` 2.12.0 源码（commit `aee3ae7`）。结论先行：**没有发现后门、隐蔽外传或恶意代码**；
问题集中在「供应链完整性」与「鉴权边界的弱点」两类，均可加固，不影响日常自用。

审计方法：全仓危险原语扫描（eval / new Function / atob / String.fromCharCode / 长 base64 / 零宽字符 /
隐藏 `\u` 转义）、外联域名与 `fetch` 调用点清点、子进程与生命周期脚本清点、构建产物逐字节重建比对、
三方一致性（仓库源码 / npm tarball / 已安装包）、代理与隧道的鉴权代码逐行走查、依赖与 CI 审查。

## 一、没有问题的部分（正面结论）

| 项 | 结论 |
|---|---|
| 构建产物一致性 | 用源码自带的 `client/build.mjs` 在隔离目录重建 `client/client.js`，与仓库提交的产物**逐字节一致**（md5 `7edca93b…`），产物内无额外代码 |
| 三方一致性 | 仓库源码 = npm tarball = 本机已安装包（bin/lib/client 全一致），手机实跑的就是这份代码 |
| 外联 | 全仓 `fetch` 仅 9 处，**无一带请求体**；无 POST 外发、无 sendBeacon、无图片探针。域名只有 npm 版本检查、cloudflared 官方与 3 个 GitHub 加速镜像、清华 TUNA 软件源 |
| 子进程 | 只有自更新（用户点按钮触发）、自重启（`node -e` 助手，参数经 `JSON.stringify` 转义）、cloudflared 启动与解压 |
| 生命周期脚本 | 无 preinstall / install / postinstall |
| 局域网/公网鉴权 | 所有通道都用 `timingSafeEqual`（无 `===` 比较）；cookie、`?token=`、POST 登录三条路都走同一校验；WebSocket upgrade 同样校验；限流 5 次/60 秒 + 全局 50 次/60 秒 |
| SSRF / 开放代理 | 上游地址恒为配置的 `127.0.0.1:<dshPort>`，不读 `Host`/`X-Forwarded-For` 决定目标，不构成开放代理 |
| 注入型 XSS | 登录页、错误页、提示页全部由固定字符串拼装，唯一插值是一个整数秒数；客户端代码 0 处 `innerHTML` / `dangerouslySetInnerHTML` |
| 依赖 | `package-lock.json` 356 条 resolved 全部来自 `registry.npmjs.org` 且带 integrity 校验，无 git/http 依赖，无可疑包名 |
| CI | 无 `pull_request_target`、无 `curl | bash`、无 secret 外发 |

## 二、需要关注的问题

### 高：cloudflared 二进制下载没有完整性校验

`lib/tunnel.mjs` 从 GitHub Releases **和三个第三方加速镜像**（ghproxy.net / gh.ddlc.top / gh-proxy.com）下载
可执行文件，唯一校验是「文件大于 1MB」，没有 sha256、签名或版本钉死；下载后 `chmod 755` 直接 `spawn`，
且缓存在 `$DSH_HOME/dsh-pocket/bin/cloudflared` 会被长期复用（污染可跨重启持久化）。

- 风险：镜像运营者或被中间人可替换二进制 → 在本机以你的权限执行任意代码。
- 建议：钉死版本 + 校验官方 SHA256（或从官方 GitHub 域下载并核对 release 校验值）；缓存命中后也校验一次 hash。

### 高（条件）：鉴权边界依赖「可伪造的 Host」

`lib/proxy.mjs` 的 `policyHost()` 用「真实源地址等级 ≤ 声称 Host 等级」决定是否采信 Host。
Cloudflare 隧道回连源恒为 `127.0.0.1`（loopback，等级 0），于是**任何客户端声明的 Host 都被原样采信**；
叠加 `classifyHost()` 把 `localhost` / `127.*` / 空 Host / 无点单标签判成 loopback，攻击者只要发
`Host: 127.0.0.1` 就能让代理按「本机访问」放行（本机访问默认免密）。

- 影响面：通过公网隧道访问时，伪造 Host 可能绕过 PIN 直接进 DSH 界面。
- 建议：隧道回连场景下**不要**依据客户端 Host 判定保护级别；改为按「监听端口 + 连接来源 + 是否经隧道（`cf-connecting-ip` 存在）」推断，或对带 `cf-*` 头的请求强制鉴权。

### 高：状态接口回显两套访问密码

`lib/web-rpc.js` 的 `status` 在 `redactStatus()` 脱敏后又手动追加了 `accessToken` / `lanToken`（为了设置页展示）。
结合上一条（代理会改写 Host 让远程浏览器能过栅栏），**远程只要过一次 PIN，就能读到另一条线路的 PIN**，
单点失守会扩散到全部入口。

- 建议：默认只回显打码值（如 `ab12••••`），需要完整值时单独走一次「重新显示」动作并记日志。

### 中：代理主动改写信任头，让 PIN 成为唯一边界

`loopbackAuthority()` 删除 `host/origin/referer/sec-fetch-site` 并重写为 loopback + same-origin。
这解决了「DSH 只认本机」的问题，但也把 DSH 自身针对跨站/来源的防护全部架空 —— 一旦 PIN 泄露，
攻击者与你在本机浏览器里操作没有区别。

- 建议：至少保留 `Origin` 与 `Sec-Fetch-Site` 的真实值给上游（或用 `Sec-Fetch-Site: same-origin` 之外的信号），并在文档里明确「PIN 等价于本机登录」。

### 中：访问密码的多面泄露与生命周期

- `?token=` 命中后只种 cookie、**不重定向**，PIN 会留在地址栏与浏览器历史里，也会被原样转发给上游日志；
- cookie 缺 `Secure`（局域网是 http 无法加，但公网隧道是 https，应当按协议区分）；
- 30 天有效、无会话表、无「退出登录」，只能靠换 PIN 失效。

- 建议：种完 cookie 立刻 302 到无 token 的干净 URL；公网走 https 时加 `Secure`；提供「登出所有设备」。

### 中：自更新会把 npm 最新版直接装进正在运行的自己

`lib/index.js` 的「一键更新」执行 `dsh plugin update dsh-pocket --latest` 并自动重启，没有版本钉死与签名校验。
（这是正常的产品功能，不是后门；但它把 npm 账号的安全变成了你机器的安全边界。）

### 中（Windows）：自更新命令拼接

`spawn('dsh', [...], { shell: process.platform === 'win32' })` 在 Windows 上走 shell；
profile 名来自本机设置，正常不可远程注入，但若将来把 profile 暴露给 RPC/URL 参数，就会变成命令注入面。

### 低

- 登录页与提示页没有任何安全响应头（无 CSP / X-Frame-Options），可被嵌套 framing；
- 注入的内联脚本没有 nonce（页面 CSP 为宽松时可用）；
- `fileRead` RPC 可读本机任意文本文件（≤4MB）——仅限已鉴权会话，属「等同本机操作」的设计边界，但建议加目录白名单；
- 三个 GitHub 加速镜像属于「谁运营谁可信」的信任外推；
- 自更新与隧道下载使用 `@v4` 可变 action tag（CI），未钉 SHA。

## 三、给你的实操建议

1. **公网上线前**：把访问密码换成 16 位以上随机串（本仓库已把自动生成的 PIN 强化为 16 位、31 字符表，约 79 bit 熵）。
2. **不用时关掉公网隧道**：设置页一键关，或直接停掉 cloudflared；暴露面越小越好。
3. **在意二进制完整性**：把 `DSH_POCKET_CLOUDFLARED` 指向你自己校验过的 cloudflared，避免走镜像下载。
4. **别共用 PIN**：局域网与公网两套密码分开（默认就是分开的），泄露一套不至于全丢。
