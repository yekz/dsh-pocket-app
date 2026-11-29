已读完全文（2896 行），下面按「情况名 | 触发条件 | 显示内容 | 源码 file:line」穷举。

约定：`NativeChatView.kt` 指 `app/src-tauri/android/native/NativeChatView.kt`，表内写作 `NativeChatView.kt:行号`。只读，未改任何文件。

---

## 0. 入口与帧分派（决定一轮如何产生）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 跨会话帧丢弃 | `frame.sessionId` 非空且 `renderedSessionId` 非空且二者不等 | 不画任何内容，直接 return | `NativeChatView.kt:1059-1061` |
| `session/event → assistant/message` | 事件 type = `assistant/message` | `usage` 更新底栏统计；`stream[]` 在无实时 chunk 时补正文/思考摘要 | `NativeChatView.kt:1068`、`1093-1110` |
| `session/event → user/message` | 事件 type = `user/message` | 用户气泡或上下文注入行 | `NativeChatView.kt:1069`、`1117-1135` |
| `session/event → tool/result` | 事件 type = `tool/result` | 工具结果行 | `NativeChatView.kt:1070`、`1224-1266` |
| `session/event → tool/ptc-dispatch-start` | 事件 type = `tool/ptc-dispatch-start` | 子调用行，进行中态 | `NativeChatView.kt:1071`、`2329-2359` |
| `session/event → tool/ptc-dispatch` | 事件 type = `tool/ptc-dispatch` | 子调用行，完成态 | `NativeChatView.kt:1072`、`2329-2359` |
| `session/event → agent/assistant-stream` | 事件 type = `agent/assistant-stream` | 交给 chunk 分派 | `NativeChatView.kt:1073` |
| 顶层 `agent/assistant-stream` 帧 | frame.type = `agent/assistant-stream` | 交给 chunk 分派 | `NativeChatView.kt:1080` |
| `turn/end` | 事件 type = `turn/end` | 收束本轮并折叠 | `NativeChatView.kt:1074`、`1552-1562` |
| `step/start` | 事件 type = `step/start` | 新建一轮；旧轮本函数不折叠 | `NativeChatView.kt:1076`、`764-774` |
| 其它 session/event | type 不在上述清单 | 命中 `thought/reasoning/thinking/tool/tool_call/toolCall/edit/edit_file/write/read/read_file/code` 才画一行，否则忽略 | `NativeChatView.kt:1077`、`1269-1282` |
| chunk 分派 | chunk.type = `text-delta` | 正文逐字追加，显示进行中行 | `NativeChatView.kt:1186-1192` |
| chunk 分派 | chunk.type = `reasoning-delta` | 思考逐字追加，文案「正在思考」 | `NativeChatView.kt:1193-1200` |
| chunk 分派 | chunk.type = `tool-call-delta` | 按 `chunk.id` 建/刷工具行 | `NativeChatView.kt:1201-1218` |
| chunk 分派 | chunk.type = `block-end` | 收束本批块，工具行停计时 | `NativeChatView.kt:1219`、`1504-1512` |

---

## 1. Turn 的三态 + 历史态

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| live（进行中） | `newTurn()`：本地 `send()` 或 `step/start` | `foldRow` GONE；`rowsBox` VISIBLE；`answerView` 初始 GONE；`contentBox` GONE；`liveRow` 初始 GONE，收到正文/思考后才 VISIBLE | `NativeChatView.kt:764-774`、`779-783`、`276`、`282`、`297` |
| folded（结束） | `turn/end` 或用户点停止 | `foldRow` VISIBLE（统计页眉）；`rowsBox` GONE；`liveRow` GONE；`answerView` **保持原可见状态**（有正文时仍显示，代码未隐藏）；`contentBox` GONE | `NativeChatView.kt:784-787`、`1552-1562`、`2131-2135` |
| open（点开） | fold 行点击且当前 mode ≠ `open` | 先 `materialize(turn)`，再 `foldRow` VISIBLE + `rowsBox` VISIBLE；再点变回 folded | `NativeChatView.kt:304-306`、`788-792` |
| open 态的实际效果 | `turn.pendingRows` 无任何写入点，故 `materialize` 在 958 行立即 return | open 只是把 rowsBox 重新显示，不重新构建行 | `NativeChatView.kt:237`、`957-960` |
| 历史回放态 | `renderHistory` 为非 user 轮设置 `historyMode = true` | `contentBox` VISIBLE；`answerView` GONE；`rowsBox` GONE；`foldRow` GONE；正文与折叠组按 blocks 原始顺序交错 | `NativeChatView.kt:741-752`、`724-760` |
| 历史拉取范围 | 进会话只拉最近 8 轮 | 更早的轮次不显示 | `NativeChatView.kt:715` |
| 换会话 | `show()` / `syncFromShell()` 发现 sessionId 变化 | 清空 `msgRoot`、`liveTurn`、`allTurns`，重拉历史与流 | `NativeChatView.kt:631-646`、`2709-2716`、`649-671` |
| 轮级统计刷新 | `newTurn` / `ensureThought` / `ensureTool` / 新建结果行 / step 事件 / `setFold` / `materialize` | 重写 `foldText` | `NativeChatView.kt:771`、`1413`、`1443`、`1247`、`1279`、`794`、`1047` |

