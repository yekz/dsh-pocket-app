// 共享 DOM 变更调度器（性能修复 P0-1）。
//
// 为什么要有这个文件：DSH 页面是流式输出（LLM 逐 token 改 DOM），
// document.body / documentElement 上 {subtree:true} 的 MutationObserver 会被每个
// token 唤醒一次。改前窄屏下 mobile-apply.tsx 挂 6 个、fileGuard.ts 挂 2 个，
// MobileNavOverlay.tsx 还有 1 个 childList 全树观察 —— 全部没有 requestIdleCallback /
// requestAnimationFrame 合并 / debounce，其中三个回调里还在跑
// document.querySelectorAll('body *') 这类全树查询，开销被「token 数」直接放大。
//
// 这里把「观察」和「何时处理」拆开：
//   - 全页只保留 1 个 childList/characterData observer + 1 个 attributes observer
//     （后者只在真有订阅者时才挂，attributeFilter 取全部订阅者的并集）；
//   - 变更先按记录累积，再用 requestAnimationFrame 合并成「一帧一批」：一帧内的 N 次
//     变更只跑一次回调；后台标签页 rAF 被浏览器暂停，改用 100ms 定时器兜底，避免
//     变更积压到切回前台才处理；
//   - 每个消费者注册成订阅回调，回调拿到 added / targets / texts 三个批次字段后可做
//     增量定位（closest() 反查所属区域），不必再全树扫描；
//   - 订阅可注销：最后一个订阅者注销时断开 observer、取消挂起的帧请求，不留监听。
//
// 注意：本文件不做任何 DOM 查询，只做「收集 + 调度」，查询仍在各消费者内部按自己的
// 收窄策略执行 —— 这样每个消费者的触发语义保持不变，只是被批处理与收窄。

/** childList / characterData 的一批变更（一帧内合并）。 */
export interface ContentBatch {
  /** childList 新增节点（已去重，且已剪掉「被同批祖先节点包含」的节点）。 */
  added: Node[]
  /** childList 变更发生处的父元素（已去重），用 closest() 反查所属区域最省。 */
  targets: Element[]
  /** 被改写的文本节点所属元素（已去重；替代文本节点本身，便于 closest()）。 */
  texts: Element[]
  /** 本帧 childList 记录数（含删除）；为 0 表示只有文本改写。 */
  childListCount: number
}

/** 属性的一批变更（一帧内合并，已按订阅者的 filter 过滤）。 */
export interface AttributeBatch {
  /** 本帧命中本订阅属性的属性名集合。 */
  names: Set<string>
  /** 发生变更的元素（已去重）。 */
  targets: Element[]
}

/** 属性订阅：names 是关心的属性名，run 只在命中时被调用。 */
export interface AttributeSubscription {
  names: string[]
  run: (batch: AttributeBatch) => void
}

/** 一个消费者的订阅描述。两个回调都可选，但至少要给一个。 */
export interface DomSubscriber {
  /** childList / characterData 批次回调。 */
  content?: (batch: ContentBatch) => void
  /**
   * 是否需要 characterData（文本节点被改写）变更。
   * 默认 false：只关心「元素增删」的消费者不必为流式输出的逐字改文本付观察成本。
   */
  characterData?: boolean
  /** 属性批次回调。 */
  attributes?: AttributeSubscription
}

/** 订阅集合（模块级单例：整个 client bundle 只有这一份）。 */
const subscribers = new Set<DomSubscriber>()

let contentObserver: MutationObserver | null = null
let attributeObserver: MutationObserver | null = null
/** 上一次提交的 attributeFilter 串（变了才重新 observe）。 */
let attributeFilterKey = ''

let rafId = 0
let timerId: ReturnType<typeof setTimeout> | null = null
/** 已挂起一次调度（rAF 或定时器），同一时间最多一个。 */
let scheduled = false

// ---- 一帧内的累积区（只在 observer 回调里 push，flush 时整体取出） ----
let pendingAdded: Node[] = []
let pendingTargets: Element[] = []
let pendingTexts: Element[] = []
let pendingChildList = 0
let pendingAttrs: Array<{ name: string; target: Element }> = []

/** 取节点所属元素：元素本身，或文本/注释节点的父元素。 */
export function mutationElement(node: Node | null | undefined): Element | null {
  if (node === null || node === undefined) return null
  if (node.nodeType === 1) return node as Element
  return node.parentElement
}

/** 小数组去重 push（批次数组很短，includes 比 Set 更省分配）。 */
function pushOnce<T>(list: T[], item: T): void {
  if (!list.includes(item)) list.push(item)
}

/**
 * 剪掉「被同批另一个新增节点包含」的节点。
 * 一次 mutation 会为整棵新增子树里每一层各报一条记录，不剪枝就会把同一片 DOM
 * 让消费者重复处理 N 层。
 */
function pruneContained(nodes: Node[]): Node[] {
  if (nodes.length <= 1) return nodes
  const set = new Set(nodes)
  const out: Node[] = []
  const seen = new Set<Node>()
  for (const node of nodes) {
    if (seen.has(node)) continue
    seen.add(node)
    let contained = false
    let parent = node.parentNode
    while (parent !== null) {
      if (set.has(parent)) {
        contained = true
        break
      }
      parent = parent.parentNode
    }
    if (!contained) out.push(node)
  }
  return out
}

