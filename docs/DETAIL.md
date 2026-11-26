# 连接器积分总览（已并入 DSH Pocket）

积分网页能力从 `dsh-connect-credits` 合并进 `dsh-pocket`。侧边栏底部挂一个
积分胶囊，点开后按 **渠道 → 账号** 分组列出每个账号的 **积分** 与
**即将过期积分**。

合并后的归属：网页 hack 在 `client/credits-legacy.js`，由 `dsh-pocket` 的 client
模块在 `apply()` 里挂载；主题补丁与关键词路由在 `lib/credits-routes.mjs`；原生端
的积分与关键词装饰仍走 `lib/credits.mjs` 与 `lib/native/capabilities.mjs`。

## 数据来源

本插件不重做鉴权、不自己请求上游账号接口，只读取连接器插件已经暴露给
Web 半边的状态路由（Host 侧已缓存并计算好）：

| 渠道 | 路由 |
| --- | --- |
| WorkBuddy | `GET /plugins/dsh-connect-workbuddy/usage?region=cn|global` |
| Trae | `GET /plugins/dsh-connect-trae/usage?region=cn|ai` |
| Qoder | `GET /plugins/dsh-connect-qoder/usage?region=cn|global` |
| 豆包 | `GET /plugins/dsh-connect-doubao/quota` |

逐账号的权威字段是 `pool.accounts[]`：

- `accountName`：账号名
- `credits`：账号积分
- `expiringSoon`：即将过期积分
- `current`：是否为当前选中账号（面板里用实心圆点标出）

顶层 `credits` 只代表「当前选中账号」，因此账号清单以 `pool.accounts` 为准；
若某区域没有 `pool.accounts`，才回落到顶层 `credits.total`。

Trae 的有效区域是 `cn` 与 `ai`（国际版）；`region=global` 返回 `unknown region`，
不能请求。国际版账号走订阅制、不返回 `credits`，但账号本身仍会列出——
积分列显示 `—`，这样「有免费模型但没积分」的国际版账号不会凭空消失。

### 豆包（单账号额度看板）

`dsh-connect-doubao` 的数据面和三个 `usage` 连接器完全不同：单账号、无区域、
额度是「可用额度 + 滚动窗口重置」，由 `/quota` 直接给出：

- `available`：可用额度（套餐积分 + 活动赠送额度之和），作为面板的积分数。
- `profile`：登录态路径，取末段（去掉 `(via …)`）作账号名。
- `plan`：套餐名（如「免费体验」），作分组标签。
- `windows.package` / `windows.incentive[]`：额度窗口，`resetsAt` / `resetsInMs`
  给出重置时刻。取最近的一次重置写进账号行 tooltip；`exhausted` 为真时标「已耗尽」。

数据归一化成和 `usage` 一样的 group / block / account 结构（`readDoubao()`），
复用面板渲染与合计。豆包不是按次限流的免费模型渠道，所以重置信息只进
tooltip，不挂 `account.limit`——否则顶部合计会凭空多出「限流」计数。

## 行为

- 侧边栏底部胶囊显示全部账号的积分合计；有临期积分时带一个橙色圆点。
- 窄轨道（56px）下只显示图标，宽布局下图标 + 数值。
- 点开面板：合计积分 / 合计临期，然后按渠道分组，每个账号一行（账号名、区域
  标签、积分、临期）。鼠标悬停可看完整账号名。
- 每 120 秒刷新一次，页面隐藏时跳过；面板打开时立即刷新，面板右上角可手动刷新。
- 面板开合状态记忆在 localStorage。
- 未启用的连接器、未登录的区域会被静默隐藏，不会显示成 0。

## 依赖检测与降级

所有依赖第三方插件的功能点都在外围先判断依赖在不在，缺依赖是**降级**而不是
**报错**：

- 三个 `usage` 连接器与豆包 `/quota`：路由返回 404 判为「插件没装」，不重试、
  不计入 `failures`、不显示成 0；`dsh-connect-qoder` 等区域插件没装时同样处理。
- `our-free-model`：连接服务没有 `channel-pack` RPC（或调用明确报方法不存在）时
  判为渠道包没装。
- 面板底部（收起态与手机一行态也会）给一条弱提示：`需安装插件：豆包连接器…`，
  tooltip 里列出对应包名（`dsh-connect-doubao` 等）。两个区域共用一个连接器时
  按 `entry` 去重，只提示一次。

样式 / DOM hack 也按依赖存在与否开关，不碰别人的界面：

- `dsh-claude-style`：它把 `data-dsh-claude-style` 挂在 `body` 上，那是主题启用
  的权威信号；主题服务报 claude id、`--dsh-claude-*` 令牌存在是兜底。只有确认
  启用时才注入 `CSS_CLAUDE`（手机输入区两行间距、模型名关键词高亮等），促销
  胶囊 / 分组头积分 / 关键词高亮这些 DOM 写入也一律跳过。主题切走时清空已
  注入的样式，并摘掉上一主题留下的胶囊和高亮属性。
- `dsh-armory`：只在检测到 `.dsh-mcp-*` 节点或它自己的入口档位键时才搬快捷
  按钮 / 注入去底色的规则；圆钮是唯一入口（`fab` 档）时不隐藏。
- `dsh-task-progress`：没有 `.dtp-overlay` 时图片条不做抬升。
- `dsh-pocket`：移动框架专属的 CSS 单独注入，没有 `[data-mobile-nav]` 时不生效。

