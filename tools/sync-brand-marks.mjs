#!/usr/bin/env node
/**
 * 从 dsh-claude-style 的 lockup 数据同步 `app/src/brand-marks.json`。
 *
 * 图标源头是 dsh-claude-style 打包进 `lib/client.js` 的一组品牌 lockup：
 * `{品牌: '<svg data-combine-word="…">…'}`，每个 lockup 里有一段
 * `<g class="dsh-combine-mark-color">`（纯 mark，不带字）和一段字标。壳只画 mark，
 * 所以这里把 mark 那段原样取出，再量它的几何包围盒当 viewBox。
 *
 * 为什么 viewBox 要按 2% 外扩：仓库现有的 26 个条目全部是「几何 bbox 四边各放 2%」，
 * 用 20 个形状没变过的条目反算过（例如 baidu：bbox 高 1.3292 → viewBox 1.382）。
 * 不放这两格空隙，圆形与斜笔画压到边缘会被裁掉一条。
 *
 * 用法：
 *   node tools/sync-brand-marks.mjs --source <dsh-claude-style/lib/client.js>          # 只报告差异
 *   node tools/sync-brand-marks.mjs --source <…> --write                              # 写回 json
 *   node tools/sync-brand-marks.mjs --check                                           # 守卫用：json 与来源一致
 *
 * `--check` 读的是同目录下 `tools/brand-marks-source.json` 这份来源快照；没有快照时跳过。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const SRC = join(repo, 'app', 'src', 'brand-marks.json');
/** 来源快照：跑同步时把上游 lockup 存进来，守卫据此离线比对。 */
const SNAPSHOT = join(here, 'brand-marks-source.json');

/** 上游换过键名但仓库沿用的键：仓库键 → 上游键。 */
export const UPSTREAM_ALIAS = { xai: 'grok' };

/** 几何 bbox 四边各外扩的比例。与既有条目一致，见文件头。 */
export const VIEWBOX_PAD = 0.02;

/** viewBox 明显不像单个 mark（比 1 个字形高很多）时判为测量不可信，保留仓库旧图。 */
const SANE = { minW: 0.2, maxW: 2.6, minH: 0.2, maxH: 1.7 };

const IDENT = [1, 0, 0, 1, 0, 0];

export function multiply(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

/** lockup 里只出现 translate / scale / matrix 三种变换。 */
export function parseTransform(text) {
  let m = IDENT;
  const re = /(translate|scale|matrix)\(([^)]+)\)/g;
  let hit;
  while ((hit = re.exec(text))) {
    const args = hit[2].trim().split(/[\s,]+/).map(Number);
    if (hit[1] === 'translate') m = multiply(m, [1, 0, 0, 1, args[0] || 0, args[1] || 0]);
    else if (hit[1] === 'scale') m = multiply(m, [args[0], 0, 0, args.length > 1 ? args[1] : args[0], 0, 0]);
    else m = multiply(m, args.slice(0, 6));
  }
  return m;
}

/** 取 mark 那段 `<g>`：两个类名变体（彩色 / 单色）都要认。 */
export function markGroup(svg) {
  const hit = svg.match(/<g class="(?:dsh-combine-mark-mono )?dsh-combine-mark-color"/);
  if (!hit) return null;
  const open = hit.index;
  let depth = 0;
  for (let i = open; i < svg.length; i++) {
    if (svg.startsWith('</g>', i)) {
      depth--;
      i += 3;
      if (depth === 0) return svg.slice(open, i + 1);
    } else if (svg.startsWith('<g', i) && (svg[i + 2] === ' ' || svg[i + 2] === '>')) {
      depth++;
      i += 2;
    }
  }
  return null;
}

