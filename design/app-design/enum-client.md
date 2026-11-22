# App WebView 页面与 client/ 组件枚举（只读，未改文件）

## 0. 先说结论

- App 是 Tauri v2 壳。WebView 里跑两类页面：**本地壳页** `app/index.html`（会话页 / 原生聊天页 / 设置页 / 抽屉 / 三个 dialog）与**远程 dsh web 整页**（连接电脑后由 Rust 导航过去）。
- `client/` 不是独立路由应用，是以插件形式注入远程 dsh web 的两个挂载点：`settings.section` 的「手机访问」页签 + 移动端适配（`client/mobile/*`）。`client/client.js` 是 esbuild 产物，勿手改（`client/build.mjs:1-63`）。
- **重要纠偏**：`client/` 设置页签和 Android 原生设置页里**都没有「缓存 / 主题」分区**。任务描述里的这两项要这样落地：缓存＝抽屉底栏「刷新会话并清插件缓存」（`DrawerView.kt:174-181`、`PluginCache.kt:10-15`），主题＝跟随系统/宿主的 `prefers-color-scheme` 与 `body[data-ds-dark-theme]`，没有用户开关。证据见 §5。

## 1. 目录结构与入口

```
app/src/                         app/index.html + src/main.js（入口 <script type=module src="/src/main.js"> index.html:211）
  main.js 1900   路由/视图/连接/抽屉/扫码/更新
  style.css 1118 本地页设计变量
  chat.jsx 625   本地聊天页（CopilotKit v2，动态 import）
  shell-embed.js 199  已退役 iframe 池（main.js 不再引用，文件头 1-3 行）
  ipc-fetch.js 172 / history*.js / chat-*.js / split-layout.js / view-mode-store.js / update.js 等

client/
  index.jsx 1279  入口：apply(ctx)→settings.section + mobileApply(ctx)（1264-1277）
  api.js 104      RPC 契约 POCKET_ENDPOINTS + redactStatus + compareVersions
  pocket-locales.js 286  zh/en 词典（NS='pocket'）
  build.mjs / client.js(产物 1261)
  mobile/
    mobile-apply.tsx 671  适配总入口（29-662）
    mobile.css.ts 1249    MOBILE_CSS 字符串（16-1249）
    MobileNavOverlay.tsx 331 / MobileNavToggle.tsx 57 / MobileDrawerFooter.tsx 61 / MobileIcon.tsx 31
    domScheduler.ts 305 / fileGuard.ts 222 / icon-compat.mjs 90 / layout-mode.mjs 46 / nav-targets.mjs 105 / locales.ts 23
```

路由（无前端 router，靠视图切换与 query）：

| 路由/参数 | 含义 | 源码 |
|---|---|---|
| `?pocket_view=settings\|add\|chat\|update` | 远程页点抽屉按钮后真导航回本地页的落地参数；Rust 侧拼链接 | `lib.rs:6718-6732, 6762-6773`；`main.js:1685-1740` |
| `?pocket_server=…&pocket_session=…` | 跨机器/跨会话落地参数，本地页据此 `invoke('connect')` | `main.js:1741-1775` |
| `dshpocket://settings\|add` | 桌面端子 WebView 用自定义协议拦导航（手机端走 URL 参数） | `lib.rs:6724-6731` |
| `?dsh-layout=desktop\|mobile\|auto` | Web 侧布局模式，URL > localStorage `dsh-pocket.layout` > `matchMedia(1023px)` | `layout-mode.mjs:12-35`；`mobile-apply.tsx:29-44` |
| `?navbust=N` | 换线强制重新取文档；横屏追加 `dsh-layout=desktop` | `lib.rs:5286-5299` |
| 本地视图枚举 | `VIEWS = session/settings/chat`，`pocket.lastView` 记忆 | `main.js:1001-1006, 1014-1030` |

## 2. 页面 / 组件结构化清单

### 2.1 App 本地 WebView 壳（app/index.html + main.js）

