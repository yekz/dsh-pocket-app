# 历史设计整合说明

> 2026-11-22 · 把 design/ 下全部历史设计，按「代码实际采用哪一版」整合进 V2 设计台
> 结论先行：6 套历史设计里，代码只落地了 4 套；2 套是备选/对照。V2 不是替换它们，是给它们统一色板与规范。

## 一、历史设计 × 代码实际采用（证据版）

| 历史设计 | 给了几版 | 代码实际采用 | 证据 | V2 里的落点 |
| --- | --- | --- | --- | --- |
| archive/native-chat/（5 屏 + app.css + tokens.css） | 1 套 | 已落地，原生聊天页直接引用 | NativeChatView.kt:62、Theme.kt:179 | V2 的 chat-* / model / attach-* / queue / tool-json / edit-diff 沿用其结构；色值按 PALETTE.md 映射 |
| archive/live-panel/（panel.css + A/B/C） | 3 版 | A-卡片堆叠已落地；B/C 未落地 | LivePanelView.kt:26 的注释仍写旧路径，版式对应归档的 A | V2 浮窗只收 A；B/C 作为备选留在 archive |
| archive/right-drawer/（drawer.css + A/B/C） | 3 版式 | 右抽屉已落地（积分/产物），代码未逐字对应某版式 | RightDrawerView.kt:21-38,92-113 | V2 右抽屉取 A 出版式章节为主，B/C 留在 archive |
| archive/progress-tree/（screens.md + proto/01-float / 02-inline / 03-hover） | 3 版 | 02-inline 已落地（行结构与统计口径） | DrawerView.kt:505-597,660-752；桌面补丁 sidebar-progress.js:3 明写设计来源 | V2 进行中区按 02 行口径；01 的「覆盖不遮罩」交互也保留；03 hover 留在 archive |
| archive/chat-input-v2/（html + directions + preview） | 3 版 | 输入区现为原生实现，未逐字对应三版；文档明写三版等用户选 | directions.md:38-39 | V2 输入区按现有原生结构；三版留在 archive，不替用户拍板 |
| archive/settings/pocket-settings-v2.html | 1 版 v2 | 设置页 v2 唯一版，原生设置页已有实现 | pocket-settings-v2.html:3,19,154 | V2 的 settings / add-server / notify / logs 沿用其区块 |

## 二、标注冲突的裁决

- archive/progress-tree/screens.md:32 与 01-float.html:138 标 01 为「主推」，02-inline.html:147 自称「已选落地」。以代码为准：02 已落地，01 仅交互口径被吸收，03 纯对照。
- chat-input-v2 推荐方向一只是分析建议，**不是用户决定**。文档要求用户拍板后才写 direction-approved.md。V2 不替用户选。
- pocket-settings-v2 走宿主 alias 变量（蓝色品牌 #3b5bdb），与 V2 陶土色体系不同。整合时**只借结构与区块，不借色**。

## 三、V2 设计台的整合方式

V2 设计台 = design/app-design/，三部分：

1. catalog.html：12 个分区，每区自带一张完整手机屏。
2. 19 个独立页面：一屏一个 HTML，页面之间真链接。
3. integration.html：把 6 套历史设计用 iframe 并列嵌入，每套标「采用 / 备选 / 对照」和代码证据，一眼看清现状与探索。

**不做什么**：不改历史设计的结构、文案、组件；不把备选版塞进主线；不替用户决定输入区三版。

## 四、色板与单位

- 色板 PALETTE.md（纯白口径，已选定）。历史文件按 TOKEN_MAP.md 映射，改动落在 archive/native-chat/tokens.css、archive/right-drawer/drawer.css、archive/live-panel/panel.css 与 archive/live-panel 的 B/C 两页。
- app/src/style.css 已按 TOKEN_MAP.md 完成纯白迁移，随 v0.3.210 发布；当前取值以源码为准。
- 单位 UNITS.md：1 设计 px = 1 Android dp；字号 12/14/16/20/24；间距 4 的倍数。
- 字体 Inter / Noto Serif / JetBrains Mono 三个可变字体，见 fonts/。

## 五、待确认

1. chat-input-v2 三版是否要用户拍板。未拍板前 V2 只保留现有输入区结构。
2. 历史设计的采用状态以 archive/README.md 为准；旧路径引用出现时改指归档目录。
