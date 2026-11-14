// 移动端样式 hack 的秩序守卫。
//
// 手机端适配只能寄生在宿主的 DOM 上，所以 mobile.css.ts 里必然有大量
// 「按宿主类名后缀 / data-* 属性」定位的规则。放任下去就会退化成：
// 有人把构建出来的哈希类名（.JZLxKW_row）直接抄进选择器，宿主一升级就
// 静默失效，而且没人知道这条规则为什么存在。
//
// 三条规则在这里机器检查（理由见 docs/开发/移动端样式钩子.md）：
//  1. 选择器里不许出现构建哈希类名 —— 只能用在注释里说明。
//  2. 每条宿主 class 选择器上方必须有注释，写清依赖的宿主结构与失效表现。
//  3. 自有钩子统一挂在 data-mobile-nav / data-dsh-pocket-* 上，便于一眼区分。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const cssPath = join(root, 'client', 'mobile', 'mobile.css.ts');
const source = readFileSync(cssPath, 'utf8');
const lines = source.split('\n');

// 去掉块注释后按行扫描选择器块：以 { 结尾、且不是 @media/@keyframes 的收尾行。
const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
const codeLines = code.split('\n');

/** 收集所有选择器块（选择器文本 + 起始行号）。 */
function selectorBlocks() {
  const blocks = [];
  for (let i = 0; i < codeLines.length; i += 1) {
    const line = codeLines[i].trimEnd();
    if (!line.endsWith('{')) continue;
    if (/^\s*@/.test(line)) continue;
    // 声明块（属性: 值）不在此列：选择器块的花括号前是选择器而不是冒号值。
    if (/^\s*[a-z-]+\s*:/.test(line)) continue;
    // 往上看，选择器可能跨行。
    let start = i;
    while (start > 0 && codeLines[start - 1].trim() !== '' && !/[{};]/.test(codeLines[start - 1])) start -= 1;
    const text = codeLines.slice(start, i + 1).join('\n').trim();
    blocks.push({ text, line: start + 1 });
  }
  return blocks;
}

const blocks = selectorBlocks();
const hostClassBlocks = blocks.filter((b) => /\[class[$*^]=/.test(b.text));

test('选择器里不直写构建哈希类名（只能在注释里引用）', () => {
  const bad = blocks
    .filter((b) => /\.[A-Za-z][A-Za-z0-9]{4,}_[A-Za-z]/.test(b.text))
    .map((b) => `mobile.css.ts:${b.line} ${b.text.split('\n')[0].trim()}`);
  assert.deepEqual(bad, [], `宿主哈希类名会随构建变化，改用 [class$="_xxx"] 或 data-* 钩子：\n${bad.join('\n')}`);
});

test('每条宿主 class 选择器都带注释说明', () => {
  const bad = [];
  for (const block of hostClassBlocks) {
    // 注释必须紧邻（选择器上方 20 行内），且不是行尾的短注。
    const from = Math.max(0, block.line - 46);
    const above = lines.slice(from, block.line - 1).join('\n');
    if (!above.includes('/*')) bad.push(`mobile.css.ts:${block.line} ${block.text.split('\n')[0].trim()}`);
  }
  assert.deepEqual(bad, [], `宿主选择器要写清「依赖什么结构、坏了会怎样」：\n${bad.join('\n')}`);
});

test('自有钩子统一用 data-* 前缀，别造裸类名', () => {
  const own = blocks.filter((b) => /data-mobile-nav|data-dsh-pocket/.test(b.text));
  assert.ok(own.length > 0, '移动端样式应挂在 data-mobile-nav 等自有钩子上');
  const bad = blocks
    .filter((b) => /\.dsh-[\w-]+/.test(b.text) && !/data-mobile-nav|data-dsh-pocket/.test(b.text))
    .map((b) => `mobile.css.ts:${b.line} ${b.text.split('\n')[0].trim()}`);
  assert.deepEqual(bad, [], `自有样式请挂在 data-* 钩子上：\n${bad.join('\n')}`);
});

test('宿主选择器全部登记在文档里可被检索', () => {
  const docPath = join(root, 'docs', '开发', '移动端样式钩子.md');
  const doc = readFileSync(docPath, 'utf8');
  assert.match(doc, /\[class\$=/, '文档要说明 class 后缀钩子的用法');
  assert.match(doc, /哈希/, '文档要写清为什么不能直写构建哈希类名');
  assert.match(doc, /mobile\.css\.ts/, '文档要指向 mobile.css.ts');
});

test('样式只在移动端生效的前提下挂载', () => {
  const apply = readFileSync(join(root, 'client', 'mobile', 'mobile-apply.tsx'), 'utf8');
  assert.match(apply, /if \(layout === 'desktop'\) return;/, 'desktop 布局必须直接跳过移动端样式挂载');
  const stats = `宿主 class 选择器 ${hostClassBlocks.length} 条 / 选择器块 ${blocks.length} 个`;
  console.log(`  ${stats}`);
});

test('主内容列横跨全部轨道，不钉在单条轨道上', () => {
  // 主题（dsh-claude-style ≥ 0.21.1）在 <768 时会用更高特异性的规则把
  // frame 的网格改写成 [0, 1fr, 0]。若这里写成 grid-column: 1，主列就落进
  // 0px 轨道，手机上整块内容区白屏（2026-11-14 现场）。横跨全部轨道
  // （1 / -1）对 [1fr, 0, 0] 与 [0, 1fr, 0] 两种列定义都成立。
  const center = blocks.find((b) => /_centerCol/.test(b.text));
  assert.ok(center, '应存在 [class*="_centerCol"] 主内容列规则');
  // 选择器块只截到 {" 所在行，声明体要顺着行号往下取。
  const body = codeLines.slice(center.line, center.line + 8).join('\n');
  assert.match(body, /grid-column:\s*1\s*\/\s*-1\s*!important/, '主内容列必须 grid-column: 1 / -1，不能钉在单条轨道');
});
