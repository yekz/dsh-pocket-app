# ADR-009 · 自定义 PIN 长度边界 UI 层单源

- 日期：2026-11-28
- 状态：已确认（round 9）
- 性质：跨轮不可逆决策。承接 ADR-008。

## 决策

ADR-008 已把服务端校验（`lib/index.js` 的 PIN_RE 与错误文案）收敛到契约 `pin.json` 的 `minLength`/`maxLength`。本 ADR 把同一事实在 UI 层的副本也收敛：

1. `client/api.js` 从 `./contracts.generated.js` 转出 `MIN_LENGTH` / `MAX_LENGTH`（client 不 import lib，遵守分层）。
2. `client/index.jsx` 自定义 PIN 输入框的 `minLength` / `maxLength` 属性与注释里的「8–64 位」改用这两个常量。
3. `client/pocket-locales.js` 的 `customizing` 提示文案（中英）位数用这两个常量插值。
4. `lib/proxy.mjs` 登录页 HTML 的 `minlength="8" maxlength="64"` 属性用生成物常量插值（proxy 已 import `./generated/contracts.mjs`）。
5. 改 `client/index.jsx` 后重建 `client/client.js`（铁律 8，唯一入库产物）。

## 理由

round 8 复审实测：把契约 `minLength` 改成 6 并重生成后，服务端校验与错误文案已跟随（ADR-008 生效），但 UI 层仍写死 8–64——输入框拒绝 6 位、提示文案说 8–64、登录页 maxlength 还是 64。同一事实在 UI 层三处残留，契约变更不会传播。这是 P1「配置散落 + 复制粘贴重复」，且 client 已有 `contracts.generated.js` 可干净引用，无需跨层。

## 边界与后果

- 不改 `contracts/domains/*.json` 与三端生成物内容（冻结点只读）。
- 不改自动 PIN 位数（16 位，GENERATED_LENGTH）相关文案——那是不同事实。
- `client/client.js` 是构建产物，随源码重建后提交。
- 新增守卫 `test/guards/pin-ui-bounds.test.js`：钉住 client/api.js 转出、index.jsx 属性与注释、pocket-locales 文案、proxy 登录页属性都引用契约常量。
- 五指标中的「自定义 PIN 长度边界实现处」由 ADR-008 后的 1（服务端）在此确认 UI 层 3 处也收敛；总实现处按契约单一事实计。
