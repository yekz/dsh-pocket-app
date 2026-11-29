# 一、底部弹层 NativeSheet（模型列表与斜杠命令共用容器）

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 弹层容器 | `show(host,title,items)` 被调用 | 半透明遮罩 `0x99000000` 铺满，卡片贴底，左右与底部各 8dp，圆角 16dp，标题 11.5sp muted，列表固定高 320dp 可滚动 | NativeChatSheets.kt:29-73 |
| 点遮罩关闭 | 用户点卡片外 | `dismiss()` 移除整层 | NativeChatSheets.kt:32-36,75-79 |
| 单行条目 | 每个 `Item` | 最小高 44dp。`picked` 时 current 底 + clayText 粗体 + 右侧 6f 圆点。副标题 10.5sp muted，最多两行 | NativeChatSheets.kt:81-112 |
| 空态 | `items.isEmpty()` | 文案「没有可用项」，13.5sp muted | NativeChatSheets.kt:50-55 |

# 二、模型选择列表（内联面板 + NativeChatView 配置）

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 面板标题 | 点模型胶囊 | 不画面板标题，也不画当前模型抬头；当前项由列表里的勾表示 | NativeChatView.kt `showModelPanel` |
| 浮窗外壳 | 底栏浮窗、所有内联面板 | 两者共用 `SheetContainer`：外壳 14dp 圆角、surface2 底 + lineStrong 1dp 描边、居中抓手、scrim 遮罩；内层卡片仍是 10dp 圆角 paper + line 1dp。内联面板左右与底部各留 8dp（`DOCK_PAD_DP`），顶部由抓手占位 | `SheetContainer.kt` `paint()` / `playOpen()`；`NativeInlinePanel.kt` `show` / `layoutSheet` |
| 浮起起点 | 打开任一浮层 | 同一套浮入动画只换起点：底栏浮窗先整块藏到栏后（卡片高 + 16dp）再向上抽出；内联面板从输入框上方 16dp 浮上来 | `SheetContainer.kt` `Origin` / `entryOffset()`；`LivePanelView.kt` `open`；`NativeInlinePanel.kt` `show` |
| 顶部对齐 | 面板打开 | 团队开关 / 搜索框 / 快捷词文字左沿都落在供应商行的 14dp；团队开关行下方留 10dp 与搜索区分隔，快捷词行底部留 6dp、与供应商分组标题合计 10dp。副标题用短文案：开启「队友可领任务，共享任务板」，关闭「复杂任务可分给队友并行」 | NativeInlinePanel.kt `buildCard` / `buildSearch` / `buildQuickSearches`；NativeChatView.kt `teamRow` |
| 开关轨道 | 面板打开 | 开启态用 40% alpha 陶土色，关闭态用 lineStrong；不用 14% alpha 的 clayWash，浅色纸面上几乎看不见 | NativeInlinePanel.kt `buildToggle` / `clayTrack` |
| 搜索框 | `searchHint="搜索模型"` | 单行 EditText，高 38dp；左侧自绘 10dp 放大镜占 padding、不推文字，文字左沿仍 14dp；底色比 current 淡一档。输入触发 `onQueryChanged` 重建分组 | NativeInlinePanel.kt `buildSearch` / `searchIcon` / `searchFill` |
| 快捷词 | `quickSearches` 非空 | `V4.1`、`flash`、`free`、`hy4`。点击填入搜索框并触发过滤 | NativeChatView.kt `showModelPanel`；NativeInlinePanel.kt `quickSearches` |
| 分组 | 遍历 `modelGroupsJson` | 按 provider 分组。标题左侧用宿主 `name` 的渠道名（缺失回退 `id`），tint 用主题色；右侧只在该渠道有积分时画 `积分 <总分>`（该渠道各账号求和，最多两位小数）。标题行铺圆角淡底：供应商组用主题色淡底（clayWash，clayText 压底仍过 4.5:1），其它分组用中性淡底（current）；组间上 4dp / 下 2dp 间距，左右 6dp + 内缩 8dp 与模型行文字对齐。两侧都单行省略，右侧限宽 45% 屏宽，不换行、不挤压左侧 | NativeChatView.kt `buildModelGroups`；NativeInlinePanel.kt `addGroup` |
| 模型图标 | 分组列表里的行 | 模型名左侧 14dp + 7dp 间距：认得出品牌就画 BrandMark 图形（与抽屉会话行同一份 `brandOf` → `BrandMarks` 数据，旧缓存没有 `brand` 时按模型名再归一化一次）；`brand="other"` 或图形缺失时画首字母方块（先取 `mark`，再按 BrandMarks 归一化键，最后用模型名首字）。权限 / 加号面板的行两者都没有，不画也不占位 | NativeChatView.kt:3986；NativeInlinePanel.kt:361-380 |
| 面板高度 | 所有内联面板 | 取实测内容高度（卡片内边距 + 非列表子视图 + 列表）与可用空间的较小值，最小 96dp；无标题、无搜索框的面板不预留空高 | NativeInlinePanel.kt `show` |
| 当前项 | 供应商一致且 id 或 name 命中 `modelName` | `picked` 高亮：current 底 + clayText 粗字 + 右侧对勾 | NativeChatView.kt:2554-2557；NativeInlinePanel.kt:287-295,343-352 |
| 选中后收起 | 点模型行且 `models.select` 成功 | 调 `inlinePanel.dismiss()` 收起面板，不弹成功 Toast；失败保留面板与搜索词；后台刷新回包不把已收起的面板重弹 | NativeChatView.kt `selectModel` / `openModelSheet` |
| 倍率徽章 | 宿主带 badge/multiplier/price/context，或名字尾部 `· x0.40` | 右侧 11sp muted 右对齐。名字尾部倍率拆出后只留主体 | NativeChatView.kt:2558-2561,2570-2579；NativeInlinePanel.kt:332-340 |
| 促销标签 | `tags` 数组非空 | `inlineTag` 拼在模型名右侧。带底 chip + 描边。与右侧倍率分开 | NativeChatView.kt:2562-2568；NativeInlinePanel.kt:305-319 |
| 描述行 | `description` 非空 | 11sp muted，单行省略。无描述不占这一行 | NativeChatView.kt:2583；NativeInlinePanel.kt:321-328 |
| 缓存态 | 打开时缓存存在 | 立即用缓存渲染。`age < 10 分钟` 直接返回，不重取 | NativeChatView.kt:2474-2484，TTL 定义 59-60 |
| 加载与刷新态 | 无缓存或缓存过期 | 后台 `models.list`。失败且无缓存 Toast「模型列表拉取失败」。成功存缓存并刷新面板 | NativeChatView.kt:2481-2500 |
| 空态 | 搜索无命中或分组无行 | 空分组不加入列表。面板本身不画空文案 | NativeChatView.kt:2589；NativeInlinePanel.kt:180-194 |
| 无会话 | `currentSessionId` 为空 | Toast「还没有打开的会话」 | NativeChatView.kt:2469-2473 |

