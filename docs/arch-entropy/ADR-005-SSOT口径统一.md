# ADR-005 · SSOT 文档口径统一

- 日期：2026-11-28
- 状态：已确认（round 5）
- 性质：跨轮不可逆决策。

## 决策

`AGENTS.md` 与 `docs/ARCHITECTURE.md` §5 对「事实唯一出处」的表述必须一致，且以 `contracts/domains/*.json` 及其生成物为准：

1. 已在契约中定义的事实（见 `contracts/domains/protocol.json` 的 `rpcChannel`/`logoutPath`/`layoutStorageKey`/`tokenCookie`/`ports`/`limits`/`previewExtensions`/`allowedMethods`/`hopByHop`，`pin.json` 的 min/max/generatedLength/alphabet），归属表一律写「契约源 + 生成物」，不写成 `lib/*.mjs` 常量。
2. 尚未进契约的事实（如代理重试循环策略、`COOKIE_MAX_AGE`）保留 lib 常量为真源，但在归属表标注「暂未契约化」，避免读者误以为所有 lib 常量都已生成。
3. `AGENTS.md` 的铁律 3 保留总纲，但指向 ARCHITECTURE §5 的具体归属表，不在铁律里下绝对断言。

## 理由

round 0 侦察与 round 5 复核实测：`AGENTS.md:28` 称「端口、路径、端点名、帧格式、密码规则等写入 contracts 并生成」，`ARCHITECTURE.md:160-165` 却把上游地址、代理端口、PIN 规则、cookie 名的真源写成 `lib/*.mjs` 常量，而 `protocol.json` 已含其中多项（`tokenCookie`、`ports`、`pin.json`）。两份权威文档互相矛盾，派生出 P0-4「生成常量被绕过」：读者不知真源在哪，改一处漏一处。

## 边界与后果

- 不改 `contracts/domains/*.json`（冻结点），不改生成代码，不改任何运行时实现。
- 只改文档表述 + 新增一致性守卫。五指标（循环/跨层/导出面/概念实现数/重复实现数）不变；本轮量化指标为「归属表真源与契约键匹配数」。
- 守卫 `test/guards/ssot-doc-alignment.test.js`：断言归属表中被标为「契约源」的键都能在契约 JSON 里找到，且不存在把已契约化事实标成 lib 常量的行。
