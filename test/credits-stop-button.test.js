import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// 工作中的发送键变成停止键。主题把它画成近禁用态，这里守 dsh-pocket 注入的
// 覆盖规则：只在主题启用时生效，桌面/手机都要可见，两种主题都要够对比。
const SOURCE = new URL('../client/credits-legacy.js', import.meta.url)

function cssClaude() {
  const source = readFileSync(SOURCE, 'utf8')
  const start = source.indexOf('var CSS_CLAUDE = [')
  const end = source.indexOf("].join('');", start)
  assert.ok(start > 0 && end > start, '找不到 CSS_CLAUDE 段')
  return source.slice(start, end)
}

function outsideMobileMedia(text) {
  const lines = text.split('\n')
  const open = lines.findIndex((line) => line.includes("'@media (max-width:767px){'"))
  const close = lines.findIndex((line, index) => index > open && line.trim().startsWith("'}'"))
  assert.ok(open >= 0 && close > open, '找不到 CSS_CLAUDE 的手机媒体查询边界')
  return lines.slice(close + 1).join('\n')
}

function contrast(hexA, hexB) {
  const lum = (hex) => {
    const channels = hex.slice(1).match(/../g).map((part) => parseInt(part, 16) / 255)
    const linear = channels.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
  }
  const a = lum(hexA)
  const b = lum(hexB)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

const desktopCss = outsideMobileMedia(cssClaude())
const stopRules = desktopCss.match(/^[^\n]*button\[data-dsh-claude-control=stop\][^\n]*$/gm) || []

test('主题启用且不在手机上时也有停止按钮覆盖规则', () => {
  assert.ok(
    stopRules.some((rule) => rule.includes('body[data-dsh-claude-style][data-dsh-claude-composer-active]') && rule.includes('[data-composer-card]')),
    '桌面缺少限定主题与 composer 的 stop 按钮规则'
  )
})

test('亮色与暗色的停止按钮前景背景对比度都高于 4.5', () => {
  for (const attribute of [':not([data-ds-dark-theme])', '[data-ds-dark-theme]']) {
    const rule = stopRules.find((candidate) => candidate.includes(attribute))
    assert.ok(rule, `缺少 ${attribute} 的停止按钮规则`)
    const background = rule.match(/background:(#[0-9a-fA-F]{6})!important/)?.[1]
    const foreground = rule.match(/color:(#[0-9a-fA-F]{6})!important/)?.[1]
    assert.ok(background && foreground, `${attribute} 规则必须写死背景色与前景色`)
    assert.ok(contrast(background, foreground) >= 4.5, `${attribute} 对比度不足：${background} / ${foreground}`)
  }
})