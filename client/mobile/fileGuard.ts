// 移动端文件守卫（issue #17）：dsh-web 在手机上点「文件链接」会触发桌面端
// workspaces.openPath(open <path>)，既打不开（文件在电脑上），又会抛
// "path open failed". 这里做两件事：
//   1) 捕获阶段拦截这类激活（点击 / 键盘），改为弹一个提示；
//   2) 在每个文件链接旁注入一个「复制」按钮，点它经主机 RPC 读文件正文再写剪贴板。
// 另外隐藏「添加工作区」入口（手机上配工作区无意义）。
// 移植自 dsh-web-mobile（MIT）。
//
// 识别方式：不依赖 dsh-web 的 hash 类名（每次构建都变），只认「文本像文件路径的
// <button>/<a>」——文件链接按钮的文案就是路径（如 lib/proxy.mjs / /Users/.../x.ts）。

import { subscribeDom, mutationElement, type ContentBatch } from './domScheduler.ts'

/** 手机上点击文件时弹出的提示。 */
const GUARD_MSG = '手机上无法直接打开电脑上的文件'
/** 「添加工作区」入口的文案（随语言变化），两种都覆盖。 */
const WS_LABELS = ['添加工作区', '添加工作区…', 'Add workspace', 'Add workspace…']
/** 复制按钮文案。 */
const COPY_LABEL = '复制'

/** 主机 fileRead 回调返回结构（与 client/api.js 的 FileReadResult 对齐）。 */
interface ReadFileResponse {
  ok: boolean;
  value?: { content: string; path: string; size: number };
  error?: { message: string };
}

/** 文本是否像文件路径：绝对路径 / 相对路径 / 带扩展名的目录路径。 */
function looksLikeFilePath(text: string | null): boolean {
  const t = (text ?? '').trim()
  if (t.length < 3 || t.length > 320) return false
  if (/^(\/|~\/|\.\.?\/|[A-Za-z]:\\)/.test(t)) return true
  if (/\/[\w.\-]+\.\w{1,12}$/.test(t)) return true
  if (/[\w.\-]+\/[\w.\-]+\.\w{1,12}/.test(t)) return true
  return false
}

/** 写剪贴板：优先 navigator.clipboard，非安全上下文（局域网 http）回退 execCommand。 */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* 回退 */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.top = '-9999px'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.focus()
    ta.select()
    const okCopy = document.execCommand('copy')
    ta.remove()
    return okCopy
  } catch {
    return false
  }
}