/** 任意订阅者需要 characterData 时才开启（逐字改文本的观察成本不白付）。 */
function needsCharacterData(): boolean {
  for (const sub of subscribers) {
    if (sub.content !== undefined && sub.characterData === true) return true
  }
  return false
}

/** 全部属性订阅者关心的属性名并集。 */
function unionAttributeNames(): string[] {
  const names = new Set<string>()
  for (const sub of subscribers) {
    if (sub.attributes === undefined) continue
    for (const name of sub.attributes.names) names.add(name)
  }
  return [...names]
}

function onContentMutations(records: MutationRecord[]): void {
  for (const record of records) {
    if (record.type === 'childList') {
      pendingChildList += 1
      if (record.target instanceof Element) pushOnce(pendingTargets, record.target)
      for (const node of record.addedNodes) pushOnce(pendingAdded, node)
    } else if (record.type === 'characterData') {
      const parent = record.target.parentElement
      if (parent !== null) pushOnce(pendingTexts, parent)
    }
  }
  schedule()
}

function onAttributeMutations(records: MutationRecord[]): void {
  for (const record of records) {
    if (!(record.target instanceof Element)) continue
    pendingAttrs.push({ name: record.attributeName ?? '', target: record.target })
  }
  schedule()
}

/** 挂起一次处理：可见时跟渲染帧，不可见时用定时器兜底。 */
function schedule(): void {
  if (scheduled) return
  scheduled = true
  if (document.hidden === false && typeof requestAnimationFrame === 'function') {
    rafId = requestAnimationFrame(() => {
      rafId = 0
      flush()
    })
    return
  }
  timerId = setTimeout(() => {
    timerId = null
    flush()
  }, 100)
}

function reportError(err: unknown): void {
  // 单个消费者抛错不能连坐其他消费者（改前它们各自独立，互不影响）。
  try {
    console.warn('[dsh-pocket] dom subscriber failed', err)
  } catch {
    /* 忽略 */
  }
}

function flush(): void {
  if (!scheduled) return
  scheduled = false
  if (rafId !== 0) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  if (timerId !== null) {
    clearTimeout(timerId)
    timerId = null
  }

  // 先取走累积区，再分发：消费者在自己的回调里写 DOM 时会触发新的记录，
  // 那时的 scheduled 已是 false，会重新排一帧，不会丢更新。
  const added = pruneContained(pendingAdded)
  const targets = pendingTargets
  const texts = pendingTexts
  const childListCount = pendingChildList
  const attrs = pendingAttrs
  pendingAdded = []
  pendingTargets = []
  pendingTexts = []
  pendingChildList = 0
  pendingAttrs = []

  const content: ContentBatch | null =
    added.length > 0 || targets.length > 0 || texts.length > 0
      ? { added, targets, texts, childListCount }
      : null

  for (const sub of [...subscribers]) {
    if (content !== null && sub.content !== undefined) {
      try {
        sub.content(content)
      } catch (err) {
        reportError(err)
      }
    }
    const spec = sub.attributes
    if (spec === undefined || attrs.length === 0) continue
    const names = new Set<string>()
    const hit: Element[] = []
    for (const record of attrs) {
      if (!spec.names.includes(record.name)) continue
      names.add(record.name)
      pushOnce(hit, record.target)
    }
    if (names.size === 0) continue
    try {
      spec.run({ names, targets: hit })
    } catch (err) {
      reportError(err)
    }
  }
}

function ensureObservers(): void {
  const root = document.documentElement
  if (root === null) return
  if (contentObserver === null) contentObserver = new MutationObserver(onContentMutations)
  // 同一节点重复 observe 只是替换选项，成本可忽略；characterData 开关随订阅者变化。
  contentObserver.observe(root, {
    childList: true,
    subtree: true,
    characterData: needsCharacterData(),
  })

  const names = unionAttributeNames()
  if (names.length === 0) {
    attributeObserver?.disconnect()
    attributeFilterKey = ''
    return
  }
  if (attributeObserver === null) attributeObserver = new MutationObserver(onAttributeMutations)
  const key = names.join(',')
  if (key === attributeFilterKey) return
  attributeObserver.observe(root, { attributes: true, subtree: true, attributeFilter: names })
  attributeFilterKey = key
}

function teardown(): void {
  contentObserver?.disconnect()
  contentObserver = null
  attributeObserver?.disconnect()
  attributeObserver = null
  attributeFilterKey = ''
  if (rafId !== 0) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  if (timerId !== null) {
    clearTimeout(timerId)
    timerId = null
  }
  scheduled = false
  pendingAdded = []
  pendingTargets = []
  pendingTexts = []
  pendingChildList = 0
  pendingAttrs = []
}

/**
 * 订阅共享的 DOM 变更批次。
 * @param subscriber - 消费者描述（content / attributes 至少给一个）。
 * @returns 注销函数（幂等）；组件卸载 / effect cleanup 时必须调用，否则 observer 常驻。
 */
export function subscribeDom(subscriber: DomSubscriber): () => void {
  subscribers.add(subscriber)
  ensureObservers()
  let active = true
  return (): void => {
    if (!active) return
    active = false
    subscribers.delete(subscriber)
    if (subscribers.size === 0) teardown()
    else ensureObservers()
  }
}
