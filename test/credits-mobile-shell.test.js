// 手机端（dsh-pocket 移动框架）上的两处样式覆盖：消息间距与「打开目录」浮钮。
//
// 这两条都属于「宿主/邻居控件在窄屏上不合用」，而 dsh-pocket 自己只负责外壳，
// 面板与徽标这些会话内的东西归本插件，所以覆盖写在 client.js 的 CSS 里，作用域
// 用 `[data-mobile-nav="frame"]` 限定在移动布局，桌面布局不受影响。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client/credits-legacy.js', import.meta.url), 'utf8')

test('消息间距：flow 的每个直接子节点上把 --dsh-chat-flow-gap 压成 0', () => {
  assert.match(
    source,
    /'\[data-mobile-nav="frame"\] \[data-slot="conversation\.chat\.flow"\] > \*\{--dsh-chat-flow-gap:0px !important\}'/,
  )
})

test('消息间距规则只在移动框架内生效，不波及桌面', () => {
  const line = source
    .split('\n')
    .find((l) => l.includes('--dsh-chat-flow-gap:0px'))
    ?.trim()
  assert.ok(line, '缺少 --dsh-chat-flow-gap 覆盖')
  assert.match(line, /^'\[data-mobile-nav="frame"\]/)
})

test('消息行内边距：消息卡片里每条流式条目的 margin-top 也压成 0', () => {
  assert.match(
    source,
    /'\[data-mobile-nav="frame"\] \[data-slot="conversation\.chat\.flow"\] \[data-chat-flow-kind\]\{margin-top:0 !important\}'/,
  )
})

test('「打开目录」浮钮在移动框架内隐藏', () => {
  assert.match(source, /'\[data-mobile-nav="fab"\]\{display:none !important\}'/)
})

test('会话头：手机端去掉顶部留白并再上移 7px', () => {
  assert.match(
    source,
    /'body \[data-mobile-nav="frame"\] \[data-phase\] header\{padding:0 10px 0 !important;margin-top:-7px !important\}'/,
  )
})

test('会话头覆盖只在移动框架内生效，不波及桌面', () => {
  const line = source
    .split('\n')
    .find((l) => l.includes('margin-top:-7px'))
    ?.trim()
  assert.ok(line, '缺少会话头上移规则')
  assert.match(line, /^'body \[data-mobile-nav="frame"\]/)
})

test('不误伤底栏菜单键等其它移动导航控件', () => {
  assert.doesNotMatch(source, /\[data-mobile-nav="toggle"\]\{display:none/)
  assert.doesNotMatch(source, /\[data-mobile-nav="explorer"\]\{display:none/)
})
