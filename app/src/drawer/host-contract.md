# 共享抽屉宿主契约（host contract）

> 目标：同一份抽屉代码（JS + CSS）跑在两个上下文。
> 1. 本地页：`app/index.html` + `app/src/main.js`，带 Tauri IPC 与 `localStorage`。
> 2. 远程页：DSH 远程 WebView，由 `app/src-tauri/src/lib.rs` 的 `REMOTE_FACADE_JS` / `REMOTE_FACADE_CSS` 注入，只有壳补推的数据、同源 `dshpocket://` 链接与 `window.PocketUI` 桥，没有 IPC。
>
> 字段名以源码为准：Rust `session_entry_json`（lib.rs:2700）、`REMOTE_FACADE_JS`（lib.rs:8699）、Kotlin `Models.kt` 的 `SessionSnapshot` 系列。协议常量以 Rust 为真源；本文件只解释「怎么接」，不复述业务算法。

## 0. 总原则（写实现前先读）

- 抽屉只画壳给的数据。在线判定、归档集合、线路选择、模型品牌、版本号、更新清单都不在抽屉里重算。
- 本地页与远程页的渲染逻辑必须共用。差异全部收进宿主 adapter：取数、跳转、主题、选色、清缓存。
- 网页/原生模式切换只在安卓端存在。桌面端（本地页与远程页）都没有这个能力，adapter 不提供 getMode / setMode，桌面工具条也不放这个按钮。
- 远程页的跳转只能走链接或原生桥，不能靠 IPC。桌面端 `dshpocket://` 由子 webview 的 `on_navigation` 拦下；手机端 `app_link` 返回 `http://tauri.localhost/?pocket_view=...` 真导航回本地页。
- 任何快照都有 `at` 字段，但 `at` 每轮都变。签名（是否重画）必须排除 `at`，只比会改变像素的字段。
- 视图状态（折叠、抽屉开合）与数据分开：折叠键 = 服务器id:工作区（本地页 localStorage，远程页 sessionStorage），不进快照签名。

## 1. 数据契约：快照结构

### 1.1 规范形状（Rust 聚合结果，lib.rs:2700 / 3069 / 3132）

```json
{
  "at": 1730000000000,
  "pending": false,
  "servers": [
    {
      "id": "s1", "name": "工位", "platform": "darwin",
      "online": true, "channel": "lan",
      "ms": 23, "lineLabel": "内网", "switching": false,
      "lanMs": 23, "wanMs": 0, "tailcatMs": 0,
      "notify": true, "notifyKinds": {"ask": true},
      "error": "", "stale": false, "staleAt": 0,
      "workspaces": [
        { "id": "w1", "path": "/p", "title": "项目",
          "sessions": [
            { "id": "u1", "title": "原始标题", "displayTitle": "给用户看的名字",
              "untitled": false, "blank": false, "running": true,
              "updatedAt": 0, "promptAt": 0, "turnAt": 0,
              "waiting": "", "waitKind": "", "planActive": false, "error": "",
              "model": {"model": "deepseek-v4.1-flash", "brand": "deepseek", "provider": ""},
              "tasks": {"total": 3, "completed": 1, "inProgress": 1, "pending": 1, "source": "", "segments": []},
              "agents": {"total": 2, "working": 1, "rows": [{"id":"a1","label":"子任务","startAt":0,"waiting":""}]}
            }
          ] }
      ] }
    }
  ]
}
```

- servers[].online：本轮是否拿到快照。有落盘缓存但本轮没连上时为 false 且 stale=true，下面仍画缓存内容并压暗。
- pending=true：逐台推送的中间态。未拉完的机器不算真离线，这段时间不画「连不上」横幅。
- servers[].ms / lineLabel / switching / lanMs / wanMs / tailcatMs 由 apply_session_line_meta（lib.rs:3038）按线路状态补。抽屉只画「当前走的那条线」，切网中写「切换中」。
- 会话过滤：blank=true 的会话只在它是当前打开那条时显示（本地页 main.js:782，远程页 facade 的 render 里按 curSession 过滤，lib.rs:9026）。归档不在抽屉里做，插件快照里没有已归档会话。
- displayTitle 优先于 title；untitled 或标题等于 id 时显示「新会话」。
- 会话状态（RUNNING / ASK / REVIEW / ERROR / IDLE）在 Kotlin 侧由 stateOf 从 running / waiting / error / updatedAt / promptAt 派生。共享抽屉 JS 一期只画 running 呼吸点与 model 标签；二期再把派生状态收进公共纯函数。
- 心跳（beat）和线路状态不在会话快照里：本地页从 pocket://status 事件拿 statusMap，远程页从 LINKS 注入项拿当前线路。