| 页面/组件名 | 入口 | 区块 | 状态 | 源码 file:line |
|---|---|---|---|---|
| 会话页 `#session` | 默认落地 / `showView('session')` | 空态（d 标 / 标题 / 副标题）、`sessionResume`、`sessionPick`、底栏工作区 | 默认可见；有上次会话时自动续接；`pocket_view` 时隐藏 | `index.html:41-70`；`main.js:1014-1030, 1685-1735` |
| 原生聊天页 `#chat` | `openChatView(serverId, sessionId)` | 骨架屏 `#chatRoot.chat-skeleton`、聊天底栏 | `showView('chat')` 显；桌面/网页模式动态 import `chat.jsx` 挂 React；Android native 模式不挂 React（`viewModeStore==='native'` 直接 return） | `index.html:72-91`；`main.js:1034-1079`；`chat.jsx:1-12` |
| App 设置页 `#settings` | 抽屉底部设置键 / `?pocket_view=settings` | 头部（‹返回 / 设置 / ＋扫码）、分组「电脑」、机器卡片 `#list`、空态 `#empty`、检查更新行 `#updBtn`、提示语 | `body[data-view=settings]` 时隐藏 App 顶栏；机器卡片含在线/离线、线路（内网/中转/Tailcat）、编辑/删除 | `index.html:93-129`；`main.js:1108-1120`；`style.css:97, 160-187`；`main.js:318-447` |
| 工作区抽屉 `#drawer` | `openDrawer/closeDrawer` | `#drawerBody` 机器→工作区→会话树；底栏：版本号、刷新、设置 | 推送式（`body.drawer-open` 正文右移），无遮罩；桌面可折叠工作区按 `foldedWs` 记忆 | `index.html:135-159`；`main.js:492-500, 521-566, 568-867` |
| 编辑电脑 dialog `#editor` | `openEditor(seed)` | 名称、内网 URL/PIN、中转 URL/PIN、Tailcat 直连、说明、取消/保存 | 扫码进来时预填；字段按当前线路选填 | `index.html:162-181`；`main.js:1415` |
| 更新 dialog `#updDlg` | `openUpdDlg(info)` | 版本、更新说明、稍后/立即更新 | 版本号在抽屉与设置页两处可点 | `index.html:183-191`；`main.js:1575, 1638` |
| 扫码 dialog `#scanner` | `startScan()` | 视频取景框、粘贴框、取消/用这段配置 | jsQR 动态 import（约 120 KB 仅点扫码时下载） | `index.html:192-201`；`main.js:1486, 1526` |
| 切机过渡层 `#bootCover` | `showBootCover/hideBootCover` | 「正在切换…」 | `?pocket_server` 时首帧挂 `data-boot-cover=1`，8s 兜底揭开 | `index.html:11-29`；`main.js:20-35` |
| 分屏把手 `#splitHandles` | `renderSplitHandles()` | 桌面端两子 WebView 之间的拖拽缝 | 仅桌面（手机单 WebView 无并排） | `index.html:206-208`；`main.js:1283-1393` |

### 2.2 远程 WebView 页中的 client 设置页签「手机访问」

入口：`ctx.slots.inject('settings.section')` → `register({id:'pocket', order:1, label: translate('section')}, PocketSettingsTab)`（`index.jsx:1264-1277`），与「通用/模型/插件」同级，order 1＝通用之后。状态轮询 3 s（隐藏页面跳过）、版本检查 5 min、明文 PIN 与二维码按需 RPC（`index.jsx:126-129, 156-169, 199-262`）。

