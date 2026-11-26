// 手机端输入区上方那两行状态（模型/权限一行、tok/s·费用·缓存命中一行）的尺度。
//
// 这两行是主题 dsh-claude-style 搭的，隔得远的原因不在行内间距，而在
// composerStack 的纵向 gap（核心 6px、hero 变体 8px）；收尾那颗上下文圆环
// 另外自带前后内/外边距。覆盖只能写在本插件的 CSS 里（dsh-pocket 只管外壳），
// 并且只在 max-width:767px 生效。字号保持主题原样——用户明确要求不动字号。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client/credits-legacy.js', import.meta.url), 'utf8')

/** 取 `@media (max-width:767px){ … '}'` 之间那段（本文件里只有一处）。 */
function mobileBlock() {
  const start = source.indexOf("'@media (max-width:767px){'")
  assert.ok(start >= 0, '缺少手机端媒体查询')
  const end = source.indexOf("'}'", start)
  assert.ok(end > start, '手机端媒体查询没有闭合')
  return source.slice(start, end)
}

test('两行之间：composerStack 的纵向 gap 归零，行盒也压到内容高度', () => {
  const block = mobileBlock()
  assert.match(block, /'\[data-dsh-claude-part~=composer-stack\]\{gap:0!important\}'/)
  // hero 变体自己写了 gap:8px，必须单独覆盖，否则首屏那两行还是原来的间距。
  assert.match(block, /'\[data-dsh-claude-part~=composer-stack\]\[data-composer-variant=inline\]\{gap:0!important\}'/)
  // gap 归零后还剩行盒自身的高度（footer 控件 28~32px，内容只有 17px）。
  assert.match(block, /'\[data-dsh-claude-part~=trailing\]\{[^}]*min-height:0!important/)
  assert.match(block, /'\[data-dsh-claude-part~=trailing\] \.dsh-claude-model-seat\{[^}]*height:20px!important/)
})

test('状态行按手机尺度收紧：组间距 10→6、字号 13→12、行高 20→17', () => {
  const block = mobileBlock()
  const rule = /'\.dsh-claude-inline-stats\{([^}]*)\}'/.exec(block)
  assert.ok(rule, '状态行必须在手机媒体查询里被覆盖')
  assert.match(rule[1], /gap:6px!important/)
  assert.match(rule[1], /font-size:12px!important/)
  assert.match(rule[1], /line-height:17px!important/)
})

test('藏掉「↑输入 / ↓输出」两段 token 数：新旧两套选择器都在', () => {
  const block = mobileBlock()
  // 主题 0.21 起用稳定段名；老宿主只有位置，两种都要压住，否则升级前后总有一版露出来。
  assert.match(block, /'\.dsh-claude-inline-stats > \.dsh-claude-inline-input-segment,'/)
  assert.match(block, /'\.dsh-claude-inline-stats > \.dsh-claude-inline-output-segment,'/)
  assert.match(block, /'\.dsh-claude-inline-stats > \.dsh-claude-inline-seg:nth-child\(3\),'/)
  assert.match(block, /nth-child\(4\)\{display:none!important\}'/)
})

test('收尾那颗上下文圆环：左右内/外边距都清掉', () => {
  const block = mobileBlock()
  const meter = /'\[data-dsh-claude-context-meter\]\{([^}]*)\}'/.exec(block)
  assert.ok(meter, '上下文圆环必须有覆盖')
  assert.match(meter[1], /margin-left:0!important/)
  assert.match(meter[1], /margin-right:0!important/)
  assert.match(block, /'\[data-dsh-claude-context-meter\] button\{[^}]*padding-left:0!important/)
  assert.match(block, /'\[data-dsh-claude-context-meter\] svg\{[^}]*margin-left:0!important/)
})

test('两行之间的真实间距来自 composer-dock 的 gap 与内部包壳，不是 composer-stack', () => {
  const block = mobileBlock()
  // 实测：stack gap 归零后仍留 8px，真凶是 dock 的 `gap:12px` + `padding-top:4px`。
  assert.match(block, /'\[data-dsh-claude-part~=composer-dock\]\{gap:0!important;padding-block:0!important;min-height:0!important\}'/)
  assert.match(block, /'\[data-dsh-claude-part~=composer-dock\] > \*\{margin-block:0!important\}'/)
  // dock 里还套着 host-root / 内部 root 两层壳，各带 2~3px 上下内边距。
  assert.match(block, /'\[data-dsh-claude-part~=composer-dock\] > \[class\$="_root"\]\{[^}]*padding-block:0!important/)
})

test('最右那颗上下文圆环不许把整行撑高', () => {
  const block = mobileBlock()
  // 主题给它 `min-height:22px`，文字只有 17px → 上下各空 2~3px。
  assert.match(block, /'\[data-dsh-claude-part~=composer-dock\] \[data-dsh-claude-context-meter\] button\{[^}]*height:17px!important/)
  assert.match(block, /'\[data-dsh-claude-part~=composer-dock\] \[data-dsh-claude-context-meter\] svg\{[^}]*height:14px!important/)
})

test('这些覆盖不落到桌面上', () => {
  const outside = source.replace(mobileBlock(), '')
  assert.doesNotMatch(outside, /composer-stack\]\{gap:0!important\}/)
  assert.doesNotMatch(outside, /\.dsh-claude-inline-stats\{gap:6px/)
})
