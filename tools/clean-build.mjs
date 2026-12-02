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
//   macOS 系统 TMPDIR 里本仓测试遗留（前缀 + 1 小时门槛，见 clean-temp-dirs.mjs）
// --temp-only 只做最后这条平台清理，不碰上面的构建中间产物与 dist/。

import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { cleanupForPlatform } from './clean-temp-dirs.mjs'
import { devModeProblem } from './native-lib.mjs'

const root = resolve(import.meta.dirname, '..')
const keepDist = process.argv.includes('--keep-dist')
const collect = process.argv.includes('--collect')
// --temp-only 只走平台分派这一步，用来当场清存量，不碰构建中间产物。
const tempOnly = process.argv.includes('--temp-only')

const targets = tempOnly ? [] : [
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

// --collect：先把手打的产物复制进 dist/，再清理（否则 APK 跟着 build/ 一起没了）
if (collect && !tempOnly) {
  // 收包前先验原生库：dev 模式（裸 cargo build 出来的）装上只有一行红字，
  // 发出去等于发一个打不开的版本（0.3.57 就是这么坏的）。判据见 tools/native-lib.mjs。
  const nativeLib = join(root, 'app/src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a/libdsh_pocket_app_lib.so')
  if (existsSync(nativeLib)) {
    const problem = devModeProblem(readFileSync(nativeLib))
    if (problem) {
      console.error(`[clean-build] 拒绝收包 —— ${problem}`)
      process.exit(1)
    }
    console.log(`verified ${(statSync(nativeLib).size / 1024 / 1024).toFixed(2)} MB 原生库含内嵌前端`)
  }
  const distDir = join(root, 'dist')
  mkdirSync(distDir, { recursive: true })
  const copies = [
    ['app/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk', 'dsh-pocket-android-arm64.apk'],
    ['app/src-tauri/target/release/bundle/macos/DSH Pocket.app', 'DSH Pocket.app'],
  ]
  for (const [from, to] of copies) {
    const src = join(root, from)
    if (!existsSync(src)) continue
    rmSync(join(distDir, to), { recursive: true, force: true })
    cpSync(src, join(distDir, to), { recursive: true })
    console.log(`collected ${to}`)
  }
  // 非 APK 产物没有内嵌版本，publish-update 靠旁边的 .version 标记确认它是本版。
  // 版本从 app/package.json 读唯一真源，不在这里复制一份数字。
  const builtVersion = JSON.parse(readFileSync(join(root, 'app/package.json'), 'utf8')).version
  const stampVersion = (name) => writeFileSync(join(distDir, `${name}.version`), `${builtVersion}\n`)
  const dmgDir = join(root, 'app/src-tauri/target/release/bundle/dmg')
  if (existsSync(dmgDir)) {
    const dmg = readdirSync(dmgDir).find((f) => f.endsWith('.dmg'))
    if (dmg) {
      rmSync(join(distDir, 'dsh-pocket-macos-arm64.dmg'), { force: true })
      cpSync(join(dmgDir, dmg), join(distDir, 'dsh-pocket-macos-arm64.dmg'))
      stampVersion('dsh-pocket-macos-arm64.dmg')
      console.log('collected dsh-pocket-macos-arm64.dmg')
    }
  }
  // Windows 只有 NSIS 安装包一个形态：.exe 自带卸载、能覆盖安装旧版，
  // 比 msi 少一次「点两下才知道装哪」的选择。产物名里的架构由 tauri 定，
  // 这里统一改成固定名字，update.json 里的 URL 才能跨版本稳定。
  const nsisDir = join(root, 'app/src-tauri/target/release/bundle/nsis')
  if (existsSync(nsisDir)) {
    // 必须按修改时间取最新的那个：这个目录会攒下历史版本
    // （`DSH Pocket_0.3.96_x64-setup.exe` 和 `0.3.97` 并存），
    // 简单的 endsWith('.exe') 会稳定命中旧的那个，发布时把上一版当新版传上去。
    const exe = readdirSync(nsisDir)
      .filter((f) => f.endsWith('.exe'))
      .map((f) => ({ f, at: statSync(join(nsisDir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at)[0]?.f
    if (exe) {
      rmSync(join(distDir, 'dsh-pocket-windows-x64-setup.exe'), { force: true })
      cpSync(join(nsisDir, exe), join(distDir, 'dsh-pocket-windows-x64-setup.exe'))
      stampVersion('dsh-pocket-windows-x64-setup.exe')
      console.log(`collected dsh-pocket-windows-x64-setup.exe (${exe})`)
    }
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

if (!keepDist && !tempOnly) {
  // dist/ 只留最新的 app / apk / dmg：同名多份通常是重命名遗留
  const dist = join(root, 'dist')
  if (existsSync(dist)) {
    // update.json 是 publish-update 写的发布清单，不是可再生成的中间产物：
    // 删掉它，App 端更新检查就拿不到清单。这里只清掉清单之外的陈旧包。
    const keep = new Set(['DSH Pocket.app', 'dsh-pocket-android-arm64.apk', 'dsh-pocket-macos-arm64.dmg', 'dsh-pocket-windows-x64-setup.exe', 'update.json'])
    for (const name of readdirSync(dist)) {
      if (keep.has(name) || name.endsWith('.version')) continue
      const p = join(dist, name)
      const size = statSync(p).isDirectory() ? dirSize(p) : statSync(p).size
      rmSync(p, { recursive: true, force: true })
      freed += size
      console.log(`removed dist/${name}  (${gb(size)})`)
    }
  }
}

// 同一条清理流程先看平台：macOS 清 /var/folders 的测试遗留，其它平台只走上面的公共中间产物。
if (process.platform === 'darwin') {
  const stale = cleanupForPlatform({ platform: process.platform })
  freed += stale.bytes
  console.log(`[clean-temp] macOS 测试临时目录：清理 ${stale.removed} 个（${gb(stale.bytes)}）`)
} else {
  console.log(`[clean-temp] ${process.platform} 平台：跳过 macOS 临时目录清理`)
}

const after = freeBytes()
console.log(`\n清理完成：释放 ${gb(freed)}，可用空间 ${gb(after)}（此前 ${gb(before)}）`)
