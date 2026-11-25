# 原生抽屉会话归档设计（2026-11-21）

> 当前态：归档走插件端点 `POST /__dsh-pocket/archive`，由 Rust 桥按机器选线带 PIN 调用。页面 JS 注入方案已删除——原生模式下 DSH 页面没加载，`uiWorkspace` 钩子不可用。

## 意图

用户要把会话从原生抽屉移走，但不能误归档正在运行的会话，也不能把 A 机的操作打到 B 机。宿主 `workspaceRegistry.archiveSession` 只在插件进程里可直调，所以写入口放在插件侧。

## 决定

| 项 | 当前实现 |
| --- | --- |
| 唯一写入口 | `lib/archive.mjs` 的 `ARCHIVE_PATH = '/__dsh-pocket/archive'`，POST `{sessionId}` |
| 鉴权 | 代理统一 `authCheck` 之后短路；不新增免认证入口 |
| 参数校验 | `validSessionId()` 只收可见字符与长度；非 POST 拒绝；写失败不改本地乐观状态 |
| 宿主调用 | `ctx.get('workspaceRegistry').archiveSession(sessionId, {})`，成功后 `touch()` 让会话中枢重算 |
| 跨机选线 | Rust `archive_session_on_server` 复用 `sessions_candidates`，按机器挑可用线路并带 PIN |
| Kotlin 桥 | `ShellActions.archiveSession(serverId, sessionId)` → `NativeShellBridge.submit("shell.archive", params)` |
| 抽屉交互 | 非运行会话行尾归档图标：长按显示，点图标归档；右滑同一行也能触发。运行会话不创建图标 |
| 反馈 | 归档事件令快照刷新，会话从抽屉消失即反馈；失败只记日志，不假装成功 |

## 不做什么

- 不做取消归档入口。
- 不在原生端调宿主 JS 钩子，不注入 `globalThis.__dshPocketArchiveSession`。
- 不改 `lib/sessions.mjs` 的只读约束。
- 不绕开代理统一鉴权。

## 守卫

`test/guards/archive-wiring.test.js` 钉四层接线：路径在 lib 定义一次并被 proxy 与 Rust 引用；短路在 `authCheck` 之后；插件把注册表与会话中枢接到 handler；Rust 按机器选线带 PIN，Kotlin 不再注入页面 JS。`test/archive.test.js` 覆盖坏 id、错方法、宿主缺失与活动会话拒绝。

跑法：`node --test test/guards/archive-wiring.test.js test/archive.test.js`。真机验收归发版门禁，见 [测试体系 §6](../../testing/测试体系.md)。
