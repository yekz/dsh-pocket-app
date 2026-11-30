# DSH Connect Credits

> 把各路连接器的余额与积分汇总到一处，顺手收拾 DSH 界面里几处碍眼的样式。
> 本项目从 `dsh-pocket` 拆出，可单独作为 DSH 宿主插件安装。
> 宿主路由与配置读写仍由 `dsh-pocket` 提供，本插件负责网页侧功能。

## 它做什么

侧栏底部挂一枚积分胶囊，点开按 **渠道 → 账号 → 积分 / 即将过期** 分组显示。
模型列表里补促销胶囊与服务商积分合计。输入框上方挂当前会话的图片条。
模型名支持四组自定义关键词高亮。

## 能读取哪些插件的积分

只读取这些插件已经暴露的路由，**不自己登录、不碰它们的账号凭据**。
没装的插件静默隐藏，不会显示成 0，也不会重试。

| 来源插件 | 路由 | 读到什么 | 区域 |
| --- | --- | --- | --- |
| `dsh-connect-workbuddy` | `GET /plugins/dsh-connect-workbuddy/usage` | 每账号 `credits`、`expiringSoon`、当前选中标记 | `cn` / `global` |
| `dsh-connect-trae` | `GET /plugins/dsh-connect-trae/usage` | 同上；国际版是订阅制，只列账号、积分显示 `—` | `cn` / `ai` |
| `dsh-connect-qoder` | `GET /plugins/dsh-connect-qoder/usage` | 同上 | `cn` / `global` |
| `dsh-connect-doubao` | `GET /plugins/dsh-connect-doubao/quota` | 单账号可用额度、套餐名、滚动窗口重置信息 | 无区域 |
| `our-free-model` | 进程内 `channel-pack` 的 `credits.balances` | 13 个渠道的账号池余额 | 按渠道 |

补充口径：

- `pool.accounts[]` 是账号清单的权威；顶层 `credits` 只代表当前选中账号。
- 快照过期后连接器会撤掉 `credits` 字段。这时会按需补一次 `/account-credits?region=…`，结果压 10 分钟。读不到就整组不画，绝不显示假的 0。
- `Trae` 的完整模型目录走 `POST /plugins/dsh-connect-trae/models/refresh?region=cn`，只列模型、不消耗额度，缓存 30 分钟。
- 促销胶囊复刻各连接器自己的判定：WorkBuddy 读 `promos[]` 的优先级与时段，Qoder 读 `promotion` 的窗口，Trae 读 `activityDiscount` 的当前 / 闲时折扣。时间一律按上游给的时区判。

## 样式 hack 清单

这一节是给维护者看的。每条都写清「改了谁的什么、靠什么钩子认、为什么不能换写法」。
宿主类名是构建哈希，凡是类名都只认后缀或 `data-*` 属性。

### 1. 页脚两枚胶囊去外框

`[data-slot="conversation.input.left"] button` 与 `[data-slot="conversation.input.permission"] button`（宿主的「标准」与「完全权限」）压成基础文字样式。无底色、无描边、无内阴影；悬停 / 聚焦 / 选中 / 展开态也要覆盖，因为 genui 与主题会在这些状态重新加底色。

`dsh-armory` 的 `.dsh-mcp-quick-trigger` 一并去底，并把整块 `.dsh-mcp-quick` 从输入区右槽搬到左槽最前面。只移动节点、不克隆，用 `MutationObserver` 在 React 重渲染后归位。

### 2. 手机端输入区左半工具条按需出现

窄屏（≤767px）下，输入框下方的 `+` / 「标准」/「完全权限」只在 `:focus-within` 时显示。右半边（模型 / 发送）始终显示。同一条规则把行底留白从 6px + 4px 收到 1px。

钩子：`[data-composer-card="true"]` 的直接子元素里唯一的 `[class$="_row"]`。

### 3. 手机端隐藏输入 / 输出词数

`.dsh-claude-inline-stats` 的第 3、4 段（↑输入、↓输出）在窄屏收掉，保留轮数、tok/s、费用、总词数、缓存命中与上下文环。按 DOM 顺序选，不用哈希类名；主题的 `data-dsh-claude-footer-detail` 只改视觉顺序，不影响选择器。

### 4. 手机端会话条目间距压平

两层间距都要动：宿主变量 `--dsh-chat-flow-gap` 置 0，卡片内部 `[data-chat-flow-kind]` 的 `margin-top` 置 0。只改变量时卡片内部仍是 4px 一档。作用域用 `[data-mobile-nav="frame"]`，桌面不受影响。

顺手收掉首屏的 `[data-mobile-nav="fab"]` 圆钮。

### 5. 手机端会话头图标行贴顶

`[data-phase]` 的 `header` 去掉上 padding 并上移 7px。选择器前加 `body` 提高特异性，否则会被 `dsh-mobile-nav` 的同特异度规则盖掉。

### 6. 收掉 `dsh-armory` 的悬浮圆钮

`dsh-mcp-fab` 固定在右下角，压住发送键与模型行。注入 `.dsh-mcp-fab{display:none!important}`。

唯一例外是 armory 的 `fab` 档（那一档圆钮是唯一入口），注入前读一次 `dsh-armory/entry`，`fab` 时注入空串。`storage` 事件会触发重算。`.dsh-mcp-quick` 不动，那是另一套入口。

