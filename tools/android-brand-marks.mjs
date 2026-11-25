#!/usr/bin/env node
/**
 * 把 app/src/brand-marks.json 转成安卓原生壳要用的 Kotlin 常量。
 *
 * 为什么是代码生成而不是运行时解析 SVG：这批 mark 是网页端（0.3.85 的
 * REMOTE_FACADE_JS）用的同一份数据，形状是「一层 translate/scale 的 <g> 包着若干
 * <path d>」。安卓上要显示它就两种做法：
 *
 *   1. 运行时塞个 WebView / 自己写一套 SVG 解析器 —— 为了 12dp 的小图标太重；
 *   2. 构建时把 path 数据原样搬进 Kotlin，运行时交给 androidx 的 PathParser。
 *
 * 走第 2 条。path 的 d 字符串一个字都不改，只把「外层 transform + viewBox 适配」
 * 折成一个 Matrix 在画的时候套上去，所以网页和 App 里是同一副形状。
 *
 * 三处无法 1:1 的降级，都会在输出里留注释：
 *   - 渐变（linearGradient）：取第一个 <stop> 的颜色。12dp 上看不出渐变，
 *     硬做 G 级 shader 反而要按 viewBox 换算坐标，容易错。
 *   - <mask>：忽略蒙版，直接画内容。nova 会多出本该被裁掉的边角。
 *   - <clipPath> 与 <rect>：只在 crops 里出现（用于裁掉溢出到相邻图标的笔画），
 *     viewBox 已经按裁剪后的范围给过了，所以忽略。
 *
 * 用法：node tools/android-brand-marks.mjs [--check]
 *   --check 只比对不写盘，供守卫测试用。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const SRC = join(repo, 'app', 'src', 'brand-marks.json');
const DST = join(repo, 'app', 'src-tauri', 'android', 'native', 'BrandMarks.kt');

/** 从 `fill="#RRGGBB"` / `fill="url(#id)"` / `fill="currentColor"` 求出实际颜色。 */
function resolveFill(raw, gradients) {
  const v = (raw || '').trim();
  if (v.startsWith('url(')) {
    const id = v.replace(/^url\(#?/, '').replace(/\)$/, '');
    const stops = gradients.get(id);
    // 渐变只认首停：12dp 上渐变与首色肉眼无差，硬做 shader 还得按 viewBox 换算坐标。
    if (stops && stops.length) return { color: stops[0].color, alpha: stops[0].alpha, from: 'gradient' };
    return { color: '#000000', alpha: 1, from: 'missing-gradient' };
  }
  if (v === 'currentColor') return { color: 'currentColor', alpha: 1, from: 'current' };
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return { color: v, alpha: 1, from: 'literal' };
  if (/^#[0-9a-fA-F]{3}$/.test(v)) {
    const h = v.slice(1);
    return { color: `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`, alpha: 1, from: 'literal' };
  }
  if (v === 'none' || v === '') return null;
  return { color: '#000000', alpha: 1, from: 'unknown' };
}

/** 收集 defs 里的 linearGradient：id → 首停颜色（带 stop-opacity）。 */
function readGradients(svg) {
  const out = new Map();
  const re = /<linearGradient\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/linearGradient>/g;
  let m;
  while ((m = re.exec(svg)) !== null) {
    const stops = [];
    const stopRe = /<stop\b([^>]*)\/?>/g;
    let s;
    while ((s = stopRe.exec(m[2])) !== null) {
      const attrs = s[1];
      const color = (attrs.match(/stop-color="([^"]+)"/) || [])[1] || '#000000';
      const op = (attrs.match(/stop-opacity="([^"]+)"/) || [])[1];
      stops.push({ color, alpha: op === undefined ? 1 : Number(op) });
    }
    out.set(m[1], stops);
  }
  return out;
}

/** `<circle>` 折成 path：两段半圆弧，交给 PathParser 一起描。 */
function circleToPath(attrs) {
  const num = (name) => Number((attrs.match(new RegExp(`${name}="([^"]+)"`)) || [])[1]);
  const cx = num('cx') || 0;
  const cy = num('cy') || 0;
  const r = num('r') || 0;
  if (!r) return null;
  const f = (n) => Number(n.toFixed(4));
  return `M${f(cx - r)},${f(cy)}a${r},${r} 0 1,0 ${f(2 * r)},0a${r},${r} 0 1,0 ${f(-2 * r)},0z`;
}

/** 每条 SVG path 命令的参数个数。A/a 的 7 个里有 2 个是被特批的「单个数字」。 */
const ARITY = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

/**
 * 把 path 的 `d` 规范化，并校验参数个数。
 *
 * 为什么必须做：SVG 允许把弧的两个标志位紧凑写成 `A6.188 6.188 0 0112.12 12.28`
 * —— `0` 后紧跟 `1` 再紧跟 `12.12`，解析器要按「标志是单个字符」逐字读。浏览器的
 * SVG 解析器懂这个，但 **androidx 的 PathParser 按通用数字规则切**，会把 `0112.12`
 * 当成一个数、参数少一个，最后 `ArrayIndexOutOfBoundsException: length=5; index=5`，
 * 表现为「一点抽屉就崩」。在这里按规范切开，App 里就不会再遇到这种写法；
 * 参数个数对不上也当场报错，而不是把坏数据写进 Kotlin。
 */
function normalizePath(d, brand) {
  const src = String(d);
  const out = [];
  let i = 0;
  let cmd = '';
  let filled = 0;
  /** A/a 里第 4、5 个参数（0-based 3、4）是标志位，只能是单个 0/1。 */
  const isFlag = (c, idx) => (c.toLowerCase() === 'a') && (idx === 3 || idx === 4);

  const readNumber = () => {
    const start = i;
    if (src[i] === '+' || src[i] === '-') i += 1;
    let digits = false;
    while (i < src.length && /[0-9]/.test(src[i])) { i += 1; digits = true; }
    if (src[i] === '.') {
      i += 1;
      while (i < src.length && /[0-9]/.test(src[i])) { i += 1; digits = true; }
    }
    if (!digits) throw new Error(`${brand} 的 path 在 ${src.slice(Math.max(0, start - 30), start + 20)} 处读不到数字`);
    if (src[i] === 'e' || src[i] === 'E') {
      i += 1;
      if (src[i] === '+' || src[i] === '-') i += 1;
      while (i < src.length && /[0-9]/.test(src[i])) i += 1;
    }
    return src.slice(start, i);
  };

  while (i < src.length) {
    const ch = src[i];
    if (/[\s,]/.test(ch)) { i += 1; continue; }
    if (/[A-Za-z]/.test(ch)) {
      if (ARITY[ch.toLowerCase()] === undefined) throw new Error(`${brand} 的 path 有没见过的命令 ${ch}`);
      cmd = ch;
      filled = 0;
      out.push(ch);
      i += 1;
      continue;
    }
    if (!cmd) throw new Error(`${brand} 的 path 以数字开头：${src.slice(0, 40)}`);

    const arity = ARITY[cmd.toLowerCase()];
    // 参数读满就隐式重复上一条命令（m 之后的重复是 l，这是 SVG 的规定）。
    if (filled >= arity) {
      if (cmd === 'm') cmd = 'l';
      else if (cmd === 'M') cmd = 'L';
      filled = 0;
      out.push(cmd);
    }
    if (isFlag(cmd, filled)) {
      if (ch !== '0' && ch !== '1') throw new Error(`${brand} 的 path 弧标志位不是 0/1：${ch}`);
      out.push(ch);
      i += 1;
      filled += 1;
      continue;
    }
    out.push(readNumber());
    filled += 1;
  }
  return out.join(' ');
}

/**
 * 把一层 `translate(x y) scale(s)` 记成三个数字。
 * 这份数据里没有 rotate / matrix，遇到别的就报错——静默兜底会让图标整体错位。
 */
function readTransform(svg) {
  const m = svg.match(/transform="([^"]+)"/);
  if (!m) return { tx: 0, ty: 0, scale: 1 };
  const t = m[1];
  const tr = t.match(/translate\(\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s*\)/);
  const sc = t.match(/scale\(\s*(-?[\d.]+)\s*\)/);
  const unknown = t.replace(/translate\([^)]*\)/g, '').replace(/scale\([^)]*\)/g, '').trim();
  if (unknown !== '') throw new Error(`brand-marks.json 出现了没读懂的外层 transform：${t}`);
  return {
    tx: tr ? Number(tr[1]) : 0,
    ty: tr ? Number(tr[2]) : 0,
    scale: sc ? Number(sc[1]) : 1,
  };
}

