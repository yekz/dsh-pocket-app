# DSH 左侧「进行中」任务进度 + 子代理树 — 逐屏稿

三道闸已过（闸 1 形态/数据冲突已显性化，闸 2 假设已列，闸 3 完成定义＝看到观感后用户拍板）。
本轮只做高保真原型，不改 DSH 核心、不动 profile。

## 统一规格（三屏共用，来自 Android 源码，非我方杜撰）

来源：`app/src-tauri/android/native/Theme.kt`、`SegmentBar.kt`、`DrawerView.kt`。

| 项 | 值 | 出处 |
| --- | --- | --- |
| 纸底 / 面底 | #F0EEE6 / #FAF9F5 | Theme.light.paper / surface2 |
| 陶土（进行中） | #D97757 | Theme.light.clay |
| 深陶土（标题） | #A8502B | Theme.light.clayText |
| 墨 / 次墨 / 弱 | #141413 / #3D3B36 / #6F6B62 | Theme.light.ink / ink2 / muted |
| 强分隔线（轨道） | #D3CCBA | Theme.light.lineStrong |
| 完成格 / 线路绿 | #29C258 / #3F7A5A | SegmentBar.DONE_COLOR / Theme.light.lan |
| 进行中行高 | 28dp | DrawerView.ACTIVE_DP |
| 进度条层增量 | +10dp | ACTIVE_TASK_DP − ACTIVE_DP |
| 树行高 / 缩进 | 20dp / 34dp | ACTIVE_TREE_DP / TREE_INDENT_DP |
| 树上限 | 用户 2026-11-17 要求：不折叠，在跑几个全画几行（覆盖 Android 源码的 AGENT_TREE_MAX=3 + 溢出报数口径） |
| 分格上限 | 14 格，超出退连续条 | SegmentBar.MAX_SEGMENTS |
| 格间距 / 最小格宽 | 2dp / 3dp | GAP_DP / MIN_SEGMENT_DP |
| 模型标记 | 品牌方块 14px（首字母回退）+ 简化名 12px MONO | DrawerView.modelChip / brandLetter / shortModel / tidyModel |
| 模型简化口径 | 去品牌前缀、压版本号：`deepseek-v4.1-flash` → `D 4.1f` | DrawerView.shortModel + tidyModel |

口径：树只答「现在谁在干」，跑完的子代理不上树、不报数；在跑几个就全画几行，不折叠、不报数（用户 2026-11-17 覆盖 Android 的 3 行上限口径）。
行结构（用户 2026-11-17 定稿）：单个 DSH 实例，无平台图标、无本机/服务器分组。
第一行＝状态点 + 标题 + 已进行时长（时钟右缘与主行对齐）；第二行按「任务 · 子代理 · 模型」顺序放统计与标记（缺子代理时省该项）；再往下是分格进度条与紧接的在跑子代理树。
下钻：点节点打开子会话（宿主 `uiWorkspace.openSession`），点空白打开父会话。

## 屏 1 — 浮窗抽屉（主推）

- 方向卡·逻辑与来源：DSH 侧栏无常驻注入槽（cordis slots 实测只有 leading/trailing/hover/action 窄位），
  按用户 2026-11-17 追加约束「原地做不了就做浮窗」；形态照抄 Android 抽屉的「进行中」独立列。
- 借的是什么：安卓抽屉把 running 会话从分组列表里捞出来钉在最上面，一眼看到还剩几件事。
- 主角素材：无图片，主角是分格进度条与树形连线，全部用 CSS/Canvas 画（T0 素材档）。
- 骨架：仿真 DSH 左侧导航（搜索 + 工作区分组 + 会话行）→ 侧栏边缘「进行中 N」入口 →
  弹出浮窗（最多占屏高 45%，自带滚动）→ 每条含徽标行 + 进度条 + 子代理树。
- 胆量花在哪：浮窗不吃遮罩、不推正文，贴侧栏右缘弹出；和安卓抽屉「覆盖但不遮罩」一致。
- form 来自内容的哪里：分格＝任务一件一格；树＝一个在跑的子代理一行；溢出＝报数不画格。

## 屏 2 — 原地行内（对照）

- 方向卡·逻辑：若 DSH 后续开放常驻行内槽，可直接长在会话行里。
- 借的是什么：安卓「进行中」行的左轨与字号，进度条与树挂在标题下方。
- 骨架：running 行变高（28→38dp + 树），进度条与树作为行内附加层，整行可点转发。
- 胆量花在哪：行内膨胀会挤压长列表，故仅 running 行展开，空闲行原样。
- 落地前提：需新增 slot 或改 DSH 核心侧栏源码，升级会被覆盖（本轮不实施）。

## 屏 3 — hover 富卡（对照）

- 方向卡·逻辑：复用已实测存在的 `sidebar.session.row.hover` 槽
  （hover 卡内「relative time 与 trailing status line 之间」），零新增槽。
- 借的是什么：安卓进度条与树，收进悬停卡片。
- 骨架：鼠标停在 running 会话上 → 卡内展开进度条 + 树；移开即收，不占列表高度。
- 胆量花在哪：信息只在悬停时出现，稳定态列表保持现状；代价是触屏无 hover。

交付前自查：三屏尺寸统一 1440×900；正文 ≥14px、标签 ≥12px；对比 ≥4.5:1；
无杜撰图片链接；点击/悬停可交互。截图与 lint 因本机缺 playwright 走稳态轨道降级，
由用户在设计台肉眼确认观感（本模型纯文本，看不了截图）。
