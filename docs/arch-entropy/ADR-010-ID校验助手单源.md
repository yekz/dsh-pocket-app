# ADR-010 · ID 校验助手单源

- 日期：2026-11-28
- 状态：已确认（round 10）
- 性质：跨轮不可逆决策。

## 决策

`typeof value === 'string' && 0 < len <= 200 && 无控制字符` 这条 ID 合法性校验的唯一实现是 `lib/id-validator.mjs` 导出的 `isValidId(value)`。`lib/archive.mjs` 与 `lib/native-new-session.mjs` 的三个具名导出（`validSessionId` / `validWorkspaceId` / `validAgentPreset`）保留为薄包装，内部委托 `isValidId`，调用点与测试零改动。

## 理由

round 0 侦察与 round 10 复核实测：三个函数体逐字节一致（去空白 MD5 `edc53f9c871dbe6930631dc0802fb34d`），无闭包依赖，是纯函数。任一处加规则（如放宽长度、加字符限制）要改三处，漏改即校验行为分叉。这是 P1「复制粘贴式逻辑重复」。

## 边界与后果

- 不删三个具名导出：测试直接 import 它们，`native-new-session-wiring.test.js:67` 还要求 `validAgentPreset` 为 `export function` 形式。薄包装满足这两点。
- 不改 `MAX_LEN=200` 与控制字符表（行为等价）。
- 新增守卫：断言三个文件不再各自重复完整函数体、都 import `isValidId`、包装函数为 `return isValidId(value);`，并用行为用例钉住 `isValidId` 的语义（真/空/200 边界/控制字符/非字符串）。行为等价由这些用例保证，不另加脆弱的函数体文本断言。
- Deletion Test：拿掉共享助手后，校验逻辑扩散回三个包装函数——复杂性扩散，故保留。
- 五指标中的「ID 校验实现处」由 3 降为 1。
