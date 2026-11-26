// 收掉大肥鱼军械库（dsh-armory）的悬浮圆钮：规则与放行条件。
//
// 圆钮由 armory 自己 `position: fixed` 画在右下角，Host 侧没有开关，只能从样式侧收。
// 它的入口档位存在 armory 自己的 localStorage（`dsh-armory/entry`）；只有 `fab`
// 这一档圆钮是唯一入口，藏了等于把 armory 关死，必须放过。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client/credits-legacy.js', import.meta.url), 'utf8')

test('读取 armory 自己的入口档位键名', () => {
  assert.match(source, /var ARMORY_ENTRY_KEY = 'dsh-armory\/entry'/)
})

test('只有装了 armory 且入口档不是 fab 才注入隐藏圆钮规则', () => {
  // 没装 armory 时不碰别人的界面；装了但圆钮是唯一入口时也放过，
  // 否则等于把 armory 关死。!important 用来压过它自己的定位样式。
  assert.match(source, /armoryActiveNow\(\) && mode !== 'fab' \? '\.dsh-mcp-fab\{display:none!important\}'/)
})

test('规则只针对圆钮，不误伤 armory 的快捷入口与面板', () => {
  const rule = /\.dsh-mcp-fab\{display:none!important\}/
  assert.match(source, rule)
  assert.doesNotMatch(source, /\.dsh-mcp-quick[^{]*\{display:none/)
  assert.doesNotMatch(source, /\.dsh-mcp-menu[^{]*\{display:none/)
})

test('跟随 storage 变化重算，并在卸载时移除注入的 style', () => {
  assert.match(source, /window\.addEventListener\('storage', sync\)/)
  assert.match(source, /window\.removeEventListener\('storage', sync\)/)
  assert.match(source, /tag\.parentNode\.removeChild\(tag\)/)
})