依赖变化通过 `theme/change`、`MutationObserver`（body 属性和相关节点）以及
窗口 resize 重算；卸载插件时这些样式节点和监听一并移除。

## 模型列表里的促销胶囊

`dsh-claude-style` 主题的模型选择器只画「模型名（倍率已由连接器拼进 `name`，
形如 ` · x0.11`）」和它自己的峰谷胶囊，连接器算好的促销标签一直没显示。
本插件复用上面同一批 `/usage` 数据，往每一行补一颗胶囊。

数据在 `/usage` 的 `models[]` 里，三个连接器形状不同：

| 渠道 | 主键 | 倍率 | 促销 |
| --- | --- | --- | --- |
| WorkBuddy | `id` | `creditMultiplier` | `promos[]`（数组，多条） |
| Qoder | `key` | `creditMultiplier` | `promotion`（单条，非数组） |
| Trae | `id` | `creditMultiplier` | `activityDiscount`（`current` / `offPeak` / `subsidy`） |

三个渠道的促销语义各不相同，各按各的判定：

**WorkBuddy** — `promos[]` 每条形如 `{badge:{label,labelEn,color,display},
hover:{textZh,textEn}, schedule:{timezone,validFrom,validUntil,daily[{start,end}],
dailyUnusable}, discount, priority, source}`。选定哪一条复刻连接器自己的语义：

- 按 `priority` 降序，同优先级 `source === "promotion"` 优先。
- 先取「确实在跑」的：有 `schedule` 且当前落在有效期与每日时段内。
- 没有在跑的，回落到常驻类（`badge.display !== "activeOnly"` 且未过有效期）——
  `Pro Only`、`订阅优先` 这种没有时段的规则走这一支。
- 时间判读一律按 `schedule.timezone`；`validUntil` 是开区间；跨午夜窗口按
  `start > end` 处理。时区读不懂就不画，绝不退回浏览器时区。

**Qoder** — `promotion` 是单条 `{active, badge:{zh,en}, window:{start,end,
startMinute,endMinute}, timeZone}`，只判「现在是否落在窗口内」：`start === end`
表示全天，跨午夜用 `minutes >= startMinute || minutes < endMinute`。

**Trae** — 促销在 `activityDiscount`：先看 `current`（`discountType` 非
`"none"` 且 `rate < beforeRate` 才算在跑），再按 `offPeak.windows[]` 的
`weekdays`（ISO 1–7）+ `startMinute`/`endMinute` 判闲时窗口；文案复刻连接器
的 `限时 N 折` / `闲时 N 折` / `N 折`（折扣百分比 → 中文「折」：50 → 5，
25 → 2.5）。

`/usage` 只返回 trae **已启用**的四五个模型，而模型选择器里列的是完整目录。
完整目录走 `POST /plugins/dsh-connect-trae/models/refresh?region=cn`（33 条，
只列模型、不消耗额度；消耗额度的是 `models/test`）。该请求缓存 30 分钟，
只有手动点刷新才绕过缓存——它会去上游拉目录，不该跟着两分钟的积分轮询跑。

- 倍率为 0 且没有任何促销说明的模型兜底标「免费」；名字里自带 ` · x0.00`
  的行（主题原样显示连接器拼的字符串）也按同一条规则兜底。

渲染上不改写主题的任何节点，只在行元素的 `.dsh-claude-model-line` 末尾追加
一个 `<span class="dcc-mtag">`。类名刻意避开 `dsh-claude-*`：主题的 `sweep()`
只清理它自己认识的选择器，外来类名才不会被当成离群节点删掉。

绑定靠行元素上的 `data-dsh-claude-provider` / `data-dsh-claude-model` 两个属性。
**这两个属性不属于原版主题**：在模型行构建函数里给行元素设完 `data-brand`
之后补写这两个属性（构建函数的名字和局部变量随主题版本变，见下文）。

同一份补丁模块还改第二处：侧栏「进行中对话」左侧的呼吸圆点。主题把
`--dsh-claude-status-running` 写死成灰色 `#898781`，在深色底上几乎看不见；
改成引用 `--dsw-alias-brand-primary`（正是主题色：固定配色下是 Claude 橙 /
DeepSeek 蓝，自定义配色下是用户选的强调色）。这一处按 7 套配色各写死一次，
补丁按「全部替换」处理，主题改版增减配色时不会失配。

补丁由 Host 半边自愈维护（`lib/theme-patch.js`）：插件启动时逐项检查
`dsh-claude-style/lib/client.js` 里有没有注入片段，缺了就就地补、写日志；
主题被 `npm install` 或市场升级整目录换回原版后，下次启动自动补回来。**运行期也
复查**：每 5 分钟看一眼，只在「可补但没补」时动手（已经打过的一次读文件就返回），
所以升级主题不必重启 DSH；`GET /plugins/dsh-pocket/theme` 被调用时同样
会先补再答。

