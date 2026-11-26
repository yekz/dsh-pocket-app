/**
 * 给 dsh-claude-style 主题打两处补丁。
 *
 * 补丁一：模型行补 provider / model 属性。
 *   主题的模型行不带 provider / model 标识（组容器 id 是自增序号，不是 provider id），
 *   插件半边因此无从知道「这一行是哪个渠道的哪个模型」，促销胶囊就贴不上去。
 *   这个函数在主题升级里改了名也换了局部变量：0.20.x 是 `L(x,y,P,H,N)`（provider 在 `x`、
 *   model 在 `y`、行元素在 `M`），0.21.0 是 `R(E,y,H,S,_)`（`E` / `y` / `N`），
 *   0.21.1 又改成 `H(A,y,I,x,O)`（`A` / `y` / `N`），0.21.3 是 `P(x,f,H,E,M)`。
 *   名字一版一换，只钉名字必然每升一级断一次，所以现在**首选结构锚点**：认行记录对象
 *   字面量 `{item:行,provider:p.id,modelId:m.id,…}`（这三者的关系从没变过），命中就补；
 *   下面的变体串只留给没有这条字面量的老版本做兜底。
 *
 * 补丁二：侧栏「进行中对话」的呼吸圆点改用主题色。
 *   主题把 --dsh-claude-status-running 写死成 #898781（灰），在深色底上几乎看不见，
 *   也和整体配色脱节。改成引用 --dsw-alias-brand-primary —— 那正好是主题色：
 *   固定配色下是 Claude 橙 / DeepSeek 蓝，自定义配色下是用户选的强调色。
 *
 * 主题源码不可重建（lib/client.js 是 1.1MB 压缩单行 bundle，没有 sourcemap），
 * 也不暴露可注册的行内扩展点，所以唯一的办法是原地改写。
 *
 * 补丁会在 Host 启动时自动重放：主题升级会整目录替换依赖，补丁随之消失，而失效
 * 是静默的（胶囊代码照跑但一颗标签都画不出来、圆点悄悄变回灰色）。这里选择显式
 * 自愈 —— 能补就补，补不上就明确报错，绝不假装已打过补丁。
 */

