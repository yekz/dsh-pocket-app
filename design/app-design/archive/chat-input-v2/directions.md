# 三方向卡 · DSH Pocket 原生聊天输入区改造

## 共同输入（spec）
- 项目：DSH Pocket 安卓 App（Tauri + WebView），原生聊天页输入区改造。
- 改造 6 点：①压缩消息间距 ②输入框让出底栏空间 ③附件进输入框且发出后显示在消息流 ④命令/图片/文件进加号菜单 ⑤模型选择器显示在发送键旁 ⑥支持 app 日夜主题。
- 输出格式：单个 HTML，安卓整机 + 输入区特写；三版统一尺寸。
- Design context：app/src/style.css 的暖奶油纸感系统（paper #f0eee6 / surface #faf9f5 / ink #141413 / clay #d97757；深色 paper #1f1e1c / clay #e08a67）；字体栈 --serif / --sans / --mono 原样 lift。
- 框架约束：CopilotKit v2 原生 slot（textArea / sendButton / addMenuButton / toolsMenu / attachments / bottomAnchored）；模型选择器框架无内置，补在发送键旁。
- 约束：三版都基于既有系统，差异落在输入区的组织方式，不是配色换皮；三版彼此骨架不同。

## 方向一 · 原生精修
- 逻辑与来源：最佳设计师 Cultured Code（Things 3，Apple Design Award）× Apple HIG。从「像一张干净挺括的纸」这句评价出发。
- 借的是什么：控件是一张有细边框的卡；系统蓝（这里换成 clay）只给关键动作；缩进发丝线；Magic Plus 的加法位置（左下角加号）。
- 主角素材：输入区白卡本身（无外部图，符合 T0 档；消息里有真实附件 part）。
- 骨架：消息流 → 一张输入卡（+ 在左、模型 chip + 发送在右）→ 免责声明；加号向上弹三行菜单。
- 胆量花在哪：无大胆手法，把「不打扰」做到位——所有新控件都收进卡的一声不响处。
- form 来自内容的哪里：app 是「中转本机」的工具，输入区该像一张纸上的卡，工具退到边框里。
- CopilotKit 映射：textArea / sendButton / addMenuButton slot；模型 chip 插在 sendButton 旁。

## 方向二 · 命令优先
- 逻辑与来源：现实参照 Raycast 命令面板 × Linear 键盘优先，暖色化。
- 借的是什么：分组菜单（动作 / 添加）、等宽键帽提示、色阶层次而非阴影、选中行浅底；附件是「待发送队列」不是散落按钮。
- 主角素材：附件队列缩略 chip（真实截图 part 转录）。
- 骨架：消息流 → 附件队列条（有文件才出现）→ 输入行（+ 虚线框、字段、发送键上方模型 chip）；加号弹分组菜单。
- 胆量花在哪：把模型和发送键做成一个纵向组，模型从「工具条一项」升格为「发送设置」。
- form 来自内容的哪里：这是 AI agent 客户端，「输入即操作」——附件队列和命令是核心动词。
- CopilotKit 映射：toolsMenu 嵌套 items；attachments 配置管队列；onAddFile；sendButton slot 旁插模型 chip。

## 方向三 · 玻璃悬浮
- 逻辑与来源：秒数轮盘 S=52 → App 区 52 % 12 + 1 = 05（专业相机 Halide）……与题材不符；按 directions.md「抽到不兼容风格换下一号」，取相邻 02 液态玻璃（Apple iOS 26）。叠加用户本机偏好「毛玻璃 + 深浅切换」（限定 3D 画布项目，此处只借材质语言，不外溢配色）。
- 借的是什么：backdrop-filter 玻璃控件浮在内容上；胶囊形导航与按钮；背景渐变决定玻璃质感；深浅是同一材质的两种光。
- 主角素材：消息区渐变底 + 玻璃胶囊（纯 CSS，T0 档）。
- 骨架：渐变消息铺满 → 磨砂玻璃胶囊输入区浮在其上；附件 chip / 模型 / 加号都是胶囊。
- 胆量花在哪：输入区从「卡片」变「悬浮玻璃」，是三版里唯一改变层级关系的。
- form 来自内容的哪里：手机弱网场景下消息是主角，控件该浮着不占地方。
- CopilotKit 映射：chatView 自定义外壳 + input slots；.dark class 统一驱动深浅（修我们现有 prefers-color-scheme 与 CopilotKit .dark 约定不一致的 bug）。

## 展示后动作
摆出三版截图等用户选，选后写 direction-approved.md（含用户原话）再进实现。