/** mark 里每条 path 的 d 与累计矩阵（从 mark 根往下）。 */
export function collectPaths(mark) {
  const out = [];
  const tagRe = /<(\/?)(g|path)\b([^>]*)>/g;
  const stack = [IDENT];
  let hit;
  while ((hit = tagRe.exec(mark))) {
    const closing = hit[1] === '/';
    if (hit[2] === 'g') {
      if (closing) { if (stack.length > 1) stack.pop(); continue; }
      const t = /transform="([^"]*)"/.exec(hit[3]);
      stack.push(multiply(stack[stack.length - 1], t ? parseTransform(t[1]) : IDENT));
    } else if (!closing) {
      const d = /d="([^"]*)"/.exec(hit[3]);
      if (d) out.push({ d: d[1], m: stack[stack.length - 1] });
    }
  }
  return out;
}

const NUMBER_RE = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

/** 弧线转三次贝塞尔：每段不超过 90°，端点误差在 3 位小数内。 */
function arcToCubics(x0, y0, rx, ry, phi, large, sweep, x, y) {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (rx === 0 || ry === 0) return [[x0, y0, x, y, x, y]];
  const rad = (phi * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = (x0 - x) / 2;
  const dy = (y0 - y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }
  const sign = large === sweep ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const co = den === 0 ? 0 : sign * Math.sqrt(Math.max(0, num / den));
  const cx1 = (co * rx * y1) / ry;
  const cy1 = (-co * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (x0 + x) / 2;
  const cy = sin * cx1 + cos * cy1 + (y0 + y) / 2;
  const angle = (ux, uy, vx, vy) => {
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (len === 0) return 0;
    const cosv = Math.min(1, Math.max(-1, (ux * vx + uy * vy) / len));
    let a = Math.acos(cosv);
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const theta1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dtheta = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && dtheta > 0) dtheta -= 2 * Math.PI;
  if (sweep && dtheta < 0) dtheta += 2 * Math.PI;
  const segs = Math.max(1, Math.ceil(Math.abs(dtheta) / (Math.PI / 2)));
  const delta = dtheta / segs;
  const k = (4 / 3) * Math.tan(delta / 4);
  const out = [];
  let px = x0;
  let py = y0;
  let t = theta1;
  for (let i = 0; i < segs; i++) {
    const a0 = t;
    const a1 = t + delta;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    out.push([
      px, py,
      cx + cos * rx * (c0 - k * s0) - sin * ry * (s0 + k * c0),
      cy + sin * rx * (c0 - k * s0) + cos * ry * (s0 + k * c0),
      cx + cos * rx * (c1 + k * s1) - sin * ry * (s1 - k * c1),
      cy + sin * rx * (c1 + k * s1) + cos * ry * (s1 - k * c1),
      cx + cos * rx * c1 - sin * ry * s1,
      cy + sin * rx * c1 + cos * ry * s1,
    ]);
    px = out[out.length - 1][6];
    py = out[out.length - 1][7];
    t = a1;
  }
  return out;
}

/** 弧线标志位不带分隔符（`0 01-.1-.2` 这种写法），所以按字符流读，不能先切 token。 */
function scanner(text) {
  let i = 0;
  const sep = () => {
    while (i < text.length && /[\s,]/.test(text[i])) i++;
  };
  return {
    get done() {
      sep();
      return i >= text.length;
    },
    peek() {
      sep();
      return text[i];
    },
    take() {
      sep();
      return text[i++];
    },
    flag() {
      sep();
      const c = text[i++];
      return c === '1' ? 1 : 0;
    },
    number() {
      sep();
      const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i));
      if (!m) { i++; return NaN; }
      i += m[0].length;
      return Number(m[0]);
    },
    get pos() { return i; },
    seek(n) { i = n; },
  };
}