# 三、权限预设档位

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 当前值 | 打开权限面板 | 不画面板标题与「当前值 / 切换权限」分组名；当前档位只由预设行的勾表示。打开时向宿主发 `/permission` 无参命令读真实值，回包里的 `current preset <name>` 更新本地缓存后重画面板 | NativeChatView.kt `renderPermissionSheet` / `parseCurrentPermission` |
| 档位一 | 权限面板四档列表 | `仅可查看`，说明「只读，不改文件」 | NativeChatView.kt `permissionPresets` |
| 档位二 | 同上 | `工作区内修改`，说明「写操作需审批」 | NativeChatView.kt `permissionPresets` |
| 档位三 | 同上 | `完全权限`，说明「全盘读写，无审批」 | NativeChatView.kt `permissionPresets` |
| 档位四 | 同上 | `自动审查`，说明「每次调用前模型审查」 | NativeChatView.kt `permissionPresets` |
| 选中态 | 档位值等于 `currentPermission` | `picked=true`，走 current 底 + clayText 粗字 + 对勾 | NativeChatView.kt:1914；NativeInlinePanel.kt:287-295,343-352 |
| 风险确认 | 选「完全权限」或「自动审查」 | 面板标题「风险确认」。行「确认使用「X」」+ 说明「风险：放宽文件权限或跳过逐次审查」。另有「取消」行 | NativeChatView.kt:1891-1901,1914-1916 |
| 切换反馈 | `commands.execute` 回来 | 成功只更新本地 `currentPermission` 并 `renderPermissionSheet()` 同步 header 与预设行的勾，不弹 Toast；失败 Toast「权限切换失败」 | NativeChatView.kt `applyPermission` |
| 标签映射 | 面板抬头与预设行复用 | read-only→仅可查看，workspace-write→工作区内修改，danger-full-access→完全权限，auto→自动审查 | NativeChatView.kt:1868-1874 |

注：档位行是 `NativeInlinePanel.Row`，结构体只有 label/sub/badge/picked/inlineTag/brand/mark/kwGroup，没有开关控件。见 NativeInlinePanel.kt:29-45。

# 四、加号面板每一项

