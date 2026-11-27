// 取客户端服务：ctx 是 cordis 的代理，读一个没在 inject 里声明过的属性会抛
// `cannot get property "X" without inject`。
//
// 这里钉住的是一次真事故：候选上下文原写成数组字面量 `[ctx, ctx.root, ctx.$root]`，
// 求值那一刻就抛，clientService 整个函数失效 → 会话图片条的首次 render 抛在 effect 里
// 被兜底吞掉 → 条子永远不出现，界面上什么线索都没有。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client/credits-legacy.js', import.meta.url), 'utf8')
const START = 'function clientService'
const END = 'function currentSessionId'
const startAt = source.indexOf(START)
const endAt = source.indexOf(END)
assert.ok(startAt > 0 && endAt > startAt, 'client/credits-legacy.js 里找不到 clientService')

const harness = new Function(source.slice(startAt, endAt) + 'return { clientService };')
const { clientService } = harness()

/** cordis 的 ctx：`$root`/`root` 这类未声明的属性读一下就抛。 */
function cordisLikeContext(services, throwing = ['$root']) {
  const target = {
    get(name) { return services[name] || null },
  }
  return new Proxy(target, {
    get(object, property, receiver) {
      if (throwing.includes(property)) throw new Error(`cannot get property "${String(property)}" without inject`)
      return Reflect.get(object, property, receiver)
    },
  })
}

test('未声明的 $root 抛错时仍然返回服务（不许整条链路失效）', () => {
  const uiSession = { current: { value: { key: 'session-1' } } }
  const ctx = cordisLikeContext({ uiSession })
  assert.equal(clientService(ctx, 'uiSession'), uiSession)
})

test('root 与 $root 都抛错也不影响取服务', () => {
  const sessions = { binding: () => null }
  const ctx = cordisLikeContext({ sessions }, ['root', '$root'])
  assert.equal(clientService(ctx, 'sessions'), sessions)
})

test('没有这个服务时返回 null，不抛', () => {
  const ctx = cordisLikeContext({})
  assert.equal(clientService(ctx, 'uiConversation'), null)
})

test('ctx 为空也返回 null', () => {
  assert.equal(clientService(null, 'sessions'), null)
  assert.equal(clientService(undefined, 'sessions'), null)
})