---

## 2. 活动行的全部 kind 与字段

公共行结构（所有 kind 共用）：

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 行骨架 | `addRow()` 被调用 | 横向行：图标 15dp → 标签 12.5f → 呼吸点 5dp（默认 GONE）→ 预览 12.5f 单行省略 → 时长 9.5f；行高最小 24dp；下方 detail 容器左缩进 21dp、默认 GONE | `NativeChatView.kt:1286-1373`、`1308-1311`、`1313-1356` |
| 呼吸点 | `markRowRunning(turn, active)` | 仅 `row === active && row.streaming` 的行显示主题色呼吸点，其余隐藏 | `NativeChatView.kt:1379-1385` |
| 点行展开 | 点击 rowView | detail 在 VISIBLE/GONE 间切换；`userOpen` 记住手动展开；只 `revealRow` 定位本行，不整屏跳底 | `NativeChatView.kt:1359-1364`、`2838-2845` |
| 收束 | `finishRow()` | `streaming=false`；未被手动展开则 detail GONE；dur 为空时写 `duration(startedAt)`；呼吸点停并隐藏 | `NativeChatView.kt:1388-1397` |
| `Row` 字段集 | 行创建 | `kind / rowView / label / prev / dur / detail / startedAt / streaming / userOpen / ioIn / ioOut / body / pulse / isBody`；其中 `isBody` 声明后从未被读写 | `NativeChatView.kt:201-220` |

各 kind 映射：

| 情况名（kind） | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| `thought` 思考 | `ensureThought`、历史 thought 块、step 事件 `reasoning/thought/thinking` | 标签「思考」，clayText 色 + 加粗，Brain 图标；预览＝`firstSentence`（首个 。！？或换行，取 24 字） | `NativeChatView.kt:1292`、`1299`、`1306`、`1322`、`2198-2202`、`1271` |
| `edit` 编辑 | `normalizeKind(edit/edit_file/write)`、`kindFromToolName(edit/write/patch/save)` | 标签「编辑」，ink2，Pencil 图标 | `NativeChatView.kt:1293`、`1300`、`2433`、`2443` |
| `read` 读取 | `normalizeKind(read/read_file)`、`kindFromToolName(read/cat/open)` | 标签「读取」，ink2，File 图标 | `NativeChatView.kt:1294`、`1301`、`2434`、`2444` |
| `code` 代码 | `normalizeKind(code)`、`kindFromToolName(code/exec/shell)` | 标签「代码」，ink2，Code 图标 | `NativeChatView.kt:1295`、`1302`、`2435`、`2445` |
| `tool` 工具（兜底） | 所有未归类 kind、`tool/tool_call/toolCall`、未知工具名 | 标签「工具」，ink2，Tool 图标 | `NativeChatView.kt:1296`、`1304`、`2432`、`2436`、`2446` |
| `context` 上下文注入 | 所有非 `user` 来源的 `user/message`（含 `agent-instructions`、`runtime-context`、`skill-catalog`、`time-context` 与未知来源） | 每条注入单独一行；标题取 `source.kind`，空则「上下文注入」；detail 展开 `sections[]` 的 name + text，无 sections 时显示模型可见正文；detail 为 11f ink2 等宽文本 | `NativeChatView.kt` 的 `handleUserMessage` / `addContextInjection`、`lib/native/history.mjs` 的 `deriveTurns` |
| 工具行标题覆盖 | `ensureTool`/`handleToolResult`/历史工具行 | 标题不是「工具」，而是 `toolTitle(name)` 的中文名，例如「运行命令」「读取图片」 | `NativeChatView.kt:1434`、`1243`、`924`、`938`、`1023`、`2228-2316` |
| 历史子调用标题 | `inflateHistoryRows` 的 `sub` 块 | 标题前缀「↳ 」，如「↳ 查看目标」；`showIcon=false` 不画扳手图标 | `NativeChatView.kt:885` |
| 实时子调用标题 | `handleSubCall` | 标题＝`toolTitle(name)`，无 ↳ 前缀，靠 21dp 缩进表达层级 | `NativeChatView.kt:2337`、`2340`、`2341` |
| `text` 正文 kind | 代码里有 `text` 图标分支，但 `addRow` 从不以 `text` 调用；历史 materialize 明确跳过 | 只保留一个空 View 占位分支，实际不可达 | `NativeChatView.kt:1303`、`982-985` |