容器：`PanelConfig(title="", groups=[Group("", rows)])`，标题留空省一整行。见 NativeChatView.kt:1811-1841。

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 加号按钮 | 常驻输入栏 | 圆形按钮，Plus 图标 17f，contentDescription「添加附件」 | NativeChatView.kt:439 |
| 图片 | 默认行 | 标题「图片」，说明「从相册选多张图片，最多 4 张」，点开系统多选相册 | NativeChatView.kt:openAttachSheet |
| 拍照 | 默认行 | 标题「拍照」，说明「调用系统相机，拍完自动压到 1600px」 | NativeChatView.kt:1820 |
| 添加文件 | 默认行 | 标题「添加文件」，说明「从手机里选择任意文件」 | NativeChatView.kt:1821-1824 |
| 目标 /goal | 默认行 | 标题「目标 /goal」，说明「设置或查看长期任务目标」，点击直接执行宿主命令 | NativeChatView.kt `runHostCommand` |
| 计划 /plan | 默认行 | 标题「计划 /plan」，说明「进入或退出计划模式」，点击直接执行宿主命令 | NativeChatView.kt `runHostCommand` |
| 权限 /permission | 默认行 | 标题「权限 /permission」，说明「切换当前权限档位」，转权限面板 | NativeChatView.kt `permBtn` |
| 压缩 /compact | 默认行 | 标题「压缩 /compact」，说明「压缩以上对话内容」，点击直接执行宿主命令 | NativeChatView.kt `runHostCommand` |
| 清空已选图片 | `attachments` 非空 | 标题「清空已选图片」，说明「<N> 张」 | NativeChatView.kt:1837-1839 |
| 技能组 | `skills.list` 返回 items 非空 | 分组「技能」，排在静态行之后、指令组之前。每行 `/<name>` + description；有 `whenToUse` 时拼成「description · whenToUse」。点行走 `insertSlash` 把 `/name ` 补进输入框，不直接执行 | NativeChatView.kt `fetchAttachCatalogs` |
| 指令组 | `commands.list` 返回 items 非空 | 分组「指令」。每行 `/<name>` + description，点行同样走 `insertSlash` 补全输入框，用户补完参数再发送 | NativeChatView.kt `fetchAttachCatalogs` |
| 搜索框 | 展开加号面板 | 标题留空省一行；搜索框 hint「搜索技能与指令」，单行 EditText。名称与描述都参与过滤，忽略大小写；空分组不画 | NativeInlinePanel.kt `buildSearch`；NativeChatView.kt `filterAttachGroups` |
| 斜杠联动 | 行首或空白后出现 `/`（前面有正文也算） | 取斜杠后到下一个空白的词，注入同一个加号面板的搜索框边打边过滤；URL 与分数里的斜杠不触发 | NativeChatView.kt `commandToken` / `attachSlashWatcher` / `openAttachSheet` |
| 面板定高 | 打开面板 / 过滤 / 内容变化 | 视口只落完整项，最多 8 项；`updateGroups` 后重算高度与位置，行数超出视口才开滚动条，不在行中间截断 | NativeInlinePanel.kt `layoutSheet` |
| 异步合并 | 技能与指令先后回包 | 先到先存，固定按「技能 → 指令」顺序合并；seq 只认最后一次打开，切会话不回写旧目录 | NativeChatView.kt `mergeAttachGroups` |

注：这些行同样没有图标字段，也没有开关。`Row` 不支持 icon。见 NativeInlinePanel.kt:26-35。

# 五、斜杠命令列表

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 触发 | 行首或空白后出现 `/`，正文在前也算 | `commandToken` 取最后一个可用斜杠后的词，`attachSlashWatcher` 调 `openAttachSheet` 展开面板并注入搜索词 | NativeChatView.kt `commandToken` / `attachSlashWatcher` |
| 列表容器 | 加号面板（内联面板，非全屏弹层） | 搜索框 hint「搜索技能与指令」；技能组 + 指令组跟在静态行后 | NativeChatView.kt `openAttachSheet` |
| 行内容 | 技能与命令 item | label 为 `/name`，sub 为 description（技能带 `whenToUse` 时拼接）。按名称与描述模糊过滤，忽略大小写 | NativeChatView.kt `filterAttachGroups` |
| 选中 | 点技能 / 指令行 | 收起面板，只替换输入框里的斜杠指令、保留前面正文，光标落末尾；不直接执行，用户补完参数再发送 | NativeChatView.kt `insertSlash` |
| 空态 | 过滤后无行 | 只留静态行与搜索框；面板本身不画空文案 | NativeChatView.kt `filterAttachGroups` |

