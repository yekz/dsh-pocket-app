// dsh-web-mobile 移植（MIT，见 LICENSE.dsh-web-mobile）：移动端适配的 client 侧实现。
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import { MobileNavToggle } from './MobileNavToggle.tsx'
import { MobileNavOverlay } from './MobileNavOverlay.tsx'
import { MobileDrawerFooter } from './MobileDrawerFooter.tsx'
import { startFileGuard } from './fileGuard.ts'
import { subscribeDom, mutationElement, type AttributeBatch, type ContentBatch } from './domScheduler.ts'
import { MOBILE_CSS } from './mobile.css.ts'
import { POCKET_RPC_CHANNEL, POCKET_ENDPOINTS, MOBILE_RIGHTBAR_ATTRIBUTE, MOBILE_RIGHTBAR_EVENT } from '../api.js'
import { NS, en, zh } from './locales.ts'
import type { MobileNavKey } from './locales.ts'
import { resolveLayout, persistLayoutFromUrl } from './layout-mode.mjs'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Directory-drawer controls copy. */
    'pocketMobileNav': MobileNavKey
  }
}

/** Required services (cordis fiber inject — the loader passes all module exports as an object plugin). */

/**
 * Mobile-adaptive shell, browser half: injects the mobile stylesheet, then
 * contributes the directory toggle to the session header and the backdrop +
 * floating button to the shell overlay.
 * @param ctx - client root context.
 */