思考行的两种正文来源：

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 实时思考明细 | `ensureThought` 新建 | detail 默认 VISIBLE；13f ink 衬线体承载 Markdown；流式期可见，收束后折叠 | `NativeChatView.kt:1399-1415`、`2873-2881` |
| 历史思考明细 | `inflateHistoryRows` / `materialize` 的 thought 块 | 13f ink 衬线体 + `Markdown.render`，detail 默认 GONE，点开才看 | `NativeChatView.kt:905-916`、`996-1010` |

---

## 3. 工具调用的全部状态

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 进行中（首个 delta） | `tool-call-delta` 带 name 或 argumentsDelta，且 callId 首次出现 | 新建工具行：预览＝工具名，标签＝`toolTitle(name)`，ioIn/ioOut 两个等宽圆角块（初始空），呼吸点亮，`toolCount+1` | `NativeChatView.kt:1201-1218`、`1426-1445`、`1447-1457` |
| 参数增量刷新 | 后续 delta 触发 `refreshTool`，80ms 合并落盘 | ioIn＝`renderToolInput(name,args)`；预览＝`toolPreview(name,args)`（此处**无** `toolTitle` 兜底，可能为空串） | `NativeChatView.kt:1497-1502`、`2883-2892` |
| `block-end` 停计时 | 本批 chunk 结束 | 所有 toolRows 执行 `finishRow`：dur 写耗时、detail 收起、呼吸点灭；**不清参数、不填输出** | `NativeChatView.kt:1504-1512`、`1388-1397` |
| 完成（有输出） | `tool/result`，error/diff 均空，content 有文本 | ioOut＝`renderToolOutput`；预览＝`toolPreview`；dur＝耗时 | `NativeChatView.kt:1256-1264`、`1490-1492` |
| 完成（diff 编辑） | `tool/result` 的 `meta.diff` 非空 | 专用卡＝`renderDiff(diff)`；ioIn/ioOut 两块撤掉不画；dur＝`+N -N`（增删着色）；`finishRow` 不覆盖 dur | `NativeChatView.kt:1230`、`1261-1264`、`2204-2222`、`1494-1495` |
| 错误 | `tool/result` 的 `error` 非空 | ioOut 文本＝`错误：<error>`，走 `renderToolOutput` 普通高亮，**无专用错误色/图标** | `NativeChatView.kt:1257`、`1036`、`1490-1492` |
| 无输出 | error、diff、content 全空 | ioOut＝`{ }` | `NativeChatView.kt:1260`、`948`、`1039` |
| 无 delta 的结果行 | `toolRows` 为空（如历史回放） | 新建一行，标签 `toolTitle(name)`、预览工具名或「调用」、补一张 IO 卡（输入/输出同卡、中间分割线、各自限高内滚）、`toolCount+1` |
| 完成（读取） | read 类工具且结果含 `<path>` / `<content>` 信封 | 专用代码卡＝`ReadRender.render`；IO 卡整张撤掉；首行「语言 路径」、正文带行号、中段折叠 | `NativeChatView.kt:1242-1249` |
| 多工具并行 | 同一轮多个 `chunk.id` | 用 `toolRows: LinkedHashMap<callId, Row>` 分行；结果按未完成的第一个 key 回填，全完成则回填最后一个 key | `NativeChatView.kt:1204-1217`、`1234-1240`、`248-252` |
| 停止生成 | 点发送键（busy 且输入为空）→ `abort()` | 调 `cancelRun`；本地 `finishBlocks` + `setFold(folded)` + `setBusy(false)`；**行上无「已停止」文案**，只保留已算出的 dur | `NativeChatView.kt:495-498`、`2126-2136` |
| `run_code` 代码卡 | 工具名含 `run_code` 且能抽出 `code` | ioIn 顶部「typescript」muted 标签，下方 `CodeHighlight` 渲染 | `NativeChatView.kt:1466-1479` |
| 命令类卡 | 工具名含 bash/shell/terminal/exec 且能取到 `command` | ioIn 只显示 command 字段本身，按 bash 高亮，不显示整包 JSON | `NativeChatView.kt:1480-1486` |
| 通用 JSON 入参 | 其它工具 | ioIn＝`JsonHighlight.render`；args 为空用 `{}` | `NativeChatView.kt:1467`、`1487` |
| 工具中文标题 | `toolTitle(name)` 命中 220 条姓名表 | 如 `bash→运行命令`、`timeline_pull→查看任务树`、`terminal_open→打开终端` | `ChatToolText.kt:92-313` |
| 未知工具兜底 | 姓名表未命中 | `humanizeToolName`：按 `_` 分词首字母大写；空名返回「工具调用」 | `NativeChatView.kt:2319-2323` |
| 预览字段族：代码/命令 | 名字含 run_code/execute/shell/bash/terminal | 依次取 `description`、`command`、`cmd` | `NativeChatView.kt:2377-2378` |
| 预览字段族：读取 | 名字含 read/cat/open | 依次取 `path`、`file_path`、`filePath`、`url`、`pattern` | `NativeChatView.kt:2379-2380` |
| 预览字段族：搜索 | 名字含 search/grep/find/query | 依次取 `query`、`pattern`、`q`、`keyword` | `NativeChatView.kt:2381-2382` |
| 预览字段族：写入编辑 | 名字含 write/edit/patch/save | 依次取 `path`、`file_path`、`filePath`、`description` | `NativeChatView.kt:2383-2384` |
| 预览字段族：网络 | 名字含 fetch/http/web | 依次取 `url`、`query`、`description` | `NativeChatView.kt:2385-2386` |
| 预览字段族：代理委派 | 名字含 agent/task/delegate | 依次取 `description`、`prompt`、`task` | `NativeChatView.kt:2387-2388` |
| 预览字段族：其它 | 未命中以上 | 依次取 `description`、`path`、`query`、`command`、`name` | `NativeChatView.kt:2389` |
| 预览路径压缩 | 命中的是 path 类字段 | 去 `/projects/<项目>/` 前缀，失败则取末两段 | `NativeChatView.kt:2394-2396`、`2403-2414` |
| 预览非 JSON / 过长 | args 不是合法 JSON，或压一行超 60 字 | 非 JSON 直接 `oneLine`；超长取 59 字加「…」 | `NativeChatView.kt:2370-2374`、`2424-2427` |
| diff 行尾统计 | diff 有增删 | `+N  -N` 两段分别着 diffAdd/diffDel 色；增删都为 0 则不显示，让位给耗时 | `NativeChatView.kt:2204-2222` |
| 行耗时格式 | 实时行 `finishRow` 时 dur 为空 | `duration`：用 `lastFrameMs`（无则用当前时间）减 `startedAt`，`%.1f s`，下限 0。历史行不走这条，只用事件的 `endedAt`，亚秒留空 | `NativeChatView.kt:2170-2183`、`3745` |