# 六、提问卡

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 卡片容器 | `showCards` 收到带 rpcId 的 card | 圆角 12dp，surface2 底 + line 描边。按 rpcId 幂等，消失即移除 | NativeChatSheets.kt:133-152；NativeChatView.kt:2663-2676 |
| 进度头 | 常驻 | 「需要你确认」11.5sp muted + 圆点（当前题陶土色）+ `1 / N` 12sp 等宽，右侧「收起 / 展开」 | `questionCard` 的 `head` / `fold` |
| 折叠整卡 | 点页眉或「收起」 | 只留一行进度头，题目区与底部导航隐藏，屏幕还给聊天正文；再点「展开」恢复 | `questionCard` 的 `collapsed` / `applyFold()` |
| 当前题目 | `renderStep()` 每步只画一题 | 标签 11.5sp 强调字淡底；正文 16sp 常规字重，上下 10/12dp | `questionCard` 的 `renderStep()` |
| 题目长文 | 超过 3 行或含换行 | 默认 3 行截断，下方「展开」；点开原地放开，按钮变「收起」 | `addExpandableText()` |
| 正文 detail | 题目带 `detail` | 13.5sp muted 画在题目下方；超过 2 行同样可展开/收起。计划评审的正文就是它 | `questionCard` 的 `renderStep()` |
| 无 questions 兜底 | `questions.length()==0` | 显示 `card.question`，缺省「需要你的确认」，只留一个「提交」按钮 | `questionCard` 的 `renderStep()` |
| 选项行 | `options` 数组 | 行高 ≥ 48dp，单选圆环 20dp + 14sp 正文。label/value 由 `optionOf` 解析 | `questionOption()` |
| 已选与切换 | `multiSelect` 或 `multiple` 为真 | 单选清空后只留一个，多选累加。点击改淡底 + 陶土圆环 + 实心点，翻页不清空 | `questionCard` 的 `repaint()` |
| 默认确认项 | 某题 `options` 为空 | 加一行「确认」，value 为 `ok` | `questionCard` 的 `renderStep()` |
| 底部导航 | 多题卡 | 左侧进度提示，右侧「跳过 / 上一题 / 下一题」；首页上一题置灰 | `questionCard` 的 `foot` |
| 最后一题提交 | `step == total-1` | 右侧按钮文案变「提交」，陶土底 | `questionCard` 的 `renderStep()` |
| 卡片限高 | 内容超出屏高 58% | 题目区在卡内滚动，进度头与底部导航常驻 | `questionCard` 的 `scroller.post` |
| 提交契约 | 点提交 | 每题一条 `{id, selected[]}`，走 `question.answer`。成功移除卡片 | `NativeChatView.answerCard()` |
| 跳过当前题 | 点「跳过」 | 该题写空 `selected: []`，其他题草稿不动；最后一题跳过即整组提交 | `questionCard` 的 `skipCurrent()` |
| 补充输入 | 不存在 | 原生未画自由文本框；带 `custom` 的回答桥仍放行 | — |

# 六·补、提问工具卡（聊天工具行）

只读卡片，和上面可作答的提问弹层是两条链路。判据见 `test/guards/native-ask-tool-card.test.js`。

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 待回答 | `ask_user_question` 有 questions、无 answers | 卡头只写工具名，题目行写「待回答」，逐题正文 + 「等待你的答复」，状态点 clay；呼吸点与读秒照走 | `ToolCallCard.parseAsk` / `NativeChatView.renderAskCard` |
| 已回答 | tool/result 带 answers[] | 同一张卡改写为「已回答」，selected[] 按 id 对齐画「已选：…」，状态点 done；卡头不重复状态 | `ToolCallCard.parseAsk` / `NativeChatView.applyToolResult` |
| 已选去重 | selected 是数组或标量 | 数组只取元素，标量才当单值，重复值只留一项 | `ToolCallCard.parseAsk` |
| 流式与历史在途 | 参数先到、结果未到 | 先画待答卡；题目 JSON 未完整时保留通用 IO 卡 | `NativeChatView.refreshAskCards` / `addToolRow` |
| 折叠行 | 任意状态 | 显示第一题正文，不显示 JSON | `ChatToolText.toolPreview` |
| 拿不到题目 | questions 为空 | 卡内空态「需要你的确认」，不画半截卡 | `NativeChatView.renderAskCard` |

# 七、模型胶囊两行文案与状态

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 胶囊结构 | 常驻输入栏 | 最小高 32dp，圆角 16dp，current 底。两行文本 + 右侧 ChevronDown 11f。点击开模型面板 | NativeChatView.kt:457-477 |
| 第一行 | `applyModelLabel` | `modelProvider` 为空显示「供应商」。否则把 `-` 换成空格并取前 14 字。9sp muted | NativeChatView.kt:2613-2618,467-468 |
| 第二行 | `applyModelLabel` | `modelName`，超 18 字截为前 17 字加省略号。11sp ink2 粗体。缺省「模型」 | NativeChatView.kt:2617-2618,469-470 |
| 初始加载态 | 进会话自动拉一次 | `loadCurrentModel` 走 `models.list` 取 current，回填 provider 与 model | NativeChatView.kt:2453-2465 |

# 八、会话通知弹窗

