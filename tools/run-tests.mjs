#!/usr/bin/env node
// 测试临时目录收口：macOS 上每次测试用独立临时根，跑完删掉。
// 背景：直接用系统 TMPDIR 时，mkdtempSync 创建的目录没人回收，约 156 轮后积到 15 GB。
// 只改环境变量，不动测试参数与退出码；非 macOS 原样透传。
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { WRAPPER_TEMP_PREFIX } from './clean-temp-dirs.mjs'

const args = process.argv.slice(2)

function run(env) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', env })
  if (result.error) {
    console.error(`[run-tests] 启动测试失败：${result.error.message}`)
    return 1
  }
  return result.status ?? 1
}

if (process.platform !== 'darwin') {
  process.exit(run(process.env))
}

const tempRoot = mkdtempSync(join(tmpdir(), WRAPPER_TEMP_PREFIX))
const env = { ...process.env, TMPDIR: tempRoot, TMP: tempRoot, TEMP: tempRoot }
let status = 1
try {
  status = run(env)
} finally {
  try {
    rmSync(tempRoot, { recursive: true, force: true })
  } catch (err) {
    console.error(`[run-tests] 清理临时根失败：${err.message}`)
  }
}
process.exit(status)
