// 豆包（dsh-connect-doubao）/quota 接入积分面板的归一化。
//
// /quota 和三个 usage 连接器的数据面完全不同（单账号、无区域、可用额度 +
// 滚动重置），readDoubao() 把它归一化成 group/block/account 结构复用面板。
// 这里钉住三件真会 regressions 的事：
//   1. 归一化用 available 作积分、profile 末段作账号名；
//   2. 重置/耗尽信息只进 tipExtra，不挂 account.limit（挂上会污染顶部限流合计）；
//   3. 失败/字段异常时返回 ok:false 的 group，面板不炸。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client/credits-legacy.js', import.meta.url), 'utf8')

// 把豆包源代码块连同它依赖的纯函数一起抽出来，注入 fetch/Date 等外部依赖。
const START = 'var DOUBAO_QUOTA_URL'
const END = 'function buildGroups'
const startAt = source.indexOf(START)
const endAt = source.indexOf(END, startAt)
assert.ok(startAt > 0 && endAt > startAt, 'client/credits-legacy.js 里找不到豆包数据源代码块')

// 依赖的纯函数从源码原文切片，保证测的是真正跑在生产里的实现。
function sliceFn(name, next) {
  const a = source.indexOf('function ' + name)
  const b = source.indexOf(next, a)
  assert.ok(a > 0 && b > a, 'client/credits-legacy.js 里找不到函数 ' + name)
  return source.slice(a, b)
}
const helpers =
  sliceFn('numberOrNull', 'function fmt') +
  sliceFn('untilText', 'function sourceHasFreeModel')

function makeHarness(fetchImpl) {
  const body = source.slice(startAt, endAt) +
    helpers +
    'return { readDoubao, doubaoProfileName };'
  return new Function('fetch', 'FETCH_TIMEOUT_MS', body)(fetchImpl, 10000)
}

function okResponse(data) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(data) })
}

const QUOTA = {
  ok: true,
  profile: 'C:\\Users\\Administrator\\AppData\\Local\\Doubao\\User Data (via appdata)',
  plan: '免费体验',
  exhausted: false,
  windows: {
    package: null,
    incentive: [{
      resetsAt: Date.now() + 3600000,
      label: '活动赠送额度',
      usedAmount: 99,
      totalAmount: 2600,
    }],
  },
  available: 2501,
  error: null,
}

test('profile 末段作账号名，去掉 (via …) 尾巴', () => {
  const { doubaoProfileName } = makeHarness(() => okResponse(QUOTA))
  assert.equal(
    doubaoProfileName('C:\\Doubao\\User Data (via appdata)'),
    'User Data',
  )
  assert.equal(doubaoProfileName(''), '当前账号')
  assert.equal(doubaoProfileName(null), '当前账号')
})

test('可用额度作积分，套餐名作标签，单账号分组结构正确', async () => {
  const { readDoubao } = makeHarness(() => okResponse(QUOTA))
  const group = await readDoubao()
  assert.equal(group.key, 'doubao')
  assert.equal(group.label, '豆包')
  assert.equal(group.doubao, true)
  assert.equal(group.tag, '免费体验')
  assert.equal(group.blocks.length, 1)
  const block = group.blocks[0]
  assert.equal(block.ok, true)
  assert.equal(block.accounts.length, 1)
  const account = block.accounts[0]
  assert.equal(account.name, 'User Data')
  assert.equal(account.credits, 2501)
})

test('重置信息进 tipExtra，不挂 limit（顶部限流合计不被污染）', async () => {
  const { readDoubao } = makeHarness(() => okResponse(QUOTA))
  const account = (await readDoubao()).blocks[0].accounts[0]
  assert.equal(account.limit, null)
  assert.match(account.tipExtra, /重置/)
})

test('耗尽时 tipExtra 带「已耗尽」，仍不挂 limit', async () => {
  const data = { ...QUOTA, exhausted: true }
  const { readDoubao } = makeHarness(() => okResponse(data))
  const account = (await readDoubao()).blocks[0].accounts[0]
  assert.equal(account.limit, null)
  assert.match(account.tipExtra, /耗尽/)
})

test('HTTP 失败返回 ok:false 的 group，不抛', async () => {
  const { readDoubao } = makeHarness(() => Promise.resolve({ ok: false, status: 503 }))
  const group = await readDoubao()
  assert.equal(group.key, 'doubao')
  assert.equal(group.blocks[0].ok, false)
  assert.notEqual(group.missingPlugin, true)
})

test('插件没装（404）只标 missingPlugin 并提示安装，不当成额度读取失败', async () => {
  const { readDoubao } = makeHarness(() => Promise.resolve({ ok: false, status: 404 }))
  const group = await readDoubao()
  assert.equal(group.missingPlugin, true)
  assert.equal(group.blocks[0].ok, false)
  assert.match(group.blocks[0].reason, /未安装.*dsh-connect-doubao/)
})

test('字段缺失（available 非数字）返回 ok:false', async () => {
  const { readDoubao } = makeHarness(() => okResponse({ ok: true, error: ' degraded ' }))
  const group = await readDoubao()
  assert.equal(group.blocks[0].ok, false)
  assert.match(group.blocks[0].reason, /degraded|额度不可用/)
})

test('fetch 抛错返回 ok:false，不冒泡', async () => {
  const { readDoubao } = makeHarness(() => Promise.reject(new Error('boom')))
  const group = await readDoubao()
  assert.equal(group.blocks[0].ok, false)
})