弹窗是「决策卡」：问题原文是唯一视觉焦点，状态词与会话名只负责定位。
弹窗按 `NoticeKind` 分流，不再用 `asking:Boolean` 把失败压成完成。

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 通用结构 | 所有类型 | 状态行（状态词 + 相对时间 12sp）→ 会话标题（14sp/600，两行封顶）→ 机器 · 工作区（12sp 一行省略）→ 问题区（16sp/600，限高后卡内滚动）→ 动作区（忽略 + 主操作，均 ≥48dp）。**没有忽略说明行** | SessionNoticeDialog.kt |
| 弹窗外壳 | 每次弹出 | 窗口取屏宽 92%，左右留出屏幕间距；外层 `surface2 + lineStrong` 描边框、四边 12dp，内层 `surface` 卡片。照底栏浮窗的两层背景 | SessionNoticeDialog.kt `show` / `build` |
| 待答弹窗 | `NoticeKind.ASK` | 状态「需要你回答」，正文 `session.waiting`，空则「它停下来等你的答复。」，主操作「去回答」 | SessionNoticeDialog.kt |
| 计划评审 | `NoticeKind.PLAN` | 状态「计划待确认」，正文 `session.waiting`，主操作「去确认」 | SessionNoticeDialog.kt |
| 待审批 | `NoticeKind.APPROVAL` | 状态「等待审批」，正文 `session.waiting`，主操作「去处理」 | SessionNoticeDialog.kt |
| 完成弹窗 | `NoticeKind.DONE` | 状态「任务已完成」，正文「跑完了，结果还没看过。」，主操作「看结果」 | SessionNoticeDialog.kt |
| 失败弹窗 | `NoticeKind.ERROR` | 状态「任务失败」，正文 `session.error`，主操作「查看详情」 | SessionNoticeDialog.kt |
| 忽略按钮 | 弹窗底部左键 | 「忽略」，ink2 非粗体，只 `dismiss()` | SessionNoticeDialog.kt |
| 主按钮 | 弹窗底部右键 | 按类型取上面的主操作文案，clay 粗体。`dismiss()` + `closeDrawer()` + `openSessionInMode()` | SessionNoticeDialog.kt |
| 单一弹窗 | 同一时刻多条动静 | 谁先来谁占屏，其余等下一次快照变化 | SessionLedger.kt |
| 关闭回调 | 任意关闭路径 | `onDismissed()` | SessionNoticeDialog.kt |

---

# 九、顶栏（TopBarView）

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 布局 | 常驻吸顶 | 高 44dp，左右 14dp，间隔 9dp。平台图标 15dp，标题 serif 粗 14.5sp，线路 9.5sp 等宽 + 5dp 圆点，下方速率行 | TopBarView.kt:71-88,272-275 |
| 有会话 | `sessionTitle` 非空 | 标题显示会话名 | TopBarView.kt:140-142 |
| 无会话且有机器 | `current != null` | 标题显示机器名或 id | TopBarView.kt:142 |
| 无机器 | `current == null` 且无 saved | 标题「还没有添加电脑」 | TopBarView.kt:143 |
| 未探到线路 | `current == null` | 线路读数空串，圆点 off。不写「不通」 | TopBarView.kt:146-151 |
| 中转在线 | channel 为 `relay` 或 `wan` | 标签「中转」，ok 取 `wanOk`，读数取 `current.ms` | TopBarView.kt:157-172 |
| 内网 / Tailcat | channel 为 `lan` 或 `tailcat` | 标签「内网」或「Tailcat」，ok 取 `lanOk` 或 `tailcatOk` | TopBarView.kt:157-168 |
| 线路通 | `ok && ms>0 && !switching` | 圆点 pulse，标签 muted，值 `<ms>ms` | TopBarView.kt:253-265 |
| 线路断 | 不通或 ms 为 0 | 圆点 off，值 `—` | TopBarView.kt:253-265 |
| 换网中 | `switching=true` | 值「切换中」，圆点 off | TopBarView.kt:260-264 |
| 实时速度 | 每 700ms 轮询 | 安静时 `0 B/s`。按量级显示 `N KB/s` 或 `N MB/s` | TopBarView.kt:202-207,279-286 |
| 右侧操作 | 点右上角延时读数 | `shell.toggleViewMode()`，切原生 / 网页模式 | TopBarView.kt:62-65 |
| 平台图标 | platform 字段归一化 | mac / win / linux / unknown | TopBarView.kt:133-138,181-190 |
| 计划徽标 | 当前会话快照的 `planActive` 为 true | 标题右侧 9.5sp 等宽主题色描边方框，写 `plan`；未激活或首屏态不显示 | TopBarView.kt:59-66,163-166；NativeShell.kt:1317-1322 |

注：顶栏没有独立的「进行中状态」标记，也没有独立右侧操作按钮。唯一可点是延时读数整块。计划徽标只反映宿主 `plan` 投影的 `active`；`pending`（`/plan` 已选未提交）不点亮，切会话随当前会话行更新。