---

## 4. 子调用 subRows 的嵌套展示

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 实时子调用开始 | `tool/ptc-dispatch-start`，`subCallId` 或 `name` 非空，且该 id 尚未建行 | `addRow(kindFromToolName(name), summary, toolTitle(name))` 加到 `rowsBox`（**并非** 真正挂进父 detail），只是 `rowView` 左缩进 21dp；`summary`＝`toolPreview(name, arguments.toString())`，无 arguments 则空 | `NativeChatView.kt:1071`、`2329-2343` |
| 实时子调用完成（正常） | `tool/ptc-dispatch`，该 id 已有行 | 补 ioOut＝`renderToolOutput(out)`；预览＝`summary` 或 `toolTitle`；`finishRow` 写耗时 | `NativeChatView.kt:1072`、`2344-2356` |
| 实时子调用完成（错误） | `tool/ptc-dispatch` 且 `isError=true` | ioOut＝`错误：<content[0].text>` | `NativeChatView.kt:2351-2354` |
| 实时子调用完成（无输出） | content[0].text 为空且非错误 | ioOut＝`{ }` | `NativeChatView.kt:2352-2354` |
| 实时子调用迟到 | `tool/ptc-dispatch` 到达时 `subRows` 无该 id | 临时新建一行（同样 21dp 缩进）再收束 | `NativeChatView.kt:2345-2350` |
| 实时子调用无标识 | `subCallId` 与 `name` 都为空 | 不画，直接 return | `NativeChatView.kt:2333` |
| 历史子调用（contentBox 交错渲染） | `inflateHistoryRows` 遇到 `sub` 且 `callIdRows[parentCallId]` 存在 | 真正嵌进父行 detail：`addRow(kind, oneLine(args).take(50), "↳ "+toolTitle(subName), parent.detail)`，左缩进 21dp；ioIn＝`renderToolInput`，ioOut＝`renderToolOutput(output 或 "{ }")`；`finishRow` | `NativeChatView.kt:879-894` |
| 历史子调用找不到父行 | `parentCallId` 不在 `callIdRows` | 静默丢弃，不画 | `NativeChatView.kt:880-881` |
| 历史子调用的父行是 diff 行 | 父块带 diff 时该分支未登记 `callIdRows[callId]` | 父行查不到，子调用被丢弃 | `NativeChatView.kt:923-937` |
| 历史子调用（materialize 路径） | `materialize` 遇到 `sub` 且父行存在 | 不建活动行；只在父 detail 插一行 11f muted 等宽文本「↳ <标题>  <参数摘要前 50 字>」，上边距 3dp | `NativeChatView.kt:967-981` |
| materialize 子调用无父行 | 同上但父行不存在 | 静默跳过 | `NativeChatView.kt:969-970` |