/** d 字符串 → 已应用矩阵的线段集合（L 直线 / C 三次贝塞尔）。 */
export function segments(d, matrix) {
  const sc = scanner(d);
  const apply = (x, y) => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];
  const out = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let cmd = null;
  let prevCubic = null;
  let prevQuad = null;

  const pushLine = (x, y) => {
    out.push({ type: 'L', p: [...apply(cx, cy), ...apply(x, y)] });
    cx = x; cy = y;
    prevCubic = prevQuad = null;
  };
  const pushCubic = (x1, y1, x2, y2, x, y) => {
    out.push({ type: 'C', p: [...apply(cx, cy), ...apply(x1, y1), ...apply(x2, y2), ...apply(x, y)] });
    cx = x; cy = y;
  };
  const quadratic = (x1, y1, x, y) => {
    pushCubic(cx + (2 / 3) * (x1 - cx), cy + (2 / 3) * (y1 - cy), x + (2 / 3) * (x1 - x), y + (2 / 3) * (y1 - y), x, y);
    prevQuad = [x1, y1];
    prevCubic = null;
  };

  const argsOf = (upper) => ({
    M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0,
  })[upper];

  while (!sc.done) {
    const c = sc.peek();
    if (/[A-Za-z]/.test(c)) {
      cmd = sc.take();
    } else if (cmd === 'M') {
      cmd = 'L';
    } else if (cmd === 'm') {
      cmd = 'l';
    }
    if (!cmd) break;
    const upper = cmd.toUpperCase();
    if (argsOf(upper) === undefined) break;
    if (upper === 'Z') {
      out.push({ type: 'L', p: [...apply(cx, cy), ...apply(sx, sy)] });
      cx = sx; cy = sy;
      prevCubic = prevQuad = null;
      continue;
    }
    const rel = cmd === cmd.toLowerCase();
    do {
      if (upper === 'A') {
        const rx = sc.number();
        const ry = sc.number();
        const rot = sc.number();
        const large = sc.flag();
        const sweep = sc.flag();
        let x = sc.number();
        let y = sc.number();
        if (!Number.isFinite(x) || !Number.isFinite(y)) { cx = NaN; break; }
        if (rel) { x += cx; y += cy; }
        for (const seg of arcToCubics(cx, cy, rx, ry, rot, large, sweep, x, y)) {
          out.push({ type: 'C', p: [...apply(seg[0], seg[1]), ...apply(seg[2], seg[3]), ...apply(seg[4], seg[5]), ...apply(seg[6], seg[7])] });
        }
        cx = x; cy = y;
        prevCubic = prevQuad = null;
        continue;
      }
      let x = 0;
      let y = 0;
      switch (upper) {
        case 'M': x = sc.number(); y = sc.number(); if (rel) { x += cx; y += cy; } cx = x; cy = y; sx = x; sy = y; prevCubic = prevQuad = null; break;
        case 'L': x = sc.number(); y = sc.number(); if (rel) { x += cx; y += cy; } pushLine(x, y); break;
        case 'H': x = sc.number(); if (rel) x += cx; pushLine(x, cy); break;
        case 'V': y = sc.number(); if (rel) y += cy; pushLine(cx, y); break;
        case 'C': {
          let x1 = sc.number(); let y1 = sc.number();
          let x2 = sc.number(); let y2 = sc.number();
          x = sc.number(); y = sc.number();
          if (rel) { x1 += cx; y1 += cy; x2 += cx; y2 += cy; x += cx; y += cy; }
          pushCubic(x1, y1, x2, y2, x, y);
          prevCubic = [x2, y2];
          break;
        }
        case 'S': {
          let x2 = sc.number(); let y2 = sc.number();
          x = sc.number(); y = sc.number();
          if (rel) { x2 += cx; y2 += cy; x += cx; y += cy; }
          const [qx, qy] = prevCubic || [cx, cy];
          pushCubic(2 * cx - qx, 2 * cy - qy, x2, y2, x, y);
          prevCubic = [x2, y2];
          break;
        }
        case 'Q': {
          let x1 = sc.number(); let y1 = sc.number();
          x = sc.number(); y = sc.number();
          if (rel) { x1 += cx; y1 += cy; x += cx; y += cy; }
          quadratic(x1, y1, x, y);
          break;
        }
        case 'T': {
          x = sc.number(); y = sc.number();
          if (rel) { x += cx; y += cy; }
          const [qx, qy] = prevQuad || [cx, cy];
          quadratic(2 * cx - qx, 2 * cy - qy, x, y);
          break;
        }
        default: break;
      }
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) break;
    } while (!sc.done && !/[A-Za-z]/.test(sc.peek()));
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) break;
  }
  return out;
}