export function startFileGuard(
  readFile: (path: string) => Promise<ReadFileResponse>,
): () => void {
  // 轻量 toast：自包含，不依赖 dsh-pocket 面板的 React 状态。
  let toastEl: HTMLElement | null = null
  let toastTimer: number | null = null
  const showToast = (text: string): void => {
    if (toastEl === null) {
      toastEl = document.createElement('div')
      toastEl.setAttribute('data-mobile-nav', 'file-guard-toast')
      Object.assign(toastEl.style, {
        position: 'fixed',
        left: '50%',
        bottom: '64px',
        transform: 'translateX(-50%)',
        maxWidth: '84vw',
        zIndex: '9999',
        padding: '10px 14px',
        borderRadius: '10px',
        background: 'rgba(20,22,28,.92)',
        color: '#fff',
        fontSize: '13px',
        lineHeight: '1.4',
        textAlign: 'center',
        fontFamily: 'inherit',
        boxShadow: '0 4px 16px rgba(0,0,0,.28)',
        pointerEvents: 'none',
        opacity: '0',
        transition: 'opacity .18s ease',
      } as CSSStyleDeclaration)
      document.body.appendChild(toastEl)
    }
    toastEl.textContent = text
    requestAnimationFrame(() => {
      if (toastEl !== null) toastEl.style.opacity = '1'
    })
    if (toastTimer !== null) window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
      if (toastEl !== null) toastEl.style.opacity = '0'
    }, 2600)
  }

  // 捕获阶段拦截文件链接的激活。按钮的键盘激活（Enter/Space）会派发 click，
  // 因此只拦 click 即可同时覆盖鼠标与键盘，避免重复处理。
  const onClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null
    if (target === null) return
    const el = target.closest('button, a') as HTMLElement | null
    if (el === null) return
    if (!looksLikeFilePath(el.textContent)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    showToast(GUARD_MSG)
  }
  document.addEventListener('click', onClick, true)

  // 在文件链接旁注入「复制」按钮：点它经主机 RPC 读文件正文再写剪贴板。
  // 用 data-mobile-nav-copy 标记已处理的链接，避免重复注入；React 重渲染会
  // 产生新元素（无标记），调度器会在批次里把新节点送回来重新补上按钮。
  const injectOne = (el: Element): void => {
    if (el.getAttribute('data-mobile-nav-copy') === '1') return
    const txt = (el.textContent ?? '').trim()
    if (!looksLikeFilePath(txt)) return
    el.setAttribute('data-mobile-nav-copy', '1')
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.setAttribute('data-mobile-nav', 'copy-file')
    btn.textContent = COPY_LABEL
    btn.addEventListener('click', async (e) => {
      e.preventDefault()
      e.stopPropagation()
      const filePath = (el.textContent ?? '').trim()
      btn.disabled = true
      btn.textContent = '…'
      try {
        const res = await readFile(filePath)
        if (!res?.ok) {
          showToast(res?.error?.message ?? '复制失败')
          return
        }
        const content = res.value?.content ?? ''
        const copied = await copyText(content)
        if (copied) {
          const kb = Math.max(1, Math.round((res.value?.size ?? content.length) / 1024))
          showToast(`已复制文件内容（${kb} KB）`)
        } else {
          showToast('复制失败，请手动选择')
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '复制失败')
      } finally {
        btn.disabled = false
        btn.textContent = COPY_LABEL
      }
    })
    el.parentElement?.insertBefore(btn, el.nextSibling)
  }
  /** 在给定子树的按钮/链接里补注入（root 自身也参与，它可能正是按钮）。 */
  const injectWithin = (root: Element): void => {
    if (root.matches('button, a')) injectOne(root)
    for (const el of root.querySelectorAll('button, a')) injectOne(el)
  }
  // 性能修复 P0-1：改前这里是 `injectCopyButtons()` 全树扫 `button, a`，
  // 并且 observer 的回调又是 `injectCopyButtons()` —— 自我递归式的全树扫描，
  // 流式输出期间每批 DOM 变更都扫一遍整个文档。
  // 改后：初始仍全量扫一次（挂载时保证既有链接都有按钮），之后只处理本批
  // 新增节点（React 重渲染产生的新元素）与文本被改写的按钮/链接（文案变成路径）。
  // 触发条件与原 observer 一致（childList + subtree，即窄屏下所有元素增删），
  // 变的只是「扫多大范围」：只扫本次新增的那片 DOM，不再扫全文档。
  injectWithin(document.body)
  const unsubscribeCopy = subscribeDom({
    content: (batch) => {
      for (const node of batch.added) {
        const el = mutationElement(node)
        if (el !== null) injectWithin(el)
      }
      for (const el of batch.texts) {
        const link = el.closest('button, a')
        if (link !== null) injectOne(link)
      }
    },
  })

  // 隐藏「添加工作区」入口：图标按钮由 mobile.css.ts 按 aria-label 隐藏；
  // 下拉菜单里的文本项 CSS 选不到，这里按文案兜底（只在新增节点时检查，省开销）。
  const checkWsOne = (el: Element): void => {
    const target = el as HTMLElement
    const txt = (target.getAttribute('aria-label') ?? target.textContent ?? '').trim()
    if (WS_LABELS.includes(txt)) {
      target.style.display = 'none'
      target.setAttribute('data-mobile-nav-hide', 'add-workspace')
    }
  }
  const WS_SEL = '[role="menuitem"],[role="option"],li,button,a'
  const checkWsWithin = (root: Element): void => {
    checkWsOne(root)
    for (const el of root.querySelectorAll(WS_SEL)) checkWsOne(el)
  }
  // 性能修复 P0-1：改前这是**第三个**自建 observer（body childList+subtree），
  // 与上面的复制按钮 observer 完全重叠 —— 同一批变更被两个全树 observer 各处理一次。
  // 改后并入共享调度器的同一批次，只处理本批新增节点（该消费者本来就只关心新增，
  // 语义不变），且与复制按钮共用一次 DOM 观察。
  for (const el of document.querySelectorAll(WS_SEL)) checkWsOne(el)
  const unsubscribeWs = subscribeDom({
    content: (batch: ContentBatch) => {
      for (const node of batch.added) {
        const el = mutationElement(node)
        if (el !== null) checkWsWithin(el)
      }
    },
  })

  return () => {
    document.removeEventListener('click', onClick, true)
    unsubscribeCopy()
    unsubscribeWs()
    if (toastTimer !== null) window.clearTimeout(toastTimer)
    toastEl?.remove()
  }
}