# 十、底栏（FootBarView）

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 布局 | 常驻吸底 | 高 40dp + 手势区，左右 8dp。工具键 38×38 圆角 10dp，图标 19dp。中间计数绝对居中 | FootBarView.kt:63-194 |
| 工作区按钮 | 点左键 | `isDrawerOpen()` 为真则关，否则开。图标 Menu | FootBarView.kt:76-83 |
| 进行中数字 | `renderActive(count)` | count>0 显示 11sp 等宽 muted 数字。count=0 整颗隐藏 | FootBarView.kt:84-100,303-306 |
| 侧边栏按钮 | 点左二键 | `shell.toggleSidebar()` | FootBarView.kt:101-106 |
| 右侧栏按钮 | 点右键 | `shell.toggleRightbar()` | FootBarView.kt:108-113 |
| 横竖屏按钮 | 点右二键 | `shell.setLandscape(!isLandscape())`。图标随方向换形 | FootBarView.kt:114-120,286-287 |
| 任务胶囊 | `todo.total>0` | `任务 <完成>/<总数>`，未完成只写 `任务 <总数>` | FootBarView.kt:308-339 |
| 时间线胶囊两行 | `timeline` 非空且活动树标题非空 | 第一行标题 10sp 衬线、行距 1.0；第二行计数 11sp 等宽；胶囊上下 padding 3dp，整颗压进 40dp 底栏不被屏幕裁 | FootBarView.kt:132-139,160-167 |
| 子代理胶囊 | `agent.total>0` | `子代理 <running>/<total>`，无 running 只写 `子代理 <total>` | FootBarView.kt:313-315 |
| 目标靶心 | `goalActive=true` | 胶囊前挂 Target 图标。无计数但有目标时胶囊也露出 | FootBarView.kt:53-55,124-150,347-354 |
| 胶囊点击 | 点胶囊 | `shell.toggleLivePanel()`，开合原生浮窗 | FootBarView.kt:128-135 |
| 胶囊收起态 | `panelOpen=false` | 无背景。进行中的计数用 lan，静止用 faint | FootBarView.kt:369-382 |
| 胶囊摊开态 | `panelOpen=true` | clayWash 底 + clayDeep 文字 + clayDeep 靶心 | FootBarView.kt:369-377 |
| 进度条 | `todo.total>0` | 上沿 3dp SegmentBar 顶替 1dp 分隔线。三色 done / clay / lineStrong | FootBarView.kt:176-181,317-326 |
| 无会话态 | todo 与 agent 皆空且无目标 | 胶囊整体 GONE | FootBarView.kt:334-338 |
| 原生模式 | `setNativeChrome(true)` | 左右两组 GONE，只留中间胶囊 | FootBarView.kt:36-43 |
| 横屏态 | `setLandscape(true)` | 收成右侧 32dp 竖轨。只留右侧栏与横竖屏键，胶囊 GONE | FootBarView.kt:203-232 |
| 按钮按下态 | ACTION_DOWN / UP | 临时垫 clayWash 底 + 图标转 clay，抬手还原 | FootBarView.kt:414-445 |

注：底栏没有会话标签页、工作区切换、版本号控件。版本号在左抽屉底栏，见 DrawerView.kt:163-169,1356-1358。