### 1.2 三处现有数据到契约字段的映射

| 契约字段 | 本地页 sessionsData | 远程页 window.__pocketSessions | Kotlin SessionSnapshot |
| --- | --- | --- | --- |
| 根 at / pending | RPC 与 pocket://sessions 同形状（main.js:510,516） | push_sessions_snapshot eval 写同名变量（lib.rs:3160） | SessionSnapshot.at / .pending（Models.kt:194） |
| servers[].id/name/platform | 同名（main.js:600,748） | 同名（facade render 的 byId） | ServerSessions.id/name/platform |
| servers[].online | server.online | snap.online / LINKS[i].online | ServerSessions.online |
| servers[].error | server.error → 离线横幅 | snap.error → pd-err | ServerSessions.error |
| stale/staleAt | server.stale 压暗 | snap.stale → .stale | ServerSessions.stale/staleAt |
| channel/ms/lineLabel/switching | statusMap 优先，server.* 兜底（main.js:702） | LINKS[i] 由 Rust 注入（lib.rs:7569） | LineStatus.channel/ms/switching（Models.kt:39） |
| workspaces[].id/path/title | 同名 | 同名 | WorkspaceRow.id/path/title |
| sessions[].id/title/blank/running | 同名（main.js:806-821） | 同名（facade sessionRow） | SessionRow.id/title/blank/running |
| sessions[].displayTitle/untitled | 同名（main.js:806） | 同名（lib.rs:8897） | 一期只从 title 读；二期补解析 displayTitle/untitled |
| sessions[].model{brand,model} | marks[brand] 画图（main.js:612） | BRANDS[brand] 画图（lib.rs:8876） | ModelTag / BrandMarks.kt |
| 在线/心跳 | pocket://status → statusMap[].beat | 没有心跳条；只有 LINKS 的延迟 | LineStatus.beat → 心跳面板 |
| 进行中 | sess.running → .running 类 | 同名 → pd-s.running | SessionRow.running + stateOf |
| 目标 | 一期未使用 | 一期未使用 | ShellEventBus 的 live.goal → renderGoal(active, sid, rounds)（NativeShell.kt:1411） |

## 2. 宿主 adapter 方法清单

共享抽屉只认 HostAdapter 这一个接口。实现放在两个宿主文件里，不放进共享 JS。

- 本地 adapter：app/src/main.js 顶层新增 const drawerHost = { ... }，直接用 invoke 与 window.__TAURI__.event。
- 远程 adapter：REMOTE_FACADE_JS 内部已有同名能力，抽成 var drawerHost = { ... }；不改其对外行为。
- Kotlin 原生抽屉不跑这份 JS；表中的 Kotlin 列仅标注等价动作，方便对齐一期/二期清单，不是 adapter 的实现方。