import {
  chmodSync,
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const THEME_PACKAGE = 'dsh-claude-style'
export const THEME_ENTRY = 'lib/client.js'

/** 侧栏呼吸圆点的颜色变量。主题里按 7 套配色各写死一次灰色。 */
const RUNNING_VAR = '--dsh-claude-status-running'
const RUNNING_GRAY = `${RUNNING_VAR}: #898781;`
const RUNNING_BRAND = `${RUNNING_VAR}: var(--dsw-alias-brand-primary, #d97757);`

/**
 * 结构锚点：模型行函数里那条「行记录」对象字面量 —— `{item:行,provider:p.id,modelId:m.id,…}`。
 *
 * 为什么不再只靠函数名：主题每次改版都会重命名函数与局部变量（0.20.x L / 0.21.0 R /
 * 0.21.1 H / 0.21.3 P），但「行、provider、model 三者的关系」没变过。认这个对象字面量
 * 就等于认「这一行属于哪个渠道的哪个模型」，名字怎么改都不影响；下面那串变体只留给
 * 没有这条字面量的老版本做兜底。
 */
const MODEL_ROW_RECORD =
  /\{item:([A-Za-z_$][\w$]*),provider:([A-Za-z_$][\w$]*)\.id,modelId:([A-Za-z_$][\w$]*)\.id,/

/** 结构锚点：统计匹配次数。 */
function countModelRowRecord(text) {
  const pattern = new RegExp(MODEL_ROW_RECORD.source, 'g')
  let count = 0
  while (pattern.exec(text) !== null) count += 1
  return count
}

/**
 * 结构补丁：在那条记录语句之后补两行 setAttribute。
 *
 * 不能把两个断言塞进 `let x = {...}, ...` —— 逗号后面是声明子，接表达式会语法错，
 * 所以要等这条语句的分号（对象字面量里不可能出现分号），在它后面另起一条语句。
 */
function applyModelRowRecord(text) {
  const match = MODEL_ROW_RECORD.exec(text)
  if (!match) return null
  const [, row, provider, model] = match
  const semicolon = text.indexOf(';', match.index + match[0].length)
  if (semicolon === -1) return null
  const insert =
    `${row}.setAttribute("data-dsh-claude-provider",${provider}.id),` +
    `${row}.setAttribute("data-dsh-claude-model",${model}.id);`
  return text.slice(0, semicolon + 1) + insert + text.slice(semicolon + 1)
}


/**
 * 每一处补丁：检测靠 marker，落盘靠 replace。
 * `expect` 是锚点应当出现的次数；null 表示「至少一次，以实际次数为准」。
 */
const PATCHES = [
  {
    name: '模型行 provider/model 属性',
    // 已打过补丁的标记；主题原文件里没有这个字符串。
    marker: 'data-dsh-claude-provider',
    // 首选：按结构认（函数名/变量名变了照样能补）。
    structural: { count: countModelRowRecord, apply: applyModelRowRecord, expect: 1 },
    // 行构建函数里设置 data-brand 的那一句，每个版本全文件只出现一次。
    variants: [      {
        // 0.20.x：`function L(x,y,P,H,N)`，provider 在 `x`、model 在 `y`、行元素在 `M`。
        // 逗号表达式：`_` 为 falsy 时只短路前面那一个断言，后两个属性照挂。
        anchor: '_&&M.setAttribute("data-brand",_)',
        replacement:
          '_&&M.setAttribute("data-brand",_),M.setAttribute("data-dsh-claude-provider",x.id),M.setAttribute("data-dsh-claude-model",y.id)',
        signature: 'function L(x,y,P,H,N){'
      },
      {
        // 0.21.0：`function R(E,y,H,S,_)`，provider 在 `E`、model 在 `y`、行元素在 `N`。
        anchor: 'let k=d3(y.id,y.name);k&&N.setAttribute("data-brand",k);',
        replacement:
          'let k=d3(y.id,y.name);k&&N.setAttribute("data-brand",k),N.setAttribute("data-dsh-claude-provider",E.id),N.setAttribute("data-dsh-claude-model",y.id);',
        signature: 'function R(E,y,H,S,_){'
      },
      {
        // 0.21.1：`function H(A,y,I,x,O)`，provider 在 `A`、model 在 `y`、行元素在 `N`；
        // 品牌变量由 k/d3 改成 S/P5。逗号表达式同样保证 S 为 falsy 时后两个属性照挂。
        anchor: 'let S=P5(y.id,y.name);S&&N.setAttribute("data-brand",S);',
        replacement:
          'let S=P5(y.id,y.name);S&&N.setAttribute("data-brand",S),N.setAttribute("data-dsh-claude-provider",A.id),N.setAttribute("data-dsh-claude-model",y.id);',
        signature: 'function H(A,y,I,x,O){'
      }
    ],
    expect: 1,
    effect: '模型行现在带 provider/model 属性，刷新界面后促销胶囊生效'
  },
  {
    name: '进行中对话圆点用主题色',
    marker: RUNNING_BRAND,
    anchor: RUNNING_GRAY,
    replacement: RUNNING_BRAND,
    signature: RUNNING_VAR,
    // 七套配色各有一处；主题改版可能增减，因此只要求至少一处。
    expect: null,
    global: true,
    effect: '侧栏进行中对话的呼吸圆点改成主题色'
  }
]

const exists = file => {
  try {
    return existsSync(file)
  } catch {
    return false
  }
}

const countOf = (text, needle) => {
  let count = 0
  let index = text.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = text.indexOf(needle, index + needle.length)
  }
  return count
}

/** 插件的 node_modules 兄弟目录 —— 插件以符号链接装进 profile，这条就是正常工作路径。 */
function siblingCandidate() {
  try {
    // .../node_modules/dsh-connect-credits/lib/theme-patch.js
    const here = dirname(fileURLToPath(import.meta.url))
    return join(here, '..', '..', THEME_PACKAGE, THEME_ENTRY)
  } catch {
    return null
  }
}

function harnessHome(ctx) {
  try {
    const resolveHome = ctx?.get?.('dshHomePath')
    if (typeof resolveHome === 'function') {
      const resolved = resolveHome()
      if (typeof resolved === 'string' && resolved !== '') return resolved
    }
  } catch {
    // 服务不可用时退回环境变量
  }
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv !== '') return fromEnv
  const home = process.env.HOME
  return typeof home === 'string' && home !== '' ? join(home, '.dsh') : null
}

/** 所有候选路径，按优先级排列。 */
export function themeCandidates(ctx) {
  const list = []
  const sibling = siblingCandidate()
  if (sibling) list.push(sibling)

  const profileDir = process.env.DSH_PROFILE_DIR
  if (typeof profileDir === 'string' && profileDir !== '') {
    list.push(join(profileDir, 'node_modules', THEME_PACKAGE, THEME_ENTRY))
  }

  const home = harnessHome(ctx)
  if (home) {
    const profiles = join(home, 'profiles')
    try {
      if (existsSync(profiles)) {
        for (const name of readdirSync(profiles)) {
          list.push(join(profiles, name, 'node_modules', THEME_PACKAGE, THEME_ENTRY))
        }
      }
    } catch {
      // 枚举失败就只留前面的候选
    }
  }

  return list
}