### 7. 会话图片条

当前会话的图片以 40px 缩略图排在输入框上方左侧。只认会话事件里的图片块（`type:'image'` 或 `image/*` 的 `type:'file'`），按 `attachmentId` 去重、上限 30 张，只存引用不缓存字节。

挂载点是 `composerStack`（`[data-dsh-claude-crab-anchor="stack"]`），与主题的像素蟹同一宿主，退化时找 `[class$="_composerStack"]`。挂进 composer 卡片会让 `bottom:100%` 顶到任务行，真机上就是「图片压住任务列表」。

每轮实测 rect 写 `--dcc-strip-left` / `--dcc-strip-right`，把条子夹回卡片内沿。条子整条 `pointer-events:none`，只有缩略图 `auto`，否则手指在横带滑动会被横向滚动抢走，底下列表滚不动。

`dsh-task-progress` 的 `.dtp-overlay` 与图条撞高度时，按实测相交量写 `--dcc-strip-lift`，用 `transform` 抬升，不触发重排。

### 8. 看图层

点缩略图弹 `.dsh-imgview` 浮层，不用 `window.open`。支持点遮罩 / × / Esc 关闭，箭头按钮 / ← → / 横向滑动翻页，底部胶片条跳转。

所有 `<img>` 默认 `opacity:0`，`load` 后才现身，避免解码前闪破图。懒取：没点到的图不预取 URL。右键菜单自己实现「复制 / 下载」，非 PNG 先过 canvas 转 PNG。

「插入输入框」冒充一次用户拖放：`DataTransfer` 造 `File`，往 `[data-composer-card="true"]` 派发 `dragenter` / `dragover` / `drop`，落进宿主的 `intakeFiles`。**成功判据是 `[class*="_imageItem"]` 数量变多**，不是 `preventDefault`——宿主会在静默拒绝前无条件调它。不要用粘贴事件，宿主没有 document 级的 paste 监听。

### 9. 面板只用描边不用阴影

积分面板与设置统一 1px 描边 + 10px 圆角，无投影。拖动时也不加深阴影，跟手感靠 `transform` 与 `touch-action:none`。

### 10. 模型名关键词高亮

四组关键词，每组一个颜色、可单独停用。整条模型名命中就整体上色；多组命中时**组号小的优先**，不是最长词优先。

只在 `.dsh-claude-model-name` 上打 `data-dcc-kw="1..4"`，由 CSS 上色，不改写文本节点，所以品牌图标不会被吃掉。

配置权威副本在 Host：`$DSH_HOME/dsh-connect-credits/keywords.json`。关键词与主题路由仍由 `dsh-pocket` 宿主提供，路径保持 `/plugins/dsh-pocket/keywords` 与 `/plugins/dsh-pocket/theme`，拆仓后不改 URL。localStorage 只作本机缓存与迁移源。按 origin 隔离的 localStorage 会让电脑配好的词在手机上一条都不亮，所以必须放 Host。

### 11. 移动端面板拖拽

窄屏（<768px）按住标题栏拖动面板，收起成药丸后整块药丸也是把手。超过 3px 才算拖，松手后 400ms 内的 `click` 丢弃，否则一拖就展开。

位置存视口比例 `{x,y}`，不是像素，换机型和转屏都不会跑出屏幕。存与拖都用「贴边不留白」的同一算法。双击标题栏复位。

跟手靠 `transform: translate3d()`、按下时缓存 rect、`pointermove` 用 `requestAnimationFrame` 合并。拖动期间 `touch-action:none` + `transition:none` + `will-change:transform`。

### 12. 主题补丁自愈

`dsh-claude-style` 的压缩 bundle 会被本插件补上模型行的 provider/model 属性与主题色圆点。启动补一次，每 5 分钟复查一次，主题被升级换回原版后会自动补回。写前留备份，原子替换；锚点认不出就明确报错，不写半套。

## 依赖检测与降级

所有依赖第三方插件的功能都在外围先判断在不在。缺依赖是降级，不是报错，也不显示成 0。

- 三个 `usage` 连接器与豆包 `/quota`：路由 404 判为没装，不重试、不计失败。
- `our-free-model`：没有 `channel-pack` RPC 时判为渠道包没装。
- `dsh-claude-style`：以 `body[data-dsh-claude-style]` 为主题启用的权威信号。
- `dsh-armory`：以 `.dsh-mcp-*` 节点或它自己的入口档位键为信号。
- `dsh-task-progress`：没有 `.dtp-overlay` 时图片条不做抬升。

## 状态查询

```
GET /plugins/dsh-pocket/theme
```

宿主路由不随拆仓变动。`dsh-pocket` 只报告「本插件是否安装」。

App 侧按「没有这个插件」处理全部相关逻辑：不取积分快照、不建积分轮询、不显示积分栏目，也不显示空白区块或错误提示。Rust 聚合、原生右栏、网页立面三处都按同一信号降级。

返回主题补丁启动时的结果与此刻的复检结果。状态取值 `missing` / `unreadable` / `patched` / `patchable` / `unrecognized` / `error`。

## License

GPL-2.0。

