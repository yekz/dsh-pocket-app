# 原生抽屉会话归档按钮设计

> 状态：方案 A 已获用户批准（m00235，交互改为长按显示）。本文件记录用户拍板的决定与实现者的裁量；签名、测试与提交切分见同日计划文档。

## 意图与 why

用户原话（m00001）：左侧栏增加归档图标按钮，触摸/点击会话后显示在会话右侧，点击归档，运行中的会话不显示归档按钮。
用户选定目标为手机 App 原生抽屉（m00132），并在 m00235 把交互改为：轻点会话行保持原来的直接打开会话行为；长按会话行才显示归档图标；点图标归档；running 会话不显示。

当前 DrawerView 的会话行只有状态点、标题、模型标签，点整行即 closeDrawer + openSessionInMode（DrawerView.kt:821）。没有归档入口。DSH 宿主已有归档能力，但 dsh-pocket 插件只读归档状态、不写入。

## Goals / Non-goals / Anti-goals

- Goal：非运行会话长按后在行尾显示归档图标，点图标归档该会话；运行会话永不显示该图标；轻点整行行为不变。
- Non-goal：不做取消归档入口；不做活动会话确认弹窗；不改插件只读归档逻辑；不加新插件 RPC 端点；不改 Rust 桥。
- Anti-goal：
  - 归档按钮出现在运行中的会话行上。
  - 点归档图标时误触发打开会话。
  - 归档调用打到错误的电脑（多机常驻 WebView）。
  - 归档接口不可用时整个设置页或抽屉装不上。

## 用户已定（theirs）

| 决定 | 出处 |
| --- | --- |
| 目标 UI＝手机 App 原生抽屉 DrawerView.kt | m00132 |
| 交互＝轻点仍直接打开会话；长按显示归档图标；点图标归档 | m00235 |
| running 会话不显示归档按钮 | m00001、m00235 |
| 方案 A：client 全局方法 + WebView 注入，不经 Node 网关 | m00235 |
| 先设计文档、再计划、批准后才编码 | m00132 |

## 约束

- 归档接口＝宿主 WebView 客户端服务 uiWorkspace.archiveSession(sessionId)，返回 Promise；活动会话会抛 WorkspaceArchiveError（code workspace/session-active）。running 会话不显示按钮，故正常路径不触发该拒绝。
- 多机隔离：每台电脑有独立常驻 WebView，加载在该机回环页；ResidentWebViewPool.evaluate(serverId, js)（ResidentWebViewPool.kt:194）把 JS 打到指定机器；未常驻时退回 NativeShell.evalScript（NativeShell.kt:1718）。
- uiWorkspace 不在 client/contract：ctx.inject(['uiWorkspace'], ...) 必须可选（try/catch + null 兜底），宿主没有该服务时钩子保持未定义，不得让插件装不上（照 client/index.jsx:1109-1116 现有写法）。
- client/client.js 是提交产物：改 client/index.jsx 后必须跑 node client/build.mjs（铁律 8）。
- 插件只读归档：test/guards/sessions-wiring.test.js:59 约束 lib/sessions.mjs 不得主动归档；本方案不碰 lib/，不触发该守卫。
- 归档事件（workspace/session-archived）会令会话快照刷新，图标消失即反馈；不另加成功提示。
- 工程契约：TDD 先红后绿；提交前 npm run check 全绿；MuMu 模拟器实测主路径；只提交本任务文件（铁律 2、9、17、21）。

## 决定（how，已定）

| 项 | 决定 |
| --- | --- |
| 全局方法名 | globalThis.__dshPocketArchiveSession(sessionId) -> Promise<boolean> |
| 方法行为 | workspace 为 null 或非函数返回 false；否则 await archiveSession(String(id))，成功 true、异常 false |
| 放置位置 | client/index.jsx apply(ctx) 内，紧邻 __dshPocketNewSession 之后 |
| Kotlin 桥 | ShellActions.archiveSession(serverId, sessionId)；NativeShell 实现，命中常驻池用 pool.evaluate，否则 evalScript |
| 图标 | Glyphs.Archive（复用 Path24，24 viewBox 归档盒 outline），15dp，取 p.muted |
| 行内位置 | 标题、模型标签之后的行尾；仅 !session.running 时创建并加入 |
| 显隐 | 初始 GONE；行 setOnLongClickListener：非 running 时置 VISIBLE 并返回 true，running 返回 false |
| 点击 | 图标 setOnClickListener：调 shell.archiveSession(serverId, session.id)；图标是独立可点子 View，点击不冒泡到整行，故不会打开会话 |

## 留待实现者的裁量

- 归档图标 24 viewBox 的具体 path 数据，照常见 archive outline 画法即可，不强制某一条。
- 归档图标与模型标签的左右顺序与间距，按现有行内布局观感微调（图标放最右、leftMargin dp(8f) 起）。
- 归档失败时的 flash 文案，若加则沿用现有 flash 风格；MVP 可不加。
