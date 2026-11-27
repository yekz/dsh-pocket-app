// 依赖插件 / 主题的安全降级。
//
// 两件事必须钉死：
//   1. 第三方插件没装时只提示安装，不抛、不计入「读取失败」、不显示成 0；
//   2. claude-style 的样式 / DOM hack 只在主题真正启用时注入，切走主题要摘干净。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client/credits-legacy.js', import.meta.url), 'utf8')

function slice(start, end) {
  const a = source.indexOf(start)
  const b = source.indexOf(end, a)
  assert.ok(a > 0 && b > a, `client/credits-legacy.js 里找不到代码段 ${start} → ${end}`)
  return source.slice(a, b)
}

// ── 数据插件：404 走「缺依赖」，不走「读失败」 ──────────────────────
test('依赖插件表覆盖所有读数的第三方插件，带显示名', () => {
  const block = slice('var PLUGIN_LABELS = {', 'function missingPlugin')
  for (const entry of [
    'dsh-connect-workbuddy', 'dsh-connect-trae', 'dsh-connect-qoder',
    'dsh-connect-doubao', 'our-free-model',
  ]) {
    assert.match(block, new RegExp(`'${entry}':`))
  }
})

test('usage 路由 404 标 missingPlugin，400（区域无效）不标', () => {
  assert.match(source, /missingPlugin: response\.status === 404/)
})

test('channel-pack RPC 不可用时识别成渠道包没装', () => {
  assert.match(source, /missingPlugin: missing/)
  assert.match(source, /宿主未提供连接服务\|not a function\|unknown method/)
})

test('刷新时收集缺依赖，并在交给 buildGroups 前把它们摘掉', () => {
  assert.match(source, /if \(results\[resultIndex\] && results\[resultIndex\]\.missingPlugin\)/)
  assert.match(source, /if \(freeModel\.missingPlugin\) addMissingPlugin\(missing, 'our-free-model'\)/)
  assert.match(source, /if \(doubao\.missingPlugin\) addMissingPlugin\(missing, 'dsh-connect-doubao'\)/)
  assert.match(source, /if \(extra && !extra\.missingPlugin\) extras\.push\(extra\)/)
  assert.match(source, /missingPlugins: missing/)
})