export function mobileApply(ctx): void {
  // 布局模式（issue #74）：URL 参数 > localStorage > auto(=matchMedia)。
  // desktop 模式（宽屏手机/平板强制电脑布局）下整段 mobile 效果都不挂——
  // 不加 styles、不挂 slots、不跑 effects，直接走 DSH 原生桌面 UI。
  const urlValue = new URL(window.location.href).searchParams.get('dsh-layout') ?? '';
  const narrowMQ = window.matchMedia('(max-width: 1023px)');
  const stored = persistLayoutFromUrl(urlValue);
  const layout = resolveLayout({ urlValue, stored, narrowMatch: narrowMQ.matches });
  document.body?.setAttribute('data-dsh-pocket-layout', layout);
  if (layout === 'desktop') return;
  // 强制 mobile：narrow 永远 true；宽度变化不再切换（用户已显式选 mobile）
  // auto 模式：narrow 是真实的 matchMedia，宽度变化会触发 effect 挂载/卸载
  let narrow: MediaQueryList = narrowMQ;
  if (layout === 'mobile') {
    narrow = { matches: true, addEventListener: () => {}, removeEventListener: () => {} } as MediaQueryList;
  }

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-mobile-nav: dictionaries')

  ctx.effect(() => {
    let active = true
    const applyEnabled = (enabled: boolean): void => {
      document.body?.setAttribute(MOBILE_RIGHTBAR_ATTRIBUTE, enabled ? 'on' : 'off')
    }
    const onChange = (event: Event): void => {
      applyEnabled((event as CustomEvent<{ enabled?: boolean }>).detail?.enabled === true)
    }
    const load = async (): Promise<void> => {
      try {
        const result = await ctx.connection.rpc.call(POCKET_RPC_CHANNEL, POCKET_ENDPOINTS.status, {}) as {
          ok?: boolean
          value?: { mobileRightbarEnabled?: boolean }
        }
        if (active) applyEnabled(result?.ok === true ? result.value?.mobileRightbarEnabled !== false : true)
      } catch {
        if (active) applyEnabled(true)
      }
    }
    window.addEventListener(MOBILE_RIGHTBAR_EVENT, onChange)
    void load()
    return () => {
      active = false
      window.removeEventListener(MOBILE_RIGHTBAR_EVENT, onChange)
      document.body?.removeAttribute(MOBILE_RIGHTBAR_ATTRIBUTE)
    }
  }, 'dsh-mobile-nav: optional right sidebar')

  ctx.effect(() => {
    const tag = document.createElement('style')
    tag.dataset.plugin = '@dsh-external/dsh-mobile-nav'
    tag.dataset.pluginCss = '@dsh-external/dsh-mobile-nav/mobile.css'
    tag.textContent = MOBILE_CSS
    document.head.appendChild(tag)
    return () => {
      tag.remove()
    }
  }, 'dsh-mobile-nav: styles')

  // 键盘展开检测（手机端）：键盘起来后收起输入区下面的模型行与 token 统计行，
  // 把高度让给输入与会话内容。不能在 :focus-within 上做——点输入框那一刻改
  // composer 布局，Android WebView 会重排并丢掉输入焦点，键盘根本弹不起来。
  // 这里只在「高度真的缩水」时判定键盘展开：focusin 时记录基线高度，之后高度
  // 比基线小 150px 以上算键盘打开，回到基线 80px 以内算关闭。resize 与
  // visualViewport.resize 都监听，覆盖 adjustResize 与浮层两种键盘实现。
  ctx.effect(() => {
    const vv = window.visualViewport
    // 键盘展开时 Android/iOS 的布局视口（innerHeight）都不缩，只有
    // visualViewport.height 缩——所以必须用 vv 的高度，取 max(innerHeight, vv)
    // 会让「缩水」永远测不出来（innerHeight 一直是全屏高）。
    const height = (): number => (vv ? vv.height : window.innerHeight)
    const inComposer = (el: Element | null): boolean =>
      !!el && !!el.closest('[data-composer-card="true"]')
    let base = 0
    let open = false
    const apply = (next: boolean): void => {
      if (next === open) return
      open = next
      document.body?.setAttribute('data-dsh-keyboard', next ? 'open' : 'closed')
      if (!next) return
      // 兜底：万一这一下布局变化真的把焦点弄丢了，把输入框拉回来，
      // 否则类名留着、键盘却关了，界面会卡在收起态。
      window.setTimeout(() => {
        if (!open || inComposer(document.activeElement)) return
        document
          .querySelector<HTMLElement>(
            '[data-composer-card="true"] [contenteditable="true"], [data-composer-card="true"] textarea',
          )
          ?.focus({ preventScroll: true })
      }, 60)
    }
    const measure = (): void => {
      const current = height()
      if (!base) {
        base = current
        return
      }
      const shrunk = base - current
      if (!open && shrunk > 150) apply(true)
      else if (open && shrunk < 80) apply(false)
    }
    const onFocusIn = (event: FocusEvent): void => {
      if (!inComposer(event.target as Element)) return
      // 焦点刚进输入卡时键盘还没展开，此刻高度就是基线；先复位再下一帧量。
      base = height()
      apply(false)
      requestAnimationFrame(measure)
    }
    const onFocusOut = (event: FocusEvent): void => {
      if (inComposer(event.target as Element)) apply(false)
    }
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', onFocusOut, true)
    window.addEventListener('resize', measure)
    vv?.addEventListener('resize', measure)
    vv?.addEventListener('scroll', measure)
    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('focusout', onFocusOut, true)
      window.removeEventListener('resize', measure)
      vv?.removeEventListener('resize', measure)
      vv?.removeEventListener('scroll', measure)
      document.body?.removeAttribute('data-dsh-keyboard')
    }
  }, 'dsh-mobile-nav: keyboard inset')

  // Phone chrome: KEEP the system status bar (no fullscreen) and make it
  // blend into the page. On narrow screens:
  // - The viewport meta gains viewport-fit=cover, so env(safe-area-inset-top)
  //   is the real status-bar / notch height and the stylesheet can push every
  //   surface below it (off notched phones, or in a browser tab where the
  //   layout viewport already sits below the status bar, the inset is 0 and
  //   nothing shifts).
  // - A theme-color meta tracks the shell background (the official theme is
  //   toggled by body[data-ds-dark-theme], which flips --dsw-alias-bg-base):
  //   Android then paints the status bar / URL bar with the page's own base
  //   color, so the status bar reads as part of the UI instead of a foreign
  //   strip. The drawer paints the same strip on iOS / notch displays.
  // - gesturestart is suppressed as the legacy-iOS fallback for double-tap
  //   zoom; modern browsers are covered by the stylesheet's
  //   touch-action: manipulation (which keeps pan and pinch zoom).
  ctx.effect(() => {
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
    const originalViewport = viewport?.content ?? ''
    const themeMeta = document.createElement('meta')
    themeMeta.name = 'theme-color'
    const bodyBg = (): string => getComputedStyle(document.body).backgroundColor

    const sync = (): void => {
      if (viewport !== null) viewport.content = 'width=device-width, initial-scale=1, viewport-fit=cover'
      themeMeta.content = bodyBg()
      if (themeMeta.parentElement === null) document.head.appendChild(themeMeta)
    }
    const restore = (): void => {
      if (viewport !== null) viewport.content = originalViewport
      themeMeta.remove()
    }
    const onGestureStart = (event: Event) => event.preventDefault()
    if (narrow.matches) sync()
    const onChange = (event: MediaQueryListEvent) => (event.matches ? sync() : restore())
    narrow.addEventListener('change', onChange)
    // 性能修复 P0-1：主题切换原本自己挂一个 MutationObserver（document.body 上
    // attributes + attributeFilter:['data-ds-dark-theme']）。改走共享调度器后，
    // 触发条件不变（仍是这个属性被改写），但与其他消费者共用同一个 attributes
    // observer，且回调被合并成「一帧一批」——同一帧内多次主题相关属性变更只跑一次
    // bodyBg()（一次 getComputedStyle 强制样式重算）。
    const unsubscribeTheme = subscribeDom({
      attributes: {
        names: ['data-ds-dark-theme'],
        run: () => {
          if (narrow.matches) themeMeta.content = bodyBg()
        },
      },
    })
    document.addEventListener('gesturestart', onGestureStart)
    return () => {
      narrow.removeEventListener('change', onChange)
      unsubscribeTheme()
      document.removeEventListener('gesturestart', onGestureStart)
      restore()
    }
  }, 'dsh-mobile-nav: status bar theme + viewport + zoom guard')

  // dsh-web-ui compatibility: the aionui explorer column would render as a
  // sheet over the whole mobile UI whenever its (persisted) expanded state
  // is active — including right after a reload, with no way out (the
  // suite's floating expand button only exists while collapsed). Instead
  // of fighting the suite's store timing, the mobile stylesheet keeps the
  // explorer column hidden by default and the header's Files action (plus
  // the drawer footer entry) opens it via the `data-aionui-explorer-open`
  // marker on the frame. This effect just clears that marker when the
  // sheet's own collapse chevron is tapped, so closing is symmetric with
  // opening.
  ctx.effect(() => {
    if (!narrow.matches) return () => {}
    const onChevronClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (target === null || !target.closest('.aionui-collapse-chevron')) return
      document.querySelector('[data-mobile-nav="frame"]')?.removeAttribute('data-aionui-explorer-open')
    }
    document.addEventListener('click', onChevronClick, true)
    return () => document.removeEventListener('click', onChevronClick, true)
  }, 'dsh-mobile-nav: aionui explorer close marker')

  // The mobile "Files" entries (header icon + drawer footer) open the
  // dsh-web-ui **aionui explorer column** — a host-side component that plain
  // DeepSeek Harness does NOT ship (issue #48). Without it the entries are
  // dead buttons (they only toggle a frame attribute; nothing ever renders).
  // Detect whether the host provides the column and mark the frame with
  // `data-mobile-nav-explorer="1|0"` so the stylesheet can hide the entries
  // on hosts without it (dsh-web-ui installs keep the feature).
  ctx.effect(() => {
    if (!narrow.matches) return () => {}
    const frame = (): HTMLElement | null => document.querySelector('[data-mobile-nav="frame"]')
    const check = () => {
      const has = document.querySelector('[data-aionui-explorer-col]') !== null
      frame()?.setAttribute('data-mobile-nav-explorer', has ? '1' : '0')
    }
    check()
    const timer = window.setTimeout(check, 1500) // 宿主懒渲染：稍后再查一次
    // 性能修复 P0-1：原本每次 body 的 childList 变更都直接跑 check()，而 check() 是
    // 两次 document.querySelector 全树查询 —— 流式输出期间按 token 频率放大。
    // 现在改接共享调度器：一帧内的变更合并成一批，并且只用本批新增节点判断
    // 「是否可能影响结果」——结果只取决于两件事：explorer 列是否存在、frame 元素
    // 是否存在。两者都没在本次变更里出现/消失时，重查必然得到同一个值，直接跳过。
    const EXPLORER = '[data-aionui-explorer-col]'
    const FRAME = '[data-mobile-nav="frame"]'
    const relevant = (el: Element): boolean =>
      el.matches(EXPLORER) ||
      el.closest(EXPLORER) !== null ||
      el.querySelector(EXPLORER) !== null ||
      el.matches(FRAME) ||
      el.closest(FRAME) !== null ||
      el.querySelector(FRAME) !== null
    const unsubscribeExplorer = subscribeDom({
      content: (batch) => {
        let hit = false
        for (const node of batch.added) {
          const el = mutationElement(node)
          if (el !== null && relevant(el)) {
            hit = true
            break
          }
        }
        if (!hit) {
          for (const target of batch.targets) {
            if (relevant(target)) {
              hit = true
              break
            }
          }
        }
        if (hit) check()
      },
    })
    return () => {
      window.clearTimeout(timer)
      unsubscribeExplorer()
    }
  }, 'dsh-mobile-nav: explorer availability (issue #48)')

  // dsh-web-ui compatibility: the aionui preview column persists its open
  // tabs in localStorage and restores them on load, which would pop the
  // preview sheet over the fresh UI after a reload. Gate it like the
  // explorer: the stylesheet keeps the column hidden unless the frame
  // carries `data-aionui-preview-open`; this effect sets that marker when
  // the user actually taps a file row in the explorer sheet, and clears it
  // whenever the suite hides the column again (collapse chevron / tab
  // close), so a restored-but-unwanted sheet never appears.
  ctx.effect(() => {
    if (!narrow.matches) return () => {}
    const frame = (): HTMLElement | null => document.querySelector('[data-mobile-nav="frame"]')
    const onTap = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (target === null) return
      if (target.closest('[data-aionui-explorer-col] [class$="_treeRow"]') === null) return
      frame()?.setAttribute('data-aionui-preview-open', '')
    }
    const sync = (): void => {
      const pv = document.querySelector('[data-aionui-preview-col]')
      if (pv === null) return
      if (getComputedStyle(pv).visibility === 'hidden') frame()?.removeAttribute('data-aionui-preview-open')
    }
    document.addEventListener('click', onTap, true)
    // 性能修复 P0-1：原本挂在 body 上 attributes+subtree、attributeFilter:['style']，
    // 每处理一次 style 变更就跑一次 document.querySelector + getComputedStyle ——
    // 强制样式重算，正是流式输出最贵的地方。改接共享调度器（仍只对 style 变更触发，
    // 触发条件不变），但先用本批变更点判断「是否可能影响 preview 列的可见性」：
    // 只关心「变更点就是该列 / 是它的祖先（祖先内联样式会传导下来）/ 含该列」三种，
    // 其余 style 变更直接跳过，不再强制样式重算。
    let pv: Element | null = null
    const column = (): Element | null => {
      if (pv !== null && pv.isConnected) return pv
      pv = document.querySelector('[data-aionui-preview-col]')
      return pv
    }
    const affectsPreview = (el: Element): boolean => {
      const col = column()
      if (col === null) return false
      return el === col || el.contains(col) || col.contains(el)
    }
    const unsubscribePreview = subscribeDom({
      attributes: {
        names: ['style'],
        run: (batch: AttributeBatch) => {
          // 列还没出现时，本批 style 变更不可能让它出现（出现是 childList 的事），
          // 直接跳过；sync() 里的 pv === null 早退语义保持不动。
          if (column() === null) return
          for (const target of batch.targets) {
            if (!affectsPreview(target)) continue
            sync()
            return
          }
        },
      },
      // 列被插入 DOM 时也要补一次校准（等价于原本「第一次 style 变更就发现它」）。
      content: (batch: ContentBatch) => {
        for (const node of batch.added) {
          const el = mutationElement(node)
          if (el === null) continue
          pv = null // 本批可能有新列进来，丢掉缓存重查
          if (el.matches('[data-aionui-preview-col]') || el.querySelector('[data-aionui-preview-col]') !== null) {
            sync()
            return
          }
        }
      },
    })
    sync()
    return () => {
      document.removeEventListener('click', onTap, true)
      unsubscribePreview()
    }
  }, 'dsh-mobile-nav: preview sheet open marker')

  // The official conversation status row (turns / steps / LLM time / TTFT /
  // cache) has a hashed class, so the stylesheet cannot target it directly.
  // Its stable boundary is the official conversation.composer.dock slot. Mark
  // only the metrics root inside that slot; never scan every *_root under the
  // composer because the editor itself is now contenteditable (not textarea)
  // and its root also contains the dock text.
  ctx.effect(() => {
    if (!narrow.matches) return () => {}
    // The composer root renders the TPS readout ("TPS 89.4 tok/s") as its
    // own row BELOW the status strip; fold it into the strip so every
    // metric scrolls together. The suite re-renders its own tree, so this
    // must be idempotent and re-run on every mutation.
    const moveTps = (stats: Element): void => {
      if ([...stats.children].some((c) => /^TPS\s+\d/.test((c.textContent ?? '').trim()))) return
      const stack = stats.closest('[class$="_composerStack"]')
      if (stack === null) return
      for (const el of stack.querySelectorAll('div')) {
        const text = (el.textContent ?? '').trim()
        if (!/^TPS\s+\d/.test(text)) continue
        if (el.children.length > 0) continue
        stats.appendChild(el)
        return
      }
    }
    // 性能修复 P0-1：改前这里是「body 上 childList+subtree 的 observer → mark()」，
    // 而 mark() 每次都用 document.querySelectorAll 扫全文档匹配 composer dock 里的
    // 所有 *_root 并逐个读 textContent —— 流式输出期间每个 token 级 DOM 变更都跑一次
    // 全树选择器查询。现在分两步收窄：
    //   1) 触发收窄：只有本批变更确实落在 composer 区域（dock 或它的 composerStack
    //      祖先，TPS 行是 dock 的兄弟节点，所以范围必须含 stack）才算相关；
    //   2) 查询收窄：mark() 只在 dock 子树里找 *_root，不再扫全文档。
    // 命中即 return（只标记第一个）以及 moveTps 幂等这两个语义保持不变。
    //
    // 契约选择器（改前全文档版，保留在此便于对照与回归）：
    //   [data-slot="conversation.composer.dock"] [class$="_root"]
    // 现在等价地拆成两步：先定位 dock，再只在 dock 子树里查 [class$="_root"]。
    // 选择器语义完全一致（descendant combinator 只是把作用域从 document 收到 dock），
    // 但每次 mark() 的匹配范围从整棵文档降到 composer dock 子树。
    const DOCK = '[data-slot="conversation.composer.dock"]'
    const METRICS = '[class$="_root"]'
    let scope: Element | null = null
    const composerScope = (): Element | null => {
      if (scope !== null && scope.isConnected) return scope
      const dockEl = document.querySelector(DOCK)
      scope = dockEl === null ? null : (dockEl.closest('[class$="_composerStack"]') ?? dockEl)
      return scope
    }
    const relevant = (el: Element): boolean => {
      const s = composerScope()
      if (s === null) return false
      return s === el || s.contains(el) || el.contains(s)
    }
    const mark = (): void => {
      const dock = document.querySelector(DOCK)
      if (dock === null) return
      // 语义对齐：改前的选择器带 `[data-phase]` 前缀，dock 不在任何 [data-phase]
      // 里时（阶段切换的空窗）原本什么也不做，这里保持一致。
      if (dock.closest('[data-phase]') === null) return
      for (const root of dock.querySelectorAll(METRICS)) {
        const text = root.textContent ?? ''
        if (!/(turns|steps|\bLLM\b|轮|步)/.test(text)) continue
        root.setAttribute('data-mobile-nav', 'stats')
        moveTps(root)
        return
      }
    }
    const unsubscribeStats = subscribeDom({
      content: (batch) => {
        for (const node of batch.added) {
          const el = mutationElement(node)
          if (el !== null && relevant(el)) {
            mark()
            return
          }
        }
        for (const target of batch.targets) {
          if (relevant(target)) {
            mark()
            return
          }
        }
      },
    })
    mark()
    return () => {
      unsubscribeStats()
    }
  }, 'dsh-mobile-nav: stats line marker')

  // The dsh-web-ui explorer / preview columns toggle via `visibility`
  // (their inline style), which never restarts a CSS animation — so the
  // sheets would only animate on first mount. Replay the rise animation
  // with the Web Animations API each time a column turns visible, then
  // leave the resting state to the stylesheet.
  ctx.effect(() => {
    if (!narrow.matches) return () => {}
    const cols = ['[data-aionui-explorer-col]', '[data-aionui-preview-col]']
    const seen = new Map<string, boolean>()
    const play = (el: Element): void => {
      el.animate(
        [
          { opacity: 0, transform: 'translateY(28px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 280, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'backwards' },
      )
    }
    const check = (): void => {
      for (const sel of cols) {
        const el = document.querySelector(sel)
        if (el === null) continue
        const visible = getComputedStyle(el).visibility === 'visible'
        const prev = seen.get(sel) ?? false
        if (visible && !prev) play(el)
        seen.set(sel, visible)
      }
    }
    // 性能修复 P0-1：原本挂在 body 上 attributes+subtree（style / class /
    // data-aionui-explorer-open 三个属性），每批属性变更就对两列各跑一次
    // document.querySelector + getComputedStyle —— 两次强制样式重算。改接共享调度器后
    // 触发条件不变（仍是这三个属性被改写），但：
    //   - 一帧内的多次属性变更合并成一次 check()；
    //   - 先用本批变更点判断它是否可能影响可见性（变更点就是列本身、是列的祖先——
    //     祖先的 style/class 会传导——或含列），不相关就跳过，不做样式重算。
    const visibleCache = new Map<string, Element | null>()
    const columnOf = (sel: string): Element | null => {
      const cached = visibleCache.get(sel)
      if (cached !== undefined && cached !== null && cached.isConnected) return cached
      const found = document.querySelector(sel)
      visibleCache.set(sel, found)
      return found
    }
    const mayAffect = (el: Element): boolean => {
      for (const sel of cols) {
        const col = columnOf(sel)
        if (col === null) continue
        if (el === col || el.contains(col) || col.contains(el)) return true
      }
      return false
    }
    const unsubscribeRise = subscribeDom({
      attributes: {
        names: ['style', 'class', 'data-aionui-explorer-open'],
        run: (batch: AttributeBatch) => {
          for (const target of batch.targets) {
            if (!mayAffect(target)) continue
            check()
            return
          }
        },
      },
      // 列被插入 DOM 时也补一次（改前靠「style 变更」间接发现，新列插入后
      // 宿主通常会立刻设内联 style，但为稳妥这里也直接响应插入）。
      content: (batch: ContentBatch) => {
        for (const node of batch.added) {
          const el = mutationElement(node)
          if (el === null) continue
          for (const sel of cols) visibleCache.delete(sel)
          for (const sel of cols) {
            if (el.matches(sel) || el.querySelector(sel) !== null) {
              check()
              return
            }
          }
        }
      },
    })
    check()
    return () => {
      unsubscribeRise()
    }
  }, 'dsh-mobile-nav: sheet rise animation replay')

  // 移动端文件守卫（issue #17 修正）：手机上点 dsh-web 渲染的文件链接会触发桌面
  // 端 workspaces.openPath(open ...) —— 既打不开（路径在电脑上），又会抛
  // "path open failed"。这里在捕获阶段拦截这类点击 / 键盘激活，改为弹一个提示，
  // 并隐藏「添加工作区」入口（手机上配工作区无意义）；同时在文件链接旁注入
  // 「复制」按钮，点它经主机 RPC 读取文件正文再写入剪贴板。只挂窄屏。
  ctx.effect(() => {
    if (!narrow.matches) return () => {}
    // 尽量拿到当前工作区 cwd（文件链接文案是相对它的），传给主机 RPC 做精确解析；
    // 拿不到就回退到主机 process.cwd()。dsh-web 的 workspaces 服务暴露当前工作区。
    const getWorkspaceCwd = (): string => {
      try {
        const ws = (ctx as unknown as { get?: (k: string) => unknown }).get?.('workspaces')
          ?? (ctx as unknown as { workspaces?: unknown }).workspaces
        const list = (ws as { list?: unknown })?.list
        const arr: unknown[] | null = Array.isArray(list)
          ? list
          : (list && typeof list === 'object' && 'value' in (list as object)
            ? (list as { value: unknown[] }).value
            : null)
        if (Array.isArray(arr)) {
          for (const w of arr) {
            const c = (w as { cwd?: string; root?: string })?.cwd
              ?? (w as { cwd?: string; root?: string })?.root
            if (typeof c === 'string' && c) return c
          }
        }
      } catch { /* 忽略，回退 process.cwd() */ }
      return ''
    }
    // 手机侧读文件回调：走 dsh-pocket 的 RPC 通道，由主机侧 fileRead 端点处理。
    const readFile = (filePath: string) =>
      ctx.connection.rpc.call(
        POCKET_RPC_CHANNEL,
        POCKET_ENDPOINTS.fileRead,
        { path: filePath, cwd: getWorkspaceCwd() },
      ) as Promise<{ ok: boolean; value?: { content: string; path: string; size: number }; error?: { message: string } }>
    return startFileGuard(readFile)
  }, 'dsh-mobile-nav: file open guard + copy button + hide add-workspace (issue #17)')

  // 手机上模型 / 提供方设置加载失败：上游 dsh-web 会渲染「加载提供方目录失败 /
  // Settings are unavailable in this browser」。这条文案不是 dsh-pocket 的，但手机侧
  // 本就不支持改模型设置，原报错只会吓到用户。窄屏下用 MutationObserver 就地把该报错
  // 文本替换成「去电脑端修改」的引导提示（仅手机，桌面端不受影响）。
  ctx.effect(() => {
    if (!narrow.matches) return () => {}
    const PHRASES = ['加载提供方目录失败', 'Settings are unavailable in this browser']
    const NOTICE = '手机上不支持模型设置，请去电脑端修改设置'
    // 取包含报错文案的最深节点，避免把外层大容器整块清掉。
    const findDeepest = (el: Element): Element => {
      let deepest = el
      for (const child of el.querySelectorAll('*')) {
        if (PHRASES.some((p) => (child.textContent ?? '').includes(p))) deepest = child
      }
      return deepest
    }
    // 性能修复 P0-1：改前 observer 回调直接调 patch()，而 patch() 是
    // `for (const el of document.querySelectorAll('body *'))` —— 全文档每个元素
    // 读一次 textContent，命中后再 findDeepest() 二次 querySelectorAll('*')。
    // 流式输出期间这就是 O(全 DOM) 的重复扫描，只为了替换一条错误文案。
    //
    // 改后保留触发条件（childList + characterData + subtree，窄屏才挂），但把
    // 「查什么」收窄到本批变更本身：
    //   - 新增节点：读它自己的 textContent（覆盖整片新增子树）；
    //   - 文本改写所属元素：读它的 textContent（宿主逐字渲染报错走这条）。
    // 命中的仍是「包含报错原文的元素」，findDeepest 在其内部取最深节点替换，
    // dataset.dshpModelNotice 守卫与文案都不变。首次挂载仍全量扫一次（那时 DOM
    // 里可能已经有报错），只在挂载时付一次，不再按 token 频率付。
    const patchIn = (el: Element): void => {
      if ((el as HTMLElement).dataset?.dshpModelNotice === '1') return
      const t = el.textContent ?? ''
      if (!PHRASES.some((p) => t.includes(p))) return
      const target = findDeepest(el)
      target.textContent = NOTICE
      ;(target as HTMLElement).dataset.dshpModelNotice = '1'
    }
    // 挂载时的一次性全量扫描（改前每次回调都这么做，这里只保留首次；
    // 用 'body *' 与改前完全同序同集，保证首次替换结果一致）。
    for (const el of document.querySelectorAll('body *')) patchIn(el)
    const unsubscribeNotice = subscribeDom({
      characterData: true,
      content: (batch) => {
        for (const node of batch.added) {
          if (node.nodeType !== 1) continue
          patchIn(node as Element)
        }
        for (const el of batch.texts) patchIn(el)
      },
    })
    return () => unsubscribeNotice()
  }, 'dsh-mobile-nav: replace model-settings load error with mobile hint')


  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions',
    id: 'mobile-nav-toggle',
    order: 10,
    locale: NS,
    inject: () => ({
      toggleSidebar: () => ctx.layout.toggleSidebar(),
    }),
  }, MobileNavToggle))

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'mobile-nav-overlay',
    order: 10,
    locale: NS,
    inject: () => ({
      toggleSidebar: () => ctx.layout.toggleSidebar(),
    }),
  }, MobileNavOverlay))

  // Session log download, relocated from the session header to the drawer
  // footer on mobile (the header capsule is hidden by CSS); the drawer
  // footer also hosts the Files action that opens the dsh-web-ui explorer
  // sheet.
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: 'mobile-nav-session-log',
    order: 10,
    locale: NS,
    inject: () => ({
      downloadSessionLog: (sessionId: string) => ctx.sessionLogDownload.download(sessionId),
      toggleSidebar: () => ctx.layout.toggleSidebar(),
    }),
  }, MobileDrawerFooter))
}

// Type-only augmentation imports: pull the layout / conversation / sidebar
// SlotMap merges and the sessionLogDownload service typing into this program
// without any runtime import.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-session-log-export/client'
