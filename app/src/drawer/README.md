# 共享抽屉资产

`app/src/drawer/` 是桌面抽屉的唯一渲染真源。本地页与远程页使用同一份 JS 和 CSS。
契约真源是 [host-contract.md](./host-contract.md)。本目录不重算在线判定、线路选择、归档、版本号与更新清单。

## 文件

- `drawer.js`：导出 `mount(adapter, root)`、`update(snapshot)`、`destroy()`、`setOpen(bool)`。
- `drawer.css`：抽屉与桌面左侧竖条样式。颜色、间距、圆角全部走 `--dsh-drawer-*` 变量，不依赖宿主类名。
- `host-contract.md`：快照结构、adapter 方法与事件契约。

## 桌面本地页接入

1. 在 `app/index.html` 引入 `drawer.css`。
2. 在 `app/src/main.js` 里 `import Drawer from './drawer/drawer.js'`。
3. 实现 adapter，然后 `Drawer.mount(drawerHost, document.querySelector('#drawer'))`。
4. 数据事件到达时调 `Drawer.update(snapshot)`，开合时调 `Drawer.setOpen(true|false)`，卸载时调 `Drawer.destroy()`。

本地页把运行时状态留在 adapter 内。抽屉只从 `getData()` 取快照，从 `getStatus()` 取线路，从 `getCollapsed(key)`/`setCollapsed(key, value)` 读写折叠键。
`getCurrentSessionId()` 给出当前会话。数据事件慢回包的代次拦截由 adapter 负责。

## 远程页接入

远程页没有模块加载器。Rust 侧后续任务把 `drawer.css` 内容包进 `<style>`，把 `drawer.js` 去掉 `export` 行后在 `<script>` 内联求值。
求值后 `window.DshDrawer` 与 `window.dshDrawer` 均指向同一 API。
远程 adapter 与本地同名。清缓存键已从竖条和抽屉底栏移除。清缓存入口收进设置页，由宿主的设置页实现，共享 JS 不画这个键。
桌面端没有网页/原生模式切换能力，adapter 不提供 `getMode` / `setMode`，竖条也不放 mode 键。
竖条从上到下：APP 图标 → 窗口三键 → 分隔线 → 工具三键（日夜 / 选色 / 设置）→ 底部版本号。抽屉冷启动默认展开。

## adapter 方法签名

| 方法 | 用途 |
| --- | --- |
| `getData(): snapshot` | 返回 `{at, pending, servers}`，同步。 |
| `getMachines(): [{id,name}]` | 空快照时画机器骨架行。 |
| `getStatus(): statusMap` | 返回线路与心跳映射，同步。 |
| `getCurrentSessionId(): string` | 当前会话 id，用于高亮与空白会话过滤。 |
| `getCollapsed(key): boolean` / `setCollapsed(key, value)` | 读写工作区折叠键。键形如 `服务器id:工作区id`。 |
| `setData(snapshot)` | 可选。让 `update(snapshot)` 把快照写回 adapter。 |
| `refreshSessions()` | 重拉会话。 |
| `openSession(serverId, sessionId)` | 打开会话。 |
| `openSettings()` | 去设置页。 |
| `openUpdate()` | 查更新。 |
| `setTheme(value)` / `chooseColor()` | 主题、选色动作。清缓存由设置页实现，共享 JS 不调用。 |
| `setDrawerOpen(bool)` | 可选。开合变化时通知原生桥。 |
| `setSingleWindow()` / `splitScreen()` / `overview()` | 竖条窗口模式三键。 |
| `getVersion(): string` | 竖条底部版本号。 |
| `getInitialOpen(): boolean` | 可选。返回 `false` 时冷启动收起抽屉；默认展开。 |

契约里的 `getUpdate()`、`getTheme()`、`toggleSidebar()`、`toggleRightbar()` 由宿主 adapter 实现，抽屉渲染本身不直接调用。
未配置电脑时，抽屉渲染空态：插画 + 「还没有打开的会话」+ 主按钮「去设置添加电脑」。按钮走 `openSettings()`，不要求用户先选电脑。
按钮动作全部走 adapter，不在共享 JS 里拼 `dshpocket://` 或 `APP_PAGE` 地址。

## 渲染与签名

- 三级结构：机器行、可折叠工作区、会话行。原生不画工作区计数，桌面按对齐要求不画。会话标题用 `displayTitle` 回退。
- 空白会话只在当前会话时显示。当前会话高亮，进行中会话画呼吸点。
- 签名含 `servers`、当前会话、折叠键、线路、目标轮次；折叠键与 `at` 都不进签名。
- `at` 每轮都变，永远不进签名。签名未变时不重建 DOM。

## 验证

`node --check app/src/drawer/drawer.js` 验证 JS 语法。
本目录资产尚未接入构建流程，接入前不运行 `npm run build`。


## 运行态投影（Kotlin 真源）

drawer.js 同时承担左侧抽屉、桌面底栏与底栏浮窗的桌面统一渲染。桌面四件套：左侧竖条 + 工作区抽屉 + 底栏 + 底栏浮窗。浮窗入口是底栏胶囊，点胶囊开合浮窗；总结条左列是安卓特例，桌面不跟随。
LIVE 投影结构与 null 归一按 Kotlin parseLiveSnapshot，真源见 app/src-tauri/android/native/LivePanelView.kt。

新增 API：

- mount(adapter, root)：挂载抽屉、竖条、底栏与浮窗。
- updateLive(snapshot)：喂 /__dsh-pocket/live?session=… 投影，接受 JSON 字符串或已解析对象。
- parseLiveSnapshot(raw)：归一 LIVE JSON，解析失败返回 null。
- setGoal(goal)：单独更新目标投影，phase !== complete 视为进行中。
- updateStatus(statusMap)：只更新机器行线路和心跳，不整列重建。
- setPanelOpen(bool)：开合浮窗。
- setOpen(bool)：开合左侧抽屉。

浮窗六卡按有无数据出现：目标、时间线、任务、智能体团队、共享任务、空态卡。
时间线卡含任务/报告/树三页签、按 nodes.parent 的父子层级与折叠、P0/P1、done 百分比、分层报告、树列表切换。
目标卡按 phase 四态、正文三行展开、受阻原因、暂停/编辑/结束图标（只画不接行为）。
状态点五形：done 绿实心、in_progress 陶土带芯、ready 蓝圈、blocked 虚线圈、paused 双竖线。
归档走 archiveSession(serverId, sessionId)，乐观移除后 8 秒回滚。统计徽标顺序：目标靶心、子代理、任务。完成态去冗余，百分比不虚构，token 按万显示，null 不画该格。

补充 adapter 方法：

- toggleSidebar() / toggleRightbar()：底栏侧栏键。
- toggleOrientation()：底栏横竖屏键。桌面端按布局切换处理。
- newSession(serverId, workspaceId)：工作区加号。
- archiveSession(serverId, sessionId)：会话归档。
- markActioned(sessionId)：点开会话后清 REVIEW/ERROR。
- setPanelOpen(bool)：浮窗开合通知宿主。
- getMachines(): [{id,name}]：空快照时画机器骨架行。
- showToast(text)：归档回滚提示。
- handleGoalAction(action)：目标卡图标动作，action 为 goalPause / goalEdit / goalEnd。