模型的这一处在主题升级里反复改过名：0.20.x 是 `L(x,y,P,H,N)`（provider 在
`x`、模型在 `y`、行元素在 `M`），0.21.0 是 `R(E,y,H,S,_)`（`E` / `y` / `N`），
0.21.1 改成 `H(A,y,I,x,O)`（`A` / `y` / `N`，品牌变量由 `k`/`d3` 换成
`S`/`P5`），0.21.3 又是 `P(x,f,H,E,M)`。**每升一级断一次**，所以现在首选「结构锚点」：
认行构建函数里那条行记录对象字面量 `{item:行,provider:<p>.id,modelId:<m>.id,…}` ——
行、渠道、模型三者的关系从没变过，名字怎么改都认，认到就在这条语句之后补两行
`setAttribute`（不能接进 `let v={…}, …`，逗号后面是声明子，只能另起一条语句）。
结构锚点认不到时才回退到按名字写的变体串（留给没有这条字面量的老版本）；
全部都不在才算 `unrecognized` 并明确报错。`test/theme-patch.test.js` 给每个变体留了
一段仿真 bundle 文本，主题再改版断锚点时测试会直接报出来，不用等线上高亮静默失效。
补丁前会留一份 `client.js.dcc-backup`（只在该文件不存在时写），写入走
临时文件 + 原子 rename。任一处认不出（锚点找不到、次数对不上）就整份放弃写入
并明确报错，不写半套补丁、也不做「看起来成功」的静默跳过。手工检查：

```sh
node lib/theme-patch.js --check   # patchable / patched / unrecognized
node lib/theme-patch.js           # 立刻修补
```

实时状态见 `GET /plugins/dsh-pocket/theme`（逐项列出每个补丁的
`patched` / `patchable` / `unrecognized`）。

模型弹层每次打开、每次搜索都是整块重建，行节点全是新的，因此用
`MutationObserver` 观察 body，只对「新增节点里含模型行」的变化补挂；另有一分钟
一次的定时重扫，跟随夜间折扣、错峰折扣的窗口开合。

## 模型列表的服务商积分

模型弹层按服务商分组，分组标题是「名称 —— 分割线」。在这条
`.dsh-claude-model-rule` 的末尾（分割线右侧）挂一颗 `span.dcc-gcredits`，显示这家
服务商账号池的积分合计。

- provider id 从组内首个模型行的 `data-dsh-claude-provider` 反查，不额外改主题。
- 直连渠道（workbuddy / trae / qoder，含各自的 `-global`）取 `SOURCES` 里同
  channel、regionLabel 匹配且 `ok` 的 block；豆包取 `key === 'doubao'` 的分组
  （`available` 即积分）；our-free-model 的渠道取 `ofm:<id>` 分组。没有积分
  来源的 provider（deepseek-account / siliconflow / dsh-opencode-go /
  dsh-opencode-free / our-free-model）不画。
- 数字是账号池合计（与面板分组头同口径）。多账号时 `title` 逐条列出
  「✓ 当前账号 数字」，并附临期合计 —— 否则「合计 5,558」和状态栏
  「当前账号 2,007」会看起来对不上。
- 徽标 `order:1` 排在 `.dsh-claude-model-rule:after` 之后；不能用
  `margin-left:auto`，`::after` 的 `flex:1` 会先吃掉剩余空间。
- 颜色取主题的 `--dsw-alias-brand-primary`（与链接、选中态同一支强调色）；
  只有真 0 的徽标降级成 label-tertiary，避免「用完了」也抢眼。
- 每次 model tags 的 rAF 重扫、60s 定时、store 订阅都会重涂；按
  `data-provider` + 数值做幂等，同值只改 `title`，不重插节点。
- 只有「每个账号的余额都读到了」才画：`/usage` 的快照超过有效期后，连接器会把
  `pool.accounts[].credits` 拿掉（workbuddy 还把这块挪到了 `/account-credits`）。
  这时合计会算出 0，但那是「没读到」——画成「积分 0」就是假消息，所以整组不画。
  真 0（zcode）照常显示。
- 读到 null 时会向 `/plugins/<entry>/account-credits?region=…` 补一次：只在需要时
  发、结果压 10 分钟（与快照有效期同长），失败就沿用上一次的值。它和 `/usage`
  一样按账号名回填，trae 的余额字段是 `generalAvailable`。

## 限流 / 排队

三个连接器的 `usage` 响应里都带 `pool.accounts[].probe`，这是上游对「这个账号现在
还能不能用」的实测结论，面板直接读它，不自己猜：

| 字段 | 含义 |
| --- | --- |
| `probe.outcome` | `ok` / `rate-limited` / `model-busy` / `queued` / `out-of-credit` / `credential-rejected` / `unavailable` … |
| `probe.modelId` | 探测用的是哪台模型（决定模型行挂不挂胶囊） |
| `probe.retryAtMs` | 上游给的恢复时间；没有时按池子的兜底冷却估 |
| `probe.queue` | 排队时的 `{queueCount, queueType}` |
| `probe.message` | 上游原文信封，人话在 `"msg"` 字段里 |
| `excludedBy` | 池子自己的排除结论，`probe` 被裁剪时兜底 |
| `busyLevels` | workbuddy 按模型报的拥堵档位（`idle/normal/busy/congested/unavailable/unknown`） |

账号行：`rate-limited` 记「限流」、`model-busy` 记「拥堵」、`queued` 记「排队」、
`out-of-credit` 记「耗尽」，后面跟恢复倒计时（`17h31` / `59m` / `3d`）。徽标
**单独占一段**、缩进对齐账号名 —— 面板只有 ~250px 宽，塞在名字后面会把账号名挤成
「叶.」。`retryAtMs` 已经过去的不再显示：冷却结束了还挂着「限流」只会误导。

展开态渠道分组头挂 `n 限流`、总计行挂 `n 限流`（按账号逐个算，细节都在下面列着）；
收起态改成报两个数：绿色 `可用N`（还能用的会员账号数，`members - limitedMembers`）
和橙色 `限X`（这组里最快解限时间）。两个同时画，因为「还有没有得用」和
「什么时候恢复」是两个独立问题。

