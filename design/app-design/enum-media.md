# 聊天页「排队消息 / 附件 / 图片 / 发送状态 / 会话状态」渲染枚举清单

供设计做组件总览页。全部为只读源码结论。文件别名见文末；行号为 1-based。

---

## 一、排队消息坞（QueueDockView.kt + NativeQueue.kt）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 坞整体隐藏 | `render(snapshot)` 收到 `items` 为空（换会话时下发空快照） | 整个 `QueueDockView` 设 `GONE`，不占高度 | QueueDockView.kt:76-79；NativeChatView.kt:660 |
| 坞整体出现 | `items` 至少一条 | 容器 `VISIBLE`；圆角 18dp 与 composer box 同族；左右 margin 10dp，与输入框内缩对齐 | QueueDockView.kt:44-46,80,390-396*(NativeChatView)* |
| 计数文案 | 任意非空快照 | `countText = "N 条排队消息"`（12f，SANS_BOLD，ink2） | QueueDockView.kt:49-52,81 |
| 单条形态 | `rows.size == 1` | 无页眉（`header GONE`），行列表强制展开；行直接可见，无折叠切换 | QueueDockView.kt:86-88 |
| 多条收起态 | `rows.size > 1` 且 `collapsed == true` 且无编辑行 | 页眉可见（`32dp` 高，`countText` + `ChevronDown` 11f）；行列表 `GONE`；chevron 旋转 180°（箭头朝下） | QueueDockView.kt:48-56,86-89 |
| 多条展开态 | 点击页眉切换 `collapsed`，或正在编辑某行 | 行列表 `VISIBLE`；chevron 旋转 0°（箭头朝上） | QueueDockView.kt:56,86-89 |
| 普通行预览 | 非编辑行 | 横向一行：每个图片缩略图 + 文本预览；预览 13f ink、单行 `maxLines=1`、末尾省略号；无文字有图时显示「图片消息」，无字无图为空串 | QueueDockView.kt:102,137-143 |
| 行高与内边距 | 所有行 | `minimumHeight 44dp`，上下各 2dp padding；40dp 见方点击区 | QueueDockView.kt:96-100,156-177 |
| 缩略图（坞内） | 行的 `images` 有项 | 40dp 方形 `CENTER_CROP`，marginEnd 4dp；base64 按 80dp 目标 `inSampleSize` 采样；无 dataUrl / 解析失败 → 深灰占位；contentDescription「排队消息图片 + 文件名」 | QueueDockView.kt:179-203 |
| 编辑态行 | 点「编辑排队消息」（铅笔 14f） | 预览替换为 `EditText`（14f，ink，最多 3 行）；右侧两枚文字动作「✓ 保存排队消息」（pulse 色）与「✕ 取消编辑」（muted）；保存仅当 trim 后非空，触发 `onAction(edit)` | QueueDockView.kt:104-134,144-148 |
| 编辑态跨刷新保留 | 轮询刷新快照 | `editingId`/`editingText` 保留；若该行从队列消失则自动清空编辑态 | QueueDockView.kt:33-35,72-75 |
| 删除动作 | 非编辑行 | 「✕ 删除排队消息」文字钮，触发 `onAction(remove)` | QueueDockView.kt:149 |
| 插话发送动作 | 非编辑行 | 「插话发送」Send 图标 14f；仅 `snapshot.running == true` 时可点（alpha 1），否则禁用（alpha 0.35）；触发 `onAction(steer)` | QueueDockView.kt:150-152,70 |
| 三种动作回写 | 坞内任意编辑/删除/插话 | `onAction` → `NativeQueue.update(kind=edit/remove/steer)`，POST 宿主 inbox；失败 Toast「排队操作失败：…」并重拉快照 | NativeChatView.kt:382-389；NativeQueue.kt:71-108 |
| 坞数据源 | `connect()` / 换会话 / 每 2s 轮询 | `GET /native/queue?sessionId=…`；失败保留上一帧不闪空白；仅当前会话 ID 匹配才渲染 | NativeChatView.kt:99-100,565-572,2738-2755 |
| 发送后立即刷新 | `sendMessage` 成功回调 | `loadQueue()`，让排队发送的消息马上出现在坞里 | NativeChatView.kt:1797-1800 |

