// 主题行构建函数的锚点变体回归。主题每次升级都会把压缩变量改名，一旦所有已知
// 变体全不认，补丁会静默不生效（关键词高亮 / 积分徽标 / 促销胶囊一起失效，
// 而且界面上只表现为「没显示」，很难一眼看出是补丁没打上）。这里用各版的仿真
// 压缩片段钉住「能认出来」和「注入的属性取对变量」两件事。
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ensureThemePatch, inspectTheme, resolveThemeEntry } from '../lib/theme-patch.js'

const ROOT = mkdtempSync(join(tmpdir(), 'dcc-theme-patch-'))
const ENTRY = join(ROOT, 'node_modules', 'dsh-claude-style', 'lib', 'client.js')
mkdirSync(join(ROOT, 'node_modules', 'dsh-claude-style', 'lib'), { recursive: true })
// resolveThemeEntry 的候选里，sibling（仓库上级目录）不存在，DSH_PROFILE_DIR 这条
// 命中我们的仿真主题；DSH_HOME 指到空目录，避免枚举真实 profile。
process.env.DSH_PROFILE_DIR = ROOT
process.env.DSH_HOME = join(ROOT, 'home')
process.on('exit', () => rmSync(ROOT, { recursive: true, force: true }))

const GRAY = '--dsh-claude-status-running: #898781;'
const BRAND = '--dsh-claude-status-running: var(--dsw-alias-brand-primary, #d97757);'

// 每版的行构建函数取自主题真实压缩结构（函数名 + 设 data-brand 那一句）。
// 这些字符串刻意不复述 lib/theme-patch.js 里的锚点常量，而是仿真主题 bundle 本身，
// 这样主题改版断锚点时测试会真的红，而不是跟着源码一起改错。
const VARIANTS = [
  {
    version: '0.20.x',
    fn: 'function L(x,y,P,H,N){let M=G("div","dsh-claude-model-option");let _=P5(y.id,y.name);_&&M.setAttribute("data-brand",_);M.appendChild(G("span","dsh-claude-model-line"));return M}',
    provider: 'data-dsh-claude-provider",x.id',
    model: 'data-dsh-claude-model",y.id'
  },
  {
    version: '0.21.0',
    fn: 'function R(E,y,H,S,_){let N=G("div","dsh-claude-model-option");let k=d3(y.id,y.name);k&&N.setAttribute("data-brand",k);N.appendChild(G("span","dsh-claude-model-line"));return N}',
    provider: 'data-dsh-claude-provider",E.id',
    model: 'data-dsh-claude-model",y.id'
  },
  {
    version: '0.21.1',
    fn: 'function H(A,y,I,x,O){let N=G("div","dsh-claude-model-option");let S=P5(y.id,y.name);S&&N.setAttribute("data-brand",S);let w={item:N,provider:A.id,modelId:y.id};d.push(w);N.appendChild(G("span","dsh-claude-model-line"));return N}',
    provider: 'N.setAttribute("data-dsh-claude-provider",A.id)',
    model: 'N.setAttribute("data-dsh-claude-model",y.id)'
  },
  {
    // 0.21.3：函数改名 P(x,f,H,E,M)，行元素经 F.row 拿到，品牌函数换 Tb，
    // 但「行记录」对象字面量 {item:N,provider:x.id,modelId:f.id,…} 还在 —— 结构锚点认它。
    version: '0.21.3',
    fn: 'function P(x,f,H,E,M){let F=to({className:"dsh-claude-model-option",role:"menuitemradio",textClass:"dsh-claude-model-copy",check:!0}),N=F.row;N.setAttribute("aria-checked",H?"true":"false");let A=Tb(f.id,f.name);A&&N.setAttribute("data-brand",A);let v={item:N,provider:x.id,modelId:f.id,anchor:null,badge:null};d.push(v);let I=F.text;return N}',
    provider: 'N.setAttribute("data-dsh-claude-provider",x.id)',
    model: 'N.setAttribute("data-dsh-claude-model",f.id)'
  }
]

// 圆点补丁按「七套配色各一次」写死，仿真里也放七处，让补丁二同样可补。
const bundle = fn => `/* minified theme */${fn};${GRAY.repeat(7)}`
let seq = 0
function fixture(text) {
  const file = join(ROOT, `fixture-${++seq}.js`)
  writeFileSync(file, text, 'utf8')
  return file
}