限流口径只对**有免费模型的渠道**成立：`rate-limited` / `model-busy` / `queued`
都是免费额度用超才有的结论，Trae 国内版全是按次计费的付费模型，拿它的账号算
「可用/限流」只是空会诊（`sourceHasFreeModel` 用 `models[].rate === 0` 判断）。
账号级硬结论（`out-of-credit` / `credential-rejected` / `account-restricted`）
不受这条限制——那种情况连付费模型也调不动。非会员账号（`member === false`）
本来就不参与服务，也不计入 `members`。

模型列表：只在这台模型**真的用不了**时才挂胶囊。判据是「所有探测过这台模型的会员
账号都在限流」（`tested > 0 && limited === tested`），胶囊带最早恢复时间，`title`
写明「这台模型上 N 个账号都被限流，最早 … 恢复」。没有探测数据时退回归结
`busyLevels` 的拥堵档位，`unknown` 不画 —— 每行都挂一颗橙胶囊会把真正的问题淹掉。

探测里的 `out-of-credit` 常常没有 `modelId`（trae 国际版是 SOLO 配额整体耗尽），
无法归因到具体模型，只在账号行列出来。

## 收起态只看临期

收起态只留最紧凑的内容：桌面只列「有临期积分」或「有账号被限流」的渠道
（没有表头，每行一颗结论徽标：

- 绿色 `可用1`：还能用的会员账号数；`可用0` 不画（橙色 `限` 已经把
  「这条渠道没人接活」说完了，再写个 0 只是噪声）；
- 橙色 `限16h`：这组里**最快解限时间**（最早解除的那个账号，只给到小时级；
  没有恢复时间的只写 `限`）。两个徽标同时出现——「还有没有得用」和
  「什么时候恢复」是两个独立的问题；
- 渠道既没有免费模型、账号也没被判死（例如 Trae 国内版全是付费模型）→ 不挂徽标，
  限流是免费额度用超才有的结论，拿到付费渠道上算「未限流」只是空会诊，
  只有账号级硬结论（配额耗尽、凭据被拒）才越过这条。

），手机只留一行「临期 N（+ 限N）」
（全部渠道合计）；两端都**藏掉整个标题栏**（「积分总览」标题、设置、刷新、
展开按钮都不显示），**整块面板点一下即可展开**。不想看时点面板外的任意空白处
会自动收起。

收起态存在的意义是「一眼看出哪家要处理了」：「现在用不了」比「即将过期」更急，
所以两种渠道都留下；其余渠道、表头、按钮堆进来只会把真正要处理的那几行挤下去。
一行都没有时显示「没有临期积分」。展开态仍然是全部渠道 + 完整表头 + 标题栏，
不受影响。

## our-free-model 渠道的积分口径

14 个第三方渠道走浏览器侧 connection RPC（`provider.status` 找有账号的渠道，
再逐家 `credits.balances`）。`credits.balances` 返回的 `balance` 是一个对象
`{total, packages[], expiredTotal}`，**不是数字** —— 直接按数字解析会得到 null，
面板上就全成了 0。取值规则：

- 积分 = `balance.total`；缺字段时退回 `packages[].remaining` 求和；纯数字
  （老版本形状）直接当积分。
- 临期 = 逐账号字段优先；ofm 只给 packages，就按「`active` 不为 false、有
  `expiredTime`、解析出的时间在未来 7 天内、`remaining > 0`」的包求和。
  没有过期时间的永久积分不计入临期。

## 页脚两个胶囊去外框

输入框下方「标准」（宿主 genui 的 GenUI 提示词）与「完全权限」（访问模式）
原本带底色和描边，和输入区其它控件抢视觉重量。插件用 slot 属性定位
（`[data-slot="conversation.input.left"] button`、
`[data-slot="conversation.input.permission"] button`，宿主的类名是哈希过的，
不能直接写类名），统一压成基础文字样式：无底色、无描边、无内阴影，悬停、聚焦、选中、展开态
也不变色。用 `!important` 压过主题与宿主各自的规则（genui 会在
`:focus-visible` / `[data-active]`、主题会在 `[data-open=true]` 上重新加底色，
这些状态都要列进选择器）。

另外 `dsh-armory` 的「技能 / MCP / 专家」快捷按钮（`.dsh-mcp-quick-trigger`）
自带品牌色底，也一并去底、文字色改成 `var(--dsw-alias-label-primary)`；并把整块
`.dsh-mcp-quick` 从输入区右侧槽位搬到左槽位最前面，排在 GenUI「标准」提示词
按钮之前。搬迁只移动节点、不克隆（快捷菜单是它的子节点，坐标按 trigger 实测），
并用 `MutationObserver` 在 React 重渲染后归位。

## 手机端输入区工具条按需出现

手机上输入框下面那行常驻会白白吃掉一条高度，键盘一弹更挤。窄屏
（`max-width: 767px`，与插件自己的 `isMobileLayout()` 同一个断点）下只收**左半边**
（`+` / 「标准」/「完全权限」）——它只有准备输入时才用得上：

```css
[data-composer-card="true"]:not(:focus-within) > [class$="_row"] > :first-child {
  display: none !important
}
```

右半边（模型 / 发送）始终显示：窄屏折行后它落在右边，是「当前用什么在答、
发不发得出去」，随时要看。

顺手把这一行下面的留白也收掉（原先行底 6px + 输入区底 4px，收起后只剩两颗小
控件，空得明显）：

```css
[data-composer-card="true"] > [class$="_row"] { padding-bottom: 1px !important; row-gap: 6px !important }
```