| 区块 | 控件与状态 | 源码 file:line |
|---|---|---|
| 页头 | 标题「📱 手机访问」+ 副标题；右侧开发者/Star 链接 | `index.jsx:669-681`；`pocket-locales.js:7-12` |
| 已重启横幅 | `restartNotice && !isDesktop`；蓝色左边条；「知道了」关闭；2 s 后 `location.reload()`（sessionStorage 去重） | `index.jsx:186-195, 685-692` |
| 更新横幅 | `updateInfo && !isDesktop`；黄色左边条；四态：有新版/更新中/已更新待重启/自动重启；按钮 更新/重启/禁用；倒计时 `elapsed()`；桌面端不渲染 | `index.jsx:236-262, 264-300, 694-720` |
| App 添加二维码 | `addInfo?.addQr` 时显示；220 px QR + 说明；只读 payload 输入框 + 复制按钮（`payloadCopied` 1.6 s 回退） | `index.jsx:722-759` |
| 局域网访问 | 标题行 `Switch(lanEnabled !== false)`；关闭→警告文案；开启且有 `lanUrl`→二维码/地址/密码/高级；无地址→「代理未就绪…」 | `index.jsx:761-769, 802` |
| └ 访问密码 | `Switch(lanAuthEnabled !== false)`；关→直连提示；开→掩码 `pins.lan`＋刷新（旧密码作废）＋自定义；`lanPinCustom` 显示警告；`customPin.which==='lan'` 切输入态（8–64 位、字母数字、Enter 保存/Esc 取消） | `index.jsx:402-419, 514-554, 773-783` |
| └ 高级·手动选地址 | `advOpen` 折叠；值＝`lanIpOverride` 或「自动（推荐）」；select 候选来自 `lanCandidates`，空值恢复自动 | `index.jsx:505-512, 784-800` |
| 代理端口 | number 输入 1–65535；`portDraft` 草稿、`portBusy` 禁用保存、`portSaved` 绿色提示；`proxyPortSetting !== proxyPort` 时显示「重启后生效」 | `index.jsx:647-667, 805-828` |
| 公网访问 | `tunnelUrl ? 关闭公网（红字次级按钮）: 开启公网访问（主按钮，disabled=busy\|\|tunnelStarting）`；开启前必弹免责确认；进度态 downloading/starting/registering 带秒数，error 红字 | `index.jsx:305-343, 582-584, 830-846` |
| └ 二维码与防钓鱼 | `tunnelQr` + 按模式取提示；黄条「链接仅本次有效、勿收藏」 | `index.jsx:847-851` |
| └ 地址模式 | 只剩「自建中转」一颗常亮按钮；随机域名/固定域名（Cloudflare）通路已关闭，相关 JS 仍保留但 UI 不展示 | `index.jsx:585-594, 853-857` |
| └ 自建中转（relay） | `selfMode && !relayCfg`→摘要（地址、密钥已配置/未配置）＋修改＋缺配置红字；`relayCfg`→地址/密钥输入（留空保持原值）、保存/取消、说明与警告、错误行 | `index.jsx:364-377, 606-610, 900-942` |
| └ 固定域名（named，遗留路径） | `namedMode && !tunnelCfg`→摘要/Token 状态/修改；`tunnelCfg`→域名+Token 表单、安全提示、错误；当前 UI 不可达（Cloudflare 通路关闭） | `index.jsx:348-362, 602-605, 859-899` |
| └ 公网访问密码 | `status.tokenSet` 时显示掩码＋自定义；`publicPinCustom` 提示；按模式追加安全警告 | `index.jsx:514-535, 945-957` |
| Tailcat 直连 | `Switch(tailcat.enabled===true)`；说明「连上内网/中转自动配对，无配对码 UI」 | `index.jsx:478-487, 962-969` |
| 手机端右边栏 | `Switch(mobileRightbarEnabled !== false)`；写入 `body[data-dsh-pocket-mobile-rightbar]` 并派发事件，供 `mobileApply` 同步 | `index.jsx:57-61, 467-476, 971-977` |
| 任务通知 | `Switch(notifyEnabled !== false)`；权限三态 granted / 允许·重新授权 / denied·unsupported·default；开启时顺手申请权限 | `index.jsx:421-452, 979-997` |
| 按事件类型 | 5 行 ask/plan/approval/done/error；总开关关闭时文字 `opacity:.5`、开关不可切；乐观更新失败回滚 | `index.jsx:16-24, 454-465, 999-1012` |
| 错误行 | `error` 存在时红字（`errText` 按当前语言取「中文｜English」半边） | `index.jsx:610-616, 1014` |
| 恢复出厂设置 | 底部红字按钮 → 确认弹窗（清单含开关/公网/密码复位，服务端也校验 `confirm:true`） | `index.jsx:379-400, 1016-1035` |
| 局域网开关确认弹框 | `lanToggleOpen = null\|true\|false`，标题/文案随目标态变化 | `index.jsx:491-503, 1042-1052` |
| 免责声明弹框 | `disclaimerOpen`，勾选框 `disclaimerChecked` 未勾选时确定按钮 `disabled` + `opacity:.5`，每次开启公网都弹 | `index.jsx:305-339, 1054-1073` |
| 轻量 Toast | 屏幕中央，`showToast` 2.6 s 自动消失（重置成功/失败用） | `index.jsx:617-625, 1037-1040` |
| 页脚 | GitHub Issues 反馈链接、退出登录（`POST /__dsh-pocket/logout` 后刷新） | `index.jsx:571-581, 1075-1082` |

