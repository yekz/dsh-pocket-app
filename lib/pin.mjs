// 访问密码（PIN）生成：插件版与 CLI 版共用。
//
// 为什么不用 8 位纯数字：
//   - 8 位十进制只有 9×10⁷ 种，公网上挂着的隧道被慢慢试也能试出来（按 5 次/分钟
//     的限流算要好几年，但一旦限流被绕过、或代理层被换成不限流的前置，空间太小）；
//   - 纯数字集合窄，旁边有人看一眼、或被录屏/截图，也更容易记下复用。
//
// 现在的取值：16 位、31 字符表（去掉 0/o/1/l/i 这些手输容易看错的字符），
// 每个字符约 4.95 bit，合计约 79 bit 熵。用 CSPRNG（randomInt）逐位取值，
// 不做取模偏置。16 位对手输仍然可接受（二维码是主要入口）。

import { randomInt } from 'node:crypto';
import { ALPHABET as GENERATED_ALPHABET, GENERATED_LENGTH, MIN_LENGTH, MAX_LENGTH } from './generated/contracts.mjs';

/** 生成用的字符表：小写字母 + 数字，剔除容易看错的字符。事实源在 contracts/domains/pin.json。 */
export const PIN_ALPHABET = GENERATED_ALPHABET;

/** 自动生成的密码长度。 */
export const PIN_LENGTH = GENERATED_LENGTH;

/** 自定义 PIN 的长度边界（生成物转出，事实源在 contracts/domains/pin.json）。 */
export { MIN_LENGTH, MAX_LENGTH };

/** 生成一个访问密码（默认 16 位）。length 仅供测试缩短/加长使用。 */
export function generatePin(length = PIN_LENGTH) {
  const n = Number.isInteger(length) && length > 0 ? length : PIN_LENGTH;
  let out = '';
  for (let i = 0; i < n; i++) out += PIN_ALPHABET[randomInt(0, PIN_ALPHABET.length)];
  return out;
}
