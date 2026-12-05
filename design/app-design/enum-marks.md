# Markdown / 代码块 / JSON / diff 渲染情况总清单

范围：`app/src-tauri/android/native/` 下 `Markdown.kt`、`CodeHighlight.kt`、`JsonHighlight.kt`、`DiffRender.kt`、`Theme.kt`。下表 `file:line` 均省略该目录前缀。只读分析，未改任何文件。

## 0. 五个渲染器与入口分工

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| Markdown.renderInto | 历史正文段、需要原生表格时 | 块解析成 TextView + TableLayout，返回 Unit | `Markdown.kt:55-158` |
| Markdown.render（旧入口） | 实时 answer、思考详情、会话列表摘要 | 返回带 span 的 CharSequence；表格降级为纯文本 | `Markdown.kt:198-248` |
| CodeHighlight.render | run_code 的 code 字段、命令类 tool 的 command 字段 | 关键字/字符串/数字/注释着色，整体等宽 | `CodeHighlight.kt:97-115` |
| JsonHighlight.render | 工具**输入**（调用方已确认是 JSON） | 无条件尝试解析 + 重排 + 着色 | `JsonHighlight.kt:49-50` |
| JsonHighlight.renderAuto | 工具**输出**（格式未知） | 先判定首字符，像 JSON 才走 JSON 路径 | `JsonHighlight.kt:59-62` |
| DiffRender.render | tool/result 带 `diff` 字段 | unified diff 行底色、标记列、词级高亮 | `DiffRender.kt:49-147` |

## 1. Markdown 块级语法（renderInto）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| CRLF 归一化 | 文本含 `\r\n` | 先替换为 `\n` 再切行 | `Markdown.kt:58` |
| 表格（结构化） | 行 `trimStart()` 以 `|` 开头，且下一行也以 `|` 开头 | 连续 `|` 行收成 rows；`^[\s:|-]+$` 分隔行跳过；默认按 weight 折行平分列宽（不裁切）、背景 `surface2`、上下 8dp 外边距；上方挂「全屏查看 / 自动折行」操作 | `Markdown.kt:buildTable` |
| 表格全屏查看 | 点表格上方「全屏查看」 | 进 `TableViewerView` 全屏页，顶栏「表格 / 复制 / 导出 CSV / 关闭」；复制为 TSV，CSV 经 MediaStore 写系统下载目录；打开时左右抽屉手势禁用，右滑只收页 | `TableViewerView.kt`、`NativeShell.kt:showTableViewer` |
| 表格表头行 | 表格首行（r==0） | 11.5sp、加粗、`clayText`、左右 6dp / 上下 5dp 内边距、右 1dp 间距；下方插 1dp `lineStrong` 分隔线 | `Markdown.kt:167-193` |
| 表格数据行 | r>0 | 11.5sp、`ink2`、`Gravity.START or CENTER_VERTICAL`；单元格文本**原样**，不解析 inline 语法 | `Markdown.kt:171-182` |
| 单行管道（表格降级） | 只有一行 `|` 开头，无第二行 | 不进表格分支，按普通段落渲染，`|` 原样显示 | `Markdown.kt:92` |
| 代码围栏 | 行 `trimStart()` 以 ``` 开头 | 收到下一个 ``` 行为止；开闭行**与语言标签都不显示**；正文挂 monospace + 底色 `current` + 前景 `ink`，`trimEnd('\n')`；前后强制 8dp 段距；与正文同处一个 TextView，非独立卡片 | `Markdown.kt:109-123` |
| 标题 H1 | `^#{1,4}\s+(.*)$` 且 `#` 数=1 | 去 `#`，BOLD，字号 ×1.24 | `Markdown.kt:125-137` |
| 标题 H2 | 同上，`#` 数=2 | BOLD，字号 ×1.16 | `Markdown.kt:132` |
| 标题 H3 | 同上，`#` 数=3 | BOLD，字号 ×1.08 | `Markdown.kt:132` |
| 标题 H4 | 同上，`#` 数=4 | BOLD，字号 ×1.04 | `Markdown.kt:132` |
| 无序列表 | `^(\s*)[-*+]\s+(.*)$` | 符号统一替换为 `• `；内容走 inline；18dp 悬挂缩进（`ListIndent`）；前导空白层级被丢弃 | `Markdown.kt:139-149` |
| 有序列表 | `^(\s*)(\d+)\.\s+(.*)$` | 保留原数字 + `. `；内容走 inline；18dp 悬挂缩进 | `Markdown.kt:140-149` |
| 空行 / 段落间隔 | `line.isBlank()` | 不生成空文本行；置 `pendingPara`，下一个非空块前插一条行高为 8dp 的换行（`ParagraphGap`） | `Markdown.kt:37-47,79-87,151` |
| 普通段落 | 以上都不匹配的非空行 | inline 解析后追加，行尾 `\n`；所有连续块合并进一个 TextView | `Markdown.kt:152-154,68-78` |