复用子组件：`QrImage`/`QrArea`（memo，防 3 张 base64 二维码随父组件重渲染，`index.jsx:87-102`）、`Switch`（iOS 风 36×20，`633-637`）、`row`（上分隔线 layout，`640-643`）、`modeBtnStyle`（选中态主色填充，`626-631`）、`customPinRow`/`customBtn`（`537-554`）。

### 2.3 client 移动端组件（挂到远程页宿主 slot）

| 组件名 | 入口 | 区块 | 状态 | 源码 file:line |
|---|---|---|---|---|
| `mobileApply` | `apply(ctx)` 末行调用 | 布局判定、CSS 注入、状态栏、键盘、文件守卫、文案替换、slot 注册 | `layout==='desktop'` 直接 return，不注入任何东西 | `index.jsx:1254-1255`；`mobile-apply.tsx:29-44, 76-85` |
| `MobileNavToggle` | slot `conversation.session.header.actions` id `mobile-nav-toggle` | 目录开关 `[data-mobile-nav=toggle]`、文件浏览 `[data-mobile-nav=files]` | 宽屏 CSS 隐藏；files 切 `data-aionui-explorer-open` | `mobile-apply.tsx:628-636`；`MobileNavToggle.tsx:25-56`；`mobile.css.ts:1237-1247` |
| `MobileNavOverlay` | slot `shell.overlay` id `mobile-nav-overlay` | 压暗背板 `[data-mobile-nav=backdrop]`、悬浮目录键 `[data-mobile-nav=fab]` | 仅 `matchMedia(max-width:1023px)` 渲染；开/关镜像 `data-sidebar-collapsed`；导航行点击后关抽屉、点抽屉外关、Esc 关（模态优先） | `mobile-apply.tsx:638-646`；`MobileNavOverlay.tsx:24-37, 50-73, 77-125, 153-310` |
| `MobileDrawerFooter` | slot `sidebar.footer.action` id `mobile-nav-session-log` | 文件浏览 + 导出会话日志 | 无当前会话时日志按钮 `disabled`；files 打开 explorer 后顺带关抽屉 | `mobile-apply.tsx:648-661`；`MobileDrawerFooter.tsx:28-60` |
| `MobileIcon` | 上述三个组件内部 | 宿主原图标 / 文本回退 `☰ ⤓ ▤` | 宿主无导出时回退，避免 `undefined` 导致 slot 崩溃 | `MobileIcon.tsx:19-31`；`icon-compat.mjs:23-49, 84-90` |
| 文件守卫 + 复制按钮 | `startFileGuard(readFile)` | 拦截桌面 `openPath` 点击、隐藏「添加工作区」、文件链接旁注入 `[data-mobile-nav=copy-file]`、提示 toast | 仅窄屏；经 `pocket.fileRead` RPC 读正文写剪贴板 | `mobile-apply.tsx:536-573`；`fileGuard.ts:38-55, 72-101, 110-193` |
| 共享 DOM 调度器 | 被 8+ 个 effect 复用 | `subscribeDom`（content/attributes/characterData），`requestAnimationFrame` 一帧一批 | 最后一个订阅注销时自动断开 observer | `domScheduler.ts:1-16, 139-178, 243-294` |
| 纯函数模块 | `layout-mode.mjs` / `nav-targets.mjs` | 布局优先级解析；抽屉导航目标与浮层豁免 | 无 DOM 依赖，可 node 单测 | `layout-mode.mjs:12-35`；`nav-targets.mjs:20-105` |

### 2.4 与原生页的边界（设计稿必须分开画）