/** 三次贝塞尔在 [0,1] 上的极值点：端点 + 导数为零处。 */
export function cubicExtrema(p0, p1, p2, p3) {
  const values = [p0, p3];
  const at = (t) => {
    const u = 1 - t;
    return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
  };
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) {
      const t = -c / b;
      if (t > 0 && t < 1) values.push(at(t));
    }
    return values;
  }
  const disc = b * b - 4 * a * c;
  if (disc < 0) return values;
  const root = Math.sqrt(disc);
  for (const t of [(-b + root) / (2 * a), (-b - root) / (2 * a)]) {
    if (t > 0 && t < 1) values.push(at(t));
  }
  return values;
}

/** 线段集合的几何包围盒 [x, y, w, h]。 */
export function geometryBox(segs) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of segs) {
    if (s.type === 'L') {
      minX = Math.min(minX, s.p[0], s.p[2]);
      maxX = Math.max(maxX, s.p[0], s.p[2]);
      minY = Math.min(minY, s.p[1], s.p[3]);
      maxY = Math.max(maxY, s.p[1], s.p[3]);
    } else {
      for (const x of cubicExtrema(s.p[0], s.p[2], s.p[4], s.p[6])) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
      for (const y of cubicExtrema(s.p[1], s.p[3], s.p[5], s.p[7])) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    }
  }
  if (!Number.isFinite(minX)) return null;
  return [minX, minY, maxX - minX, maxY - minY];
}

const round3 = (v) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
};

/** 几何 bbox → viewBox：四边各放 2%。 */
export function paddedViewBox(box) {
  const [x, y, w, h] = box;
  const padW = w * VIEWBOX_PAD;
  const padH = h * VIEWBOX_PAD;
  return [round3(x - padW), round3(y - padH), round3(w + padW * 2), round3(h + padH * 2)];
}

/** 一个 mark 的 bbox（不夹 padding）。测不出返回 null。 */
export function markBox(mark) {
  const segs = collectPaths(mark).flatMap(({ d, m }) => segments(d, m));
  return geometryBox(segs);
}

/** 从 client.js 文本里抽 `{品牌: lockup svg}`。 */
export function parseSource(text) {
  const out = {};
  // 只看带 data-combine-word 的 lockup：同一个包里还有别的 svg 映射（插图、皮肤图标），
  // 按 key + '<svg' 通吃会把它们也当品牌。
  const re = /([a-z][a-z0-9]{1,24}):'(<svg[\s\S]*?)'(?=[,}])/g;
  let hit;
  while ((hit = re.exec(text))) {
    // 只认 lockup：插图的 svg 也有 <svg ...>，但它们没有 data-combine-word。
    if (hit[2].includes('data-combine-word')) out[hit[1]] = hit[2];
  }
  return out;
}

/**
 * 上游 lockup → 仓库条目：mark 原样保留，viewBox 按 bbox + 2% 算。
 *
 * svg 带上 lockup 里 mark 前面的 `<defs>`（渐变、clipPath）：Kotlin 生成器靠它把
 * `fill="url(#…)"` 折成首停色，丢了这段渐变品牌会画成黑块。
 */
export function entryOf(svg) {
  const hit = svg.match(/<g class="(?:dsh-combine-mark-mono )?dsh-combine-mark-color"/);
  if (!hit) return null;
  const mark = markGroup(svg);
  if (!mark) return null;
  const inner = svg.indexOf('>', svg.indexOf('<svg')) + 1;
  const prefix = inner > 0 && hit.index > inner ? svg.slice(inner, hit.index) : '';
  const box = markBox(mark);
  if (!box) return null;
  const word = (/data-combine-word="([^"]*)"/.exec(svg) || [])[1] || '';
  return { word, svg: prefix + mark, viewBox: paddedViewBox(box) };
}