### 旧入口 `render()` 的差异

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| 标题字号统一 | 任意 H1–H4 | 不分级，全部 `RelativeSizeSpan(1.16f)` | `Markdown.kt:226-231` |
| 段落间隔 | 空行 | 用双换行 `gap(true)` / 单换行 `gap(false)`，不是 8dp LineHeightSpan | `Markdown.kt:204-211` |
| 表格不支持 | 任意 `|` 行 | 无表格分支，按普通段落原样输出 | `Markdown.kt:212-247` |
| 代码块 / 列表 / inline | 同 renderInto | 逻辑与 renderInto 一致 | `Markdown.kt:214-240` |

## 2. Markdown 行内语法（两个入口共用）

解析用单次 `findAll`，正则顺序固定：`\*\*(.+?)\*\*` → `~~(.+?)~~` → ``(`+)(.+?)\3``（反引用第 3 组，等长反引号串配对）→ 图片 → 链接 → 斜体（`Markdown.kt:75-78`）。

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| 粗体 | `**text**`，中间至少 1 字符、非贪婪 | 去掉星号，`StyleSpan(BOLD)` | `Markdown.kt:259-262` |
| 行内代码 | 等长反引号串 `` ``a `b` c`` ``，内容可含更短反引号串 | 去掉外层反引号，monospace + 底色 `current` + 1px 边框 + 前景 `ink` | `Markdown.kt:227-259,836-884` |
| 图片占位 | `![alt](url)`，alt / url 可空 | **丢弃 URL**，显示 `[alt]`；alt 为空显示 `[图片]`；`muted` 色；不加载图片、不可点击 | `Markdown.kt:269-273` |
| 链接 | `[text](url)`，text 至少 1 字符 | 只显示 text，`clayText` + 下划线；`ClickableSpan.onClick` 是空实现，**无跳转** | `Markdown.kt:274-281` |
| 普通文本 | 不匹配以上四种 | 原样追加，无 span | `Markdown.kt:257,285` |
| 不解析嵌套 | `**bold `code`**` 之类 | 单次扫描，整段按先命中的粗体处理，内部标记不成独立样式 | `Markdown.kt:256-284` |
| 退化图片 `![]()` | alt 与 url 都为空 | 两个 group 都空，落到链接分支，追加空串 | `Markdown.kt:269-281` |

### 明确不支持的语法（源码无对应分支，原样输出）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| 斜体 / 粗斜体 | `*italic*`、`_italic_`、`***x***` | 星号/下划线原样可见 | `Markdown.kt:254` |
| 删除线 | `~~text~~` | 原样可见 | `Markdown.kt:254` |
| 引用块 | `> quote` | 当普通段落，无缩进、无竖线 | `Markdown.kt:151-154` |
| 水平分割线 | `---`、`***`、`___` | 当普通段落原样输出（仅当处于连续 `|` 块内时才被分隔行正则吞掉） | `Markdown.kt:96,151-154` |
| H5 / H6 | `##### x`、`###### x` | `#{1,4}\s+` 不匹配，整行原样 | `Markdown.kt:125` |
| 任务列表 | `- [ ] x`、`- [x] x` | 当无序列表，显示 `• [ ] x` | `Markdown.kt:139-145` |
| 嵌套列表层级 | 列表项带前导空格 | 前导空白被捕获后丢弃，所有项同一 18dp 缩进 | `Markdown.kt:139,144-146` |
| 表格对齐 | `| :---: |` | 仅用于跳过分隔行，不产生对齐；cell gravity 固定 `START` | `Markdown.kt:96,177` |
| 自动链接 / 裸 URL | `<https://…>`、`https://…` | 无分支，原样文本 | `Markdown.kt:254` |
| HTML / 实体 / 脚注 / 定义列表 | 任意对应标记 | 无处理，原样文本 | `Markdown.kt:253-286` |
| 代码块内语言高亮 | ```typescript``` | 语言标签丢弃，只上等宽+底色+`ink` 前景；**不调用 CodeHighlight** | `Markdown.kt:109-119` |
| 表格单元格 inline | 单元格内 `**粗体**` 等 | 不调用 inline，原样显示 | `Markdown.kt:172` |

## 3. 正文 vs 思考排版差异

`renderInto` 的 `thinking` 参数只切换四个变量（`Markdown.kt:61-63,70-72`）：

| 项 | 正文（thinking=false） | 思考（thinking=true） | 源码 file:line |
| --- | --- | --- | --- |
| 字号 | `BODY_TEXT_SP = 15sp` | `THINK_TEXT_SP = 14sp` | `Markdown.kt:61` / `Theme.kt:185,187` |
| 行高倍数 | `BODY_LINE_SPACING = 1.55f` | `THINK_LINE_SPACING = 1.6f` | `Markdown.kt:62` / `Theme.kt:181,183` |
| 字面 | `Face.SANS`（Typeface.DEFAULT） | `Face.SERIF` | `Markdown.kt:63` / `Theme.kt:168,170` |
| 默认字色 | `palette.ink` | `palette.ink2` | `Markdown.kt:71` |

标题倍率、列表缩进、代码围栏、表格、全部 inline 样式两者**完全相同**。

实际接线与上面参数不一致，做组件总览时须标注：

| 情况名 | 触发条件 | 实际显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| 历史正文块 | 历史消息正文段 | `renderInto(..., thinking=false)`：15sp / 1.55 / sans / `ink`，表格成 TableLayout | `NativeChatView.kt:808-813` |
| 实时正文 | 流式 answer 落盘 | `Markdown.render()` + `answerView`：14sp / 默认 1.15 / sans / `ink`，表格降级纯文本 | `NativeChatView.kt:276,2870` |
| 实时/历史思考 | 思考行展开 | `Markdown.render()` + `selectableText(13f, ink, SERIF)`：13sp / 1.15 / serif，无 1.6 行高 | `NativeChatView.kt:908-910,1002-1004,1405-1406,2879` |
| renderInto 思考分支 | `thinking=true` | 代码存在但**当前无任何调用点**，属未使用分支 | `Markdown.kt:55`；全仓仅 `NativeChatView.kt:810` 一次 renderInto |

## 4. 代码块语言高亮与配色（CodeHighlight）

入口：`render(context, palette, code, language="typescript")`（`CodeHighlight.kt:97-102`）。超 20000 字符只取前段，追加 `\n…（已截断）`（`muted`），整体套 monospace（`CodeHighlight.kt:28,31,103-113`）。

### 语言与关键字集

| 语言标签（trim + lowercase） | 关键字集 | 关键字举例 | 源码 file:line |
| --- | --- | --- | --- |
| 默认（typescript / javascript / 未知标签） | `KEYWORDS_SCRIPT` | const let var function return if else for while class interface type import from export async await new this throw try catch finally switch case break continue typeof instanceof extends implements public private readonly enum as | `CodeHighlight.kt:81-89,37-43` |
| python / py | `KEYWORDS_PYTHON` | def class return if elif else for while import from as with try except finally raise lambda yield pass break continue in is not and or None True False async await global nonlocal assert del | `CodeHighlight.kt:44-49,82` |
| go / golang | `KEYWORDS_GO` | func package import return if else for range var const type struct interface map chan go defer switch case default break continue nil true false make new | `CodeHighlight.kt:50-54,83` |
| rust / rs | `KEYWORDS_RUST` | fn let mut const static struct enum impl trait use pub mod crate return if else for while loop match break continue move ref as where async await dyn self Self true false Some None Ok Err | `CodeHighlight.kt:55-60,84` |
| java | `KEYWORDS_JAVA` | public private protected class interface extends implements new return if else for while switch case break continue try catch finally throw throws static final void int long double float boolean char byte this super import package null true false | `CodeHighlight.kt:61-67,85` |
| kotlin / kt | `KEYWORDS_KOTLIN` | fun val var class object interface data sealed enum return if else for while when try catch finally throw import package is in as null true false private public override suspend lateinit companion | `CodeHighlight.kt:68-73,86` |
| sql | `KEYWORDS_SQL` | select from where insert into values update set delete create table alter drop join left right inner outer on group by order having limit as and or not null | `CodeHighlight.kt:74-78,87` |
| bash / sh / shell / zsh / console / cmd | 走 `highlightBash`，不用关键字集 | 命令名、选项、字符串、注释、管道符 | `CodeHighlight.kt:105,133-182` |

> 注释写「其它语言标签退回只等宽不着色」（`CodeHighlight.kt:15,94-95`），但代码 `else -> KEYWORDS_SCRIPT`（`:88`）会照常上色。这是文档漂移，设计稿按实际行为取值。

### token 配色（通用高亮）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| 块注释 | `/*...*/`；未闭合吃至末尾 | `muted` | `CodeHighlight.kt:199-203,276-283` |
| 行注释 | `//...`；停在换行前 | `muted` | `CodeHighlight.kt:204-208,269-273` |
| 字符串 | `"`、`'`、反引号模板串；未闭合吃至末尾 | `lan` 绿 | `CodeHighlight.kt:209-213,253-266` |
| 数字 | 仅以数字开头（`a-1` 的减号不当数字）；内部 digit `.` `e` `E` `_` | `blue` 蓝 | `CodeHighlight.kt:214-220,296-297` |
| 关键字 | word 命中语言关键字集 | `clayText` 陶土 | `CodeHighlight.kt:226` |
| 函数名 / 调用 | 标识符后第一个非空白是 `(` | `clayDeep` 深陶土 | `CodeHighlight.kt:227-228,285-293` |
| 其它标识符 | 不满足上述 | `ink2` | `CodeHighlight.kt:229` |
| 标点 / 空白 | 其它字符 | `ink2` | `CodeHighlight.kt:234-239` |
| 超长截断 | code > 20000 字符 | 尾部 `…（已截断）`，`muted` | `CodeHighlight.kt:103,107-111` |
| 整体字体 | 所有代码 | `TypefaceSpan("monospace")`，不重排换行/缩进 | `CodeHighlight.kt:112-113,17` |

### bash 高亮（独立分支）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| 注释 | 行首 `#` 到换行 | `muted` | `CodeHighlight.kt:141-146` |
| 字符串 | `'...'` / `"..."`，处理 `\` 转义 | `lan` 绿 | `CodeHighlight.kt:147-157` |
| 分隔符 | `|`、`&`、`;`、`\n` | 无 span，并重置「命令首词」状态 | `CodeHighlight.kt:158-160` |
| 选项 | `-x` / `--flag` | `blue` 蓝 | `CodeHighlight.kt:161-167` |
| 命令名 | 每行/管道后第一个词（含 letter/digit/`_`/`/`/`.`） | `clayText` 陶土 | `CodeHighlight.kt:168-177` |
| 其它字符 | 不满足上述 | 无 span（继承底层字色） | `CodeHighlight.kt:178` |

### 工具卡接线（决定何时出现哪种代码块）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| run_code 输入 | 工具名含 `run_code` 且 args 有非空字符串 `code` | 首行 `typescript\n`（`muted`），下面 typescript 代码高亮 | `NativeChatView.kt:1466-1478` |
| run_code 无 code | `code` 缺失 / JSON null / 空串 | 退回 `JsonHighlight.render` 整包 JSON | `CodeHighlight.kt:123-131`；`NativeChatView.kt:1479-1487` |
| 命令类输入 | 工具名含 bash / shell / terminal / exec 且 `command` 非空 | 只显示 `command` 字段，bash 高亮 | `NativeChatView.kt:1481-1486` |
| 其它工具输入 | 上述都不命中 | `JsonHighlight.render`，无条件 JSON 重排 | `NativeChatView.kt:1487` |
| 输入/输出块外观 | 所有工具 IO 块 | 10.5sp MONO、`ink2`、`current` 圆角底（6dp）、内边距 7/3dp | `NativeChatView.kt:1448-1455` |

## 5. JSON 着色与判定（JsonHighlight）

### renderAuto 判定分支（工具输出）

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| JSON 分支 | `raw.trim()` 非空且首字符 `{` 或 `[` | `renderJson`：合法则 `org.json` 按 2 空格重排（键序保持插入序），再 token 着色 + 整体 monospace；超长带截断标记 | `JsonHighlight.kt:59-62,70-75,96-108,116-128` |
| 半截 JSON | 首字符 `{`/`[` 但解析失败 | 不重排，仍按 token 着色，避免流式帧闪烁 | `JsonHighlight.kt:96-99,116-128` |
| 非 JSON 分支 | 首字符不是 `{` / `[`（Markdown、日志、纯文本、代码、空串） | `plain`：原样输出，**不重排、不着色、不换等宽**，仅超长时加 `muted` 截断标记 | `JsonHighlight.kt:60,70-75,242-256` |
| 日志 | 首字符非 `{`/`[` | 与非 JSON 同一分支，无日志专用样式 | `JsonHighlight.kt:60` |
| 代码 | 首字符非 `{`/`[` | 与非 JSON 同一分支，**不调用 CodeHighlight**；只有以 `[` 开头的代码文本才会误入 JSON 路径 | `JsonHighlight.kt:60,70-75` |
| 工具输出接线 | 所有 tool/result 的 output | `JsonHighlight.renderAuto(...)`；带 diff 时改走 `renderDiff` | `NativeChatView.kt:1490-1495,1040,1261` |

> 源码**没有** JSON / 非 JSON / 日志 / 代码四路判定，只有「首字符是否为 `{` 或 `[`」二分。日志与代码都落在 plain。

### JSON token 配色

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| 键名 | 字符串后第一个非空白字符是 `:` | `clayText` 陶土 | `JsonHighlight.kt:144-151,201-209` |
| 字符串值 | 字符串后非 `:` | `lan` 绿；未闭合吃至末尾 | `JsonHighlight.kt:147,186-199` |
| 数字 | 数字或以 `-` 紧跟数字；含 `.` `e` `E` `+` `-` | `blue` 蓝 | `JsonHighlight.kt:153-160,211-220` |
| 布尔 true / false | 字母词精确等于 | `clayDeep` 深陶土 | `JsonHighlight.kt:161-170` |
| null | 字母词精确等于 `null` | `clayDeep` 深陶土 | `JsonHighlight.kt:165` |
| 其它字母词 | 非上述 | `ink2` | `JsonHighlight.kt:165-168` |
| 标点 | `{` `}` `[` `]` `,` `:` | `muted` 灰，不抢视线 | `JsonHighlight.kt:171-176` |
| 数组 | 以 `[` 开头，整段 JSON | `pretty` 用 `JSONArray.toString(2)` 缩进 2 空格；`[`/`]`/`,` 为 `muted`，元素按自身类型着色；数组本身无独立配色 | `JsonHighlight.kt:120-123,171-176` |
| 空白 / 兜底字符 | 其它 | 不挂 span，继承调用方字色 | `JsonHighlight.kt:177-180` |
| 重排缩进 | 可解析的 JSON / JSONArray | 2 空格，与网页 `<pre>` 一致 | `JsonHighlight.kt:37,116-128` |
| 超长截断 | raw > 20000 字符 | 尾部 `\n…（已截断）`，`muted` | `JsonHighlight.kt:34,100-104` |
| 整体字体 | JSON 路径全部 | `TypefaceSpan("monospace")` | `JsonHighlight.kt:105-106` |
| 单行摘要 | 工具行标题等调用 `oneLine` | 压成一行，字符串内空白保留、外部空白删除，超 `maxChars`（默认 120）截为 `…`；不在 render 路径内 | `JsonHighlight.kt:83-88,222-240`；`NativeChatView.kt:885,974,2424` |

## 6. diff 渲染（DiffRender）

入口 `DiffRender.render(palette, diff)`（`DiffRender.kt:49`）。超 20000 字符先截段再追加 `\n…（已截断）`（`DiffRender.kt:23-24,50-54`）。整体 monospace（`:145`）。

| 情况名 | 触发条件 | 显示内容 | 源码 file:line |
| --- | --- | --- | --- |
| hunk 头 | 行以 `@@` 开头 | 原样显示 `@@ -a,b +c,d @@`，`muted` + BOLD，无底色；**数字是原文文本，不生成行号列** | `DiffRender.kt:103-107` |
| 文件头 | `+++` / `---` 开头 | `muted`，无底色 | `DiffRender.kt:108-111` |
| 删除行 | `-` 开头且不是 `---` | 整行底色 `diffDelBg`；正文（跳过首字符）`diffDelStrong` | `DiffRender.kt:29,112-115` |
| 新增行 | `+` 开头且不是 `+++` | 整行底色 `diffAddBg`；正文 `diffAddStrong` | `DiffRender.kt:30,116-119` |
| 上下文行 | 其它（含首字符空格） | 正文 `ink2`，无底色 | `DiffRender.kt:120-122` |
| 删除标记列 | 非空删除行首字符 | `diffDel` + BOLD | `DiffRender.kt:125-133` |
| 新增标记列 | 非空新增行首字符 | `diffAdd` + BOLD | `DiffRender.kt:125-133` |
| 上下文标记列 | 非空上下文行首字符（通常空格） | `faint` + BOLD | `DiffRender.kt:125-133` |
| 词级差异加深 | 连续 `-`/`+` 行按出现顺序配对；遇上下文或 hunk 头即收束；只涂公共前后缀之外的中段 | 背景 `withAlpha(base, 0x55)` + BOLD；删除用 `diffDel`、新增用 `diffAdd`；偏移 +1 跳过标记字符 | `DiffRender.kt:32-44,60-93,135-143` |
| 未配对增删行 | `-`/`+` 数量不等时多出的行 | 只有整行底色 + 正文色，无词级加深 | `DiffRender.kt:62-66` |
| 截断标记行 | diff 超长追加的那一行 | `muted`，无底色 | `DiffRender.kt:108` |
| 行号 | 任意 diff | **无行号列**；只有 hunk 头里的原始行号文本 | `DiffRender.kt:96-147` |
| 统计（工具行尾） | 带 diff 的 tool/result，add 与 del 不同时为 0 | `+N  -M`；`+N` 用 `diffAdd`，`-M` 用 `diffDel`；两者都是 0 时不显示，让位给耗时 | `NativeChatView.kt:2204-2222,1262-1263,1392` |
| 统计计数规则 | 逐行跳过 `+++`/`---`，`+` 计新增、`-` 计删除 | 只数行数，不做词级计数 | `NativeChatView.kt:2207-2213` |
| diff 显示位置 | tool/result 有 `diff` 字段 | 替换「输入/输出」两块，整块显示 diff | `NativeChatView.kt:921-935,1037-1041,1258-1263` |

## 7. 配色取色表（Theme.Palette）

浅色 / 深色成对给出，全部来自 `Theme.kt:20-130`，渲染器不写死色值。

| 语义字段 | 浅色 | 深色 | 使用处 | 源码 file:line |
| --- | --- | --- | --- | --- |
| ink | `#141413` | `#F5F4EF` | 正文默认、代码围栏前景 | `Theme.kt:74,106` |
| ink2 | `#3D3B36` | `#DED9CD` | 思考正文、其它标识符、上下文行、表格数据 | `Theme.kt:75,107` |
| muted | `#6F6B62` | `#A9A69B` | 注释、标点、图片占位、hunk 头、截断标记 | `Theme.kt:76,108` |
| faint | `#96908A` | `#857F75` | 上下文行标记列 | `Theme.kt:77,109` |
| current | `#0D141413`（约 5% 黑） | `#14F5F4EF`（约 8% 白） | 行内码 / 代码围栏 / IO 块底色 | `Theme.kt:85,115` |
| clayText | `#A8502B` | `#E08A67` | 粗体外的链接、JSON 键名、关键字、表头、命令名 | `Theme.kt:90,121` |
| clayDeep | `#C2603F` | `#EF9A76` | 函数名、JSON 的 true/false/null | `Theme.kt:81,113` |
| lan | `#3F7A5A` | `#7FB894` | 字符串（代码 + JSON） | `Theme.kt:86,116` |
| blue | `#3B6EA5` | `#7FA9D8` | 数字（代码 + JSON）、bash 选项 | `Theme.kt:89,120` |
| surface2 | `#FAF9F5` | `#2C2B28` | 表格背景 | `Theme.kt:72,104` |
| lineStrong | `#D3CCBA` | `#4A4943` | 表头分隔线 | `Theme.kt:79,111` |
| diffAdd / diffDel | `#00C853` / `#FF1744` | `#00E676` / `#FF5252` | 增删标记列、行内加深基色、统计数字 | `Theme.kt:92-93,123-124` |
| diffAddBg / diffDelBg | `#E6FFED` / `#FFEEF0` | `#183D24` / `#4A1D24` | 增删整行底色 | `Theme.kt:94-95,125-126` |
| diffAddStrong / diffDelStrong | `#1A7F37` / `#B31D28` | `#7EE787` / `#FF9492` | 增删行正文色 | `Theme.kt:96-97,127-128` |
| 主题切换 | `uiMode == UI_MODE_NIGHT_YES` 取 dark，否则 light | 同左 | 所有渲染器共享 | `Theme.kt:142-148` |

## 8. 给设计的 7 条边界提示

1. renderAuto 只有 JSON / 非 JSON 二分，**没有日志、代码各自的分支**（`JsonHighlight.kt:59-62`）。
2. Markdown 的代码围栏只上等宽 + 底色，**不做语法高亮**，也不显示语言标签（`Markdown.kt:109-119`）。
3. 行内代码前景 `clayText`，围栏代码前景 `ink`；同一陶土/等宽组合在不同块里语义不同（`Markdown.kt:265-267` vs `:117-119`）。
4. 图片是 `[alt]` 占位符，不加载真实图片；链接不可点击（`Markdown.kt:269-281`）。
5. `renderInto(thinking=true)` 无调用点；实际思考是 13sp serif + `Markdown.render()`（`Markdown.kt:55`；`NativeChatView.kt:1405-1406`）。
6. 实时正文 14sp / 1.15、历史正文 15sp / 1.55，同一会话两种尺度并存（`NativeChatView.kt:276,810`）。
7. CodeHighlight 注释声称未知语言不上色，实际按 typescript 关键字集上色（`CodeHighlight.kt:15,88,94-95`）。