test('面板给安装提示，且只说装插件不说读失败', () => {
  assert.match(source, /function missingHintText\(state\)/)
  assert.match(source, /'需安装插件：'/)
  assert.match(source, /footMissing\.title = missingHintTitle\(state\)/)
  assert.match(source, /\.dcc-missing\{color:var\(--dsw-alias-state-warn-primary/)
})

test('addMissingPlugin 按 entry 去重（两区域同渠道只提示一次）', () => {
  const code = slice('function missingPlugin(entry)', '// 每个渠道的每个区域')
  const labels = {
    'dsh-connect-workbuddy': 'WorkBuddy 连接器',
    'dsh-connect-doubao': '豆包连接器',
  }
  const { addMissingPlugin } = new Function('PLUGIN_LABELS', code + 'return { addMissingPlugin };')(labels)
  const list = []
  addMissingPlugin(list, 'dsh-connect-workbuddy')
  addMissingPlugin(list, 'dsh-connect-workbuddy')
  addMissingPlugin(list, 'dsh-connect-doubao')
  assert.deepEqual(list, [
    { entry: 'dsh-connect-workbuddy', label: 'WorkBuddy 连接器' },
    { entry: 'dsh-connect-doubao', label: '豆包连接器' },
  ])
})

// ── 主题检测 ──────────────────────────────────────────────────────
function makeThemeCheck({ attrs = [], theme = null, token = '' } = {}) {
  const code = slice('function claudeStyleActive', '// armory 的入口档位键')
  const document = { body: { hasAttribute: name => attrs.includes(name) } }
  const window = { getComputedStyle: () => ({ getPropertyValue: () => token }) }
  return new Function('document', 'window', 'ctxRef', 'clientService', code + 'return { claudeStyleActive };')(
    document, window, {}, () => theme,
  )
}

test('没有 claude-style 信号时不认为主题启用', () => {
  assert.equal(makeThemeCheck().claudeStyleActive(), false)
})

test('body 上的 data-dsh-claude-style 是主题启用的权威信号', () => {
  assert.equal(makeThemeCheck({ attrs: ['data-dsh-claude-style'] }).claudeStyleActive(), true)
})

test('主题服务报 claude id 或 token 存在时也能认出主题', () => {
  assert.equal(makeThemeCheck({ theme: { getTheme: () => ({ active: { id: 'claude' } }) } }).claudeStyleActive(), true)
  assert.equal(makeThemeCheck({ token: 'var(--dsw-alias-brand-primary)' }).claudeStyleActive(), true)
})

// ── 主题 / 依赖变化时的样式与节点开关 ─────────────────────────────
function makeSyncHarness() {
  const code = slice('function setOptionalStyle', 'function involvesOptionalNodes')
  const control = { claude: false, armory: false, pocket: false, applied: 0, cleared: 0 }
  const factory = new Function(
    'claudeStyleActive', 'armoryActiveNow', 'pocketActiveNow', 'clearThemeHacks',
    'applyModelTags', 'applyKeywordHighlight', 'applyProviderCredits', 'store', 'document',
    'CSS_CLAUDE', 'CSS_ARMORY', 'CSS_POCKET',
    'var claudeActive = false, armoryActive = false, pocketActive = false;' +
    'var optionalStyleNodes = { claude: { textContent: "" }, armory: { textContent: "" }, pocket: { textContent: "" } };' +
    code +
    'return { syncOptionalStyles, nodes: optionalStyleNodes };',
  )
  const instance = factory(
    () => control.claude, () => control.armory, () => control.pocket,
    () => { control.cleared += 1 },
    () => { control.applied += 1 }, () => { control.applied += 1 }, () => { control.applied += 1 },
    { get: () => ({}) },
    { querySelector: () => null },
    'CLAUDE_CSS', 'ARMORY_CSS', 'POCKET_CSS',
  )
  return { control, ...instance }
}

test('主题没启用时不注入 hack 样式，也不画主题专属节点', () => {
  const h = makeSyncHarness()
  assert.equal(h.syncOptionalStyles(), false)
  assert.equal(h.nodes.claude.textContent, '')
  assert.equal(h.nodes.armory.textContent, '')
  assert.equal(h.nodes.pocket.textContent, '')
  assert.equal(h.control.applied, 0)
})

test('主题启用才注入 CSS_CLAUDE，并把促销/高亮/积分徽标补画', () => {
  const h = makeSyncHarness()
  h.control.armory = true
  h.control.pocket = true
  h.control.claude = true
  assert.equal(h.syncOptionalStyles(), true)
  assert.equal(h.nodes.claude.textContent, 'CLAUDE_CSS')
  assert.equal(h.nodes.armory.textContent, 'ARMORY_CSS')
  assert.equal(h.nodes.pocket.textContent, 'POCKET_CSS')
  assert.equal(h.control.applied, 3)
})

test('主题切走后清空 hack 样式并摘掉上一主题留下的节点', () => {
  const h = makeSyncHarness()
  h.control.claude = true
  h.syncOptionalStyles()
  h.control.claude = false
  assert.equal(h.syncOptionalStyles(), true)
  assert.equal(h.nodes.claude.textContent, '')
  assert.equal(h.control.cleared, 1)
})

test('主题变化会重算，且三个 DOM hack 都先检查 claudeActive', () => {
  assert.match(source, /ctx\.on\('theme\/change'/)
  assert.equal((source.match(/if \(!claudeActive\) return;/g) || []).length >= 3, true)
  assert.match(source, /function clearThemeHacks\(\)/)
  assert.match(source, /'data-dsh-claude-style'/)
})