| 原生页/机制 | 说明 | 源码 |
|---|---|---|
| Android 不用 Web 壳 | 顶栏、抽屉、设置页、增删电脑、更新提示全部 Kotlin View 画在 `decorView` 上；桌面保留 Web 壳 | `app/README.md`「安卓原生壳」节 |
| 原生设置页 `SettingsView` | 分区＝「电脑」卡片组 + 检查更新 + 通知与权限 + 诊断日志 + 崩溃记录；顶栏/滚动区/底栏三段；每次状态推送只重画卡片区与底栏数值 | `SettingsView.kt:17-26, 57-157, 164-186` |
| 原生通知设置 `NotifySettingsView` | 按 KINDS 逐类开关 + 省电策略提示 | `NotifySettingsView.kt:69-77, 125-136, 236-250` |
| 远程页 → 本地页跳转 | 桌面 `dshpocket://<view>`；手机真导航 `http://tauri.localhost/?pocket_view=<view>`；SDK 侧不读远程 DOM | `lib.rs:6718-6732, 6759-6773`；`main.js:493-496` |
| 远程页 → 本地页会话定位 | `pocket_server` / `pocket_session` 参数，本地页走 `invoke('connect')` 验 PIN 再导航；原生模式直接 `openChatView` 不 connect 远程整页 | `main.js:1712-1775` |
| client 暴露给壳的钩子 | `__dshPocketOpenSession` / `__dshPocketOpenInWorkspace` / `__dshPocketNewSession` / `__dshPocketArchiveSession`；`postMessage` 只认 `event.source===parent`；`__dshPocketReady` 标记 | `index.jsx:1099-1252` |
| 已退役 iframe 池 | `shell-embed.js` 仅留纯函数供测试，main.js 不再引用（跨站 iframe 带不上凭据） | `shell-embed.js:1-3` |

## 3. 移动端适配规则（写进设计规范的硬约束）

1. **布局模式**：`?dsh-layout` > `localStorage('dsh-pocket.layout')` > `matchMedia(max-width:1023px)`；`desktop` 模式整段 mobile 逻辑不挂载（`mobile-apply.tsx:29-44`；`layout-mode.mjs:12-35`）。
2. **断点**：主适配 `@media (max-width:1023px)`（`mobile.css.ts:158`）；输入 16 px 防 iOS 聚焦缩放用 `max-width:1024px`（`1227-1233`）；桌面隐藏移动控件用 `min-width:1024px`（`1237-1247`）。
3. **抽屉**：侧栏列 `position:absolute`、`max-width:92vw`、`z-index:1200`、`translateX(-110%)`；展开态必须 `transform:none`（不用 `translateX(0)`，否则 fixed 对话框被抽屉困住）；主列 `grid-column:1/-1` 应对宿主 `[1fr,0,0]` 与 `[0,1fr,0]` 两种网格（`mobile.css.ts:182-268`）。
4. **安全区与系统栏**：保留系统状态栏，`viewport-fit=cover`，`env(safe-area-inset-top)`，动态 `<meta name=theme-color>` 跟随 `body[data-ds-dark-theme]` 下的 `body` 背景色；`gesturestart` 兜底（`mobile-apply.tsx:154-209`）。本地壳页另有原生注入的 `--safe-top/--safe-bottom`（`style.css:5-10`）。
5. **键盘态**：用 `visualViewport.height` 缩水 >150 px 判定展开、回到基线 <80 px 判定收起；写 `body[data-dsh-keyboard]`，CSS 收起模型行与 token 统计行、清底部 padding；禁用 `:focus-within` 方案（Android WebView 会丢焦点）（`mobile-apply.tsx:87-152`；`mobile.css.ts:441-477`）。
6. **统计行**：`[data-mobile-nav="stats"]` 固定 28 px 横向滚动条，含 turns/steps/LLM/TTFT/cache 与折叠进来的 TPS；皮肤可用 `body[data-pocket-stats="off"]` 整条隐藏（`mobile.css.ts:1057-1143`；`mobile-apply.tsx:363-450`）。
7. **宿主兼容**：aionui explorer/preview 列靠 `data-aionui-explorer-open` / `data-aionui-preview-open` 标记开关，宿主无该列时隐藏「文件浏览」入口（`mobile-apply.tsx:211-361, 457-534`；`mobile.css.ts:52-57, 805-879`）。
8. **选择器纪律**：只允许自有 `data-*`、宿主 `data-*`、宿主 class 后缀 `[class$=]` / `[class*=?]` 三类钩子，禁写构建哈希类名；每条宿主选择器上方必须写依赖结构与失效表现（`AGENTS.md` 铁律 16；`docs/开发/移动端样式钩子.md:10-20`；守卫 `test/guards/mobile-css.test.js`）。
9. **性能约束**：所有 mutation observer 收进 `domScheduler` 一帧一批，先判断变更点相关性再查询/重算，避免流式输出期全树扫描（`mobile-apply.tsx` 多处「性能修复 P0-1」注释）。

