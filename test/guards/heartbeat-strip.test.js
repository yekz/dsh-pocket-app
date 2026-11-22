// 网页壳抽屉心跳条：机器行 16 格、按 beat.level 分三档、点击开诊断面板。
//
// metaLines 在 renderDrawer 的闭包里，依赖 DOM 与 Tauri invoke，不能单测直跑；
// 这里按仓库守卫惯例读源码文本，钉住「条画得出来、三档对得上、点击有去处」这条链。
// 三档阈值只在 Rust beat_sample 定（见 heartbeat.test.js），JS 只认 sample.level。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');
const main = read('app/src/main.js');
const css = read('app/src/style.css');

/** 截取函数体：从声明到它下一处同级左大括号收尾。 */
function bodyOf(source, signature) {
  const at = source.indexOf(signature);
  assert.ok(at >= 0, '找不到 ' + signature);
  const open = source.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  assert.fail(signature + ' 函数体没闭合');
}

test('网页壳心跳条固定 16 格，短窗口也补齐不缩宽度', () => {
  const m = main.match(/BEAT_STRIP_CELLS\s*=\s*(\d+)/);
  assert.ok(m, 'main.js 要有心跳格数常量');
  assert.equal(Number(m[1]), 16, '格数必须与原生 Beat.STRIP_CELLS 同口径');
  const fn = bodyOf(main, 'function beatStrip(');
  assert.match(fn, /slice\(-BEAT_STRIP_CELLS\)/, '只取最近 16 格，旧左新右');
  assert.match(fn, /i\s*<\s*BEAT_STRIP_CELLS/, '循环必须画满 16 格，不能只画采到的几格');
});

test('格子的档位只来自 beat.level，网页壳不重算延迟阈值', () => {
  const fn = bodyOf(main, 'function beatStrip(');
  assert.match(fn, /data-level['"]?\s*:/, '格子要把 sample.level 写成 data-level 属性');
  assert.match(fn, /String\(\s*\w+\.level\s*\)/, '档位值必须取 sample.level，不能自己判 ms');
  assert.doesNotMatch(fn, /BEAT_FAST_MS|BEAT_FAST|BEAT_SLOW|BEAT_DOWN/, '网页壳不许再定一份阈值或档位常量');
  const stripCss = css.slice(css.indexOf('.dm-beat-cell'), css.indexOf('.beat-dlg'));
  for (const level of ['0', '1', '2']) {
    assert.ok(stripCss.includes('[data-level="' + level + '"]'), '第 ' + level + ' 档要有独立样式');
  }
});

test('metaLines 把心跳条挂进机器行，点击开诊断面板的钩子存在', () => {
  const meta = bodyOf(main, 'function metaLines(');
  assert.match(meta, /beatStrip\(server\)/, 'metaLines 要把心跳条放进机器行 DOM');
  const fn = bodyOf(main, 'function beatStrip(');
  assert.match(fn, /onclick:\s*\(\)\s*=>\s*openHeartbeat/, '条要能点开面板');
  assert.match(fn, /data-dsh-pocket-beat/, '自有钩子：不依赖宿主构建类名');
  assert.match(fn, /aria-label/, '条要有无障碍标题，不然读屏用户不知道能点');
});

test('诊断面板展示该机 beat 明细，并且只留一张', () => {
  const fn = bodyOf(main, 'function openHeartbeat(');
  assert.match(fn, /\.beat\b/, '面板读的是该机 beat 数组');
  for (const field of ['at', 'ms', 'level']) {
    assert.ok(fn.includes('s.' + field), '面板要画 ' + field + ' 明细，不能只写「不可用」');
  }
  assert.match(fn, /data-dsh-pocket-beat-panel/, '面板用自有钩子');
  assert.match(fn, /if \(!beatDlg\.open\) beatDlg\.showModal\(\)/, '同一时刻只开一张面板');
});

test('心跳样式用自有 data-* 钩子，不直写构建哈希类名', () => {
  const at = css.indexOf('.dm-beat');
  assert.ok(at > 0, 'style.css 要有心跳条样式');
  const block = css.slice(at, at + 1600);
  assert.match(block, /data-dsh-pocket-beat/, '选择器挂在自有钩子上');
  assert.doesNotMatch(block, /\.[A-Za-z][A-Za-z0-9]{4,}_[A-Za-z]/, '构建哈希类名随宿主版本变化，禁止直写');
});