/**
 * 一个品牌 → 若干「一条 path + 一个颜色」。
 * 顺序就是文档顺序：后者叠在前者上（gemini 那四层就是这么叠出来的）。
 */
function convertBrand(name, entry) {
  const svg = entry.svg || '';
  const gradients = readGradients(svg);
  const tf = readTransform(svg);
  const layers = [];
  let downgraded = new Set();

  // 顺序扫一遍：<g> 的 fill 要往下继承（celestoai 的 path 自己不写 fill，
  // 颜色在外层 `<g fill="#000">` 上），所以维护一个栈，遇到 <path>/<circle>
  // 时取栈顶最近的一个 fill。
  const tagRe = /<(\/?)(g|circle|path)\b([^>]*)>/g;
  const fillStack = [];
  let m;
  while ((m = tagRe.exec(svg)) !== null) {
    const closing = m[1] === '/';
    const tag = m[2];
    const attrs = m[3] || '';
    if (tag === 'g') {
      if (closing) fillStack.pop();
      else fillStack.push((attrs.match(/\bfill="([^"]+)"/) || [])[1]);
      continue;
    }
    if (closing) continue;
    const isCircle = tag === 'circle';
    const d = isCircle ? circleToPath(attrs) : (attrs.match(/\bd="([^"]*)"/) || [])[1];
    if (!d) continue;
    // 自身的 fill 优先，没有再往上找最近一个声明。
    let raw = (attrs.match(/\bfill="([^"]+)"/) || [])[1];
    if (raw === undefined) {
      for (let i = fillStack.length - 1; i >= 0; i -= 1) {
        if (fillStack[i] !== undefined) {
          raw = fillStack[i];
          break;
        }
      }
    }
    const fill = resolveFill(raw, gradients);
    if (!fill) continue;
    if (fill.from === 'gradient') downgraded.add('gradient');
    if (fill.from === 'missing-gradient') downgraded.add('missing-gradient');
    // 紧凑写法的弧标志位必须在这里切开：androidx 的 PathParser 不认 `0112.12`，
    // 会让 App 一点抽屉就崩在 ArrayIndexOutOfBoundsException 上。
    layers.push({ d: normalizePath(d, name), color: fill.color, alpha: fill.alpha });
  }

  if (svg.includes('<mask')) downgraded.add('mask');
  if (!layers.length) throw new Error(`brand-marks.json 里的 ${name} 没能抽出任何 path`);

  return {
    word: entry.word || '',
    viewBox: entry.viewBox,
    tx: tf.tx,
    ty: tf.ty,
    scale: tf.scale,
    layers,
    downgraded: [...downgraded],
  };
}

function toKotlin(brands) {
  const lines = [];
  lines.push('package com.yekz.dshpocket.native');
  lines.push('');
  lines.push('// 本文件由 tools/android-brand-marks.mjs 从 app/src/brand-marks.json 生成，禁止手改。');
  lines.push('// 改了 brand-marks.json 之后跑 `node tools/android-brand-marks.mjs` 重新生成；');
  lines.push('// test/guards/brand-marks.test.js 会在两者不一致时报红。');
  lines.push('');
  lines.push('/**');
  lines.push(' * 抽屉会话行上的模型品牌图标（12dp）。');
  lines.push(' *');
  lines.push(' * 数据与网页端同一份：0.3.85 的 REMOTE_FACADE_JS 把 brand-marks.json 内联进页面，');
  lines.push(' * 用 <svg> 画；原生壳拿不到 DOM，所以把 path 数据搬过来，用 androidx 的 PathParser 描。');
  lines.push(' * 形状 1:1，颜色上有一处已知降级：[BrandMark.layers] 里标了 `gradient` 的品牌用首停色');
  lines.push(' * 平涂，12dp 上肉眼无差。');
  lines.push(' */');
  lines.push('object BrandMarks {');
  lines.push('');
  lines.push('  /** 一条 path 加一个颜色。`currentColor` 表示跟着主题墨色走（openai / tencent 的描边层）。 */');
  lines.push('  data class Layer(val path: String, val color: String, val alpha: Float = 1f)');
  lines.push('');
  lines.push('  data class Mark(');
  lines.push('    val word: String,');
  lines.push('    /** SVG 的 viewBox：x, y, w, h。绘制前按它把图形居中缩放到目标尺寸。 */');
  lines.push('    val viewBox: FloatArray,');
  lines.push('    /** 数据自带的外层 translate + scale，先于 viewBox 适配作用在 path 上。 */');
  lines.push('    val tx: Float,');
  lines.push('    val ty: Float,');
  lines.push('    val scale: Float,');
  lines.push('    val layers: List<Layer>,');
  lines.push('  )');
  lines.push('');

  const names = Object.keys(brands).sort();
  lines.push('  private val ALL: Map<String, Mark> = mapOf(');
  for (const name of names) {
    const b = brands[name];
    lines.push(`    "${name}" to Mark(`);
    lines.push(`      word = ${JSON.stringify(b.word)},`);
    lines.push(`      viewBox = floatArrayOf(${b.viewBox.map((n) => `${n}f`).join(', ')}),`);
    lines.push(`      tx = ${b.tx}f,`);
    lines.push(`      ty = ${b.ty}f,`);
    lines.push(`      scale = ${b.scale}f,`);
    if (b.downgraded.length) {
      lines.push(`      // 降级：${b.downgraded.join(' / ')}`);
    }
    lines.push('      layers = listOf(');
    for (const layer of b.layers) {
      lines.push(`        Layer(${JSON.stringify(layer.d)}, ${JSON.stringify(layer.color)}, ${layer.alpha}f),`);
    }
    lines.push('      ),');
    lines.push('    ),');
  }
  lines.push('  )');
  lines.push('');
  lines.push('  /**');
  lines.push('   * 按品牌键取 mark。取不到返回 null，调用方退回首字母方块。');
  lines.push('   *');
  lines.push('   * 键必须与 brand-marks.json 完全一致（`claude` 不是 `anthropic`、`gemini` 不是 `google`），');
  lines.push('   * 归一化由 [canonical] 负责。');
  lines.push('   */');
  lines.push('  fun get(brand: String): Mark? = ALL[canonical(brand)]');
  lines.push('');
  lines.push(`  /** 品牌键归一化：模型 provider 里的写法五花八门，落到这 ${Object.keys(brands).length} 个键上。 */`);
  lines.push('  fun canonical(brand: String): String {');
  lines.push('    val b = brand.trim().lowercase()');
  lines.push('    if (b.isEmpty()) return ""');
  lines.push('    return when {');
  lines.push('      ALL.containsKey(b) -> b');
  lines.push('      b.contains("claude") || b.contains("anthropic") -> "claude"');
  lines.push('      b.contains("gemini") || b.contains("google") || b.contains("palm") -> "gemini"');
  lines.push('      b.contains("gemma") -> "gemma"');
  lines.push('      b.contains("openai") || b.contains("gpt") || b == "o1" || b == "o3" -> "openai"');
  lines.push('      b.contains("deepseek") -> "deepseek"');
  lines.push('      b.contains("qwen") || b.contains("dashscope") || b.contains("aliyun") -> "qwen"');
  lines.push('      b.contains("glm") || b.contains("zhipu") || b.contains("zai") -> "zai"');
  lines.push('      b.contains("kimi") || b.contains("moonshot") -> "kimi"');
  lines.push('      b.contains("grok") || b.contains("xai") -> "xai"');
  lines.push('      b.contains("hunyuan") || b.contains("tencent") -> "tencent"');
  lines.push('      b.contains("doubao") || b.contains("volc") || b.contains("bytedance") -> "bytedance"');
  lines.push('      b.contains("ernie") || b.contains("baidu") -> "baidu"');
  lines.push('      b.contains("minimax") || b.contains("abab") -> "minimax"');
  lines.push('      b.contains("step") -> "stepfun"');
  lines.push('      b.contains("mimo") || b.contains("xiaomi") -> "xiaomimimo"');
  lines.push('      b.contains("llama") || b.contains("meta") -> "meta"');
  lines.push('      b.contains("mistral") || b.contains("magistral") || b.contains("codestral") -> "mistral"');
  lines.push('      b.contains("sonar") || b.contains("perplexity") -> "perplexity"');
  lines.push('      b.contains("nano") -> "nanobanana"');
  lines.push('      b.contains("longcat") -> "longcat"');
  lines.push('      b.contains("cohere") || b.contains("command") || b.contains("north") -> "cohere"');
  lines.push('      b.contains("nova") -> "nova"');
  lines.push('      b.contains("beam") || b.contains("reflection") -> "reflection"');
  lines.push('      b.contains("mercury") || b.contains("inception") -> "inception"');
  lines.push('      b.contains("celesto") -> "celestoai"');
  lines.push('      b.contains("azure") -> "azure"');
  lines.push('      b.contains("sensenova") || b.contains("sense nova") -> "sensenova"');
  lines.push('      b.contains("thinkingmachines") || b.contains("thinking machines") -> "thinkingmachines"');
  lines.push('      b.contains("upstage") || b.contains("solar") -> "upstage"');
  lines.push('      b.contains("nvidia") || b.contains("nemotron") -> "nvidia"');
  lines.push('      b.contains("microsoft") || b.contains("phi-") || b.contains("phi ") -> "microsoft"');
  lines.push('      b.contains("huawei") || b.contains("pangu") -> "huawei"');
  lines.push('      b.contains("granite") || b.contains("ibm") -> "ibm"');
  lines.push('      b.contains("liquid") || b.contains("lfm") -> "liquid"');
  lines.push('      b.contains("sakana") -> "sakana"');
  lines.push('      b.contains("apodex") -> "apodex"');
  lines.push('      b.contains("kwaikat") -> "kwaikat"');
  lines.push('      b.contains("motif") -> "motif"');
  lines.push('      b.contains("spark") -> "spark"');
  lines.push('      b.contains("ling") -> "ling"');
  lines.push('      else -> ""');
  lines.push('    }');
  lines.push('  }');
  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

function build() {
  const raw = JSON.parse(readFileSync(SRC, 'utf8'));
  const brands = {};
  for (const [name, entry] of Object.entries(raw)) brands[name] = convertBrand(name, entry);
  return { brands, kotlin: toKotlin(brands) };
}

const check = process.argv.includes('--check');
const { brands, kotlin } = build();
const count = Object.keys(brands).length;

if (check) {
  let current = '';
  try {
    current = readFileSync(DST, 'utf8');
  } catch {
    console.error('[brand-marks] BrandMarks.kt 不存在，先跑 node tools/android-brand-marks.mjs');
    process.exit(1);
  }
  if (current !== kotlin) {
    console.error('[brand-marks] BrandMarks.kt 与 brand-marks.json 不一致，重跑 node tools/android-brand-marks.mjs');
    process.exit(1);
  }
  console.log(`[brand-marks] ${count} 个品牌，产物一致`);
} else {
  writeFileSync(DST, kotlin);
  console.log(`[brand-marks] 已写 ${DST}（${count} 个品牌，${kotlin.length} 字节）`);
}