## 4. Web 侧设计变量在哪些文件

| 文件 | 变量体系 | 说明 |
|---|---|---|
| `client/index.jsx:41-55` | 直接消费 DSH 官方 `--dsw-alias-*`（bg-layer-1/2、border-l2/l3、label-primary/secondary/tertiary、button-primary-fill、brand-primary、state-warn/error/ok-primary、switch-thumb），全部带 hex 回退 | 按钮 md 36 px 胶囊、sm 28 px；正文 13 px；4 px 栅格。变量本身定义在宿主 `dsh-client-ui-theme/design-platform.css`，本仓库不定义 |
| `client/mobile/mobile.css.ts:16-1249` | 同一套 `--dsw-alias-*`，另用 `--ds-ease-in-out` / `--ds-ease-out` 动效曲线（`:125, 703, 708`） | 移动端全部颜色/圆角/边框跟随 DSH 明暗主题；本文件是字符串样式表，无独立 `.css` 文件 |
| `app/src/style.css:4-37, 39-66` | 本地壳页自定义 `:root`：`--paper/--surface/--surface-2/--ink/--ink-2/--muted/--faint/--line/--line-strong/--clay/--clay-deep/--clay-wash/--lan/--wan/--relay/--tailcat/--off/--shadow`；字体 `--serif/--sans/--mono`；`--drawer-w: min(80vw,320px)`；安全区 `--safe-top/--safe-bottom` | 浅色暖纸感；`prefers-color-scheme: dark` 整套换暖炭色；与远程页变量体系**不同**，设计规范需分两套 token |
| `design/native-chat/tokens.css`、`design/app-design/tokens.css`、`design/live-panel/panel.css:1`、`design/drawer.css` | 原型/设计稿 token，注明与 `app/src/style.css` 深色同源 | 仅作设计参考，非运行时 |
| `app/src-tauri/android/native/Theme.kt` | Kotlin `Theme.Palette`（paper/surface/ink/muted/clay/lan/wan/...） | 原生页的设计变量真源，与 `app/src/style.css` 语义对齐 |

## 5. 「缓存 / 主题」的准确定位（供纠偏）

- **缓存**：不是设置页分区。① 抽屉底栏刷新键＝「刷新会话并清插件缓存」（`DrawerView.kt:174-181`）；② 强制缓存实现 `PluginCache.kt:10-15`；③ 交接诊断面板显示「插件缓存 N 个 / M MB · 清空重下」（`docs/方案/2026-11-18-插件包缓存.md:53`、`:86-90`）；④ 远程页统计行里出现「cache」是会话指标，不是设置项（`mobile.css.ts:1058-1060`）。
- **主题**：没有用户开关。本地页系统级 `prefers-color-scheme`（`app/src/style.css:39-66`）；远程 DSH 页 `body[data-ds-dark-theme]`（`mobile-apply.tsx:154-165`）；Android 由 `Theme.palette(activity)` 跟随。原生设置页全部行已枚举为 电脑/检查更新/通知与权限/诊断日志/崩溃记录（`SettingsView.kt:103, 117, 131, 139, 147`），无「外观/主题」。
- 客户端设置页的全部 `t('…')` 键可在 `client/pocket-locales.js:6-145` 一一对账，其中无 cache/theme 键。

> 说明：全程只读；未写文件、未改仓库。以上 file:line 均可直接跳转核对。
