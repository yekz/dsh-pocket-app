/** ID 合法性：非空字符串、长度 <= 200、无控制字符。唯一实现，见 docs/arch-entropy/ADR-010-ID校验助手单源.md。 */
export const MAX_ID_LENGTH = 200;
export function isValidId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
    && !/[\u0000-\u001f\u007f]/.test(value);
}
