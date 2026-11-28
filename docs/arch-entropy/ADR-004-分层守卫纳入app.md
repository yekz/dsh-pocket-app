# ADR-004 · 分层守卫纳入 app/src

- 日期：2026-11-28
- 状态：已确认（round 4）
- 性质：跨轮不可逆决策。

## 决策

分层守卫 `test/guards/layering.test.js` 的 `LAYERS` 从 `['lib','client','server','bin','tools']` 扩为包含 `app/src`。app/src 的 JS 遵守：可依赖 lib（方向向下），不得依赖 client/server/bin（同层外的横向依赖）。

`app/src-tauri/src/tests.rs:631` 的 `include_str!(.../lib/live.mjs)` 是 Rust 测试侧编译期读取 lib 源码，方向向下（app→lib），合规。它是自动守卫看不到的例外（守卫只解析 JS import），由独立守卫钉住其存在与方向。

## 理由

round 0 侦察与 round 3 复核实测：`LAYERS` 长期不含 app，app↔lib 依赖方向靠人工核对（AGENTS.md §4 与 ARCHITECTURE.md 均自述这是守卫盲区）。严格复核显示当前 0 违规，但「0 违规」靠一次性人工检查，任何新增的 app→client 反向依赖不会被 CI 拦截。纳入守卫把人工约定变成机器门禁，杠杆覆盖后续所有批次。

## 边界

- 只纳入 `app/src` 的 JS（`.js/.jsx/.ts/.tsx`）。Rust/Kotlin 不解析——它们的依赖方向由 `app-layering.test.js` 用文本守卫钉住已知例外，不做全量图分析。
- `include_str!` 例外保持只读：不改 `tests.rs:631`，只钉住它。
- 不改 `docs/ARCHITECTURE.md` 的规则定义（§4 已写明方向），只补一句守卫覆盖范围。

## 后果与防回归

- 新增 `app-layering.test.js`：断言 `tests.rs:631` 的 include_str! 仍指向 `lib/`，且 app/src 无横向依赖。
- 后续往 app/src 加的跨层 import 会被 layering 守卫自动拦截。