# 十一、左侧栏（DrawerView）

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 容器 | 抽屉拉开 | 覆盖式贴左缘。surface 底，右缘 1dp 分隔线。两枚 18dp 角楔切正文圆角 | DrawerView.kt:119-144,227-228 |
| 机器分组 | `snapshot.servers` 每台 | 抬头 30dp：平台图标 15dp + 名称 15sp serif 粗 + 线路读数与心跳条 | DrawerView.kt:304-329 |
| 机器线路读数 | 每台机器 | 当前线路标签 + ms / 切换中 / — + 心跳格。整块可点开诊断面板 | DrawerView.kt:999-1080 |
| 工作区分组 | `server.workspaces` 每个 | 抬头 24dp，缩进 34dp。名称取 title、path 或「工作区」。右侧加号新建会话 | DrawerView.kt:348-392 |
| 折叠展开 | 点工作区抬头 | 只切 body 可见性，不重建列表。写 SharedPreferences | DrawerView.kt:393-400,1113-1137 |
| 折叠损坏 | `loadFolded` 解析失败 | 清空集合，按全部展开处理 | DrawerView.kt:1118-1128 |
| 空会话过滤 | `blank=true` 且非当前会话 | 不显示 | DrawerView.kt:349-352 |
| 会话行 | 每条 session | 高 30dp。状态点 + 标题 13.5sp + 模型 chip + 归档图标 | DrawerView.kt:818-880 |
| 当前会话高亮 | `session.id == currentSessionId` | current 整行底 + clayText 标题 | DrawerView.kt:819,828,838 |
| 状态：进行中 | `SessionState.RUNNING` | 陶土实心点，带呼吸 | DrawerView.kt:782 |
| 状态：待答 | `SessionState.ASK` | 红色问号 | DrawerView.kt:783 |
| 状态：已完成未看 | `SessionState.REVIEW` | 蓝色实心点 | DrawerView.kt:784 |
| 状态：错误 | `SessionState.ERROR` | 红色叉 | DrawerView.kt:785 |
| 状态：空闲 | `SessionState.IDLE` | 空心圈 | DrawerView.kt:786-788 |
| 状态枚举 | 判定顺序 | 待答＞进行中＞待查看＞错误＞空闲 | Models.kt:142-157 |
| 标题兜底 | title 为空、等于 id、或 `session-` 开头且够长 | 显示「新会话」 | DrawerView.kt:761-767 |
| 模型 chip | model 或 brand 非空 | 12dp 品牌方块 + 去前缀模型名 10.5sp 等宽。未知品牌退首字母 | DrawerView.kt:904-957 |
| 归档按钮 | 非 running 会话长按 | 露出 Archive 图标，点击归档。running 会话不给图标 | DrawerView.kt:851-872 |
| 右滑归档 | 按下即武装，横向右拖 > 10dp | 行跟手右移（限幅 96dp），松手位移 ≥ 24dp 当帧摘行、后台调归档桥；8 秒未确认则恢复。running 不武装，轻点仍打开会话 | DrawerView.kt:900-1010 |
| 下拉刷新 | 列表滚到顶后纵向下拉 > touchSlop | 列表按 0.5 阻尼跟手下移，顶部反馈条写「下拉刷新会话」→「松开刷新会话」；松手位移 ≥ 56dp 重拉会话 | DrawerView.kt:162-175,1535-1590,1738-1800 |
| 进行中区 | `activeSessions()` 非空 | 固定在列表下方、版本行上方。两条 clay 线，最多占屏高 45%。目标靶心不在这里单列 | DrawerView.kt:59-79,191-225,437-470 |
| 进行中行 | 每条 running 会话 | 平台图标 + 状态图标 + 标题 + 目标靶心 + 子代理徽标 + 任务计数 + 每秒已进行时间 + 品牌图标 | DrawerView.kt:505-597 |
| 目标靶心（抽屉） | `goalActive` 且该行会话 id 等于目标所属会话 | Target 图标挂在行内统计簇前，取代区顶悬空图标；目标会话不在进行中列表时不画，底栏胶囊与浮窗仍带信号 | DrawerView.kt:274-290,594-610 |
| 子代理徽标 | `agents.total>0` | Team 图标 + `working/total`。有人跑用 clayText + ink2，全闲用 muted | DrawerView.kt:599-623 |
| 任务计数 | `tasks.total>0` | TaskList 图标 + `completed/total`。完成过用 lan，否则 muted | DrawerView.kt:553-576 |
| 分格进度条 | `tasks.total>0` | 3dp SegmentBar，done / clay / lineStrong | DrawerView.kt:675-690 |
| 子代理树 | `agents.rows` 非空 | 待答者排最前。红问号或呼吸点 + 名字 + 各自已进行时间。点行下钻子会话 | DrawerView.kt:639-752 |
| 版本号 | 抽屉底栏左侧 | 10.5sp 等宽 muted，内容 `v<version>`。点击查看更新 | DrawerView.kt:163-169,1356-1371 |
| 反馈行 | `hint(text)` 调用 | 临时占用版本号行 2.6 秒，随后还原 | DrawerView.kt:1335-1358 |
| 下拉忙态 | 下拉手势触发 | 顶部反馈图标转 900ms 无限动画 + 变 clay；清缓存不在这里，入口已收进设置页弹窗 | DrawerView.kt |
| 下拉完成态 | `shell.refreshSessions` 回调 | 顶部反馈条写「正在刷新…」→「已重新加载」，900ms 后收条；**不清插件缓存** | DrawerView.kt |
| 设置键 | 常驻底栏 | Sliders 图标，开设置页 | DrawerView.kt:186-189 |
| 全局空态 | `snapshot.servers` 空且地址簿空 | 「还没有添加电脑」 | DrawerView.kt:274-281 |
| 加载态 | 快照未回，地址簿有机器 | 每台一行占位。副文案取 `sessionsNote`，缺省「正在读取会话…」 | DrawerView.kt:282-285,1322-1333 |
| 空列表态 | 渲染行数为 0 | 「还没有可显示的会话（已归档的不在这里）」 | DrawerView.kt:294-296 |
| 离线空态 | 离线且无缓存会话 | 「上次也没有读到会话」 | DrawerView.kt:423-425 |
| 离线横幅 | `!server.online` | 次级灰字 muted + 中性淡底横幅。文案取 error 或「连不上这台电脑」，无障碍描述保留。缓存内容压暗到 0.55 | DrawerView.kt:331-344,402-406,1384-1399 |
| 横滑手势 | 关时右滑 / 开时左滑 | 抽屉跟手，正文同步推开。松手按位移和速度定开合 | DrawerView.kt:1179-1284 |

注：左抽屉没有搜索框。源码中无 EditText 或搜索控件。

# 十二、右侧栏（RightDrawerView）

