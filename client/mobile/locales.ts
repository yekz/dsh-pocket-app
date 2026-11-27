/** `pocketMobileNav` namespace dictionaries: drawer controls. */
export const NS = 'pocketMobileNav'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'open': '打开目录',
  'sessionLog': '导出会话日志',
  'files': '文件浏览',
  'copy': '复制',
  // 与 pocket 词典的 copied 文本保持一致（test/guards/client-contract-ssot.test.js 钉住）。
  'copied': '已复制',
} as const

/** English dictionary, key-identical to the Chinese source of truth. */
export const en: Record<MobileNavKey, string> = {
  'open': 'Open directory',
  'sessionLog': 'Session log',
  'files': 'Files',
  'copy': 'Copy',
  'copied': 'Copied',
}

/** Key domain of the `pocketMobileNav` namespace (zh is the source of truth). */
export type MobileNavKey = keyof typeof zh
