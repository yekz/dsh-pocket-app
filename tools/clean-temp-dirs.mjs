// 测试临时目录清理逻辑，由 tools/clean-build.mjs 这一条清理流程按平台调用。
// 背景：npm test 曾在 macOS 的 /var/folders 留下约 15 GB，hubtest- 里的 50 MB big.bin 是大头。
// 刻意不碰：非本仓前缀、符号链接、阈值内的目录、包装器自己的临时根（它自己会删）。
import { lstatSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const DEFAULT_MAX_AGE_MS = 60 * 60 * 1000
export const WRAPPER_TEMP_PREFIX = 'dsh-pocket-tests-'

// 前缀来自 test/** 里全部 mkdtemp / mkdtempSync 调用。新增调用点时同步这里。
export const TEST_TEMP_PREFIXES = [
  'hubtest-', 'hub-e2e-', 'dltest-',
  'previewtest-', 'previewdiff-', 'diff-e2e-',
  'check-walk-', 'check-syntax-', 'check-artifact-',
  'dsh-asar-header-', 'dsh-plist-',
  'mid-m8-', 'mid-tools-', 'low-tools-',
  'pocket-rev-', 'pocket-keywords-', 'dcc-theme-patch-',
  'dshp-', 'dsh-pocket-', 'smoke-',
]

export function isStaleTestTempDir(name, mtimeMs, now = Date.now(), maxAgeMs = DEFAULT_MAX_AGE_MS) {
  if (typeof name !== 'string' || !Number.isFinite(mtimeMs) || mtimeMs <= 0) return false
  if (name.startsWith(WRAPPER_TEMP_PREFIX)) return false
  if (!TEST_TEMP_PREFIXES.some((prefix) => name.startsWith(prefix))) return false
  return now - mtimeMs > maxAgeMs
}

function dirSize(root) {
  let bytes = 0
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const p = join(dir, entry.name)
      try {
        if (entry.isDirectory()) stack.push(p)
        else if (entry.isFile()) bytes += statSync(p).size
      } catch {
        // 并发删除或权限不足：跳过这一项，不影响其它目录的清理判定。
      }
    }
  }
  return bytes
}

export function cleanStaleTestTempDirs({
  tmpRoot = tmpdir(),
  now = Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  dryRun = false,
} = {}) {
  let removed = 0
  let bytes = 0
  let entries
  try {
    entries = readdirSync(tmpRoot, { withFileTypes: true })
  } catch {
    return { removed, bytes }
  }
  for (const entry of entries) {
    // 符号链接的 isDirectory() 为 false，不会跟着链接删到别处。
    if (!entry.isDirectory()) continue
    let mtimeMs
    try {
      mtimeMs = lstatSync(join(tmpRoot, entry.name)).mtimeMs
    } catch {
      continue
    }
    if (!isStaleTestTempDir(entry.name, mtimeMs, now, maxAgeMs)) continue
    const dir = join(tmpRoot, entry.name)
    bytes += dirSize(dir)
    if (dryRun) continue
    try {
      rmSync(dir, { recursive: true, force: true })
      removed += 1
    } catch {
      // 别的进程正占用：这一轮跳过，下一轮再清。
    }
  }
  return { removed, bytes }
}

// 平台分派只在这里做一次，由唯一的清理流程调用。
// macOS 清 /var/folders 里的测试遗留；其它平台没有这个目录，返回跳过。
export function cleanupForPlatform({ platform = process.platform, ...opts } = {}) {
  if (platform === 'darwin') return { ...cleanStaleTestTempDirs(opts), skipped: false }
  return { removed: 0, bytes: 0, skipped: true }
}
