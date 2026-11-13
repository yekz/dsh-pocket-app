# 启动慢的根因与 SSE 合流

手机/浏览器打开 DSH Pocket 后要等十几秒，最后加载完的总是「积分总览」。实测结论：
**不是网速问题，是浏览器对单个 origin 的 6 条 HTTP/1.1 连接被页面自己的 SSE 占满了。**

## 现象（局域网直连 `http://192.168.1.46:3081`，本机 Chrome）

| 指标 | 实测 |
| --- | --- |
| `domContentLoadedEventEnd` | 99ms |
| first paint | 212ms |
| `loadEventEnd` | **5370ms** |
| 插件合包（5.35MB gzip）传输 | 192ms |
| 主线程长任务合计 | 约 1.1s（最大 616ms） |
| `/api/*` 排队 | 典型 `st=513 / rq=1765` ⇒ 等连接 1.25s，服务端耗时 **2ms** |

18 个 `dsh-claude-style/assets/*.js` 每个都耗时约 4.8s，而 `curl` 并行拉同样资源只要 4–23ms。

## 根因

页面常驻 **6 条 SSE**，正好等于浏览器对单 origin 的 HTTP/1.1 连接上限：

- `/plugins/events`
- `/api/ego/stream`
- `/api/task-board/events`
- `/dsh-hot-reload/events`
- `/api/our-free-model/events`
- `/git/events?path=…`

之后**任何** HTTP 请求都发不出去，一直排在队里直到客户端超时。控制实验：把这 6 条 SSE
全部改回 204 后，积分面板的全部请求立刻正常（`/api/channel-pack` 从 45s 超时变成 3–305ms）。
`/api/remote.mux` 走 WebSocket，不占 HTTP 槽，所以会话本身看起来是好的。

积分面板 `dsh-connect-credits` 自己还放大了这个问题：`refresh()` 只有
`try/finally` 没有 `catch`（一次超时就永远停在「正在读取」），余额查询是串行的
（6 个渠道最坏 6×45s）。

## 解法：把 N 条 EventSource 并成 1 条 WebSocket

`lib/sse-mux.mjs`（新增）+ `lib/proxy.mjs`（注入与 upgrade 拦截）：

- 代理向页面注入 `SSE_MUX_SHIM`，用 `MuxEventSource` 替换 `window.EventSource`；
  页面里所有同源 EventSource 共享**一条** WebSocket 到 `/__dsh-pocket/sse-mux`。
  跨域 EventSource 原样交给原生实现。
- 一条 WS 上跑多路子订阅：

  | 方向 | 帧 |
  | --- | --- |
  | 页面 → 代理 | `{op:'sub', id, path}` / `{op:'unsub', id}` |
  | 代理 → 页面 | `{op:'open', id}` / `{op:'event', id, event, data, lastEventId, retry}` / `{op:'end', id}` / `{op:'err', id, message, status}` |

- 代理按 `path` 自己向上游开 SSE 请求（复用浏览器带来的 Cookie 与请求头，Host 改写成
  loopback 权威），把上游事件解析后回灌到 WS。
- 上限：单连接 48 路订阅、未发送积压 1MB；WS 断开后按 400ms→15s 指数退避重连并重订阅。
- 最坏兜底：WS 一直建不起来时，shim 把每条 source 换回原生 EventSource（等于没装）。
- 关闭开关：环境变量 `DSH_POCKET_SSE_MUX=0`。

## 效果（同一台机器，同一页面，经代理实测）

| 指标 | 修复前 | 修复后 |
| --- | --- | --- |
| 直连 SSE 请求数 | 6 条常驻 | **0** |
| mux WebSocket | 无 | **1** |
| `loadEventEnd` | 5370ms | **2571ms** |
| `/api/channel-pack` | 7 条里 6 条 `rq=0 / 45s abort` | 全部完成（3–368ms） |
| 积分面板 | 永远「正在读取」 | 正常显示 |

## 面板健壮性补丁（`dsh-connect-credits`）

同时修掉面板自身的放大效应（改的是安装目录里的
`~/.dsh/profiles/desktop/node_modules/dsh-connect-credits/client.js`）：

1. `refresh()` 补 `catch`：任何一步失败都退化成 `ready`（保留上次数据）或 `error`，
   不再卡在 `loading` 让「正在读取」永不消失。
2. 余额查询从串行改成 `Promise.all` 并行：总时长从「各渠道之和」变成「最慢那条」。
3. 超时收紧：usage `30s → 10s`、`provider.status` `20s → 8s`、`credits.balances` `45s → 10s`。

## 回归测试

`test/sse-mux.test.js`（4 个用例）：

- SSE 分块解析（多事件、CRLF、`id`/`retry`、半帧留存）
- 订阅路径校验（拒绝对 URI、`//`、控制字符）
- 服务端 e2e：一条 WS 同时订阅多条 SSE，含 404 与非法路径分支
- shim 注入：6 条 EventSource 只建 1 条 WS、事件派发与 `close()` 取消订阅
