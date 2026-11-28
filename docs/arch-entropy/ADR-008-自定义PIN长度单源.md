# ADR-008 · 自定义 PIN 长度边界单源

- 日期：2026-11-28
- 状态：已确认（round 8）
- 性质：跨轮不可逆决策。

## 决策

自定义 PIN 的长度边界（min 8 / max 64）唯一来源是 `contracts/domains/pin.json` 的 `minLength` / `maxLength`，经生成物 `lib/generated/contracts.mjs` 导出 `MIN_LENGTH` / `MAX_LENGTH`。`lib/index.js` 的 `PIN_RE` 正则与校验错误文案必须从这两个常量构造，不得写死 `{8,64}` 或「8–64 位」。

`lib/pin.mjs` 作为 PIN 规则的聚合出口，把 `MIN_LENGTH` / `MAX_LENGTH` 转出，供 `lib/index.js` import（index.js 已 import `./pin.mjs`）。

自动 PIN 的字符表仍由 `pin.json` 的 alphabet 决定（A 字符表），与自定义 PIN 的宽松字符表 `[a-zA-Z0-9]` 语义不同，保持独立。

## 理由

round 1 修复了文案里的自动密码位数（8→16），留下 `lib/index.js:83` 的 `PIN_RE = /^[a-zA-Z0-9]{8,64}$/` 未收敛，记为 P0 残留。round 8 复核实测：`MIN_LENGTH=8`、`MAX_LENGTH=64` 已在生成物，守卫 `ssot.test.js:56` 却把字面量钉在 index.js，与 ADR-005「已在契约的事实以契约源为准」冲突。错误文案 `:227`「8–64 位」也写死。契约改 min/max 时，正则和文案都不跟随。

## 边界与后果

- 不改 `contracts/domains/*.json` 与生成物（冻结点只读）。
- 不改 `lib/index.js` 的其它逻辑（PIN 读写、恢复出厂等）。
- 守卫 `ssot.test.js` 口径从「字面量在 index.js」改为「index.js 从 pin.mjs 引用 MIN/MAX_LENGTH」；`pin-copy.test.js` 补守卫钉住错误文案插值来源。
- 五指标中的「自定义 PIN 长度边界实现处」由 2（契约 + index.js 字面量）降为 1。