---

## 5. 统计页眉与统计行的文案组合

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 轮级页眉 | `refreshFold(turn)` 被调用 | 固定格式「进行了 X 次思考，Y 次工具调用」；X=`thoughtCount`，Y=`toolCount`，可为 0 | `NativeChatView.kt:1050-1052` |
| 页眉结构 | `Turn.init` | 12.5f muted 文本 + 12dp ChevronDown，最小高度 28dp | `NativeChatView.kt:267-275` |
| 历史分组页眉 | `addCollapsibleGroup`；连续非 text 块合成一组 | 「进行了 N 次思考，M 次工具调用」；N 数 `kind=="thought"`，M 数所有非 thought 非 text 的块（含 `sub`、`context`），故与轮级计数口径不同 | `NativeChatView.kt:838-851` |
| 历史分组明细 | 首次点分组页眉 | detail 从 GONE 转 VISIBLE 并 `inflateHistoryRows`；之后点击只切换显隐 | `NativeChatView.kt:855-866` |
| 统计行：占位 | 初始 / 换会话 | 「等待响应」 | `NativeChatView.kt:529`、`670` |
| 统计行：无投影 | `stats` 为 null 或 `ok=false` | 「等待统计」 | `NativeChatView.kt:2156-2161` |
| 统计行：有投影 | `stats.ok=true` | `<轮数> 轮 <步数> 步 · <速度> t/s · 缓存 <N>% · 上下文 <N>%< · ~used/win>`；轮步段仅在两者 ≥0 时出现；速度缺失显示「— t/s」；缓存缺失「缓存 —」；上下文缺失「上下文 —」；用量段仅在 used≥0 且 win>0 出现 | `NativeChatView.kt:2162-2175` |
| 速度小数口径 | `tokPerSecond` 与四舍五入差 <0.05 | 显示整数，否则保留一位小数 | `NativeChatView.kt:2179-2183` |
| 用量紧凑格式 | `contextUsedTokens` / `contextWindow` | ≥1,000,000 → `xM` 或 `x.xM`；≥1000 → `xK`；否则原值 | `NativeChatView.kt:2185-2190` |
| 连接状态行：中继未就绪 | `shell.relayPort <= 0` | 「等待本机中继…」，700ms 后重试 | `NativeChatView.kt:589-593`、`580-585` |
| 连接状态行：连接中 | `State.CONNECTING` | 「正在连接…」 | `NativeChatView.kt:692` |
| 连接状态行：已连接 | `State.CONNECTED` | 空串（stateLine GONE），并补拉历史与统计、恢复轮询 | `NativeChatView.kt:693-700` |
| 连接状态行：关闭 | `State.CLOSED` | 「连接已关闭」 | `NativeChatView.kt:701` |
| 连接状态行：失败 | `State.ERROR` | 「连接失败：<detail>」 | `NativeChatView.kt:702` |
| 状态行显隐 | `state(text)` | text 为空 → GONE，否则 VISIBLE | `NativeChatView.kt:685-688` |

---

