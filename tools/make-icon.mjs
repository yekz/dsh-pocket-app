#!/usr/bin/env node
/**
 * DSH Pocket 图标母版生成器。
 *
 *   node tools/make-icon.mjs            # 写 app/app-icon.png 与 app/app-icon-night.png
 *   cd app && npx tauri icon app-icon.png   # 生成桌面 / iOS 全套静态图标（取日间版）
 *   node tools/make-icon.mjs --android  # 顺手写 gen/android 的旧式 mipmap（日 / 夜）
 *
 * 为什么不用 SVG 转位图：这台机器没有装 SVG 渲染器（rsvg/cairo 都没有），
 * 而图标只有圆角矩形与矩形模块，直接用像素缓冲算出来最省事、零依赖。
 * app/app-icon.svg 与 app/app-icon-night.svg 是同一套几何的矢量对照版，须一起改。
 *
 * 图形：几何 P（Pocket 首字母），八乘八网格，硬边模块，一枚强调色方块。
 * 日间与夜间共用同一几何，只换配色；Android 的夜间切换走 values-night 与
 * mipmap-night-* 资源限定符，不靠运行时换图。
 */
import { deflateSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ICON = {
  day: { bg: '#F4F3EE', mark: '#121211', accent: '#D2341F' },
  night: { bg: '#161615', mark: '#F4F3EE', accent: '#FF5C43' },
};

const SIZE = 1024;
const SS = 4; // 超采样倍数，缩小后边缘干净
const TILE_R = 224;

// 1024 画布上的模块：[x, y, w, h]。格宽 76，P 整体居中留白。
// 之前格宽 96 时 P 占画布高度 56%，真机上顶到图标边缘；现在降到 45%。
const MARK_CELLS = [
  [322, 284, 76, 456],  // 字干
  [398, 284, 228, 76],  // 字碗顶边
  [626, 360, 76, 76],   // 字碗右边
  [398, 436, 228, 76],  // 字碗底边
];
const ACCENT_CELL = [626, 588, 76, 76];

export const ANDROID_DENSITIES = [
  ['mdpi', 48],
  ['hdpi', 72],
  ['xhdpi', 96],
  ['xxhdpi', 144],
  ['xxxhdpi', 192],
];

function hexToRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function insideRounded(x, y) {
  if (x < 0 || x >= SIZE || y < 0 || y >= SIZE) return false;
  const cx = Math.min(Math.max(x, TILE_R), SIZE - TILE_R);
  const cy = Math.min(Math.max(y, TILE_R), SIZE - TILE_R);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= TILE_R * TILE_R;
}

function rectHit(cells, x, y) {
  for (const [x0, y0, w, h] of cells) {
    if (x >= x0 && x < x0 + w && y >= y0 && y < y0 + h) return true;
  }
  return false;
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

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * 面积平均降采样，alpha 预乘后平均，避免透明边缘发黑。
 * 目标尺寸不整除源尺寸时按重叠面积加权（如 1024→72）。
 */
function downscale(src, srcSize, dstSize) {
  const dst = Buffer.alloc(dstSize * dstSize * 4);
  const scale = srcSize / dstSize;
  for (let dy = 0; dy < dstSize; dy++) {
    const y0 = dy * scale;
    const y1 = y0 + scale;
    for (let dx = 0; dx < dstSize; dx++) {
      const x0 = dx * scale;
      const x1 = x0 + scale;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let wsum = 0;
      for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
        if (wy <= 0 || sy < 0 || sy >= srcSize) continue;
        for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
          const wx = Math.min(sx + 1, x1) - Math.max(sx, x0);
          if (wx <= 0 || sx < 0 || sx >= srcSize) continue;
          const w = wx * wy;
          const o = (sy * srcSize + sx) * 4;
          const al = src[o + 3] / 255;
          r += src[o] * al * w;
          g += src[o + 1] * al * w;
          b += src[o + 2] * al * w;
          a += al * w;
          wsum += w;
        }
      }
      const o = (dy * dstSize + dx) * 4;
      if (a > 0 && wsum > 0) {
        dst[o] = Math.round(r / a);
        dst[o + 1] = Math.round(g / a);
        dst[o + 2] = Math.round(b / a);
        dst[o + 3] = Math.round((a / wsum) * 255);
      }
    }
  }
  return dst;
}

/** 渲染一版 1024×1024 未编码的 RGBA 像素。 */
function renderPixels(palette) {
  const bg = hexToRgb(palette.bg);
  const mark = hexToRgb(palette.mark);
  const accent = hexToRgb(palette.accent);
  const hi = SIZE * SS;
  const acc = new Uint8Array(hi * hi * 4);

  for (let y = 0; y < hi; y++) {
    const py = (y + 0.5) / SS;
    for (let x = 0; x < hi; x++) {
      const px = (x + 0.5) / SS;
      let rgb = null;
      if (rectHit([ACCENT_CELL], px, py)) rgb = accent;
      else if (rectHit(MARK_CELLS, px, py)) rgb = mark;
      else if (insideRounded(px, py)) rgb = bg;
      if (!rgb) continue;
      const o = (y * hi + x) * 4;
      acc[o] = rgb[0];
      acc[o + 1] = rgb[1];
      acc[o + 2] = rgb[2];
      acc[o + 3] = 255;
    }
  }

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
  return out;
}