/** 返回第一个存在的主题入口；都不存在时返回 null。 */
export function resolveThemeEntry(ctx) {
  const candidates = themeCandidates(ctx)
  for (const candidate of candidates) {
    if (exists(candidate)) return candidate
  }
  return null
}

/** 补丁支持的锚点变体；老写法（单 anchor / replacement / signature）当作唯一变体。 */
function variantsOf(patch) {
  if (Array.isArray(patch.variants) && patch.variants.length > 0) return patch.variants
  return [{ anchor: patch.anchor, replacement: patch.replacement, signature: patch.signature }]
}

/** 单处补丁的只读检查。 */
function inspectPatch(text, patch) {
  const markerCount = countOf(text, patch.marker)
  if (markerCount > 0) return { state: 'patched', markerCount }

  // 结构锚点优先：命中就一定能补，不用管函数名。
  if (patch.structural) {
    const structuralCount = patch.structural.count(text)
    if (structuralCount > 0) {
      if (patch.structural.expect !== null && structuralCount !== patch.structural.expect) {
        return {
          state: 'unrecognized',
          message: `${patch.name}：结构锚点应出现 ${patch.structural.expect} 次，实际出现 ${structuralCount} 次`
        }
      }
      return { state: 'patchable', anchorCount: structuralCount, via: 'structure' }
    }
  }

  let signatureSeen = false
  for (const variant of variantsOf(patch)) {
    if (variant.signature && text.includes(variant.signature)) signatureSeen = true
    const anchorCount = countOf(text, variant.anchor)
    if (anchorCount === 0) continue
    if (patch.expect !== null && anchorCount !== patch.expect) {
      return {
        state: 'unrecognized',
        message: `${patch.name}：锚点应出现 ${patch.expect} 次，实际出现 ${anchorCount} 次`
      }
    }
    return { state: 'patchable', anchorCount }
  }
  if (!signatureSeen) {
    return { state: 'unrecognized', message: `找不到${patch.name}的锚点，主题代码结构已变` }
  }
  return { state: 'unrecognized', message: `${patch.name}：锚点一次都没出现` }
}

/** 只读检查，绝不写盘。整体状态取各补丁里最差的那个。 */
export function inspectTheme(file) {
  if (!file) return { state: 'missing' }
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    return { state: 'unreadable', message: error?.message ?? String(error) }
  }

  const patches = PATCHES.map(patch => ({ name: patch.name, ...inspectPatch(text, patch) }))
  const pending = patches.filter(item => item.state === 'patchable')
  const broken = patches.filter(item => item.state !== 'patchable' && item.state !== 'patched')

  let state
  if (broken.length > 0) state = broken[0].state
  else if (pending.length > 0) state = 'patchable'
  else state = 'patched'

  return {
    state,
    bytes: Buffer.byteLength(text),
    patches,
    message: broken.length > 0 ? broken[0].message : undefined
  }
}

/** 把一处补丁应用到文本；返回新文本，或在无法安全应用时返回 null。 */
function applyPatch(text, patch) {
  if (patch.structural && patch.structural.count(text) > 0) {
    const next = patch.structural.apply(text)
    if (typeof next !== 'string' || next === text) return null
    if (countOf(next, patch.marker) < 1) return null
    return next
  }
  const variant = variantsOf(patch).find(item => countOf(text, item.anchor) > 0)
  if (!variant) return null
  const before = countOf(text, variant.anchor)
  const next = patch.global === true
    ? text.split(variant.anchor).join(variant.replacement)
    : text.replace(variant.anchor, variant.replacement)
  if (next === text) return null
  // 替换必须真的发生，且不产生意料之外的重复标记
  const markerCount = countOf(next, patch.marker)
  if (markerCount !== before) return null
  return next
}

/**
 * 检测 + 必要时补丁。永不抛出：失败以状态返回，由调用方决定怎么提示。
 * @returns {{state: string, path: string|null, message?: string, patchedNow?: boolean, applied?: string[]}}
 */