## 6. 进行中一行 liveText / liveTag 与计时

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 默认文案 | 类字段初始化 | `liveLabel = "正在思考"` | `NativeChatView.kt:314` |
| 文案来源 1 | `reasoning-delta` 有文本 | `live(turn, "正在思考")` | `NativeChatView.kt:1198` |
| 文案来源 2 | `appendAnswer(showLive=true)`（实时 text-delta） | `live(turn, "正在思考")` | `NativeChatView.kt:1527`、`1190` |
| 文案来源 3 | 本地 `send()` | `live(liveTurn!!, "正在思考")` | `NativeChatView.kt:1792` |
| 文案来源 4 | 100ms tick 复用 | `live(t, liveLabel)` | `NativeChatView.kt:319` |
| 进行中行结构 | `Turn.init` | 6dp 主题色 Pulse + 6dp 间距 + 12.5f muted liveText；`liveTag` 10f clayText 但初始 GONE | `NativeChatView.kt:277-289` |
| liveText 正文 | `live()` | `"$label ${liveElapsed(turn)}"`，行 VISIBLE | `NativeChatView.kt:1543-1544` |
| 计时：秒 | 运行耗时 <60s | `"<整数> s"`，如 `0 s`、`3 s` | `NativeChatView.kt:1536` |
| 计时：分秒 | 运行耗时 ≥60s | `"<分>分<秒>秒"`，如 `1分5秒` | `NativeChatView.kt:1535` |
| 计时起点 | `runStartedAt > 0` 否则 `turn.startedAt` | 前者是整轮运行总时，跨多个 step；`busy` false→true 时写，turn/end 清零 | `NativeChatView.kt:1532-1534`、`2138-2143` |
| 计时刷新 | `liveTick` | busy 且 `liveTurn.mode=="live"` 时每 100ms 重画一次并重排；否则 `liveTicking=false` | `NativeChatView.kt:316-324`、`1545-1548` |
| 多轮互斥 | `live()` | 先把其它所有 turn 的 liveRow 置 GONE，只留当前轮 | `NativeChatView.kt:1542` |
| 隐藏：非实时正文 | `appendAnswer(showLive=false)` | `liveRow` GONE（`assistant/message` 的兜底正文路径） | `NativeChatView.kt:1107`、`1527` |
| 隐藏：block-end | `finishBlocks` | `liveRow` GONE | `NativeChatView.kt:1511` |
| 隐藏：turn/end | `finishTurn` | `liveRow` GONE，随后折叠 | `NativeChatView.kt:1556` |
| liveTag「暂未响应」 | **永不触发** | 标签虽然创建，但没有 `addView`，且永不改 visibility；始终 GONE 且不在视图树里 | `NativeChatView.kt:234`、`287-288` |
| 「暂未响应」文案 | **永不显示** | 只剩两处注释：233 行说「超时后才出现」，288 行说「已按需求去掉」，属注释漂移 | `NativeChatView.kt:233`、`288` |

---

## 7. 错误 / 连接中断 / 暂未响应 / 系统提示

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 工具错误 | `tool/result.error` 非空 | 行 ioOut「错误：<error>」 | `NativeChatView.kt:1257` |
| 历史工具错误 | 历史块 `error` 非空 | rawOut 优先取「错误：<error>」再判 diff/output | `NativeChatView.kt:1035-1039` |
| 子调用错误 | `ptc-dispatch.isError=true` | ioOut「错误：<text>」 | `NativeChatView.kt:2351-2354` |
| 连接中断 | Stream 状态 CLOSED / ERROR | 状态行「连接已关闭」/「连接失败：<detail>」 | `NativeChatView.kt:701-702` |
| 发送失败 | `sendMessage` 回调 `ok=false` | `setBusy(false)` + Toast「发送失败：<error>」；不产生气泡以外的错误行 | `NativeChatView.kt:1793-1801` |
| 停止失败 | `cancelRun` 回调失败且 error 非空 | Toast「停止失败：<error>」 | `NativeChatView.kt:2128-2130` |
| 排队操作失败 | 坞内增删失败 | Toast「排队操作失败：<error>」 | `NativeChatView.kt:385-388` |
| 命令系统提示（成功） | `commands.execute` ok | 消息区追加一行 10.5f muted「命令 <line> 已执行」 | `NativeChatView.kt:2673-2680` |
| 命令系统提示（失败） | 同上但 ok=false | 一行「命令执行失败：<msg>」 | `NativeChatView.kt:2674-2675` |
| 权限切换失败 | `commands.execute /permission` 失败 | Toast「权限切换失败」 | `NativeChatView.kt:1886` |
| 模型切换失败 | `models.select` 失败 | Toast「切换失败」或宿主错误消息 | `NativeChatView.kt:2608` |
| 模型列表失败 | `models.list` 失败且无缓存 | Toast「模型列表拉取失败」 | `NativeChatView.kt:2487-2493` |
| 回答卡提交失败 | `question.answer` 失败 | Toast「回答失败」或宿主错误消息 | `NativeChatView.kt:2808-2811` |
| 暂未响应 | 无任何代码路径 | 不显示；字段与文案均为死代码 | `NativeChatView.kt:233`、`287-288` |