/** 渲染一版 1024×1024 母版 PNG。 */
export function renderMaster(palette) {
  return encodePng(renderPixels(palette), SIZE);
}

/** 把 1024 画布上的矩形换成自适应图标 108dp 视口的 pathData。 */
function pathData([x, y, w, h]) {
  const s = 108 / SIZE;
  const n = (v) => Number((v * s).toFixed(3));
  return `M${n(x)},${n(y)}h${n(w)}v${n(h)}h-${n(w)}z`;
}

/** Android 自适应图标的 foreground：两张颜色都由 values(-night) 提供。 */
export function foregroundVector() {
  const paths = MARK_CELLS.map(
    (cell) => `  <path android:fillColor="@color/ic_launcher_mark" android:pathData="${pathData(cell)}"/>`,
  );
  paths.push(`  <path android:fillColor="@color/ic_launcher_accent" android:pathData="${pathData(ACCENT_CELL)}"/>`);
  return `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
${paths.join('\n')}
</vector>
`;
}

/** Android 自适应图标资源。前景颜色与背景色都走 values-night，切系统深色即换图。 */
export function androidIconResources() {
  const colorXml = (name, value) => `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="${name}">${value}</color>
</resources>
`;
  return {
    'values/ic_launcher_background.xml': colorXml('ic_launcher_background', ICON.day.bg),
    'values-night/ic_launcher_background.xml': colorXml('ic_launcher_background', ICON.night.bg),
    'values/ic_launcher_colors.xml': `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_mark">${ICON.day.mark}</color>
  <color name="ic_launcher_accent">${ICON.day.accent}</color>
</resources>
`,
    'values-night/ic_launcher_colors.xml': `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_mark">${ICON.night.mark}</color>
  <color name="ic_launcher_accent">${ICON.night.accent}</color>
</resources>
`,
    'drawable/ic_launcher_foreground.xml': foregroundVector(),
    // Tauri init 会留一份 v24 的机器人模板，API >= 24 时它优先于无限定符版本。
    // 两份都写，避免 AdaptiveIconDrawable 取到机器人。
    'drawable-v24/ic_launcher_foreground.xml': foregroundVector(),
    'mipmap-anydpi-v26/ic_launcher.xml': `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <foreground android:drawable="@drawable/ic_launcher_foreground"/>
  <background android:drawable="@color/ic_launcher_background"/>
</adaptive-icon>
`,
  };
}

/** 旧式启动图标（API < 26）：日间在 mipmap-*，夜间在 mipmap-night-*。 */
export function androidLegacyIcons() {
  const out = {};
  const masters = [
    ['', renderPixels(ICON.day)],
    ['night-', renderPixels(ICON.night)],
  ];
  for (const [density, px] of ANDROID_DENSITIES) {
    for (const [qualifier, master] of masters) {
      const buf = encodePng(downscale(master, SIZE, px), px);
      for (const name of ['ic_launcher.png', 'ic_launcher_round.png']) {
        out[`mipmap-${qualifier}${density}/${name}`] = buf;
      }
    }
  }
  return out;
}

/** 把资源表写进 gen/android 的 res 目录，内容相同就跳过。 */
export function writeAndroidResources(resDir) {
  let count = 0;
  for (const [rel, value] of Object.entries(androidIconResources())) {
    const target = join(resDir, rel);
    mkdirSync(dirname(target), { recursive: true });
    const body = typeof value === 'string' ? value : value.toString('utf8');
    if (!existsSync(target) || readFileSync(target, 'utf8') !== body) {
      writeFileSync(target, body);
      count += 1;
    }
  }
  for (const [rel, buf] of Object.entries(androidLegacyIcons())) {
    const target = join(resDir, rel);
    mkdirSync(dirname(target), { recursive: true });
    if (!existsSync(target) || !readFileSync(target).equals(buf)) {
      writeFileSync(target, buf);
      count += 1;
    }
  }
  return count;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function main() {
  const day = renderMaster(ICON.day);
  writeFileSync(join(root, 'app', 'app-icon.png'), day);
  console.log(`wrote app/app-icon.png (${day.length} bytes)`);
  const night = renderMaster(ICON.night);
  writeFileSync(join(root, 'app', 'app-icon-night.png'), night);
  console.log(`wrote app/app-icon-night.png (${night.length} bytes)`);

  if (process.argv.includes('--android')) {
    const resDir = join(root, 'app', 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'res');
    if (!existsSync(resDir)) {
      console.log('skip android：app/src-tauri/gen/android 不存在（先跑 tauri android init）');
    } else {
      const count = writeAndroidResources(resDir);
      console.log(`android 图标资源已同步（${count} 个文件更新）`);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