test('主题行构建函数的每个已知变体都能被认成可补', () => {
  for (const variant of VARIANTS) {
    const report = inspectTheme(fixture(bundle(variant.fn)))
    assert.equal(report.state, 'patchable', `${variant.version}：整体应为可补`)
    assert.equal(report.patches[0].state, 'patchable', `${variant.version}：锚点没被认出来`)
    assert.equal(report.patches[0].anchorCount, 1, `${variant.version}：锚点应只出现一次`)
    assert.equal(report.patches[1].state, 'patchable', `${variant.version}：圆点补丁应同样可补`)
  }
})

test('所有变体都不认时明确 unrecognized，不假装已打补丁', () => {
  // 模拟主题再升一级：函数签名与 data-brand 那句全换了名。
  const unknown = 'function Z(q,r,s,t,u){let Q=G("div","dsh-claude-model-option");let m=W9(r.id,r.name);m&&Q.setAttribute("data-brand",m);return Q}'
  const report = inspectTheme(fixture(bundle(unknown)))
  assert.equal(report.state, 'unrecognized')
  assert.equal(report.patches[0].state, 'unrecognized')
  assert.match(String(report.patches[0].message), /锚点|结构已变/)
})

test('应用 0.21.1 变体：注入 A.id / y.id，不破坏 data-brand，且可重复检查', () => {
  const variant = VARIANTS.find(item => item.version === '0.21.1')
  writeFileSync(ENTRY, bundle(variant.fn), 'utf8')
  assert.equal(resolveThemeEntry(null), ENTRY, '候选路径应命中仿真主题而非真实安装')

  const outcome = ensureThemePatch(null)
  assert.equal(outcome.state, 'patched')
  assert.equal(outcome.patchedNow, true)
  assert.ok(outcome.applied.includes('模型行 provider/model 属性'))
  assert.ok(outcome.applied.includes('进行中对话圆点用主题色'))

  const text = readFileSync(ENTRY, 'utf8')
  assert.ok(text.includes(variant.provider), 'provider 属性应取 A.id')
  assert.ok(text.includes(variant.model), 'model 属性应取 y.id')
  assert.ok(text.includes('data-brand'), '原 setAttribute 不能被替换掉')
  assert.ok(text.includes(BRAND), '圆点补丁应已替换')
  assert.ok(existsSync(`${ENTRY}.dcc-backup`), '补丁前应留备份')

  assert.equal(inspectTheme(ENTRY).state, 'patched', '复检应认定已打补丁')
  const again = ensureThemePatch(null)
  assert.equal(again.state, 'patched')
  assert.ok(!again.patchedNow, '已打补丁时不应再写盘')
})

test('0.21.3 起按结构认锚点：函数名再换也能补，且不把断言塞进 let 声明', () => {
  const variant = VARIANTS.find(item => item.version === '0.21.3')
  // 换一组完全没见过的人名，只保留「行记录」结构 —— 结构锚点应当照样认。
  const renamed = variant.fn.replace('function P(x,f,H,E,M)', 'function Zq(pv,md,_,zz,yy)')
    .replace('provider:x.id,modelId:f.id', 'provider:pv.id,modelId:md.id')
    .replace('{item:N,provider:pv.id,modelId:md.id', '{item:N,provider:pv.id,modelId:md.id')
  writeFileSync(ENTRY, bundle(renamed), 'utf8')

  const outcome = ensureThemePatch(null)
  assert.equal(outcome.state, 'patched', '结构锚点应能补上')
  assert.equal(outcome.patchedNow, true)

  const text = readFileSync(ENTRY, 'utf8')
  assert.ok(text.includes('N.setAttribute("data-dsh-claude-provider",pv.id)'))
  assert.ok(text.includes('N.setAttribute("data-dsh-claude-model",md.id)'))
  assert.ok(text.includes('data-brand'))
  // `let v = {...}, 语句` 是语法错，补丁必须另起一条语句
  assert.ok(!/\},[A-Za-z_$][\w$]*\.setAttribute/.test(text), '不能把断言接进窄逗号声明')
  assert.ok(text.includes('};N.setAttribute("data-dsh-claude-provider",pv.id)'))
})