模型字段：快照 `Snapshot(running, items)`、条目 `Item(id, text, images)`、图片 `Image(attachmentId, mediaType, name, dataUrl)` 见 NativeQueue.kt:20-32。

---

## 二、待发附件条（composer 内）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 附件条隐藏 | `attachments` 为空（初始 / 发送后 / 手动清空） | `attachStrip GONE`，不占高度 | NativeChatView.kt:504-508,2096-2098 |
| 附件条出现 | 选中至少一张图 | 横向 `HorizontalScrollView` 内一排缩略图；位于输入框上方、bottomMargin 6dp | NativeChatView.kt:509-515 |
| 单张缩略图 | 每个 attachment | 40dp 方形（`STRIP_THUMB_DP=40`），`CENTER_CROP`，圆角 8dp（`STRIP_RADIUS_DP=8`），marginEnd 6dp；不画文件名 | NativeChatView.kt:105-108,2096-2123 |
| 点缩略图移除 | 点击任一缩略图 | 从 `attachments` 删除并整条重绘；contentDescription「移除附件 + 文件名」 | NativeChatView.kt:2104,2113-2116 |
| 数量上限 | 已有 4 张时再选（`MAX_ATTACHMENTS=4`） | 不加入；Toast「一条消息最多 4 张图片」 | NativeChatView.kt:88-89,1973-1976 |
| 选后读取失败 | `readImage` 返回 null（非 image/*、解码失败、超 4MB） | Toast「图片读取失败」，不加入附件条 | NativeChatView.kt:1977-1985,1997-2042 |
| 清空入口 | 加号面板中附件非空 | 面板多一行「清空已选图片」，副文案「N 张」，点击调 `clearAttachments()` | NativeChatView.kt:1837-1839 |
| 压缩档（默认） | `attachOriginal == false` | 最长边先压到 1600px，再按 base64 ≤ 4MB 逐级降尺寸/画质（PNG 100，JPEG 88） | NativeChatView.kt:158-160,2013-2034 |
| 原图档 | 媒体行切到「原图」 | 不按 1600px 预采样，仅受 4MB 消息上限约束；仍按屏采样解缩略图 | NativeChatView.kt:158-160,2013-2016,2030 |

---

## 三、图片在用户气泡内的显示（NativeChatView.kt）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 用户气泡结构 | `addUser(text, images)` | 外层右对齐竖排：文字气泡在上 → 缩略图行 → 时间+复制行；有其一即可，无内容不入屏 | NativeChatView.kt:1570-1572,1576-1598 |
| 文字气泡宽度 | 有文字 | 最大宽 = 消息区内容宽 × 0.74（`MSG_BUBBLE_MAX_W`）；圆角 16dp，padding 12/6/12/6，14f ink | NativeChatView.kt:78-79,1577-1591 |
| 缩略图行位置 | 有图片 | 单独一行、topMargin 4dp，塞在文字气泡下方（不与正文混排） | NativeChatView.kt:1593-1598 |
| 缩略图尺寸 | 每张图 | 按原图宽高比缩到最长边 160dp（`THUMB_MAX_DP`），不变形；`FIT_CENTER` | NativeChatView.kt:101-102,1641-1644,1667-1674 |
| 缩略图圆角 | 每张图 | 12dp（`THUMB_RADIUS_DP`），`surface2` 底 + `clipToOutline` 真圆角裁剪 | NativeChatView.kt:103-104,1646-1653 |
| 单张图 | `images.size == 1` | 直接一行 `LinearLayout`，无横滑容器 | NativeChatView.kt:1660 |
| 多张图 | `images.size > 1`（最多 4） | 套 `HorizontalScrollView` 横向滑动；相邻图 marginStart 6dp；不换行以免气泡高度抖动 | NativeChatView.kt:1633-1637,1656-1664 |
| 点击预览 | 点任一缩略图 | 全屏 `Dialog`：`FIT_CENTER` 大图，四边 12dp 留白，透明窗口背景；先显示气泡缩略图，后台按屏宽重解清晰版（`decodeFull`，带 inSampleSize）换上；点图或点背景关闭，关闭时回收清晰位图；不做手势缩放 | NativeChatView.kt:1654,1676-1748 |
| 气泡下元信息 | 有文字时 | 「HH:mm」+「复制」按钮（9.5f muted），时间戳取事件时间或本地当前时间；点复制写入剪贴板并 Toast「已复制」 | NativeChatView.kt:1599-1623 |
| 历史消息无图 | `renderHistory` 回放 | 历史接口只回文本，不重放图片；图片只在刚发送那批附件的本地气泡里出现 | NativeChatView.kt:1564-1569 |
| 缩略图解码 | `readImage` 后台线程 | `decodeThumb(bytes)` 先 `inJustDecodeBounds` 读边界，按 160dp 目标算 `inSampleSize`，主线程只拿小位图（冷启动 ANR 历史） | NativeChatView.kt:1750-1769,190-198 |

---

## 四、拍照 / 选图 / 选文件的入口态（加号面板）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 加号按钮 | 常驻 composer 工具排 | 32dp 圆形按钮，Plus 图标 17f，contentDescription「添加附件」 | NativeChatView.kt:439,550-563 |
| 加号面板「图片」行 | 点加号 | 标题「图片」，副文案「从相册选多张图片，最多 4 张」→ `GetMultipleContents` 启动 `image/*`，回调按 4 张名额截断后整批写回附件条 | NativeChatView.kt:openAttachSheet, onPicked |
| 加号面板「拍照」行 | 点加号 | 标题「拍照」，副文案「调用系统相机，拍完自动压到 1600px」→ `launchCamera()` | NativeChatView.kt:1820,1932-1968 |
| 加号面板「添加文件」行 | 点加号 | 标题「添加文件」，副文案「从手机里选择任意文件」→ `OpenDocument` 启动 `*/*` | NativeChatView.kt:1821-1824,144-146 |
| 其它命令行 | 点加号 | 「目标 /goal」「计划 /plan」「压缩 /compact」三行点击直接走 `commands.execute` 执行，不填输入框；权限走输入框外的盾牌按钮；宿主 `commands.list` 异步补「指令」动态分组 | NativeChatView.kt `openAttachSheet` / `runHostCommand` / `fetchAttachCatalogs` |
| 相机权限未授予 | 点「拍照」且无 CAMERA 权限 | 拉起 `RequestPermission`；拒绝则 Toast「需要相机权限才能拍照」 | NativeChatView.kt:151-155,1938-1945 |
| 相机不可用降级 | 无 `TakePicture` / FileProvider 失败 / launch 抛错 | Toast 提示后退回相册（`pickPhoto("image/*")`），文案分别：「当前系统不支持拍照，已改用相册」「拍照文件无法共享，已改用相册」「系统相机不可用，已改用相册」 | NativeChatView.kt:1946-1967 |
| 拍照落点 | 授权成功 | `cacheDir/Pictures/camera-<ts>.jpg`，经 FileProvider 共享 content:// 给系统相机，成功后读该 URI | NativeChatView.kt:156-157,1952-1962 |
| 选择器不可用 | `pickPhoto`/`pickFile` 为 null（非 ComponentActivity） | Toast「当前系统不支持选择图片」 | NativeChatView.kt:1928-1930 |

---

## 五、发送按钮三态

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 按钮外观 | 常驻 | 34dp（`SEND_BTN_DP`）陶土色圆钮；内含 Send 图标 17f 与 Spinner 图标 15f，二者叠放居中 | NativeChatView.kt:82-83,480-502 |
| ① 可发送 | `!busy`（空闲），无论是否输入 | 只显示 Send 图标，Spinner `GONE`；点击执行 `send()` | NativeChatView.kt:2145-2151,495-498 |
| ② 生成中停止 | `busy == true` 且输入空（无文字、无附件） | 只显示 Spinner 图标（停止态），Send `GONE`；点击走 `abort()` → `cancelRun()`，本地收回可发送态、当前轮收成 folded | NativeChatView.kt:2145-2151,495-498,2125-2136 |
| ③ 输入中（插话） | `busy == true` 且输入非空或有附件 | 显示 Send 图标（插话发送），Spinner `GONE`；点击执行 `send()` | NativeChatView.kt:2145-2151,496-498 |
| 空内容保护 | 文字 trim 为空且附件为空 | `send()` 直接 return，不产生气泡与请求 | NativeChatView.kt:1771-1773 |
| 发送流程 | 有内容 | 附件快照成 `parts`(type=image) → 本地 `addUser` 气泡 → 清空输入与附件 → 新轮 + `setBusy(true)` + live「正在思考」→ POST `/native/send` | NativeChatView.kt:1771-1802；NativeStreamClient.kt:86-126 |
| 发送失败 | `/native/send` 非 2xx 或异常 | `setBusy(false)`；Toast「发送失败：HTTP …/错误详情」 | NativeChatView.kt:1794-1796；NativeStreamClient.kt:113-121 |
| 停止失败 | `/native/cancel` 非 2xx | Toast「停止失败：…」；本地仍收回可发送态 | NativeChatView.kt:2126-2136；NativeStreamClient.kt:211-256 |

---

## 六、composer-meta 统计行（字段清单）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 初始/换会话占位 | 进会话、未拿到投影 | `composerMeta = "等待响应"`（10.5f，居中，muted） | NativeChatView.kt:527-531,670 |
| 统计未就绪 | `stats == null` 或 `ok != true` | 显示「等待统计」 | NativeChatView.kt:2155-2161 |
| ① 轮/步 | `turns >= 0 && steps >= 0` | `"N 轮 M 步 · "`；缺字段则该段省略 | NativeChatView.kt:2162-2163,2170 |
| ② TTFT | `ttftAverageMs >= 0`，由端点按 `ttftMs / ttftSteps` 折算 | `"TTFT 0.3"`（不足一分钟一位小数、不写「秒」字；长耗时用分秒）；缺样本整段省略，不画 0 | NativeChatView.kt:updateMeta / formatTtft |
| ③ 速度 | `tokPerSecond >= 0`（double，保留一位，去 .0） | `"X t/s"`；无值显示「— t/s」 | NativeChatView.kt:2165,2171,2178-2183 |
| ④ 缓存命中 | `cacheHitPercent >= 0` | `"缓存 N%"`；无值「缓存 —」 | NativeChatView.kt:2166,2172 |
| ⑤ 上下文占用 | `contextPercent >= 0` | `"上下文 N%"`；无值「上下文 —」 | NativeChatView.kt:2167,2173 |
| ⑥ token 用量（附加） | `contextUsedTokens >= 0 && contextWindow > 0` | `" · ~<used>/<win>"`（compact 缩写） | NativeChatView.kt:2168-2169,2174 |
| 完整拼装 | 全部字段齐 | `N 轮 M 步 · TTFT 0.3 · X t/s · 缓存 N% · 上下文 N% · ~used/win` | NativeChatView.kt:updateMeta |
| 数据来源 | `GET /native/stats`，每 2.5s 轮询；失败保留上次读数不闪空白 | 投影端点由 `lib/native/session-stats.mjs` 折算（contextWindow 不在 usage 里，不反算；TTFT 取 sessionStats 的累计首 token 耗时除以有首 token 的步数） | NativeChatView.kt:97-98,673-683,2155；NativeStreamClient.kt:172-209 |

stateLine（状态行，位于 meta 上方，9.5f muted，`GONE` 默认）：

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 连接中 | `State.CONNECTING` | 「正在连接…」 | NativeChatView.kt:685-703；NativeStreamClient.kt:25,69 |
| 连接成功 | `State.CONNECTED` | 清空（GONE），并补拉历史+统计、恢复轮询 | NativeChatView.kt:693-700 |
| 连接关闭 | `State.CLOSED` | 「连接已关闭」 | NativeChatView.kt:701 |
| 连接失败 | `State.ERROR` | 「连接失败：<detail>」（退避重连 500ms→15s） | NativeChatView.kt:702；NativeStreamClient.kt:258-271 |
| 中继未就绪 | `shell.relayPort <= 0` | 「等待本机中继…」，700ms 自愈轮询 | NativeChatView.kt:588-594 |

---

## 七、会话进行中 vs 完成（消息区 / 顶栏 / 底栏）

### 消息区（NativeChatView.kt）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 进行中轮次 `live` | `newTurn()` / 收到流式帧 | `foldRow` GONE、`rowsBox` VISIBLE；活动行展开、正文逐字刷新；进行中文案「正在思考 <N s / N分N秒>」100ms 计时；仅当前轮显示 liveRow | NativeChatView.kt:46-47,764-795,1531-1549 |
| 流式中的活动行 | 行 `streaming == true` 且为当前活动行 | 标题后主题色呼吸点 `pulse`（6dp），仅当前活动行可见 | NativeChatView.kt:216-217,1375-1385 |
| 完成单行 `finishRow` | block-end / tool 输出回填 | `streaming=false`；未手动展开的明细自动收起；行尾显示耗时；呼吸点停动画并隐藏 | NativeChatView.kt:1387-1397 |
| 完成整轮 `folded` | `turn/end` 或 `cancelRun` | 收齐正文，隐藏 liveRow，折成统计页眉；`foldRow` VISIBLE、`rowsBox` GONE；页眉文案「进行了 N 次思考，M 次工具调用」；释放 `liveTurn` | NativeChatView.kt:1050-1052,1551-1562,2125-2136 |
| 手动展开 `open` | 点统计页眉 | `materialize(turn)` 后页眉与明细并存；再点收束回 folded | NativeChatView.kt:295-306,788-792 |
| 外部会话在跑 | 收到非本会话的流式帧 | 本会话也进入 busy/live（进行中状态跨会话跟随） | NativeChatView.kt:1183-1184,313-318 |

### 顶栏（TopBarView.kt）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 标题 | 正在看会话（`sessionTitle` 非空） | 标题换为会话名（衬线 600/14.5sp）；否则机器名或「还没有添加电脑」 | TopBarView.kt:140-144 |
| 进行态标识 | 顶栏本身 | 顶栏标题不含运行/完成标识；运行态只在消息区 liveRow / 呼吸点与底栏计数体现（见本节两表） | TopBarView.kt:104-144（无 running 分支） |
| 线路/延迟行 | 见第八节 | 见第八节 | TopBarView.kt:152-172 |
| 速率行 | 见第八节 | 见第八节 | TopBarView.kt:34-35,54-57 |

### 底栏（FootBarView.kt）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 进行中会话数 | `activeSessions().size` | 抽屉键旁等宽 11f 数字；0 条时整颗 GONE | FootBarView.kt:84-100,303-306 |
| 任务计数 | `todo.total > 0` | 有完成「任务 完成/总数」，无完成「任务 总数」；total=0 整颗隐藏 | FootBarView.kt:308-339 |
| 子代理计数 | `agent.total > 0` | 有运行中「子代理 运行中/总数」，否则「子代理 总数」 | FootBarView.kt:308-315 |
| 分格进度条 | `todo.total > 0` | 顶替 1dp 分隔线，按 done/clay/lineStrong 三色画「还剩几件」 | FootBarView.kt:30-31,317-326 |
| 正在动配色 | `inProgress>0` 或 `running>0` | 对应计数用亮色 `p.lan`，静态数字灰色 `p.faint` | FootBarView.kt:369-382 |
| 目标靶心 | 有进行中目标 | 胶囊旁挂靶心图标，颜色随面板开合/在跑状态 | FootBarView.kt:53-55,341-354 |
| 原生模式收起 | 原生聊天页开着 | 底栏两端操作键（抽屉/侧边栏/右侧栏/横竖屏）隐藏，只留中间进度胶囊 | FootBarView.kt:36-43 |

### 会话状态枚举（抽屉层，Models.kt:142-157）

| 状态名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| `RUNNING` | `SessionRow.running == true` | 主题色实心点 + 呼吸 | Models.kt:116,142-144 |
| `ASK` | `SessionRow.waiting` 非空 | 红色问号（等用户回答，waitKind=ask/plan/approval） | Models.kt:123-126,146-147 |
| `REVIEW` | `updatedAt > promptAt` 且非 running | 蓝色实心点（跑完未点开） | Models.kt:119-122,149-150 |
| `ERROR` | `SessionRow.error` 非空未点开 | 红色叉，点开降回空闲 | Models.kt:127-128,152-153 |
| `IDLE` | 以上都不命中 | 空心圈 | Models.kt:155-156 |

判定优先级：ASK > RUNNING > REVIEW > ERROR > IDLE（Models.kt:137-141）；空会话 `blank` 除当前条外不显示（Models.kt:117-118）。

---

## 八、中转状态（在线 / 离线 / 延迟 / 速度）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 线路标签 | `LineStatus.channel` | `lan`→「内网」；`relay`/`wan`→「中转」，`tailcat`→「Tailcat」，其它空串 | TopBarView.kt:157-162；Models.kt:43 |
| 在线圆点 | `ok && ms>0 && !switching`（当前线路 `lanOk`/`wanOk`/`tailcatOk`） | 5dp 圆点 `pulse` 色，标签 muted，数值 ink2 | TopBarView.kt:163-171,253-259 |
| 离线/未测 | `current == null` 或 ok=false 或 ms<=0 | 圆点 off 色，数值写「—」（不写 0ms）；未添加机器时连标签也空 | TopBarView.kt:146-150,255-265；Models.kt:29-30 |
| 延迟读数 | 在线 | `ms.toString() + "ms"`（取 `status.ms`，当前线路纯链路耗时） | TopBarView.kt:169-172,263 |
| 换网中 | `switching == true` | 数值写「切换中」，圆点退 off（旧读数不展示）；抽屉与顶栏同口径 | TopBarView.kt:155-156,260-264；Models.kt:67-68 |
| 速率读数 | 常驻 700ms 轮询 | 顶栏第二行：`LineRelay.bytesPerSecond()` → B/s / KB/s / MB/s（统一单位折档），安静时 0 B/s | TopBarView.kt:34-35,54-57,202-207,279-286 |
| 通道点击 | 点顶栏右上网络读数区 | 切换原生/网页模式（`toggleViewMode()`） | TopBarView.kt:59-68 |
| 回环地址 | 流连接 | port 47822 → `127.0.0.3`（B 槽），其余 → `127.0.0.2`（A 槽）；写 127.0.0.1 连不上 | NativeStreamClient.kt:33-40 |

`LineStatus` 字段全集（延迟与可达性口径）：online、channel、reachable、ms、lanConnMs/wanConnMs、tailcatOk/tailcatMs/tailcatNote/tailcatConnMs、lanOk/lanMs/lanNote、wanOk/wanMs/wanNote、beat（最近窗口心跳格）、switching、pluginRev，见 Models.kt:39-71；解析见 Models.kt:302-335。

---

## 九、权限与模式 chip（composer 工具排）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 模式 chip | 常驻 composer 工具排 | 纯文字（10.5f muted），只读、不设点击；首次工具调用后按顶层工具名判定：`run_code`→「PTC」，直接工具（bash/edit/read）→「原生」，判定前为空；PTC 一旦认出不再被子调用回退 | NativeChatView.kt:409-414、1152-1157 |
| 权限按钮 | 常驻 | 32dp 圆钮，Shield 图标 16f，contentDescription「权限」→ `openPermissionSheet()` | NativeChatView.kt:403-408 |
| 权限档位文案 | 权限面板顶部当前值 + 预设行 | `read-only`→「仅可查看」；`workspace-write`→「工作区内修改」；`danger-full-access`→「完全权限」；`auto`→「自动审查」；其它原样 | NativeChatView.kt:1830-1837 |
| 权限面板结构 | 点权限按钮 | 两组：「当前值」（picked 行）+「切换权限」（四档预设，副文案：只读不改文件 / 写操作需审批 / 全盘读写无审批 / 每次调用前模型审查） | NativeChatView.kt:1839-1888 |
| 高风险二次确认 | 选「完全权限」或「自动审查」 | 先弹「风险确认」：「确认使用「…」」副文案「风险：放宽文件权限或跳过逐次审查」+「取消」；确认后 POST `/permission <value>` | NativeChatView.kt:1853-1863 |
| 权限切换结果 | 宿主返回 | 成功只更新本地 `currentPermission`，不弹 Toast；失败 Toast「权限切换失败」 | NativeChatView.kt `applyPermission` |
| 默认权限 | 进会话 | `currentPermission = "danger-full-access"`（能力端点无查询 action，对齐设计稿默认） | NativeChatView.kt:183-184 |
| 模型 chip | 常驻工具排右侧 | 两行胶囊（current 底、16dp 圆角）：第一行供应商 9f muted「供应商」，第二行模型名+倍率 11f SANS_BOLD「模型」；右侧 ChevronDown 11f；点击弹模型面板 | NativeChatView.kt:457-478 |
| 视图模式来源 | bootstrap / nav 事件 | `viewMode` 只有 `native`/`web`（默认 web），唯一权威在 Rust settings.json；顶栏据此切文案 | Models.kt:191-198,267-275；ViewState.kt:14-35 |

---

## 文件别名对照

- **QueueDockView.kt** = `app/src-tauri/android/native/QueueDockView.kt`
- **NativeQueue.kt** = `app/src-tauri/android/native/NativeQueue.kt`
- **NativeChatView.kt** = `app/src-tauri/android/native/NativeChatView.kt`
- **NativeStreamClient.kt** = `app/src-tauri/android/native/NativeStreamClient.kt`
- **ViewState.kt** = `app/src-tauri/android/native/ViewState.kt`
- **Models.kt** = `app/src-tauri/android/native/Models.kt`
- **TopBarView.kt** = `app/src-tauri/android/native/TopBarView.kt`
- **FootBarView.kt** = `app/src-tauri/android/native/FootBarView.kt`

---

## 证据说明与边界

1. 用户点名的 5 个文件已全部读完；额外读了 `NativeQueue.kt`（坞的数据模型/协议）、`TopBarView.kt`、`FootBarView.kt` —— 因为「会话进行中 vs 完成的顶栏/底栏差别」与「在线/离线/延迟/速度」的渲染代码不在这 5 个文件里，而在后两者。
2. 顶栏对「会话进行中 vs 完成」没有专属状态位（`TopBarView.render` 只按 sessionTitle/线路渲染）。运行态的可视信号集中在消息区 liveRow、活动行呼吸点、发送按钮、以及底栏计数/进度条。设计总览页据此分栏即可。
3. 全部行号来自只读读取，未改动任何文件。任务为只读枚举，无测试/构建动作。