认这一行的办法与 `dsh-pocket/client/mobile/mobile.css.ts` 一致 —— composer 卡片
`[data-composer-card="true"]` 的直接子元素里唯一一个 `*_row`（宿主的 module 类名是
`JZLxKW_row` 这种哈希名，只能按后缀认）。焦点靠 `:focus-within`：卡片里任何元素
被聚焦都算，包括 `contenteditable` 的编辑区。菜单/弹层是 portal 出去的，不受影响。

## 手机端隐藏输入 / 输出词数

会话统计条（`dsh-claude-style` 画的 `.dsh-claude-inline-stats`）在窄屏会折行，
折行后最占地方的就是中间那两个 `↑ 292,329,853 tok` / `↓ 1,322,254 tok`。手机上
把这两段收掉，只留轮/步、tok/s、费用、总词数与缓存命中率、上下文环：

```css
@media (max-width:767px){
  .dsh-claude-inline-stats > .dsh-claude-inline-seg:nth-child(3),
  .dsh-claude-inline-stats > .dsh-claude-inline-seg:nth-child(4) { display: none !important }
}
```

段是主题自己搭的，DOM 顺序固定 —— 轮/步、tok/s、↑输入、↓输出、费用、总词数、
缓存命中，所以按 `nth-child(3)`/`(4)` 认，不依赖主题的哈希类名。主题的
`data-dsh-claude-footer-detail=directions` 只改视觉 `order`，不改 DOM 顺序，选择器
仍然对得上。别的主题没有这段 DOM，规则不会误伤。

## 手机端把消息之间的间距压成 0

手机上同一条会话里，相邻条目之间有**两层**独立的竖直间距，只压一层看不出效果：

1. 宿主用 `--dsh-chat-flow-gap` 控制同一列相邻条目的间距，按类型分档：没设时
   回退 `4px`、运行中 `12px`、跨消息 `16px`、用户插话前后 `44px`；
2. 消息卡片内部（`_content` 里那一串流式条目）每行自带 `margin-top: 4px`，**不吃**
   上面那个变量 —— 所以只改变量时宿主那层已经归零，卡片内部仍是 4px 一档。

两条都压平：

```css
[data-mobile-nav="frame"] [data-slot="conversation.chat.flow"] > * { --dsh-chat-flow-gap: 0px !important }
[data-mobile-nav="frame"] [data-slot="conversation.chat.flow"] [data-chat-flow-kind] { margin-top: 0 !important }
```

第二条用宿主给的 `data-chat-flow-kind` 属性选中，而不是那串 `tnXGgG_flowItem`
哈希类名：属性是宿主稳定接口，主题升级换哈希时不会跟着失效（这也是本仓库
`dsh-pocket/client/mobile/mobile.css.ts` 那边的取舍，见 docs/开发/移动端样式钩子.md）。

作用域用 `[data-mobile-nav="frame"]` 限定在 dsh-pocket 的移动框架内，桌面布局不受影响。
剩下会被量到的间距只有「展开的思考/工具组」标题与内容之间的 `8px`（`.…_expandedBody`
自带），那是有意义的层级间隔，保留。

另外顺手收掉首屏/空白会话的「打开目录」圆钮（`[data-mobile-nav="fab"]`）——手机底栏
已经有菜单键，这颗圆钮悬在左上角压着状态栏和首屏文案。

## 手机端会话头图标行贴顶

会话头那排图标（侧栏/分支/刷新/列表/⋯）在手机上原本自带 `padding-top: 6px`。原生壳
的顶栏已经贴在状态栏下面，这 6px 就白送成一条空隙；用户希望图标行再往上贴一点，
所以用一条规则同时去掉上 padding、并再上移 7px：

```css
body [data-mobile-nav="frame"] [data-phase] header { padding: 0 10px 0 !important; margin-top: -7px !important }
```

选择器用 `[data-phase]` 与 header 搭配（会话头是带 `data-phase` 的 `header`），避开主题
的哈希类名；作用域仍用 `[data-mobile-nav="frame"]` 限定在手机框架，桌面不受影响。前面
的 `body` 用来提高特异性：`dsh-mobile-nav` 插件有一条同等特异度的
`padding: 6px 10px 0 !important`，不加 `body` 时它按注入顺序会盖掉本规则；用 padding
简写（而非只写 `padding-top`）是为了在覆盖上 padding 的同时保住左右 10px。

## 收掉大肥鱼军械库的悬浮圆钮

`dsh-armory` 会把一颗 50px 的 `.dsh-mcp-fab` 固定在右下角（`right/bottom: 22px`，
`z-index: 190`）。它压住输入区右下角的发送键与模型行，桌面上也一样碍事，所以本插件
在 apply 时注入一段样式把它收掉：

```
.dsh-mcp-fab{display:none!important}
```

两个必须写在这里的理由：

- armory 的入口档位只存在它自己的 localStorage（`dsh-armory/entry`，值域
  `both|panel|panelSidebar|fab|sidebar|all`），Host 侧没有配置项、也没有 RPC 可读，
  用样式侧收是唯一不依赖它内部实现的办法（`position: fixed` 的定位由它自己的内联
  `inset` 决定，改 `display` 是唯一稳的落点）。
- 只有 `fab` 档例外：那一档面板不可见、圆钮是唯一入口，藏掉等于把 armory 关死。
  所以注入前读一次档位，`fab` 时注入空串；同页的 `storage` 事件会让它重算
  （在 armory 设置里改档位后刷新页面生效，不为此加轮询）。

