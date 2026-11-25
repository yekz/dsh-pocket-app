// DSH primitives 图标导出的跨版本兼容层。
//
// 判据：不同 DSH 版本对同一图标给出 `Icon<Name>OutlineRegular|Medium`
// 或带 `16` 尺寸后缀的候选名；这些名字不会同时存在。静态具名导入缺失导出
// 在 ESM 链接期就报错，比运行期 undefined 更难定位。
// 这里按候选顺序在运行时解析，全部未命中返回 null（绝不返回 undefined），
// 调用方用文字字形兜底。否则 slot 条目整条渲染失败：样式表虽已注入，
// `data-mobile-nav="frame"` 标记挂不上，侧栏占位把正文挤成一列。
//
// 纯数据 + 纯函数、无 DOM 依赖，便于 `node --test` 直接引（test/icon-compat.test.js）。

/** 每个图标按「新名优先、旧名兜底」的候选顺序。 */
export const MOBILE_ICON_CANDIDATES = {
  panelLeft: [
    'IconPanelLeftOutlineRegular',
    'IconPanelLeftOutlineMedium',
    'IconPanelLeftOutline16',
    'IconPanelLeftOutline',
  ],
  download: [
    'IconDownloadOutlineRegular',
    'IconDownloadOutlineMedium',
    'IconDownloadOutline16',
    'IconDownloadOutline',
  ],
  folderOpen: [
    'IconFolderOpenOutlineRegular',
    'IconFolderOpenOutlineMedium',
    'IconFolderOpenOutline16',
    'IconFolderOpenOutline',
    'IconFolderOpen',
  ],
}

/** 解析不到图标时用的文字字形（保证按钮仍然可见、可点、可读）。 */
export const MOBILE_ICON_FALLBACK = {
  panelLeft: '☰',
  download: '⤓',
  folderOpen: '▤',
}

/**
 * 注册表里的某个导出能不能当 React 组件渲染。
 * 组件可能是函数，也可能是对象（memo / forwardRef / class 组件），所以两者都收；
 * 数字、字符串、null、undefined 一律不算 —— 它们正是打崩 slot 的元凶。
 * @param value - 待判定的导出值。
 * @returns 可渲染时为 true。
 */
export function isRenderableIcon(value) {
  if (typeof value === 'function') return true
  return typeof value === 'object' && value !== null
}

/**
 * 按候选顺序取第一个可渲染的导出。
 * @param registry - 宿主 primitives 命名空间（可能为 null/不是对象）。
 * @param names - 候选导出名，按优先级排列。
 * @returns 命中的组件；一个都没有时返回 null（**绝不返回 undefined**）。
 */
export function pickIcon(registry, names) {
  if (registry === null || typeof registry !== 'object') return null
  for (const name of names) {
    const candidate = registry[name]
    if (isRenderableIcon(candidate)) return candidate
  }
  return null
}

/**
 * 把宿主 primitives 命名空间解析成移动端要用的三个图标。
 * @param registry - 宿主 primitives 命名空间。
 * @returns `{ panelLeft, download, folderOpen }`，缺的为 null（不是 undefined）。
 */
export function resolveMobileIcons(registry) {
  const resolved = {}
  for (const [key, names] of Object.entries(MOBILE_ICON_CANDIDATES)) {
    resolved[key] = pickIcon(registry, names)
  }
  return resolved
}
