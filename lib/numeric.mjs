// 统计数值缺省清洗的唯一实现；见 docs/arch-entropy/ADR-014-数值清洗助手单源.md。

/** 有限数字才算数；null/undefined/NaN/Infinity 按缺省处理。 */
export function finite(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 非负有限数字：token 与耗时为负没有意义。 */
export function nonNegative(value) {
  const n = finite(value);
  return n === null || n < 0 ? null : n;
}
