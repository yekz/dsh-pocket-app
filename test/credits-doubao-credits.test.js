// providerCredits() 对豆包分组的聚合：模型弹层 doubao 分组头显示积分徽标。
//
// 钉住：key==='doubao' && group.doubao 的分组被算进 out.doubao；积分取
// ok block 的账号 credits 合计；读不到（ok:false / known 不全）就不画。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client/credits-legacy.js', import.meta.url), 'utf8')

function sliceFn(name, next) {
  const a = source.indexOf('function ' + name)
  const b = source.indexOf(next, a)
  assert.ok(a > 0 && b > a, 'client/credits-legacy.js 里找不到函数 ' + name)
  return source.slice(a, b)
}

const helpers =
  sliceFn('numberOrNull', 'function fmt') +
  sliceFn('fmt', 'function roughCountdown') +
  sliceFn('poolTotal', 'function creditsKnown') +
  sliceFn('creditsKnown', 'function providerCreditTitle') +
  sliceFn('providerCreditTitle', 'function providerCredits') +
  sliceFn('providerCredits', 'function applyProviderCredits')

const harness = new Function(
  'SOURCES', 'OFM_CHANNELS',
  helpers + 'return { providerCredits };',
)([], [])

function doubaoGroup(accounts, ok = true) {
  return {
    key: 'doubao',
    label: '豆包',
    doubao: true,
    blocks: [{ ok, accounts }],
  }
}

test('豆包分组聚合进 out.doubao，积分取账号 credits 合计', () => {
  const group = doubaoGroup([
    { name: 'User Data', credits: 2501, expiringSoon: 0 },
  ])
  const result = harness.providerCredits({ groups: [group] })
  assert.ok(result.doubao, '应写出 out.doubao')
  assert.equal(result.doubao.credits, 2501)
  assert.equal(result.doubao.accounts, 1)
  assert.match(result.doubao.title, /豆包/)
  assert.match(result.doubao.title, /2,501/)
})

test('ok:false 的豆包分组不写徽标', () => {
  const group = doubaoGroup([{ name: 'x', credits: 2501 }], false)
  const result = harness.providerCredits({ groups: [group] })
  assert.equal(result.doubao, undefined)
})

test('credits 缺失（known 不全）不写徽标', () => {
  const group = doubaoGroup([{ name: 'x', credits: null }])
  const result = harness.providerCredits({ groups: [group] })
  assert.equal(result.doubao, undefined)
})

test('非 doubao 分组不写 out.doubao', () => {
  const group = { key: 'doubao', label: '豆包', blocks: [{ ok: true, accounts: [{ credits: 5 }] }] }
  const result = harness.providerCredits({ groups: [group] })
  assert.equal(result.doubao, undefined)
})
