#!/usr/bin/env node
/**
 * 生成 app/app-icon.png（1024×1024，RGBA）—— DSH Pocket 的图标母版。
 *
 *   node tools/make-icon.mjs
 *   cd app && npx tauri icon app-icon.png     # 生成 macOS/Windows/Android/iOS 全套
 *
 * 为什么不用 SVG 转位图：这台机器没有装 SVG 渲染器（rsvg/cairo 都没有），
 * 而图标只有圆角矩形 + 若干方块，直接用像素缓冲算出来最省事、零依赖。
 * app/app-icon.svg 是同一套几何的矢量对照版本，两者须一起改。
 *
 * 图形：奶油色圆角底（100..924，半径 184）+ 橙色螃蟹（12×8 网格，格宽 48，
 * 原点 224,320），两只黑眼睛在第二行第 4、9 格。
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SIZE = 1024;
const SS = 4; // 超采样倍数，缩小后边缘干净

const CREAM = [242, 243, 238];
const ORANGE = [218, 118, 92];
const INK = [20, 20, 19];

const GRID_X = 224;
const GRID_Y = 320;
const UNIT = 48;

// [col, row, colsWide, rowsHigh] 单位是格
const ORANGE_CELLS = [
  [2, 0, 8, 1], // 头顶
  [2, 1, 1, 1], // 眼睛那一行的左段
  [4, 1, 4, 1], // 中段
  [9, 1, 1, 1], // 右段
  [0, 2, 12, 2], // 手臂，整幅宽
  [2, 4, 8, 2], // 下身
  [2, 6, 1, 2], // 四条腿
  [4, 6, 1, 2],
  [7, 6, 1, 2],
  [9, 6, 1, 2],
];
const EYE_CELLS = [
  [3, 1, 1, 1],
  [8, 1, 1, 1],
];

const TILE_X0 = 100;
const TILE_Y0 = 100;
const TILE_X1 = 924;
const TILE_Y1 = 924;
const TILE_R = 184;

function insideRounded(x, y) {
  if (x < TILE_X0 || x >= TILE_X1 || y < TILE_Y0 || y >= TILE_Y1) return false;
  const cx = Math.min(Math.max(x, TILE_X0 + TILE_R), TILE_X1 - TILE_R);
  const cy = Math.min(Math.max(y, TILE_Y0 + TILE_R), TILE_Y1 - TILE_R);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= TILE_R * TILE_R;
}

function rectCells(cells, x, y) {
  for (const [col, row, w, h] of cells) {
    const x0 = GRID_X + col * UNIT;
    const y0 = GRID_Y + row * UNIT;
    if (x >= x0 && x < x0 + w * UNIT && y >= y0 && y < y0 + h * UNIT) return true;
  }
  return false;
}

// 超采样缓冲：每个像素记一份 RGBA（未预乘）
const hi = SIZE * SS;
const acc = new Uint8Array(hi * hi * 4);

for (let y = 0; y < hi; y++) {
  const py = (y + 0.5) / SS;
  for (let x = 0; x < hi; x++) {
    const px = (x + 0.5) / SS;
    let rgb = null;
    if (rectCells(EYE_CELLS, px, py)) rgb = INK;
    else if (rectCells(ORANGE_CELLS, px, py)) rgb = ORANGE;
    else if (insideRounded(px, py)) rgb = CREAM;
    const o = (y * hi + x) * 4;
    if (rgb) {
      acc[o] = rgb[0];
      acc[o + 1] = rgb[1];
      acc[o + 2] = rgb[2];
      acc[o + 3] = 255;
    }
  }
}

// 盒式降采样到 1024，同时做颜色预乘平均，避免透明边缘发黑
const out = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const o = ((y * SS + sy) * hi + (x * SS + sx)) * 4;
        const alpha = acc[o + 3];
        if (alpha) {
          r += acc[o] * alpha;
          g += acc[o + 1] * alpha;
          b += acc[o + 2] * alpha;
          a += alpha;
        }
      }
    }
    const o = (y * SIZE + x) * 4;
    if (a) {
      out[o] = Math.round(r / a);
      out[o + 1] = Math.round(g / a);
      out[o + 2] = Math.round(b / a);
      out[o + 3] = Math.round(a / (SS * SS));
    }
  }
}

// ---- 最小 PNG 编码器 ----
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // color type RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const stride = SIZE * 4;
const raw = Buffer.alloc((stride + 1) * SIZE);
for (let y = 0; y < SIZE; y++) {
  raw[y * (stride + 1)] = 0; // filter: none
  out.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'app-icon.png');
writeFileSync(target, png);
console.log(`wrote ${target} (${png.length} bytes)`);