不改 armory 的 `.dsh-mcp-quick`（输入区工具栏里的那个小按钮）：它和圆钮是两套入口，
收掉它会让「技能 / MCP / 专家」在日常使用里彻底没有可见入口。

## 会话图片条（输入框上方左侧）

当前会话产出的图（贴的截图、工具跑的截图、生成图）会以一排 40px 缩略图并排显示在
输入框上方、靠左；右边留给主题的动画小人。没有图时整条不占位。
点缩略图在页面内放大（不跳新窗口），多张时可左右翻。

取图口径照 `dsh-mobile-plugin`：**会话事件里的图片块只带引用，不带字节**。

- 清单：`ctx.get('sessions').binding(sessionId).eventSource.getSnapshot().entries`，
  倒着扫（最新在前），只认两种块 —— `{type:'image', attachment}` 与
  `{type:'file', attachment:{mediaType:'image/*'}}`；别处出现的 `attachment`
  （工具入参里的附件等）不算正文图，跳过。按 `attachmentId` 去重，上限 30 张。
- 扫描预算分两级：每条事件 4000 次访问、整次重扫 40000 次。只给一个全局预算时，
  靠前几条大消息就能吃光额度，窗口里的图会漏（实测 960 条窗口 8 张图只出 2 张）。
- 会话 id：`ctx.get('uiSession').current.value.key`。宿主构建里**没有** `data-session-id`
  属性，别指望 DOM 兜底。
- 字节：`ctx.get('uiConversation').imageUrl(sessionId, attachment)` —— 它内部就是
  `session.readAttachment` → 宿主 `session.attachment`，拿到字节后按 `attachmentId`
  缓存 blob URL（同一张只向宿主要一次）。旧宿主没有 `imageUrl` 时退回自己调
  `session.readAttachment` 拼 blobs。
- 落点：浮层，不是卡片里的行。条子是 `position:absolute; bottom:100%`，宿主是
  **`composerStack`**（`[data-dsh-claude-crab-anchor="stack"]`，退化时向上找
  `[class$="_composerStack"]`），作为它的第一个子节点，视觉上落在卡片上沿之外那条横带里。
  这么放是因为那条横带本来只有右侧 104px 被吉祥物（claude-style 的像素蟹，
  `position:absolute;right:0;bottom:100%`）占着，左边一大片是空的；条子 `right:112px`
  让出蟹的宽度，正好和它并排。
- **必须和蟹同一宿主**：曾经把条子挂在 `[data-composer-card="true"]` 里，结果
  `bottom:100%` 只到卡片顶边，条子横向跨进卡片顶部的任务行/附件区 —— 真机上看起来
  就是「图片压住任务列表」。挂 `composerStack` 才和蟹一样，底边落在 stack 顶
  （实测两者底边只差 1px），任务行在卡片内部、碰不到条子。
- **横向对齐卡片内沿**：宿主 `composerStack` 比 card 左右各宽一圈
  （`--dsh-composer-side-clearance`，实测 16px）。裸用 `left:0` 会让条子左端跑到卡片
  左沿之外、缩略图被屏幕边裁掉（真机实测过）。所以 `ensureStrip` 每轮用实测 rect 写
  `--dcc-strip-left` / `--dcc-strip-right`，CSS 用 `left:var(--dcc-strip-left,0px)` /
  `right:calc(var(--dcc-strip-right,0px) + 112px)`（手机 96px）把条子夹回卡片内沿；
  宿主退化成 card 时两值都是 0，等价于老写法。
- **别压住底下的会话列表**：条子整条是 `pointer-events:none`，只有缩略图
  `pointer-events:auto`。照蟹（claude-style mascot，`position:absolute;bottom:100%`
  但 `pointer-events:none`）的做法 —— 蟹站在列表之上，手指从它那片横带划过，底下的
  列表照样能滚。条子若整条吃事件（默认 auto）又带 `overflow-x:auto`，真机 APP 里
  手指在卡片上方那条横带滑动就会被条子的横向滚动抢去，列表滚不动，看起来就是
  「图片压住列表」。缩略图单独恢复 auto，点开大图、横向翻页照旧；从缩略图上起手
  拖动仍能滚条子（pointer-events 只改命中测试，不改祖先滚动容器的滚动）。
- 任务清单挡路时要抬起来：`dsh-task-progress` 的清单是 `position:fixed` 贴右下角的
  浮层（`.dtp-overlay`，`bottom:96px;z-index:900`），手机上它和图条撞在同一高度，
  小样压着「任务 2 已完成…」那一行。所以每次重画都量一次：清单与图条**水平范围相交**
  且清单在卡片上沿之外时，把 `cardTop - overlayTop + 8` 作为抬升量写进
  `--dcc-strip-lift`，CSS 用 `transform:translateY(calc(-1 * var(...)))` 整体上移。
  用 transform 而不是改 `bottom`：不触发重排，还能跟 `.16s` 过渡。三条约束——
  能左右并排就不抬（桌面图条靠左、清单靠右）、抬升量夹在「不超出视图顶部」以内
  （抬出屏幕等于把图条弄丢）、值没变就不写（1.5s 一次的 tick 不该白折腾样式）。
  清单高度随时在变（折叠成胶囊 / 展开成卡片），所以不缓存它的位置，每次重画重量。
- 宿主重建 composer 后 1.5s 内自动挂回，事件窗口 revision 没变就不重扫。

为什么不自己开一条 HTTP 路由去取：插件路由虽不需要登录态，但会话字节要走宿主的
`session.attachment` 才拿得到；客户端服务本来就是同一条路，还自带缓存，不必自己拼鉴权。

