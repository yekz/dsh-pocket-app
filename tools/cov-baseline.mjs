// 覆盖率棘轮：行 / 分支 / 函数三项只许升，不许降。
//
// 跑 `npm run test:cov`，从汇总表里取 `all files` 那一行，和
// tools/coverage-baseline.json 比。任何一项低于基线就退出 1——覆盖率
// 静默下滑比覆盖率低更危险，它会让下一个人以为测试还厚。
//
// 提升后跑 `node tools/cov-baseline.mjs --update` 把新基线写回去，
// 并把结果同步进 docs/testing/测试体系.md §5。
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const baselineFile = fileURLToPath(new URL('./coverage-baseline.json', import.meta.url))
// Node 小版本之间统计口径会有零点几的抖动，给半个百分点容差；再多就是真的掉了。
const TOLERANCE = 0.5

const update = process.argv.includes('--update')

const run = spawnSync('npm', ['run', 'test:cov', '--silent'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 128 * 1024 * 1024,
  shell: process.platform === 'win32'
})
const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`
if (run.status !== 0) {
  console.error('测试没跑过，覆盖率没有意义。先修红再谈棘轮。')
  console.error(output.split('\n').slice(-40).join('\n'))
  process.exit(1)
}

const row = output.match(/all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|/)
if (!row) {
  console.error('没在 test:cov 输出里找到 `all files` 汇总行——Node 版本变了？')
  process.exit(1)
}

const current = {
  line: Number(row[1]),
  branch: Number(row[2]),
  functions: Number(row[3])
}
const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'))
const labels = { line: '行', branch: '分支', functions: '函数' }

if (update) {
  const merged = {
    ...baseline,
    ...Object.fromEntries(Object.entries(current).map(([key, value]) => [key, value > (baseline[key] ?? 0) ? value : baseline[key]])),
    updatedAt: new Date().toISOString().slice(0, 10)
  }
  writeFileSync(baselineFile, `${JSON.stringify(merged, null, 2)}\n`)
  console.log(`基线已更新：行 ${merged.line}% / 分支 ${merged.branch}% / 函数 ${merged.functions}%（${merged.updatedAt}）`)
  process.exit(0)
}

const regressions = Object.entries(current)
  .filter(([key, value]) => value < (baseline[key] ?? 0) - TOLERANCE)
  .map(([key, value]) => `${labels[key]} ${value}% < 基线 ${baseline[key]}%`)

const summary = Object.entries(current).map(([key, value]) => `${labels[key]} ${value}%`).join(' / ')
if (regressions.length > 0) {
  console.error(`覆盖率掉了：${regressions.join('；')}（当前 ${summary}）`)
  console.error('补测试，或确认是有意收缩后在 PR 里说明并更新基线。')
  process.exit(1)
}
console.log(`覆盖率不低于基线：${summary}（基线 行 ${baseline.line}% / 分支 ${baseline.branch}% / 函数 ${baseline.functions}%）`)