---

## 8. 用户消息气泡

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 空消息 | text 空白且 images 为空 | 不画 | `NativeChatView.kt:1571` |
| 纯文字气泡 | text 非空白 | 14f ink 可选择文本，current 圆角 16dp，内边距 12/6dp，maxWidth＝可用宽×0.74，右对齐 | `NativeChatView.kt:1572-1592`、`77-79` |
| 文字＋图片 | text 非空白且 images 非空 | 气泡下方另起一行缩略图，上边距 4dp | `NativeChatView.kt:1593-1598` |
| 纯图片（无文字） | text 空白、images 非空 | 只画缩略图行；**不画时间/复制行** | `NativeChatView.kt:1593-1598`、`1599` |
| 单张缩略图 | images.size==1 | 直接 LinearLayout 横排 | `NativeChatView.kt:1640`、1660 |
| 多张缩略图 | images.size>1 | HorizontalScrollView 包裹，防换行抖动 | `NativeChatView.kt:1661-1664` |
| 缩略图尺寸 | 任意图片 | 按原图比例缩到最长边 160dp，圆角 12dp，点击看大图 | `NativeChatView.kt:1642-1659`、`1668-1674` |
| 时间/复制行 | text 非空白 | `HH:mm` 9.5f muted +「复制」；点击复制文本并 Toast「已复制」 | `NativeChatView.kt:1599-1623` |
| 历史用户气泡时间 | `renderHistory` 的 role=user 且 time>0 | 用历史 `time` 格式化；无图片 | `NativeChatView.kt:736-739` |
| 插入位置 | `liveTurn != null` | 插到 `msgRoot.childCount-1`，即当前轮之前；否则追加末尾 | `NativeChatView.kt:1624-1628` |
| 本地已发快照 | `send()` / 实时 user/message | `pendingLocal` 记录 (text, images)；重画后补回未落盘文本；文本相同则去重 | `NativeChatView.kt:1785-1787`、`754-758`、`1129-1134` |
| 点图看大图 | 点缩略图 | 全屏 Dialog，先显缩略图，后台按屏宽重解清晰版替换；点击关闭；关窗回收位图 | `NativeChatView.kt:1682-1731` |

---

## 9. 助手正文

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 实时正文追加 | `text-delta` 有文本 | `answerText` 追加、置脏、`answerView` VISIBLE、显示进行中行 | `NativeChatView.kt:1523-1529` |
| 正文落盘 | 80ms 合并 tick / 收束时 `flushNow` | `Markdown.render(trimStart())` 写入 `answerView`，14f ink | `NativeChatView.kt:2866-2872`、`2853-2857`、`2860-2864` |
| `assistant/message` 兜底正文 | `stream[]` 中 type 为 `text-delta/text/content` 且 `answerFromChunks=false` | 追加正文但 `showLive=false`，进行中行不亮 | `NativeChatView.kt:1105-1108` |
| `assistant/message` 兜底思考 | `stream[]` 中 type 为 `reasoning-delta/reasoning` 且 `thoughtFromChunks=false` | 追加思考行 | `NativeChatView.kt:1106` |
| 历史正文段 | `buildHistoryContent` 遇连续 `kind=text` | 合并后 `Markdown.renderInto`，表格渲染成原生 TableLayout，上边距 6dp | `NativeChatView.kt:803-835`、`808-813` |
| 折叠后正文 | `finishTurn` → folded | `answerView` 未被隐藏，正文仍在页眉下方显示（与 47 行「只留统计页眉」的注释不一致） | `NativeChatView.kt:1552-1562`、`784-787`、`1526` |

---

## 10. 提问卡

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| 轮询节奏 | `startCardPoll` | 首次 800ms，之后每 2500ms 调 `question.cards` | `NativeChatView.kt:2625`、`2643-2651` |
| 新卡 | `rpcId` 非空且未在 `shownCards` | `NativeChatWidgets.questionCard` 生成视图，加入 `cardHost`，上边距 4dp | `NativeChatView.kt:2655-2671` |
| 重复卡 | 同一 `rpcId` 已存在 | 保留原视图不重建 | `NativeChatView.kt:2662` |
| 卡片消失 | 宿主不再返回该 rpcId | 从 `shownCards` 与 `cardHost` 移除 | `NativeChatView.kt:2672-2675` |
| 空卡列表 | `shownCards` 为空 | `cardHost` GONE；否则 VISIBLE | `NativeChatView.kt:2676` |
| 关闭页/换会话 | `close` / `resetForSession` | 停轮询并 `showCards(JSONArray())` 清空 | `NativeChatView.kt:610`、`653`、`274` |
| 提交成功 | `question.answer` ok | 移除该卡并按剩余数量切换 cardHost 显隐 | `NativeChatView.kt:2691-2694` |
| 提交格式 | 用户答完 | 每题一条 `{id, selected[]}` 放进 `{answers:[...]}` | `NativeChatView.kt:2680-2689` |
| 卡片内部 UI | 渲染 | 由 `NativeChatWidgets.questionCard` 实现，不在本文件内 | `NativeChatView.kt:2663-2666` |

