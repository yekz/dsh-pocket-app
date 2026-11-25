# 原生抽屉会话归档 Implementation Plan（当前态）

> 本计划记录已经落地的端点方案。页面 JS 注入方案不再使用，因为原生模式下 DSH 页面没加载。

**Goal:** 手机 App 原生抽屉里归档非运行会话；运行会话不显示归档入口；归档后快照刷新，会话从抽屉消失。

**Architecture:** `lib/archive.mjs` 定义唯一端点 → proxy 统一鉴权后短路 → Rust 桥按机器选线带 PIN POST → Kotlin 调 `shell.archive`。不靠页面钩子，不加新 RPC。

**Spec:** docs/superpowers/specs/2026-11-21-session-archive-button-design.md

## 落地顺序

1. **端点**：`lib/archive.mjs` 导出 `ARCHIVE_PATH`，建 `createArchiveHandler({getRegistry, touch})`。只收 POST，`validSessionId()` 校验，宿主缺失返回明确错误，成功 `touch()`。
2. **接线**：`lib/index.js` 把 `workspaceRegistry` 与 `sessionsHub.touch()` 接进 handler，再经 `lib/service.mjs` 传给 proxy；proxy 在 `authCheck` 之后短路该路径。
3. **Rust 桥**：`native_bridge.rs` 注册 `shell.archive`；`lib.rs` 的 `archive_session_on_server` 复用 `sessions_candidates` 选线，拼带 PIN 的 URL 并 POST。
4. **Kotlin**：`ShellActions.archiveSession(serverId, sessionId)` 由 `NativeShell` 实现，走 `NativeShellBridge.submit("shell.archive", params)`；失败只写日志。
5. **抽屉**：`DrawerView` 会话行只对非运行会话创建归档图标，长按显示、点图标或右滑触发；整行轻点仍打开会话。
6. **守卫与收口**：`test/guards/archive-wiring.test.js` 钉四层同值，`test/archive.test.js` 覆盖坏输入；跑 `npm run check` 与 `cargo test --lib` 并记录读数；MuMu 上归档一条非运行会话，确认刷新后不回来。

## 完成判据

- `node --test test/guards/archive-wiring.test.js test/archive.test.js` 全绿。
- `npm run check` 与 `cargo test --lib` 全绿（他人 WIP 让全量红时单独验本任务守卫并如实报读数）。
- 真机：非运行会话可归档，运行会话无入口，归档后抽屉不再显示该会话，日志无异常。
