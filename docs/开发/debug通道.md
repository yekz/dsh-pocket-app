# App 内 debug 通道

只给开发与排障用。服务随 App 启动，绑定 127.0.0.1 的随机端口，token 每次启动随机生成。
任何请求必须带 `?token=` 或 `Authorization: Bearer`，无 token 一律 401。
禁止改成 0.0.0.0，禁止增加免鉴权路径。详见 [源码安全审计](../安全/2026-11-12-源码安全审计.md)。

## 1. 取端口与 token

Rust 启动时经 `debug` 事件下发 `{scope:"channel",port,token}`。Kotlin 收到后用
`android.util.Log.d("DSH_DEBUG", payload)` 打到 logcat。脚本这样取：

```sh
adb logcat -d | grep DSH_DEBUG
```

输出里找 `"scope":"channel"` 那一行，读 `port` 与 `token`。每次冷启动都换新 token，旧 token 立即失效。冷启动会补发几次同一帧，脚本取最后一条。 
桌面端没有 logcat：同一帧也经 Tauri 事件 `pocket://debug` 发给前端，可在 DevTools 里看。

## 2. 鉴权

| 方式 | 例子 |
| --- | --- |
| query | `?token=<token>` |
| header | `Authorization: Bearer <token>` |

两种都通；两种都没给或 token 不对，返回 401。token 比较是定长逐字节比较，不提前返回。

## 3. 端点

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/snapshot?token=` | 当前会话快照摘要与 status 摘要 |
| GET | `/logs?token=&lines=200` | App 私有目录 `pocket-log.txt` 最近若干行；`lines` 缺省 200，上限 2000 |
| POST | `/invoke?token=` | 业务命令或 UI 动作，body 为 `{"cmd":"...","params":{}}` |
| GET | `/close?token=` | 立刻关掉服务 |

### curl 示例

先取到端口与 token，再设两个变量：

```sh
BASE="http://127.0.0.1:$PORT"
```

1. 打开指定会话。`serverId` 与 `sessionId` 从 `/snapshot` 的快照里挑。

```sh
curl -s "$BASE/invoke?token=$TOKEN" -H 'Content-Type: application/json' \
  -d '{"cmd":"shell.openSession","params":{"serverId":"s1","sessionId":"sess-9"}}'
```

2. 读网络状态。命令走既有桥，只回缓存，不在这里探网。

```sh
curl -s "$BASE/invoke?token=$TOKEN" -d '{"cmd":"shell.status","params":{}}'
```

3. 读 App 日志最近 200 行。日志可能含访问地址，不要原样贴到公开场合。

```sh
curl -s "$BASE/logs?token=$TOKEN&lines=200"
```

4. 快照与状态摘要。

```sh
curl -s "$BASE/snapshot?token=$TOKEN"
```

5. 用完关掉。

```sh
curl -s "$BASE/close?token=$TOKEN"
```

Bearer 形式同样可用：

```sh
curl -s "$BASE/snapshot" -H "Authorization: Bearer $TOKEN"
```

## 4. 命令与 UI 动作表

业务命令是白名单，全部走 `shell_api::shell_dispatch`，debug 服务不另写业务：

| cmd | 用途 |
| --- | --- |
| `shell.sessions` | 会话快照 |
| `shell.newSession` | 新建会话 |
| `shell.openSession` | 打开指定会话 |
| `shell.archive` | 归档会话 |
| `shell.live` | 任务 / 目标 / 团队 / 共享任务投影 |
| `shell.status` | 线路在线状态、通道、延迟 |
| `shell.bootstrap` | 启动引导信息 |
| `shell.saveServer` | 改地址簿；模拟器验 LAN 时把 `lanUrl` 改成 `http://10.0.2.2:3081` |
| `shell.setLanCapable` | 报告 LAN 能力；`params` 带 `capable` 布尔值，模拟器复验时设 true |

白名单外的 cmd 返回 403 与 `command not allowed`，不会落到业务分发。

UI 动作由 Rust 发 `debug` 事件（`scope:"ui"`），Kotlin 收到后调现有 `ShellActions` 方法：