---

## 11. 给总览页的易误判点

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
|---|---|---|---|
| `materialize` 不可达 | `pendingRows` 无写入点 | 历史行实际全部走 `contentBox` + `inflateHistoryRows`；`open` 态不会重建行 | `NativeChatView.kt:237`、`957-960`、`749` |
| `liveTag` 不可达 | 无 addView、无 visibility 修改 | 「暂未响应」永远不出现在界面 | `NativeChatView.kt:287-288` |
| `isBody` 不可达 | 只声明未使用 | 正文行没有独立的 `isBody` 标记 | `NativeChatView.kt:219` |
| folded 仍显正文 | 有正文的 live 轮结束 | 页眉下方继续显示正文，不是「只有页眉」 | `NativeChatView.kt:784-787`、`1526` |
| 三种计时口径 | 历史行尾 / 实时行尾 / 进行中 liveText | 历史行尾用事件 `endedAt`、一位小数；实时行尾用 `lastFrameMs`、一位小数；进行中用当前时间、整数秒 | `NativeChatView.kt:2170-2183`、`3745` |
| 预览空串 | 实时工具结果/flush 无可用语义字段 | 预览可能为空，不像历史路径回退到 `toolTitle` | `NativeChatView.kt:1255`、`2891` 对比 `945`、`1033` |
| 历史分组计数口径 | 同一轮里有 context/sub | 分组页眉把 context/sub 算作「工具调用」，轮级页眉不算 | `NativeChatView.kt:841` 对比 `1051` |
| 停止无文案 | 用户停止 | 行上看不到「已停止」，只有折叠页眉与已写出的耗时 | `NativeChatView.kt:2126-2136` |
| 新轮不折叠旧轮 | 连续 `step/start` 而中间无 `turn/end` | 多轮 rowsBox 同时可见；代码 1075 行的注释假定旧轮已折叠，但无强制逻辑 | `NativeChatView.kt:764-774`、`1075-1076` |

## 12. 提问工具卡（聊天工具行）

| 情况名 | 触发条件 | 显示内容 | 源码 |
|---|---|---|---|
| 工具名 | `tool/call` 或 `tool/result` 的 name 为 `ask_user_question` | 折叠行标签「提问」，预览取第一题 question 正文，不摊整包 JSON | `ChatToolText.kt` `toolPreview`；`ToolCallCard.kt` `isAskTool` |
| 待回答 | 有 questions、无 answers | 卡头只写工具名，题目行写「待回答」与 question 正文，另起一行「等待你的答复」，状态点 clay；呼吸点继续走 | `ToolCallCard.kt` `parseAsk`；`NativeChatView.kt` `renderAskCard` |
| 已回答 | 结果带 answers[] | 同一行改写为「已回答」，selected[] 按 id 对齐画「已选：…」，状态点 done；卡头不重复状态 | `ToolCallCard.kt` `parseAsk`；`NativeChatView.kt` `applyToolResult` |
| 已选去重 | selected 是数组或标量 | 数组只取元素，标量才当单值，重复值只留一项；不把 `["..."]` 字面量画出来 | `ToolCallCard.kt` `parseAsk` |
| 流式在途 | `tool-call-delta` 的 questions 已流完整 | `refreshAskCards` 换上待答卡；JSON 未完整时保留通用 IO 卡，不画半截题目 | `NativeChatView.kt` `refreshAskCards` |
| 历史在途 | 尾部块只有 call、无 result | 先画待答卡并保留读秒；结果按 callId 认领同一行改写 | `NativeChatView.kt` `addToolRow` 的 `tailPending` 分支 |
| 与底部弹层分工 | 卡来自 `question.cards` 轮询 | 可作答的提问卡由 `NativeChatSheets` 独立负责；聊天里的提问工具卡只读，不提供作答按钮 | `NativeChatSheets.kt` `questionCard` |

以上共覆盖 10 类渲染面。所有引用均来自 `app/src-tauri/android/native/` 当前工作区内容。