| 方法 | 用途 / 签名 | 本地页实现 | 远程页实现 | Kotlin 等价 |
| --- | --- | --- | --- | --- |
| getData() | 返回当前快照 {at,pending,servers}，同步 | 返回 sessionsData | 返回 SNAPSHOT（setter 已接 __pocketSessions） | NativeStateStore.sessions |
| getStatus() | 返回 statusMap，同步（线路/心跳） | 返回 statusMap，由 pocket://status 更新 | 返回 {}；线路读 LINKS | statuses: List<LineStatus> |
| getUpdate() | 返回最近更新清单 | window.__pocketUpdate 或本地缓存 UPDATE | window.__pocketUpdate || UPDATE（lib.rs:8765） | UpdateDialog.UpdateResult |
| getTheme() | 返回 dark/light，同步 | document.documentElement.dataset.themeOverride || matchMedia | DSH 页面自己的主题（读 prefers-color-scheme，不自己翻转） | Theme.isDark(activity) |
| setTheme(value) | 翻日夜 | 写 data-theme-override 覆盖属性；系统主题变化时撤销（main.js:1892） | 不翻转 DSH 页面主题；一期保留空实现，主题键不画 | Theme.setOverride(next); shell.applyTheme() |
| chooseColor() | 选主题色 | 本地页暂无入口，一期空实现；二期跳设置页 | 远程页不画选色键，一期空实现 | ThemeColorDialog(activity, shell).show() |
| clearCache() | 清会话缓存 | 暂无 IPC；二期在设置页做（远程页不画此键） | 不画此键 | ClearCacheDialog(activity, shell).show() |
| refreshSessions() | 重拉会话 | invoke(sessions_refresh) 并用代次 applySessions（main.js:1883） | 同源 fetch(/__dsh-pocket/sessions)，只合并当前这台，保留壳字段（lib.rs:9069） | shell.refreshSessions(done) + 下拉手势 |
| openSession(serverId, sessionId) | 打开会话 | pickSession()：invoke(open_session)，失败回退 connect()（main.js:899） | 当前机器：window.__dshPocketOpenSession(id) 或点 [data-session-id]；别台：dshpocket://switch?id=…&session=… / APP_PAGE?...pocket_session=（lib.rs:8795,8830） | shell.openSessionInMode(serverId, sid) |
| newSession(serverId, workspaceId) | 新建会话 | 本地页一期不画加号；二期接 Rust new_session（JNI 已通） | 远程页一期不画加号；二期点名 dshpocket:// 回本地页 | shell.newSession(serverId, workspaceId) |
| archiveSession(serverId, sessionId) | 归档会话 | 本地页一期不画归档键 | 远程页一期不画归档键 | shell.archiveSession(serverId, sid)；行尾键或左滑 |
| openSettings() | 去设置页 | openSettings() → showView(settings)（main.js:1115） | 链接 app_link(origin, settings)：桌面 dshpocket://settings，手机 APP_PAGE?pocket_view=settings（lib.rs:7764） | shell.openSettings() |
| openUpdate() | 查更新 | invoke(app_version) + checkUpdate()（update.js），清单走 Rust fetch_text | 点版本号就地判断 window.__pocketUpdate，不跳页；「立即更新」走 window.PocketUI.update(url) 或 window.open（lib.rs:9301） | shell.checkUpdate → UpdateDialog |
| toggleSidebar() | 左栏面板 | 本地页没有 DSH 侧栏按钮；一期空实现 | 点 [data-mobile-nav="toggle"] 或 DSH 图标（lib.rs:8054） | shell.toggleSidebar() |
| toggleRightbar() | 右侧栏 | 本地页一期空实现 | 点 DSH「打开/收起右侧边栏」；有原生桥时走 window.PocketUI.rightOpen/close（lib.rs:8038,9926） | shell.toggleRightbar() |

## 3. 事件订阅与重画

契约事件统一叫 onChange(kind, payload)。抽屉注册表里只认三种：data（快照）、status（线路/心跳）、goal（目标）。重画统一走 renderIfChanged()：先算签名，签名变了才重建 DOM。

| 事件 | 本地页（Tauri） | 远程页（注入） | 抽屉侧动作 |
| --- | --- | --- | --- |
| 数据变化 | pocket://sessions → applySessions(payload, ++sessionsGen)，抽屉开着才 renderDrawer()（main.js:1852）；打开抽屉与点刷新另调 sessions_refresh | Rust push_sessions_snapshot eval window.__pocketSessions = …；Object.defineProperty 的 setter 接住并 render()（lib.rs:8753） | 更新 data 缓存 → renderIfChanged()。慢回包用代次拦：旧包不能盖新 SSE 包 |
| 状态变化 | pocket://status → statusMap = payload；强制清一次抽屉签名缓存再重画（main.js:1817） | 没有实时事件；线路读数随 LINKS 在注入那一刻烘入，切机器/整页重载才更新 | 只更新线路行；不重画会话列表 |
| 目标变化 | 一期本地页没有目标事件；二期订阅 Rust pocket://live 或等价事件 | 一期远程页没有目标事件；二期走同源 /__dsh-pocket/live?session= 轮询（lib.rs:8205） | renderGoal(active, sessionId, rounds)：只重画进行中区那一行；签名含 goalSessionId + rounds，轮次变化也要重画（DrawerView.kt:332） |

