# 桌面端对齐基准：左侧抽屉 + 底栏 + 底栏浮窗

> 用户明确：这三者是核心，APP 端（安卓 Kotlin 原生壳）实现了大量功能与 UI 细节，桌面端必须对齐。
>
> **真源优先级（重要）**：
> 1. **唯一功能与交互真源 = 正在运行的 APP，即 Kotlin 原生实现**。它比任何设计稿都先进：LivePanelView.kt 1346 行、DrawerView.kt 2012 行、FootBarView.kt 591 行，含时间线三页签/父子树/折叠/分层报告、目标四态与展开、状态点多态、手势阈值等，设计稿均未画全。
> 2. design/app-v3 只是**落后的静态简稿**，仅作配色、字体、基础版式参考。不得按稿子的简化程度裁剪实现。
> 3. design/desktop-left-rail 是我早期做的桌面竖条简稿，同样落后，仅竖条布局可参考。
> 4. 数据真源 = Rust LIVE_PATH 与 Kotlin parseLiveSnapshot。
>
> 判据：拿不准某个细节怎么做，就去看 Kotlin 实现并照搬，不要看设计稿脑补。

## 0. 为什么桌面端要重做

桌面端现在有两套抽屉（本地 #drawer、远程注入 #__pocket_drawer），都只覆盖三级列表与少量按钮；底栏浮窗几乎没有。安卓端是第三套 Kotlin 实现，功能最全。方案 A 用共享抽屉 JS/CSS 作为桌面统一真源，本地页 import、远程页由 Rust include_str! 内联同一份。

## 1. 视觉参考（design/app-v3，落后于实现，仅配色/字体/基础版式参考）

- `overlays/panel.css`：浮窗卡片、底栏、分段条、胶囊、目标卡/成员行/状态点/进度条的完整 CSS。
- `task-goal-panel.html`：浮窗六张卡的样子（任务、目标、时间线三页签、智能体团队、共享任务、空态）。
- `bottom-bar.html`：底栏分段进度条 + 齿轮键 + 计数 + 两行胶囊。
- `left-sidebar.html`：抽屉的机器/工作区/会话三级 + 进行中区 + 底部。
- `shell/drawer.css`、`tokens.css`、`base.css`：抽屉与全局 token（纯白口径、Claude 字体、clay/green/blue 语义色）。

## 2. 左侧抽屉：功能清单（判据）

按 app/src-tauri/android/native/DrawerView.kt 逐项对齐：

1. 三级结构：机器 → 工作区 → 会话。空标题显示「新会话」。
2. 机器行：平台图标、名称、当前线路读数（内网/中转/Tailcat + ms）、16 格心跳条（点击查看诊断）、折叠、离线横幅、stale 压暗 0.55。
3. 工作区行：缩进、Plus 新建会话、折叠（本地 localStorage 持久化）、会话计数。
4. 会话行：状态点（RUNNING 呼吸陶土 / ASK 红问号 / REVIEW 蓝点 / ERROR 红叉 / IDLE 空心圈 / waiting / planActive）、标题、品牌色方块 + 去前缀短模型名、当前会话陶土高亮、归档（长按露出图标 / 右滑、running 不给图标、8 秒回滚）。
5. 进行中区：钉在列表与底栏之间、跨机器全部 running、不截断、自身滚动上限屏高 45%；每行含平台图标 + 状态点 + 标题 + 目标靶心 n/max + 子代理徽标 + 任务徽标 + 秒级计时 + 品牌图标；按 waiting 优先排序；点行进会话。
6. 手势：下拉刷新（slop 24dp、跟手 0.5、上限 96dp、过 56dp 松手触发）、左滑归档（slop 10、触发 24、上限 96）、左缘右滑开（velocity 800 或 35% 宽）、左滑关。
7. 空态：读取中画机器骨架行 + 每秒进度文案；离线保留上次快照 + 故障横幅；无会话/全归档各有一句说明。
8. 冷启动：桌面端左栏保持展开。

## 3. 底栏：功能清单（判据）

按 app/src-tauri/android/native/FootBarView.kt 逐项对齐：

