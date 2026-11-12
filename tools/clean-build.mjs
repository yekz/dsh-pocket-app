#!/usr/bin/env node
// 打包后清理：只删**可以再生成**的中间产物，绝不动 cargo / gradle 的下载与编译缓存
// （那些才是下次打包快的原因）。磁盘吃紧时 `npm run android` 一次能吐出 4GB 上下。
//
// 刻意保留：
//   ~/.cargo/registry、~/.cargo/git      依赖源码与索引
//   ~/.gradle/caches、~/.gradle/wrapper  gradle 缓存与发行版
//   app/src-tauri/target/<triple>/release/{deps,build}  Rust release 增量
//
// 可以删：
//   app/src-tauri/target/debug           release 打包从不使用
//   app/src-tauri/gen/android/app/build  gradle 输出（APK 已复制到 dist/）
//   app/src-tauri/gen/android/app/.cxx   NDK 中间目录
//   dist/ 里的旧包（--keep-dist 时跳过）

import { execFileSync } from 'node:child_process'
import { readdirSync, rmSync, statSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const keepDist = process.argv.includes('--keep-dist')

const targets = [
  'app/src-tauri/target/debug',
  'app/src-tauri/gen/android/app/build',
  'app/src-tauri/gen/android/app/.cxx',
  'app/src-tauri/gen/android/build/intermediates',
]

function dirSize(p) {
  if (!existsSync(p)) return 0
  try {
    return Number(execFileSync('du', ['-sk', p], { encoding: 'utf8' }).split('\t')[0]) * 1024
  } catch {
    return 0
  }
}

function freeBytes() {
  try {
    const out = execFileSync('df', ['-k', root], { encoding: 'utf8' })
    const cols = out.trim().split('\n').pop().split(/\s+/)
    return Number(cols[3]) * 1024
  } catch {
    return 0
  }
}

const gb = (n) => `${(n / 1024 ** 3).toFixed(2)} GB`
const before = freeBytes()
let freed = 0

for (const rel of targets) {
  const p = join(root, rel)
  if (!existsSync(p)) continue
  const size = dirSize(p)
  rmSync(p, { recursive: true, force: true })
  freed += size
  console.log(`removed ${rel}  (${gb(size)})`)
}

if (!keepDist) {
  // dist/ 只留最新的 app / apk / dmg：同名多份通常是重命名遗留
  const dist = join(root, 'dist')
  if (existsSync(dist)) {
    const keep = new Set(['DSH Pocket.app', 'dsh-pocket-android-arm64.apk', 'dsh-pocket-macos-arm64.dmg'])
    for (const name of readdirSync(dist)) {
      if (keep.has(name)) continue
      const p = join(dist, name)
      const size = statSync(p).isDirectory() ? dirSize(p) : statSync(p).size
      rmSync(p, { recursive: true, force: true })
      freed += size
      console.log(`removed dist/${name}  (${gb(size)})`)
    }
  }
}

const after = freeBytes()
console.log(`\n清理完成：释放 ${gb(freed)}，可用空间 ${gb(after)}（此前 ${gb(before)}）`)