签名细则：

- 本地页 drawerSig = JSON.stringify([servers, activeSession, [...foldedWs].sort()])（main.js:570）。
- 远程页 pdSig = JSON.stringify([LINKS, SNAPSHOT.servers, currentSessionId(), sortedFold])（lib.rs:8945）。
- Kotlin signature(snapshot) 另外把 currentSessionId / sessionsNote / 目标三元组算进去（DrawerView.kt:1397）。
- 统一后：签名 = servers + activeSession + foldedKeys + statusLine + goalTuple。at 永不入签名。

## 4. 一期必须 / 二期补齐

> 一期验收判据：共享 JS/CSS 抽出后，本地页 #drawer 与远程页 #__pocket_drawer 都按同一份代码画出「电脑 → 工作区 → 会话」三级结构；下列一期动作在两个上下文都可点、不报错。

- 一期必须：
  1. 快照结构统一为 1.1；本地页与远程页都从 adapter getData() 读同一形状。
  2. 三级列表：机器行（平台图标 + 线路 + 离线横幅）、可折叠工作区（计数保留）、会话行（displayTitle 回退 + model 标签 + running 点）。
  3. 空白会话过滤与当前会话高亮：两端都按 activeSession/currentSessionId 判定。
  4. 数据事件与代次：本地 pocket://sessions、远程 __pocketSessions setter；at 不进签名；慢回包不能盖新数据。
  5. refreshSessions()：本地 invoke(sessions_refresh)，远程同源 fetch 且只合并当前机器。
  6. openSession()：当前机器就地打开；别台机器按平台走 dshpocket://switch 或 APP_PAGE?pocket_server=…，会话 id 用 session / pocket_session 参数捎过去。
  7. openSettings() 与 openUpdate()：远程页设置走 app_link；更新在远程页就地出结论，不跳页。
  8. 开合与互斥：抽屉/右侧栏不能同时展开；原生桥 PocketUI.setDrawerOpen 在两端都存在时正确转给原生壳。
  9. getTheme() / setTheme()：本地页日夜切换；远程页不改 DSH 页面主题，主题键不画。
  10. toggleSidebar() / toggleRightbar()：远程页已有实现，抽出后行为不变；本地页空实现。

- 二期补齐：
  1. newSession()：远程页加号 → 本地页 new_session；本地页也画加号。
  2. archiveSession()：共享抽屉画归档键/左滑手势；Rust archive_session 已通，前端需接。
  3. clearCache()：本地页设置页与远程页都不画此键；二期开放入口时本地走 Rust 命令，远程页仍只跳设置页。
  4. chooseColor()：两端选色键；本地页接主题色设置，远程页只回本地设置页。
  5. 目标（goal）与进行中区：共享 JS 画靶心与轮次，事件从 Rust pocket://live / 同源 /__dsh-pocket/live 来。
  6. 会话完整状态（ASK/REVIEW/ERROR/IDLE）与 tasks / agents 明细：把 Kotlin stateOf 的判定收进公共纯函数，两端共用。
  7. 心跳 16 格与诊断面板：本地页 pocket://status.beat 已有；远程页一期不画，二期定注入方案。
  8. 本地页 toggleSidebar() / toggleRightbar()：本地壳目前没有 DSH 侧栏，待产品确认是否补。

## 5. 已知边界（不要在本契约里绕开）

- 远程页拿得到别台机器的会话全量：壳每 10 秒聚合后通过 __pocketSessions 补推，全量可见。远程页只缺插件原始快照的壳字段（id/online），所以刷新只能合并当前这台，不能整块替换。
- 远程页不能直接 location.href 跳别台机器。壳要做线路选择、PIN 校验、切视图。导航权只在壳。
- 远程页没有更新清单的拉取能力（清单服务器无 CORS），只能读壳补推的 __pocketUpdate。
- 手机端 app_link 是真导航到 http://tauri.localhost/，桌面端是 dshpocket:// 内部协议。adapter 不能自己拼地址，统一用 Rust 注入的值。
- 原生壳（Android）的抽屉是 Kotlin View，不跑这份 JS。本契约约束的是桌面本地页与远程注入页；Kotlin 列只用于功能对齐。