### 看图层

点缩略图弹一层 `position:fixed` 的暗色遮罩（`.dcc-imgview`）显示原图，不是
`window.open` —— Electron 里新窗口没有插件样式、还会把焦点抢走，用户看到的就是
「点了没反应」。

- 关闭：点遮罩空白、点右上角 ×、按 Esc。
- 翻页：底部 `n / 总数`；两侧箭头按钮、键盘 ← →、触摸横向滑动（位移 ≥48px 且横向
  大于纵向才算翻页）。滑完抬手浏览器会补一个 click，用 `viewerSwiped` 吃掉，
  否则一滑就把大图关了。
- 底部胶片条：整组图的小样排在遮罩底部，点哪张跳哪张，当前那张高亮并自动滚进
  可视区。只有一张图时不建条子。高亮依赖 `viewerThumbs` / `viewerStrip` 两个引用，
  赋值必须早于建小样 —— 异步补 `src` 的回调要靠位置找节点。
- 懒取图：没点过的缩略图不预取 URL，进到那一张时才向宿主要。
- 不许闪破图：所有 `<img>` 都默认 `opacity:0`，`load` 回来才挂 `data-ready="true"`
  现身。直接赋 `src` 的话，从赋值到解码完成之间浏览器会先画一帧破图（alt 文字 +
  图标），40px 小方块和深色遮罩上那一下都特别显眼。换地址统一走 `setImageSrc()`，
  它负责先摘掉 `data-ready`。加载失败就一直透明，不留破图方框。
- 右键：自己出「复制图片 / 下载图片」菜单（`.dcc-imgmenu`）。不用 Electron 默认菜单
  —— 大图是 `blob:` 地址，默认菜单里「复制图片」常是灰的。复制前非 PNG 先过 canvas
  转 PNG（剪贴板只稳定收 PNG）；下载用 `<a download>`。Esc 先收菜单，再按才关大图。
- 插入输入框：右下角按钮（坐在胶片条右端，不再压大图）把当前这张塞进 composer。
  做法是**冒充一次用户拖放**：宿主在 `document` 上装了 `installDocumentDropEvents`，
  只要 `dataTransfer.types` 含 `"Files"` 就在 `onDrop` 里 `preventDefault()` 并把
  `dataTransfer.files` 交给 `intakeFiles(files, directories)`，后者做图片类型/大小
  校验后挂到当前草稿上。所以造 `DataTransfer` + `File`，往
  `[data-composer-card="true"]` 依次派发 `dragenter` / `dragover` / `drop`；没接住时
  退回 composer 里那个隐藏的 `<input type="file" multiple>`（赋值 `input.files` 再派发
  `change`），两条路都汇到同一个 `intakeFiles`。
  **成功判据不是 `preventDefault`**：宿主的 `onDrop` 无条件先 `preventDefault()`
  再进 `intakeFiles`，而 `intakeFiles` 第一行在 `locked || machineBusy || uploadDenied
  || subagent` 时直接 `return` —— 事件被接住、文件却没挂上。只看返回值会把这种
  「静默拒绝」报成成功，用户看到「已插入」而输入框空着。真正的判据只有一条：
  `composerAttachmentCount()`（数 `[class*="_imageItem"]`，宿主类名是哈希过的，
  `yTDIAG_imageItem` 这种按后缀匹配才稳）在 `waitForAttachmentGain()` 里涨没涨。
  事件被接住时**只等落地，不再补 file input**，否则同一张图会插两遍。
  地址走 `viewerSrcPromise(index, shownUrl)` 现取（返回 Promise），**且必须在
  `closeViewer()` 之前起**：`closeViewer` 会清空 `viewerItems` / `viewerSession`，
  `currentViewerName()` 之后只会返回空串；旧代码在那里同步取 `src`，大图还在解码时
  拿到空串，`if (!src) return;` 一退就是「点了没反应」。
  点完按钮先 `closeViewer()` 收起预览，再 `focusComposer()` 把光标送回输入框
  最后一个段落末尾 —— 这一下就是要接着写字。按钮自己 `mousedown` 时
  `preventDefault()`，免得它抢走焦点、收层后光标落到 `body` 上。
  **不要用「冒充粘贴」**：宿主没有在 `document` 挂 paste 监听，粘贴是 Lexical
  编辑器命令层（`registerCommand(keymap.paste)`）在处理，事件只有真落在编辑器内容区
  才会被消费，插件往 `document` 派发 `ClipboardEvent` 必然落空（这就是旧版在
  Windows 上「插入失败」的原因）。也不走 `shell.actions.addAttachments`：那是宿主
  内部对象，需要已分配的 attachment id，插件侧没有公开入口。
- 胶片条小样按原图形状显示：`.dcc-imgview-strip img` 是 `height:72px;width:auto`
  （手机 60px）+ `object-fit:contain`，不是裁成方块的 `object-fit:cover`；
  极窄的图 `min-width:34px` 免得细成一条点不中，超宽的 `max-width:168px` 免得一张
  占满整条。

## 面板只用描边，不用阴影

积分面板和它的设置窗口都只有 `1px` 描边 + `10px` 圆角，没有投影 —— 这套界面上
其它浮层都靠描边分层，只有它是深阴影会显得不统一。拖动时也不再加深阴影
（原来有一条 `data-dragging` 的加强规则，已删）：跟手感靠 `transform` 和
`touch-action:none`，不靠阴影提示。

## 模型名关键词高亮

