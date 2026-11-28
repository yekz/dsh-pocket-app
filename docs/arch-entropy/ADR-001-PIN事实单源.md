# ADR-001 · PIN 事实单源

- 日期：2026-11-28
- 状态：已确认（round 1，用户已在点火批准中授权 24 轮治理）
- 性质：跨轮不可逆决策。后续轮次照此执行；改它要重新出 ADR。

## 决策

访问密码（PIN）的事实唯一来源是 `contracts/domains/pin.json`，经 `npm run gen:contracts` 生成到 `lib/generated/contracts.mjs`。具体：

1. 自动生成 PIN 的位数（`generatedLength`）与字符表（`alphabet`）只从生成物 `GENERATED_LENGTH` / `ALPHABET` 取。`lib/pin.mjs` 已遵守。
2. 自定义 PIN 的最短长度只从生成物 `MIN_LENGTH` 取。CLI `bin/dsh-pocket.mjs` 的 `MIN_PIN_LENGTH` 必须引用它，不再独立写 `8`。
3. 一切用户可见文案中描述自动 PIN 位数的数字，必须与 `GENERATED_LENGTH` 联动，并由守卫钉住，不得写死 `8`。

## 理由

侦察确认 `client/pocket-locales.js:49`「随机 8 位密码」与 `:170`「new random 8-character PINs」与生成值 16 位冲突。守卫 `test/guards/pin-copy.test.js` 已覆盖 CLI 帮助文案、插件注释、README，但漏了设置页 locales 词典与 CLI 自定义长度常量。用户看到的位数与真实行为不符，属确定性事实漂移。

## 后果与边界

- 文案里的位数由守卫比对契约值：契约改位数时守卫先红，倒逼文案同步。
- 本批不碰 `lib/index.js` 的 `PIN_RE`（自定义 PIN 字符规则）。该文件在主仓有他人未提交 WIP（`observeProjectionValues`），按协作铁律不卷入；其 `PIN_RE` 硬编码 `{8,64}` 记为后续批次候选。
- `README.en.md` 的 `16-character alphanumeric` 措辞由现有守卫钉住，本批不改。
- 生成代码 `lib/generated/contracts.mjs` 是冻结点，本批只读消费，不改。
