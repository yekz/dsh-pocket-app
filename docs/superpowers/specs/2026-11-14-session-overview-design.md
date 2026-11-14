# 会话全览设计

> 状态：已定稿并获「开干」授权（m02929 + m02976 + m02982）。本文件是短设计文档，
> 记录用户已经拍板的决定与实现者的裁量；具体签名与测试见同日计划文档。

## 意图与 why

桌面端同时盯多台机器上**正在跑**的会话，不用一台台切。用户原话：
「自动像一键分屏一样，挨个均分排列所有电脑每个进行中的会话」、
「就相当于给每个会话一个 窗口」。粒度是**会话**，不是电脑——这是与「一键分屏」的根本区别。

## Goals / Non-goals / Anti-goals

- Goal：一屏同时看到所有进行中会话；新会话自己冒出来；结束的会话留着可手动收。
- Non-goal：行高拖拽、格子换序、手机端、会话内状态同步、分屏与全览同时开启。
- Anti-goal：
  - 进行中的会话被关掉又被自动加回来（与自动显示打架）。
  - 全览每轮重建 webview，把用户正在看的页面重载掉。
  - 拖拽缝「透底」：缝里露出主窗口本地页，只有中间 2px 线、其余透明。

## 用户已定（theirs）

| 决定 | 出处 |
|---|---|
| 每个进行中的会话各占一个原生 webview 格子 | m02865 / m02922 |
| 检测到新会话时自动加一个分区 | m02982 |
| 每格底栏加一个图片按钮，点击关闭分区 | m02982 |
| 仅在会话结束时可关闭；进行中不允许（否则和自动显示打架） | m02982 |
| 复用原分屏的拖拽调大小（若成本不高就加上） | m02976 |
| 修 8px 拖拽区透底 bug | m02976 |
| 可以先不做拖拽调整大小（后被 m02976 覆盖为「要加」） | m02865 |
| 手机端不适用（项目约束：只有一个 WebView） | 项目现状 |
| 「按这个来 开干」 | m02929 |

## 约束

- 桌面专属（macos / windows / linux）；移动端命令返回明确提示，不摆格子。
- 不碰认证 / 隧道 / relay：复用 `/__dsh-pocket/sessions` 快照与 `entry_url` 的
  `?token=<PIN>` 一次过鉴权，不新增端点、不新增免认证入口。
- 数据源唯一：`collect_sessions` 的 `{ servers:[{ id, channel, online,
  workspaces:[{ sessions:[{ id, running, … }] }] }] }`，`running === true` 由插件
  `lib/sessions.mjs:90` 定义，壳不复制「归档 / 进行中」语义。
- 工程契约：TDD 先红后绿；`npm run check` 全绿 + `cd app/src-tauri && cargo test --lib`
  全绿才能提交；产物不入库；完成 = 代码 + 测试 + 文档三样齐；覆盖率棘轮只升不降。

## 实现者的裁量（proposal，用户可推翻）

1. **独立按钮 + 互斥模式**：顶栏加「会话全览」，与「一键分屏」并列；进任一模式先退另一个。
   全览状态单独存，不复用 `st.split` / `st.split_edges`，避免两个模式互相顶掉布局。
2. **持续模式、只加不删**：开着时每轮 `pocket://sessions` 比对 running 集合，缺谁补谁；
   已建的格子即使会话变成非 running 也保留，供用户看结果，只有手动关闭才移除。
3. **上限 12 格**：`OVERVIEW_MAX = 12`，超出给提示不新建（每个 webview 80–200 MB 常驻）。
4. **自动网格**：`cols = ceil(sqrt(n))`、`rows = ceil(n/cols)`，等分铺满；窗口 resize 重排。
   6 格即 3×2，不再是一条 12 列的细条。
5. **只复用列拖拽**：列边界沿用 `clamp_edge` / `effective_split_edges` / `split_logical_width`
   的钳制语义，行高等分不可拖。理由：一行一步就能复用的部分才叫「没成本」，
   二维边界要重写整套把手与广播，成本不低。
6. **透底修复**：`.split-handle` 铺不透明背景（`--bar-solid` / `--paper`），
   让整条缝看起来是实心分隔条；`pointer-events: auto` 保持不变。
7. **格子身份**：新增 `overview_label(id, channel, session_id)`，
   与 `view_label(id, channel)` 分开；`parse_view_label` 兼容全览 label，
   `inject_bar` 才能给每格画对底栏。
8. **pending 改 map**：`pending_session: Option<(String, String)>` →
   `HashMap<String, String>`（label → session id），`on_page_load` 按自己的 label 消费。
9. **关闭按钮的权威在 Rust**：注入立面加一个图片按钮 + 运行时钩子
   `__pocketSetCellClosable(bool)`；每轮快照后逐格 eval 刷新可用态。
   点击走 `dshpocket://` 自定义协议，Rust 复核「该会话已不在 running 集合」，
   才移除格子并重排——前端说了不算。
10. **每格直达会话**：格子加载 `entry_url(server, channel)`（首页），
    `on_page_load` 消费自己的 pending → `open_session_js(session_id)` 切过去，
    复用现有 20×300ms 重试脚本，不新写路由。

## Approaches（考虑过的方式）

1. **复活已退役的 iframe / 嵌入模式**：`shell-embed.js` 还在、但守卫
   `test/guards/embed-wiring.test.js` 主动禁止接回，且明文 http 下跨站 cookie 带不上
   （`SameSite=None` 必须 `Secure`）。否决。
2. **把 `st.split` 一维横排的格子从「机器」改成「会话」**：改动最小，但 12 个会话
   会挤成 12 条不可用细列，且会污染一键分屏的 edges / 按钮状态。部分采纳：
   复用 webview 池、`set_bounds` 显隐、边界钳制，布局另起网格。
3. **独立全览模式 + 会话 label + 网格 + pending map**（选中）：与一键分屏隔离，
   语义清楚，纯函数可单测，且能顺手修掉透底 bug。

## 留给实现者的

纯函数签名、状态字段、命令名、事件名、逐步红绿与提交切分，见
`docs/superpowers/plans/2026-11-14-session-overview.md`。