/** 把上游 entries 合进仓库 json：形状没变的不动，变了或新增的替换，量不准的保留旧图。 */
export function mergeMarks(current, upstream) {
  const next = {};
  const report = { added: [], updated: [], kept: [], skipped: [] };
  const used = new Set();

  for (const [key, old] of Object.entries(current)) {
    const upstreamKey = UPSTREAM_ALIAS[key] || key;
    const svg = upstream[upstreamKey];
    if (!svg) {
      next[key] = old;
      report.kept.push(`${key}(上游没有)`);
      continue;
    }
    used.add(upstreamKey);
    const fresh = entryOf(svg);
    if (!fresh) {
      next[key] = old;
      report.skipped.push(`${key}(没取到 mark)`);
      continue;
    }
    const [w, h] = fresh.viewBox.slice(2);
    if (w < SANE.minW || w > SANE.maxW || h < SANE.minH || h > SANE.maxH) {
      next[key] = old;
      report.skipped.push(`${key}(bbox ${w}×${h} 不像单个 mark)`);
      continue;
    }
    if (fresh.svg === old.svg) {
      next[key] = old;
      report.kept.push(key);
      continue;
    }
    next[key] = fresh;
    report.updated.push(key);
  }

  for (const [key, svg] of Object.entries(upstream)) {
    if (used.has(key)) continue;
    if (Object.values(UPSTREAM_ALIAS).includes(key)) continue;
    const fresh = entryOf(svg);
    if (!fresh) {
      report.skipped.push(`${key}(没取到 mark)`);
      continue;
    }
    const [w, h] = fresh.viewBox.slice(2);
    if (w < SANE.minW || w > SANE.maxW || h < SANE.minH || h > SANE.maxH) {
      report.skipped.push(`${key}(bbox ${w}×${h} 不像单个 mark)`);
      continue;
    }
    next[key] = fresh;
    report.added.push(key);
  }
  return { next, report };
}

function main() {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const valueOf = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : null;
  };

  const current = JSON.parse(readFileSync(SRC, 'utf8'));

  if (flag('--check')) {
    if (!existsSync(SNAPSHOT)) {
      console.log('[brand-marks] 没有来源快照 tools/brand-marks-source.json，跳过同步校验');
      process.exit(0);
    }
    const upstream = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
    const { next, report } = mergeMarks(current, upstream);
    const drift = Object.keys(next).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(current[k]));
    if (drift.length) {
      console.error(`[brand-marks] json 与来源快照不一致：${drift.join(', ')}。重跑 node tools/sync-brand-marks.mjs --write`);
      process.exit(1);
    }
    console.log(`[brand-marks] 与来源快照一致（${Object.keys(current).length} 个品牌）`);
    process.exit(0);
  }

  const source = valueOf('--source');
  if (!source) {
    console.error('用法：node tools/sync-brand-marks.mjs --source <dsh-claude-style/lib/client.js> [--write]');
    process.exit(2);
  }
  const text = readFileSync(source, 'utf8');
  const upstream = parseSource(text);
  if (!Object.keys(upstream).length) {
    console.error(`[brand-marks] ${source} 里没找到品牌 lockup`);
    process.exit(1);
  }
  const { next, report } = mergeMarks(current, upstream);
  console.log(`[brand-marks] 上游 ${Object.keys(upstream).length} 个品牌，仓库 ${Object.keys(current).length} 个`);
  console.log(`  新增：${report.added.join(' ') || '无'}`);
  console.log(`  更新：${report.updated.join(' ') || '无'}`);
  console.log(`  保留：${report.kept.length} 个（形状与上游一致或上游没有）`);
  if (report.skipped.length) console.log(`  跳过：${report.skipped.join(' ')}`);
  if (flag('--write')) {
    writeFileSync(SRC, JSON.stringify(next, null, 2) + '\n');
    writeFileSync(SNAPSHOT, JSON.stringify(upstream, null, 0));
    console.log(`[brand-marks] 已写 ${SRC}，快照 ${SNAPSHOT}`);
    console.log('[brand-marks] 接着跑 node tools/android-brand-marks.mjs 重新生成 BrandMarks.kt');
  }
}

// 直接跑才走 CLI；被测试 import 时只导出纯函数。
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