export function ensureThemePatch(ctx) {
  const file = resolveThemeEntry(ctx)
  const report = inspectTheme(file)
  if (report.state === 'missing') return { state: 'missing', path: file }
  if (report.state === 'unreadable' || report.state === 'error') {
    return { state: report.state, path: file, message: report.message }
  }

  let original
  try {
    original = readFileSync(file, 'utf8')
  } catch (error) {
    return { state: 'unreadable', path: file, message: error?.message ?? String(error) }
  }

  const pending = report.patches.filter(item => item.state === 'patchable')
  if (pending.length === 0) {
    return { state: report.state, path: file, message: report.message }
  }

  let next = original
  const applied = []
  for (const patch of PATCHES) {
    if (!pending.some(item => item.name === patch.name)) continue
    const result = applyPatch(next, patch)
    if (result === null) {
      // 一处失败就整份放弃，绝不写入半套补丁
      return {
        state: 'unrecognized',
        path: file,
        message: `${patch.name}：锚点替换未产生预期的改动，已放弃写入`
      }
    }
    next = result
    applied.push(patch.name)
  }

  const backup = `${file}.dcc-backup`
  const temporary = `${file}.${process.pid}.tmp`
  try {
    if (!exists(backup)) copyFileSync(file, backup)
    writeFileSync(temporary, next, 'utf8')
    try {
      chmodSync(temporary, statSync(file).mode)
    } catch {
      // 权限复制失败不影响内容正确性
    }
    renameSync(temporary, file)
  } catch (error) {
    try {
      if (exists(temporary)) unlinkSync(temporary)
    } catch {
      // 清理失败无所谓
    }
    return { state: 'error', path: file, message: error?.message ?? String(error) }
  }

  const broken = report.patches.filter(
    item => item.state !== 'patchable' && item.state !== 'patched'
  )
  return {
    state: broken.length > 0 ? broken[0].state : 'patched',
    path: file,
    message: broken.length > 0 ? broken[0].message : undefined,
    patchedNow: true,
    applied
  }
}

/** Host 启动时调一次：把结果写进日志，不阻断插件其余部分。 */
export function patchThemeOnStartup(ctx, { log = () => {}, warn = log } = {}) {
  let outcome
  try {
    outcome = ensureThemePatch(ctx)
  } catch (error) {
    outcome = { state: 'error', path: null, message: error?.message ?? String(error) }
  }

  const where = outcome.path ? `（${outcome.path}）` : ''
  if (outcome.state === 'patched') {
    log(
      outcome.patchedNow
        ? `已给 ${THEME_PACKAGE} 打上主题补丁${where}：${(outcome.applied ?? []).join('、')}。刷新界面后生效`
        : `${THEME_PACKAGE} 补丁齐全${where}`
    )
    return outcome
  }
  if (outcome.state === 'missing') {
    log(`${THEME_PACKAGE} 未安装，跳过主题补丁`)
    return outcome
  }

  warn(
    `主题补丁失败${where}：${outcome.message ?? outcome.state}。` +
      `促销胶囊与主题色圆点会失效，请运行 node lib/theme-patch.js 检查，` +
      `或按主题新结构更新 lib/theme-patch.js 的锚点`
  )
  return outcome
}

/**
 * 手工入口：
 *   node lib/theme-patch.js          检测并补丁
 *   node lib/theme-patch.js --check  只检测（可补时退出码 1）
 *   --json                           机器可读输出
 */
function main() {
  const argv = new Set(process.argv.slice(2))
  const json = argv.has('--json')

  if (argv.has('--check')) {
    const file = resolveThemeEntry(null)
    const report = inspectTheme(file)
    if (json) process.stdout.write(`${JSON.stringify({ path: file, ...report })}\n`)
    else if (report.state === 'patched') process.stdout.write(`补丁齐全：${file}\n`)
    else if (report.state === 'patchable') process.stdout.write(`可打补丁（当前未打）：${file}\n`)
    else process.stdout.write(`无法处理（${report.state}）：${report.message ?? file ?? ''}\n`)
    process.exitCode = report.state === 'patchable' ? 1 : 0
    return
  }

  const outcome = ensureThemePatch(null)
  if (json) process.stdout.write(`${JSON.stringify(outcome)}\n`)
  else if (outcome.state === 'patched') process.stdout.write(`补丁已应用：${outcome.path}\n`)
  else if (outcome.state === 'missing') process.stdout.write(`未找到 ${THEME_PACKAGE}\n`)
  else process.stdout.write(`失败（${outcome.state}）：${outcome.message ?? outcome.path ?? ''}\n`)
  process.exitCode = outcome.state === 'patched' || outcome.state === 'missing' ? 0 : 2
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
  } catch {
    return false
  }
})()

if (invokedDirectly) main()