1. 上沿分段进度条：一格一条任务，done 绿 / in_progress 陶土按自身百分比填 / blocked 红 / pending 灰轨；有任务时顶替 1dp 分隔线。
2. 左组：工作区键（开关同一颗）、进行中数字（>0 才显示）、侧边栏键。
3. 右组：右侧栏键、横竖屏键（桌面端保留布局切换，与安卓一致）。
4. 中间胶囊：第一行时间线活动树标题（仅 Timeline 时），第二行目标靶心 + 轮次 + 任务计数 + 子代理计数；两行都空则隐藏。
5. 胶囊即浮窗开关：点一下摊开、再点收起；摊开时胶囊换陶土淡底、文字转深陶土。**桌面端保持底栏设计，胶囊就是浮窗的唯一入口**（安卓端因底栏胶囊被卸载才改挂总结条左列，那是安卓特例，桌面不跟随）。
6. 目标态：靶心 + n/max 挂在胶囊，权威从 liveSnapshot.goal 判定（phase != complete）。

## 4. 底栏浮窗：功能清单（判据）

按 app/src-tauri/android/native/LivePanelView.kt 逐项对齐。浮窗从底栏背后向上抽出，遮罩只到底栏上沿，点遮罩/上滑收起。六张卡按有无数据出现：

1. 目标卡：标题随 phase（进行中/已暂停/受阻/已完成）、卡头「状态 · 更新于 hh:mm · 第 n/max 轮」、正文默认 3 行可点展开、受阻原因单列、paused/blocked/complete/active 四态。
2. 时间线卡：任务/报告/树三页签（只有多棵树才给树页签）、按 nodes 画父子层级（缩进 + 竖连接线、组可折叠）、P0/P1 徽标、done=[x,total] 百分比、详情小字两行、报告按 L0/L1/L2 + 时间窗 + 工具数、树列表可切换查看。
3. 任务卡：卡头 n 完成 · n 进行 · n 待、分段进度条、done 删除线、in_progress 陶土点 + 「进行中」。
4. 智能体团队卡：卡头「N 位 · M 在跑」、默认只画在跑的（没有则前 4 位）、点卡片切全员、每行状态点 + 名字 + 活跃时长 + token（万，null 不写 0）。
5. 共享任务卡：卡头「N 条 · M 未完成」、done 删除线、in_progress 陶土 + ownerName、blocked「等 N 个前置」、ready「就绪」。
6. 空态卡：五段都空时只留一张「这一刻没有清单」。
7. 状态点四形：done 实心绿 / in_progress 陶土带芯 / ready 蓝圈 / blocked 虚线圈 / paused 双竖线。
8. 每个字段与交互的 JSON 键以 Kotlin parseLiveSnapshot 为准（todos/todoSegments/goal/agents/team/timeline 等）。

## 5. 数据契约（LIVE_PATH）

Rust `LIVE_PATH = "/__dsh-pocket/live"`（lib.rs:2075）。桌面端从同源 `/__dsh-pocket/live?session=…` 取，与安卓同一份投影。解析键、null 归一、segments/reports/nodes/trees 结构照 Kotlin parseLiveSnapshot（LivePanelView.kt 末尾）。

## 6. 完成判据

- `cargo test --lib` 与 `npm run build` 全绿，守卫覆盖底栏按钮集、浮窗六卡、抽屉三级与进行中区。
- 桌面本地页与远程注入页共用同一份 drawer.js/css；点会话后界面不再变版。
- 真机（桌面）逐项走通：抽屉三级/进行中/心跳/归档/折叠/下拉刷新，底栏分段条/胶囊/浮窗六卡/时间线三页签。
- 视觉与 design/app-v3 对照，核心卡片与行样式一致。

## 7. 精确规格补充（来自 drawer-detail-audit，逐条有 Kotlin 行号）

### 7.1 关键尺寸与颜色
- 行高：机器 30 / 工作区 24 / 会话 30 / 进行中基础 28（有进度 +10）/ 底栏 39dp。缩进 34dp，标题 54dp。
- 心跳 16 格：2.6x3.5dp、gap 1.4、圆角 1、共 63dp；三档绿 p.pulse，FAST 实心 / SLOW alpha 0x66 / DOWN 空心描边；少于 16 格从右往左长；点击开诊断面板（BeatChart 5 分钟窗/30 格）。
- 会话五态判定优先级：ASK(waiting 非空) > ERROR(error 且未点) > RUNNING > REVIEW(awaitingReview) > IDLE；当前会话永不算待查看（SessionLedger.kt:139-154）。RUNNING 呼吸 1.2s alpha 0.35 到 1；ASK 红问号；REVIEW 蓝实心点；ERROR 红叉；IDLE 空心圈。
- 状态点形状（浮窗/任务）：done 绿实心 / in_progress 陶土带芯 / ready 蓝圈 / blocked 虚线圈 / paused 双竖线（LivePanelView.kt dot）。
- stale alpha=0.55；平台图标自绘 path（Glyphs.kt:118-224）；短模型名去前缀/去连字符/flash 缩 f，14 品牌首字母映射（DrawerView.kt:1158-1221）。