范围说明：源码里的右抽屉只有「会话产物」和「积分」两块。补充范围列出的「环境/上下文/会话统计/Token/输出/更改/进程/子代理/任务」不在这个文件里。经 grep 定位，上下文注入与输出块在 NativeChatView.kt:896,987-988,1121-1143,1447-1490；任务/目标/子代理/共享任务在 LivePanelView.kt:233,361,399,632。这些位置仅经检索定位，未逐行读。

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 容器 | 右抽屉打开 | 铺满全高，surface 底，左缘 1dp line。无顶栏与关闭按钮。靠右缘拖拽或返回键关 | RightDrawerView.kt:91-114 |
| 空态 | 无积分 JSON 且无产物 | 「还没有读到积分数据。这台机器没装 dsh-connect-credits，或者插件还没加载完。」 | RightDrawerView.kt:170-175,495-498 |
| 无数据态 | `nodata=true` | 「还没有读到积分数据。页面没有发布 __DCC_CREDITS__：dsh-connect-credits 没装、或还没渲染过。」 | RightDrawerView.kt:177-182,489-493 |
| 会话产物区 | 当前机器产物存在 | 陶土短线 22×2dp + 标题行「会话产物 <HH:mm> <N 项>」 | RightDrawerView.kt:221-248 |
| 产物错误态 | `artifact.error` 非空 | 标题计数留空，下方画错误文案 | RightDrawerView.kt:232,236-239 |
| 产物空态 | `artifacts` 为空 | 「暂无产物」 | RightDrawerView.kt:240-243 |
| 产物行 | 每条 artifact | 文件名 clayText 单行省略 + 来源。交付显示「交付」。改动显示「改动 +N −N」，新增用 diffAdd 绿，删除用 diffDel 红 | RightDrawerView.kt:333-389 |
| 产物点击 | 文件名可预览 | 代码与 Markdown 走 App 内预览。其它文件走系统下载 | RightDrawerView.kt:49-70,367-387 |
| 积分区 | `totals` 非空 | 陶土短线 + 标题行「积分 <HH:mm> <N 渠道>」+ 汇总三格 + 分组列表 | RightDrawerView.kt:250-276 |
| 汇总三格 | 常驻 | 「总积分」（hasCredits 为假显示 —）、「临期」、「限流 N 个」或 —。NaN 统一显示 — | RightDrawerView.kt:116-118,391-414 |
| 渠道分组 | `data.groups` 每个 | 组名 11sp muted 粗，组尾积分合计或 —。无名显示「未命名渠道」 | RightDrawerView.kt:264-268,416-438 |
| 渠道空态 | 某组 `accounts` 为空 | 「没有可显示的账号」 | RightDrawerView.kt:269 |
| 账号行 | 每条 account | 当前账号用 clay 环 + clayText 名。其它用 faint 环 + ink 名。右侧 limit、临期数、积分数。无名显示「账号」 | RightDrawerView.kt:440-482 |
| 章节分隔 | 两块都存在 | 1dp line，左右各 12dp | RightDrawerView.kt:202-205,321-331 |
| 时间占位 | `at=0` | 时间 TextView 空串。2 秒刷新只改时间，不重建列表 | RightDrawerView.kt:209-219,235,262 |

# 十三、二级面板与进度条

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 设置页 | `openSettings()` | 全屏 MATCH_PARENT，初始 GONE，开时先关抽屉并 `render()` | PanelController.kt:30-35,54-69 |
| 日志页 | `openLog()` | 开时关抽屉与设置页，`reload()` | PanelController.kt:36-40,76-84 |
| 崩溃页 | `openCrashes()` | 开时关抽屉、设置页、日志页，`reload()` | PanelController.kt:41-45,94-103 |
| 通知页 | `openNotifySettings()` | 最后创建，层级最高。不关设置页，返回时回到设置页 | PanelController.kt:46-51,113-128 |
| 返回键 | `handleBack()` | 通知→日志→设置→交回 NativeShell | PanelController.kt:130-145 |
| 分格进度条 | `total<=14` | 前 completed 格 done，接着 inProgress 格 now，其余 track。2dp 间距，格宽不足 3dp 先砍间距 | SegmentBar.kt:58-82,109-116 |
| 连续进度条 | `total>14` | 按比例分三段，用 clipRect 避免接缝缺口 | SegmentBar.kt:84-107 |

# 十四、四个区域配色语义角色

色值定义统一在 Palette。见 Theme.kt:20-66。浅色下 paper 与 surface 均为 `0xFFF0EEE6`，surface2 `0xFFFAF9F5`，panel `0xFFFFFFFF`，ink `0xFF141413`，ink2 `0xFF3D3B36`。见 Theme.kt:69-75。

| 区域 | 背景 | 文字 | 边框 / 分隔 | 强调与状态 |
|---|---|---|---|---|
| 顶栏 | surface | 标题 ink。次信息 muted / faint | 底部 1dp line | 圆点 pulse 通、off 断。速率 faint。平台图标 muted |
| 底栏 | surface | 工具键 muted。计数 faint，进行中 lan | 顶部 1dp line。有任务换成 3dp 进度条 done / clay / lineStrong | 按下 clayWash 底 + clay 图标。胶囊摊开 clayWash 底 + clayDeep 字。靶心 lan |
| 左抽屉 | surface | 主文 ink / ink2。次文 muted / faint。当前标题 clayText。离线机名 faint | 分组线 lineStrong。机器与脚注线 line。右缘 line。进行区上下 clay | 呼吸点 clay。待答与错误 off。待查看 blue。进度 done / clay。刷新中 clay。离线横幅灰字 + 中性淡底 |
| 右抽屉 | surface | 标题 ink。次文 muted / faint。产物名与当前账号 clayText | 左缘 1dp line。章节间 1dp line。章节短横 clay | 新增 diffAdd，删除 diffDel。当前账号环 clay |

## 未闭合项

0 条。三处范围差异已在对应章节标注，属于源码事实与需求描述的偏差，不影响枚举完整性。
