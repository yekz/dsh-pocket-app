# ADR-016 · settings 测试的 PIN 边界契约跟随

- 日期：2026-11-28
- 状态：已确认（round 16）
- 性质：承接 ADR-015，把同类残留收口。

## 决策

`test/settings.test.js` 里 `setCustomPin` 用例的 PIN 长度边界派生值改为从契约生成物读取：

- 非法输入的「少于 min」用 `'a'.repeat(MIN_LENGTH - 1)`、「超过 max」用 `'a'.repeat(MAX_LENGTH + 1)`。
- 错误文案正则 `/8–64 位/` 用 `MIN_LENGTH`/`MAX_LENGTH` 拼出。
- 「64 位自定义密码成功」的夹具用 `MAX_LENGTH` 构造，长度断言用 `MAX_LENGTH`。
- 合法 PIN 夹具（8 位纯数字等）改为按 `MIN_LENGTH` 构造或保留为「恰好 min 位」的语义夹具，不再隐含 8 是权威。

`test/guards/pin-bound-tests-no-hardcode.test.js` 元守卫扩展到覆盖 `settings.test.js` 的这些正向期望值。

## 理由

round 15 复审明确指出 `test/settings.test.js:124-126` 是 ADR-015 同类残留：`/8–64 位/` 与 `'a'.repeat(65)` 写死了契约边界，minLength 改值时误红。本批把 ADR-015 的规则贯彻到最后一个含此类正向断言的测试文件。`pin.test.js` 的「8 位数字密码」是历史废弃规则的反向断言（防止回退），不是契约派生期望值，保持不动。

## 边界与后果

- 纯测试改动，不改任何运行时代码。
- 不削弱断言：仍验证「少于 min 拒绝 / 超过 max 拒绝 / 等于 max 通过 / 错误文案含正确边界」。
- 合法 PIN 夹具的具体字符串不是契约事实，只要长度合法即可；调整夹具时保持测试意图（纯数字、字母数字混合、局域网）。
- 五指标不变；治理维度为测试脆弱性。
- 规模裁量：本批只有 2 个互斥文件，按「文件数控制在能审完的量」拆 2 个分区（规程 3-4 为上限指引，凑数拆区会制造无意义改动）。