| action | Kotlin 方法 |
| --- | --- |
| `ui.openLeftDrawer` | `openDrawer()` |
| `ui.openRightDrawer` | `openRightDrawer()` |
| `ui.openSettings` | `openSettings()` |
| `ui.openFloating` | `debugOpenFloating()` → `openLivePanel()`，强制打开，不是 toggle |
| `ui.newSession` | `shell.newSession(serverId, workspaceId, agentPreset)` |
| `ui.stopSession` | `chatView.debugStop()` → 现有 `abort()` |
| `ui.sendPrompt` | `chatView.debugSend(text)` → 写输入框后调现有 `send()` |

请求 `params` 会合并到事件 payload 的顶层。`ui.newSession` 带 `serverId`、`workspaceId`，`agentPreset` 可省。它直接走 Kotlin 壳动作，触发本地列表即时写入；`POST /invoke` 的 `shell.newSession` 走 Rust 桥，不会触发这一步。

示例：

```sh
curl -s "$BASE/invoke?token=$TOKEN" -d '{"cmd":"ui.openFloating","params":{}}'

curl -s "$BASE/invoke?token=$TOKEN" \
  -d '{"cmd":"ui.newSession","params":{"serverId":"s1","workspaceId":"w1","agentPreset":"plan"}}'

curl -s "$BASE/invoke?token=$TOKEN" -d '{"cmd":"ui.stopSession","params":{}}'

curl -s "$BASE/invoke?token=$TOKEN" -d '{"cmd":"ui.sendPrompt","params":{"text":"继续"}}'
```

测状态同步速度时同时看两类 logcat 帧。UI 动作帧由 `applyDebugEvent` 原样打出，权威 patch 帧由 `applySessionPatch` 用 `logDebugLocal` 打出：

```sh
adb logcat -d | grep DSH_DEBUG | grep -E 'ui\.newSession|ui\.stopSession|ui\.sendPrompt|"kind":"patch"'
```

patch 帧带 `scope=localUpdate`、`kind=patch`、`id=sessionId`、`extra=op|rev`，以及 `runningSessions` / `totalSessions` / `hasLocalNew`。本地即时帧由同一个 `logDebugLocal` 打出，`kind` 为 `running` / `newSession` 等。用同一 `id` 配对即时帧与 patch 帧，按 logcat 时间戳算间隔。

### 读取 Kotlin 本机 UI 状态

Rust 快照看不到 Kotlin 本地即时更新的会话行。`debug.uiState` 走独立的只读白名单，不进 shell_dispatch。

1. 发请求，带一个 `requestId` 便于配对。

```sh
curl -s "$BASE/invoke?token=$TOKEN" \
  -d '{"cmd":"debug.uiState","params":{"requestId":"r-1"}}'
```

Rust 发 `debug` 事件 `{scope:"read",requestId:"r-1"}`。Kotlin 收到后把当前 `snapshot` 摘要用 `Log.d("DSH_DEBUG", ...)` 打出：

```sh
adb logcat -d | grep DSH_DEBUG | grep uiState
```

回读帧字段：`scope=uiState`、`requestId`、`runningSessions`、`totalSessions`、`hasLocalNew`，以及 `servers[]` 每项的 `id` / `name` / `running` / `sessions` / `localNew`。`localNew` 表示这台机器有 `local-new-` 临时行。

## 5. 用后即关

1. `GET /close?token=` 立刻停监听。
2. 空闲 10 分钟自动停。
3. App 退出时服务随进程停。
4. 每次冷启动换 token，不要复用旧 token。

## 6. 能力不足时怎么补齐

以后 debug 能力不够，必须补齐这条通道，不能绕过鉴权或换个口子偷跑。

1. 新业务能力：在 `BUSINESS_COMMANDS` 加白名单，命令仍走 `shell_api::shell_dispatch`，补 Rust 用例。
2. 新 UI 动作：在 `DebugUiAction` 与 `map_ui_action` 加映射，在 `ShellActions` 加方法，由 `NativeShell` 调现有 View 动作，补映射用例。
3. 新端点：与现有端点一样先过 token 校验；补无 token 401 与回包形状用例。
4. 不许做的事：不绑 0.0.0.0，不加无 token 路径，不从 debug 服务直接调 `native_bridge` 业务函数。
5. 收尾跑 `cargo test --lib` 与 `node --test test/guards/chrome-config.test.js` 全绿，并同步本页。