### 7.2 进行中区每行 8 元素（从左到右）
平台图标12 -> 状态点12 -> 标题13.5 -> 目标靶心+n/max -> 子代理徽标 working/total -> 任务徽标 completed/total -> 计时（m:ss 或 h:mm:ss，每秒刷新，收起停表） -> 品牌图标（无子代理时）。来源 shell.activeSessions()，与底栏数字同源；不截断；有任务时行下加 3dp SegmentBar；子代理树：waiting 排前、20dp/行、肘形连线、红问号/绿脉冲、点行下钻子会话，最多 45% 屏高自滚。

### 7.3 手势阈值
- 下拉刷新：dy>24dp 且 dy>|dx| 且两 ScrollView 在顶；跟手=(dy-slop)x0.5，上限 96dp；过 56dp 松手触发；刷新中 icon 900ms 无限旋转；只重拉会话不清缓存。
- 右滑归档：slop 10 / 触发 24 / 上限 96dp；乐观移除 + 8s 回滚提示；running 不给归档。
- 横向开合：slop 24dp；速度 800px/s 或位移超过 35% 宽开；松手即关；动画 160ms。
- 折叠：机器级 key 前缀 server 加 id，工作区 key 服务器id:工作区id；折叠态不进数据签名。

### 7.4 空态六种
1 空快照+空地址簿 还没有添加电脑；2 空快照+有机器 -> 每台骨架行+每秒进度文案；3 离线 -> 横幅+缓存会话照画；4 无可显示会话；5 pending 中间态不画离线横幅；6 提醒弹窗五类 ASK/PLAN/APPROVAL/DONE/ERROR（当前会话不弹、首份快照不弹、同时只弹一个）。

### 7.5 桌面 adapter 缺口（必须补）
- 契约已有但 drawer.js 未接：getUpdate / getTheme / toggleSidebar / toggleRightbar；newSession / archiveSession（原生已稳）；goal 事件无 setGoal 入口；status 变化当前触发整列重建，应改为只更新线路行。
- 契约完全没写、原生有：进行中区整块；会话五状态纯函数；心跳诊断面板；下拉/右滑手势；机器级折叠；版本行 2.6s 反馈面；提醒弹窗；空态六种；平台自绘图标；工作区计数（原生无、桌面有，需决定）。
- 注意：契约原文把完整状态列为二期，但用户已明确这些都是核心，按一期做。
## 8. 浮窗精确规格与入口纠正（来自 livepanel-audit，唯一真源 = Kotlin）

### 8.1 入口纠正（重要）
- 当前 APP 的底栏胶囊已从 NativeShell 卸载：footBarHeight() = 0（NativeShell.kt:1437）。
- 浮窗唯一入口是聊天页本轮总结条左列：contentDescription「本轮任务与子代理，点按查看详情」，点整块左列（标题+计数+空白）开合（NativeChatView.kt:843-850）。
- 总结条左列两行：第一行呼吸点+目标/时间线标题，第二行三枚徽标（目标靶心 n/max、子代理 Team working/total、任务 TaskList completed/total），顺序与主色与左侧栏进行中区一致（NativeChatView.kt:836-950）。
- 总结条顶部同一条 3dp SegmentBar，右列是工作区/git（点开右抽屉）。
- 注意：这是**安卓端**的事实（它的底栏胶囊已从 NativeShell 卸载，故入口改挂总结条左列），不是桌面端的要求。

