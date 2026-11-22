# 历史设计归档

这里存放 V2 之前的全部设计稿，按模块分类。设计台以 design/app-design/ 根目录为准。

## 归档清单与采用状态

| 目录 | 内容 | 代码实际采用 |
| --- | --- | --- |
| right-drawer/ | 右抽屉三版式（出版式章节 / 陶土短线 / 顶线小标）+ drawer.css | 右抽屉已落地（积分/产物），未逐字对应某版式 |
| progress-tree/ | screens.md + proto/01-float / 02-inline / 03-hover | 02-inline 已落地（DrawerView.kt + 桌面补丁 sidebar-progress.js）；01 只吸收「覆盖不遮罩」；03 未落地 |
| chat-input-v2/ | 输入区三方向（原生精修 / 命令优先 / 玻璃悬浮）+ preview.png | 未落地，文档要求用户拍板后才实现 |
| live-panel/ | 浮窗 panel.css + A 卡片堆叠 / B 出版式单页 / C 四段切换 | A 已落地（LivePanelView.kt:26）；B/C 未落地 |
| native-chat/ | 原生聊天页 5 屏 + app.css + tokens.css | 已落地（NativeChatView.kt:62、Theme.kt:179），是 V2 的结构基线 |
| settings/ | pocket-settings-v2.html | 设置页唯一设计版，V2 的 settings 系列沿用其区块 |

## 路径变更

所有历史设计从 design/ 根目录移入此处。代码与测试里对旧路径的引用已改指本目录。

完整论证见 ../INTEGRATION.md；色板见 ../PALETTE.md；token 映射见 ../TOKEN_MAP.md。