面板标题栏的齿轮按钮打开设置窗口，可以配 4 组关键词（每组一个颜色、可单独
停用）。配置的权威副本在 Host：`$DSH_HOME/dsh-connect-credits/keywords.json`，
由 `GET/POST /plugins/dsh-pocket/keywords` 读写；localStorage
（键 `dsh-connect-credits:keywords`）降级为本机缓存与老配置的迁移源。

为什么不能只存 localStorage：`localStorage` 按 origin 隔离。桌面 App 是一个
origin，手机经 dsh-pocket 从局域网/公网地址进来是另一个 origin，两边各有一份
空的存储 —— 于是「电脑上配好关键词，手机上一条都不高亮」，而积分胶囊因为数据
来自 Host、在同一张页面上照常显示。把配置搬到 Host 之后，配一次、所有设备生效
（Get 一次即可；不做实时推送，别的设备刷新页面后拿到新配置）。

模型名**整条**命中任意关键词就整体上色（不是只给命中的那几个字上色），
同一条名字命中多组时**组号小的优先**——用户按组排过优先级，所以
`deepseek V4.1-Flash` 同时命中第 1 组 `V4.1` 和第 3 组 `flash` 时算第 1 组，
不会被更长的词抢走。早期版本按「最长词优先」，正是这里导致 V4.1 匹配不上。
着色只在 `.dsh-claude-model-name` 上打一个 `data-dcc-kw="1..4"` 属性、由 CSS 属性选择器
上色 —— 不改写文本节点，所以品牌图标（`svg`）不会被 innerHTML 吃掉，
反复重涂也不会把文字切碎。

改动关键词立刻生效，不用重开弹层；清空后颜色自动复原。写入是防抖 400ms 后
POST 给 Host，本机照旧先写 localStorage，所以 Host 不在/路由缺失时高亮仍然可用。
旧版本装机第一次打开时，如果 Host 还没有配置文件，会把本机那份推上去当权威副本。

## 移动端拖拽位置

窄屏（`window.innerWidth < 768`）下面板不再是钉死在左下角，而是可以拖到顺手的位置：
按住标题栏拖动即可，松手记住，下次打开、刷新页面都回到原处。

- **标题栏是把手；收起成一行药丸后，整块药丸也是把手**。展开态正文要能上下滚账号
  列表，在那里 `preventDefault()` 会把滚动手势一起吃掉，所以展开态只有标题栏能拖。
  标题栏上的按钮（设置/刷新/收起）照常点击。
- **收起的药丸同时是「点一下展开」的热区**，所以要挡住拖拽的尾巴：拖动超过 3px 才算
  拖；松手后 400ms 内的 `click` 直接丢弃（浏览器会在 `pointerup` 后补一个 `click`，
  不挡就变成「一拖就展开」）。没拖动过的轻点照常展开。
- **位置存的是视口比例**（`{x, y}`，0–1），不是像素。换机型、转屏、改字号之后
  `innerWidth/innerHeight` 都会变，像素值会跑到屏幕外，比例不会。
  存储键 `dsh-connect-credits:position`。
- **夹取边界与拖拽算法必须一致**（都是 `innerWidth - width`、贴边不留白）。早期版本
  存位置时按留 8px 白边夹、拖拽时按贴边夹，两者差 8px，导致存下的位置换算回来后
  又被夹一次，面板自己往左跳几个像素。
- 面板每 3 秒重定位一次（跟随侧边栏变化）。拖动时有个 `dragging` 标志让定时器让位，
  否则手指和定时器会互相抢位置。
- 内容变化会改高度，所以每次渲染后重新夹一遍位置，避免面板下半截掉出屏幕。
- **双击标题栏复位**到默认左下角，并清掉存储。
- **跟手靠三件事**，少一件都会「拖着发滞」：
  1. 按下时量一次 `getBoundingClientRect()` 缓存宽高，移动过程中不再量 ——
     那是同步重排，60Hz 的事件流里每帧量一次，掉帧就掉在这里。
  2. 拖动期间位移只写 `transform: translate3d()`，不写 `left/top`。后者是布局
     属性，每帧改都要重排整块面板；前者只在合成层平移。
  3. `pointermove` 用 `requestAnimationFrame` 合并，一次手势可能来 2～3 个事件才
     有一帧，直接写样式是白做多余重绘。松手时把位移结算成真实 `left/top` 再存。
- 拖动期间面板带 `data-dragging="true"`：`touch-action:none` 让浏览器不再把手势
  判成滚动（否则会发 `pointercancel` 把拖拽打断），`transition:none` 让位移动画
  不拖泥带水，`will-change:transform` 提前升合成层。
- 桌面端不受影响：`isMobileLayout()` 为假时拖拽逻辑直接返回。

## 状态查询

Host 半边（`index.js`）只挂了一条只读路由：

```
GET /plugins/dsh-pocket/theme
```

返回主题补丁在启动时的结果（`during`）与此刻的复检结果（`now.state`，
取值 `missing|unreadable|patched|patchable|unrecognized|error`）。用来确认
「促销标签 / 关键词高亮依赖的那两个行属性还在不在」，主题升级把它抹掉时
这里会立刻变成 `patchable`，下次启动自动重打。

排查期的 `POST .../report`、`GET .../state` 两条上报通道与
`~/.dsh/dsh-connect-credits.log` 日志文件已全部删除。

## 移除

积分与高亮现在由 `dsh-pocket` 提供。要收起面板，点面板上的收起按钮；禁用 `dsh-pocket` 会同时失去手机访问能力。