### 8.2 浮窗六卡精确规格
- 六卡按有无出现：goal / timeline / todo / agents / team / 兜底空卡（LivePanelView.kt:180-203）。五段全空只出一张「这一刻没有清单」。
- 时间线三页签：任务/报告/树共用一个卡位，默认任务；报告与树点开才出；树页签仅 trees.size>1 才给。切换器自带数量标签，只重建这一张卡、不弹回滚动（:216-227、254-285）。
- 父子层级：按 nodes.parent 逐层展开，组行可折叠不计数，每层缩进 14dp 最多 4 层，画 1dp 竖连接线（leftMargin=14*level-7），正文左移 14*levels+6（:311-402）。
- 分层报告：L0 每 15 分钟 / L1 每小时 / L2 每 4 小时，上层汇总下层；每行 L{level} 陶土 + 时间窗 HH:mm-HH:mm + 来源（空闲/工具 N）+ 摘要首段 2 行（:522-573）。
- 目标四态：paused/blocked/complete/else 分别 已暂停/受阻/已完成/进行中的目标；卡头「状态 · 更新于 HH:mm · 第 n/max 轮」（:642-652、952-957）。正文默认 3 行可点展开，受阻原因取前 60 字单行陶土（:653-680）。
- 状态点五形：done 绿实心 / in_progress 陶土带芯(内缩3dp) / ready 蓝圈 / blocked 红虚线圈 / paused 双竖线 / else 淡圈（:919-950）。
- token 按万显示保留一位小数（42万），null 不画该格：0 是测到零、null 是没有这个数（:733-745）。活跃时长取 subagentTiming.activeMs，读不到写「时长未知」，不用 createdAt 冒充（:965-979）。
- 完成态去冗余：完成行不写「已完成」（绿点+删除线够），只留百分比；共享任务完成不写 owner（:454-457、788-796）。
- 百分比不虚构：done=[x,y] 算比例，整数给整数、非整给一位小数，无 done 给 破折号（ToolCallCard.kt:52-72）。
- 分格条：done=0 也露状态色（刚开跑 done=[0,N] 视为整格填状态色），超过 14 格退化为连续条（SegmentBar.kt:176-196）。

### 8.3 浮窗开合与联动
- 从底栏背后向上抽出；遮罩只铺到底栏上沿。
- 下滑 72dp 收起：内容滚到顶才交出手势，过阈值收起、否则 160ms 弹回；overScroll=NEVER（SheetContainer.kt:106-150）。
- 动画：scrim 180ms、sheet 260ms 减速上抽 / 200ms 加速回落；seq 作废旧回调（SheetContainer.kt:152-194）。
- 3 秒刷新不重播开启动画；同快照去重；展开/收起、切树强制清 bound 重建（:89-92、130-132、153-182）。
- 日夜切换不缓存 palette：getter 现取，onConfigurationChanged 重铺并按新色重建（:31-33、77-87）。
- 横屏让开右侧竖轨 32dp，高度封顶 顶栏下沿再退 16dp，内容矮就贴内容收边（:99-105、139-151）。
- 五处同源信号：同一 /live 快照喂浮窗明细、底栏胶囊、右抽屉靶心、输入区总结条、输入栏团队图标；active 判定只写一处（goal 非空且 phase 不等于 complete）（NativeShell.kt:1382-1421）。
- 全屏面板（设置/日志/崩溃/通知）打开前先 closeLivePanel（NativeShell.kt:439-446、2847-2875）。

### 8.4 归档 8 秒回滚（V3 完全没画，必须补）
- 右滑归档：slop 10dp / 触发 24dp / 上限 96dp；乐观摘 View、列表立刻合拢；8 秒未确认则 archiving.remove + 重画恢复 + 提示「归档未生效，会话已恢复」（DrawerView.kt:1029-1090、1837-1842）。archiving 集合参与签名，快照重画时持续遮挡宿主未确认的行。
### 8.5 桌面端与安卓端的入口差异（定案）
- **桌面端：保持底栏设计。** 底栏常驻显示，胶囊是浮窗的唯一入口，点胶囊开合浮窗。左侧竖条 + 工作区抽屉 + 底栏 + 底栏浮窗是桌面端的四件套。
- 安卓端：底栏胶囊已从 NativeShell 卸载（footBarHeight()=0），入口改挂聊天页总结条左列。这是安卓特例，桌面端不跟随。
- 因此桌面实现不要做「总结条左列入口」，浮窗入口就是底栏胶囊；总结条相关逻辑（NativeChatView）仅作安卓行为参考，不是桌面移植目标。
