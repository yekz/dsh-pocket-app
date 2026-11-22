# 原生抽屉会话归档按钮 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 手机 App 原生抽屉会话行加归档按钮：非运行会话长按后行尾显示归档图标，点图标归档；运行会话不显示；轻点整行行为不变。

**Architecture:** 方案 A。client 注入一个 `__dshPocketArchiveSession` 全局方法调用 `uiWorkspace.archiveSession`；Kotlin 经原生桥把 JS 注入到目标电脑的常驻 WebView；DrawerView 会话行加一个长按显示的归档图标。不碰 Rust、不加插件 RPC、不改 lib/。

**Tech Stack:** ESM（client）、Kotlin/Android View、node:test 守卫、client/build.mjs（esbuild）。

**Spec:** docs/superpowers/specs/2026-11-21-session-archive-button-design.md

## Global Constraints

- 归档接口必须是 `uiWorkspace.archiveSession(sessionId)`，宿主缺失时降级、不得让插件装不上。
- 多机注入必须走 `pool.evaluate(serverId, js)`（命中常驻池）或 `evalScript(js)`（未命中），不得把 A 机操作打到 B 机页面。
- client/client.js 是提交产物：改 client/index.jsx 后必跑 `node client/build.mjs`。
- 插件只读归档：不改 lib/sessions.mjs、lib/index.js 的归档逻辑；test/guards/sessions-wiring.test.js:59 必须保持绿。
- running 会话不得创建/显示归档图标；点图标不得触发打开会话。
- TDD：先写红测试再实现；提交前 `npm run check` 全绿；MuMu 模拟器实测；只提交本任务文件（明确路径，禁全量暂存）。

## Review Focus

- 活动（running）会话：长按不得显示图标，也不得发起归档（否则 WorkspaceArchiveError）。→ Task 4 守卫断言 + 真机。
- 点图标误开会话：图标必须独立消费点击。→ Task 4 真机 + 源码结构。
- 多机错投：serverId 必须进入 pool.evaluate。→ Task 2 守卫断言。
- 宿主缺 uiWorkspace：全局方法缺失时插件仍可装，桥调用不崩。→ Task 1 守卫断言 + Task 2 null 兜底。
- 轻点回归：整行 onClick 仍是 closeDrawer + openSessionInMode。→ Task 4 守卫断言。

---

### Task 1: client 归档全局方法 + 守卫测试

**Files:**
- Modify: client/index.jsx（在 __dshPocketNewSession 之后加全局方法）
- Rebuild: client/client.js（node client/build.mjs）
- Test: test/guards/session-archive.test.js（新建）

**Interfaces:**
- Consumes: apply(ctx) 内已有的 `workspace` 变量（uiWorkspace 或 null，见 client/index.jsx:1109-1116）。
- Produces: `globalThis.__dshPocketArchiveSession(sessionId: string) -> Promise<boolean>`，供 Kotlin 注入调用。

