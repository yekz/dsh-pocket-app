# ADR-015 · PIN 边界测试的契约跟随

- 日期：2026-11-28
- 状态：已确认（round 15）
- 性质：承接 ADR-008/009，消除测试侧的硬编码派生值。

## 决策

测试里对自定义 PIN 长度边界的断言不再写死 8/64，改为从契约生成物读取期望值：

- `test/guards/pin-ui-bounds.test.js`：从 `contracts/domains/pin.json`（或 `client/contracts.generated.js`）读 `minLength`/`maxLength`，断言导出的 `MIN_LENGTH`/`MAX_LENGTH` 与之相等。
- `test/proxy.test.js`：登录页属性断言从生成物 `MIN_LENGTH`/`MAX_LENGTH` 拼出期望正则，而非写死 `minlength="8" maxlength="64"`。
- 新增元守卫 `test/guards/pin-bound-tests-no-hardcode.test.js`：断言上述测试文件不再写死边界值与契约值比对，防止回退。

## 理由

round 8/9 复审各留一条非阻塞观察：守卫与 `proxy.test.js` 把当前契约值 8/64 写死。契约 `pin.json` 的 `minLength`/`maxLength` 是权威，一旦改值（ADR-008/009 已让所有运行时与文案跟随契约），这些测试会误红——把派生事实写进测试，与 PITFALLS §5.2「文档里的测试数量总是过时」同类。测试应验证「实现跟随契约」，不是「实现等于某个旧数字」。

## 边界与后果

- 不改任何运行时代码，只改测试。
- 不削弱断言强度：仍验证导出值/渲染属性与契约一致，只是期望值来源变为契约。
- 契约改值时测试自动跟随，不再需人工改数字。
- 五指标不变（纯测试改动）；治理的是「测试脆弱性」这一非五指标维度，记入账本。