- [ ] **Step 1: 写红测试**（test/guards/session-archive.test.js）：

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('client 产物暴露归档全局方法并调用 uiWorkspace.archiveSession', () => {
  const built = read('client/client.js');
  assert.match(built, /__dshPocketArchiveSession/, 'client 产物必须包含归档全局方法');
  assert.match(built, /archiveSession\(/, '归档全局方法必须调用 uiWorkspace.archiveSession');
});
```
- [ ] **Step 2: 跑红**：`node --test test/guards/session-archive.test.js`，预期 FAIL。
- [ ] **Step 3: 实现** client/index.jsx：在 `__dshPocketNewSession` 定义之后加 __dshPocketArchiveSession（async，workspace null 返回 false，await archiveSession，成功 true 异常 false，外层 try/catch）。
- [ ] **Step 4: 重建产物**：`node client/build.mjs`。
- [ ] **Step 5: 跑绿**：`node --test test/guards/session-archive.test.js`，预期 PASS。
- [ ] **Step 6: 提交**：明确路径提交本 task 文件（含设计文档与计划）。

### Task 2: Kotlin 归档桥（ShellActions + NativeShell）

**Files:**
- Modify: app/src-tauri/android/native/ShellActions.kt（会话动作区加接口方法）
- Modify: app/src-tauri/android/native/NativeShell.kt（openSessionInMode 附近加实现）

**Interfaces:**
- Consumes: residentPool（NativeShell.kt:199）、pool.hasResident、pool.evaluate（ResidentWebViewPool.kt:194）、evalScript（NativeShell.kt:1718）、org.json.JSONObject.quote。
- Produces: `fun archiveSession(serverId: String, sessionId: String)`，供 DrawerView 调用。

- [ ] **Step 1: 写红测试**（追加到 test/guards/session-archive.test.js）：断言 ShellActions.kt 含 `fun archiveSession(serverId: String, sessionId: String)`；NativeShell.kt 含 `override fun archiveSession(` 与 `pool.evaluate(serverId,`。
- [ ] **Step 2: 跑红**：预期 FAIL。
- [ ] **Step 3: 实现** ShellActions.kt：在 openSessionInMode 声明后加接口方法。
- [ ] **Step 4: 实现** NativeShell.kt：在 openSessionInMode 之后加 override。用 JSONObject.quote(sessionId) 转义，js = `globalThis.__dshPocketArchiveSession && globalThis.__dshPocketArchiveSession(<quotedId>)`；pool 非空且 hasResident(serverId) 则 pool.evaluate(serverId, js)，否则 evalScript(js)。
- [ ] **Step 5: 跑绿**：预期 PASS。
- [ ] **Step 6: 提交**：明确路径提交。

### Task 3: 归档图标 Glyph

**Files:** Modify: app/src-tauri/android/native/Glyphs.kt（Path24 定义之后加 Archive 类）

**Interfaces:**
- Consumes: Path24（Glyphs.kt:676）。
- Produces: `Glyphs.Archive(context, color, sizeDp)` View。

- [ ] **Step 1: 写红测试**（追加守卫）：断言 Glyphs.kt 含 `class Archive(`。
- [ ] **Step 2: 跑红**：预期 FAIL。
- [ ] **Step 3: 实现**：在 Path24 之后加 `class Archive(context: Context, color: Int, sizeDp: Float = 15f) : Path24(context, color, sizeDp, 1.7f, <archive outline path>)`。
- [ ] **Step 4: 跑绿**：预期 PASS。
- [ ] **Step 5: 提交**：明确路径提交。

### Task 4: DrawerView 会话行归档按钮

**Files:** Modify: app/src-tauri/android/native/DrawerView.kt:787-828（sessionRow）

**Interfaces:**
- Consumes: Glyphs.Archive、shell.archiveSession、session.running、p.muted、dp()、wrap()。
- Produces: 非 running 会话行尾一个初始 GONE 的归档图标，长按显示，点击归档。

- [ ] **Step 1: 写红测试**（追加守卫）：
  - 归档图标只在 !session.running 时创建（源码含 `if (!session.running)` 邻近 `Glyphs.Archive`）
  - 会话行含 `setOnLongClickListener` 且长按内置 `View.VISIBLE`
  - 点图标调 `shell.archiveSession(serverId, session.id)`
  - 整行 setOnClickListener 仍含 `shell.closeDrawer()` 与 `shell.openSessionInMode(serverId, session.id)`
- [ ] **Step 2: 跑红**：预期 FAIL。
- [ ] **Step 3: 实现** sessionRow：
  - 声明 `val archiveIcon: View` —— 非 running 时是 `Glyphs.Archive(context, p.muted, 15f).apply { visibility = View.GONE; isClickable = true; setOnClickListener { shell.archiveSession(serverId, session.id) } }`，running 时用一个 `View(context).apply { visibility = View.GONE }` 占位。
  - 模型标签之后 `row.addView(archiveIcon, wrap().apply { leftMargin = dp(8f) })`。
  - 行 `setOnLongClickListener { if (!session.running) { archiveIcon.visibility = View.VISIBLE; true } else false }`。
  - 保留原 `setOnClickListener` 内容不变。
- [ ] **Step 4: 跑绿**：预期 PASS。
- [ ] **Step 5: 提交**：明确路径提交。

### Task 5: 全量验证 + 真机 + 收口

- [ ] **Step 1: `npm run check`**：期望全绿，记录读数。
- [ ] **Step 2: `cd app/src-tauri && cargo test --lib`**：期望全绿，记录读数。
- [ ] **Step 3: 安卓编译**：`cd app && npm run android` 或仓库既有等价 Kotlin 编译命令，期望通过。
- [ ] **Step 4: MuMu 实测**：装 APK 后走：① 轻点非运行会话仍直接打开；② 长按非运行会话出行尾归档图标；③ 点图标归档、会话从抽屉消失；④ 运行会话长按无图标；⑤ pocket-log.txt 无异常。
- [ ] **Step 5: 收口**：git status 核对；只提交本任务文件；git pull --no-rebase；git push origin main；docs/待办.md 同步；APK 用 present 呈现。
