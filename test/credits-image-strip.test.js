// 会话图片条：把当前会话产出的图并排摆到输入框上方左侧。
//
// 取图口径照 dsh-mobile-plugin：会话事件窗口里的图片块只带 attachment 引用，
// 清单要从事件里折，字节另取。这里测两件事——
//   ① 折清单的那几个纯函数（从 client/credits-legacy.js 里切出来跑，不依赖 DOM）；
//   ② 组装侧确实挂在 composer 卡片上、走客户端服务取 URL、并按引用去重缓存。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client/credits-legacy.js', import.meta.url), 'utf8')

// ── 切出纯函数来跑 ────────────────────────────────────────────────
const START = 'function isImageAttachment'
const END = '// 取可显示的 URL'
const startAt = source.indexOf(START)
const endAt = source.indexOf(END)
assert.ok(startAt > 0 && endAt > startAt, 'client/credits-legacy.js 里找不到图片块聚合函数')

const harness = new Function(
  'var IMAGE_STRIP_LIMIT = 30;' +
    source.slice(startAt, endAt) +
    'return { collectImageAttachments, imageAttachmentsFromSnapshot, isImageAttachment };',
)
const { collectImageAttachments, imageAttachmentsFromSnapshot, isImageAttachment } = harness()

function imageBlock(id, mediaType = 'image/png') {
  return { type: 'image', attachment: { attachmentId: id, mediaType, bytes: 10 } }
}

test('认图片块：type=image 带 attachmentId', () => {
  const sink = []
  collectImageAttachments({ content: [imageBlock('sha256:aa')] }, 0, { visits: 0, max: 100, seen: new Set() }, sink)
  assert.equal(sink.length, 1)
  assert.equal(sink[0].attachmentId, 'sha256:aa')
})

test('认 type=file 且 mediaType 是 image/* 的块', () => {
  assert.equal(isImageAttachment({ mediaType: 'image/jpeg' }), true)
  assert.equal(isImageAttachment({ mediaType: 'application/pdf' }), false)
  const sink = []
  collectImageAttachments(
    { content: [{ type: 'file', attachment: { attachmentId: 'sha256:bb', mediaType: 'image/webp' } }] },
    0,
    { visits: 0, max: 100, seen: new Set() },
    sink,
  )
  assert.equal(sink.length, 1)
})

test('块外的 attachment 不算正文图（不误伤工具参数里的附件）', () => {
  const sink = []
  collectImageAttachments(
    { type: 'tool/start', input: { attachment: { attachmentId: 'sha256:cc', mediaType: 'image/png' } } },
    0,
    { visits: 0, max: 100, seen: new Set() },
    sink,
  )
  assert.equal(sink.length, 0)
})

test('兼容旧信封形状：content[0].content 里再套一层块数组', () => {
  const sink = []
  collectImageAttachments(
    { message: { content: [{ content: [imageBlock('sha256:dd')] }] } },
    0,
    { visits: 0, max: 100, seen: new Set() },
    sink,
  )
  assert.deepEqual(sink.map((a) => a.attachmentId), ['sha256:dd'])
})

test('循环引用不会把扫描转死', () => {
  const block = imageBlock('sha256:ee')
  const state = { visits: 0, max: 100, seen: new Set() }
  const loop = { content: [block] }
  loop.self = loop
  const sink = []
  collectImageAttachments(loop, 0, state, sink)
  assert.equal(sink.length, 1)
  assert.ok(state.visits <= state.max)
})

test('清单：按 attachmentId 去重、最新在前', () => {
  const snapshot = {
    entries: [
      { event: { type: 'user/message', content: [imageBlock('sha256:1')] } },
      { event: { type: 'tool/result', content: [imageBlock('sha256:1'), imageBlock('sha256:2')] } },
      { event: { type: 'user/message', content: [imageBlock('sha256:3')] } },
    ],
  }
  const list = imageAttachmentsFromSnapshot(snapshot)
  assert.deepEqual(list.map((a) => a.attachmentId), ['sha256:3', 'sha256:2', 'sha256:1'])
})

test('清单：最多 30 张', () => {
  const entries = []
  for (let index = 0; index < 50; index += 1) {
    entries.push({ event: { type: 'user/message', content: [imageBlock('sha256:' + index)] } })
  }
  assert.equal(imageAttachmentsFromSnapshot({ entries }).length, 30)
})

test('清单：空窗口与坏快照都回空数组', () => {
  assert.deepEqual(imageAttachmentsFromSnapshot(null), [])
  assert.deepEqual(imageAttachmentsFromSnapshot({}), [])
})

// ── 组装侧：挂在哪儿、怎么取 URL ───────────────────────────────────
test('图片条挂在 composerStack 上（和蟹同一宿主），不塞进 composer 卡片', () => {
  // 蟹（dsh-claude-style 的 mascot）挂在 [data-dsh-claude-crab-anchor="stack"] 上，
  // bottom:100% 让它的底边落在 composerStack 顶边 —— 也就是 card 上沿之外那条横带。
  // 图片条原先挂在 card 里，底边只到 card 顶边，正好横跨 card 顶部的任务行/附件区，
  // 视觉上就是「图片压住任务列表」。跟着蟹挂同一个宿主才有同一个高度带。
  assert.match(source, /\[data-dsh-claude-crab-anchor="stack"\]/)
  assert.match(source, /\[data-dsh-claude-crab-anchor="panel"\]/)
  assert.match(source, /host\.insertBefore\(strip, host\.firstChild\)/)
  // 不许再退回卡片里（那正是压住任务行的挂法）
  assert.doesNotMatch(source, /card\.insertBefore\(strip, card\.firstChild\)/)
})

test('会话 id 取 uiSession.current.value.key，兜底认 DOM 上的 data-session-id', () => {
  assert.match(source, /clientService\(ctx, 'uiSession'\)/)
  assert.match(source, /value\.key \|\| value\.sessionId \|\| value\.id/)
  assert.match(source, /\[data-session-id\]/)
})

test('清单来源是会话事件窗口，靠 revision 判断要不要重扫', () => {
  assert.match(source, /session\.binding|sessions\.binding/)
  assert.match(source, /getSnapshot\(\)/)
  assert.match(source, /snapshot\.revision/)
})

test('取图走客户端服务：uiConversation.imageUrl，退回 session.readAttachment 自拼 blob', () => {
  assert.match(source, /uiConversation\.imageUrl\(sessionId, attachment\)/)
  assert.match(source, /session\.readAttachment\(attachment\)/)
  assert.match(source, /URL\.createObjectURL\(new Blob/)
  // 同一张图只向宿主要一次
  assert.match(source, /if \(cache\[id\]\) return Promise\.resolve\(cache\[id\]\)/)
  assert.match(source, /cache\[id\] = url/)
})

test('无图时隐藏，有图才显示；效果可被卸载', () => {
  assert.match(source, /strip\.style\.display = 'none'/)
  assert.match(source, /node\.style\.display = 'flex'/)
  assert.match(source, /dsh-connect-credits: session images/)
  assert.match(source, /disposed = true/)
})

test('样式：浮在卡片上沿外、横向滚动、靠左并排、缩略图不被压扁', () => {
  // 浮层而不是卡片内的一行：要和吉祥物同处「卡片上方那条横带」。
  // bottom 用 calc(100% - Npx) 允许往下探一点，贴住卡片上沿（用户要求「再下一点」）。
  assert.match(source, /\.dcc-imgstrip\{display:none;position:absolute;left:var\(--dcc-strip-left,0px\);right:calc\(var\(--dcc-strip-right,0px\) \+ 112px\);bottom:calc\(100% - \d+px\);/)
  assert.match(source, /\.dcc-imgstrip\{[^}]*overflow-x:auto/)
  assert.match(source, /\.dcc-imgstrip-thumb\{[^}]*object-fit:cover/)
})

test('横带空白区让触摸穿透到列表，只有缩略图吃事件（照蟹的做法，别压住列表）', () => {
  // 蟹（dsh-claude-style 的 mascot）是 position:absolute;bottom:100%;pointer-events:none
  // 站在列表之上，所以手指从它那片横带划过时，底下的会话列表照样能滚。
  // 图片条若整条 pointer-events:auto + overflow-x:auto，真机 APP WebView 里手指在
  // 卡片上方那条横带滑动就会被条子的横向滚动吃掉，列表滚不动 —— 这就是「图片压住列表」。
  // 修法照蟹：容器 pointer-events:none 让空白区穿透，缩略图单独 pointer-events:auto 保留点按/横滑。
  assert.match(source, /\.dcc-imgstrip\{[^}]*pointer-events:none/)
  assert.match(source, /\.dcc-imgstrip-thumb\{[^}]*pointer-events:auto/)
})

test('横向对齐卡片内沿，不跟宿主（比卡片宽一圈）贴到屏幕边', () => {
  // 宿主换成 composerStack 后，它比 card 左右各宽一圈（--dsh-composer-side-clearance，
  // 实测 16px）。条子若还用 left:0 / right:112px，左端就跑到卡片左沿之外、缩略图被裁。
  // 所以每轮 ensureStrip 用实测 rect 写 --dcc-strip-left / --dcc-strip-right，
  // CSS 用它们把条子夹回卡片内沿；宿主就是 card 时两值是 0，行为与原来一致。
  assert.match(source, /--dcc-strip-left/)
  assert.match(source, /--dcc-strip-right/)
  assert.match(source, /card\.getBoundingClientRect\(\)/)
  assert.match(source, /host\.getBoundingClientRect\(\)/)
})

test('有任务清单时图条要抬到清单上面，别压着它的标题行', () => {
  // dsh-task-progress 的清单是 position:fixed 贴右下角的浮层（.dtp-overlay），
  // 手机上图条和它撞在同一高度：小样压着「任务 2 已完成…」那一行。
  // 抬升走 transform + CSS 变量，不改 bottom：不触发重排，能跟着过渡。
  assert.match(source, /\.dcc-imgstrip\{[^}]*transform:translateY\(calc\(-1 \* var\(--dcc-strip-lift, 0px\)\)\)/)
  assert.match(source, /function stripLift\(card, node\)/)
  assert.match(source, /document\.querySelectorAll\('\.dtp-overlay'\)/)
  // 水平能并排（桌面：图条靠左、清单靠右）就不该抬。
  assert.match(source, /if \(box\.right <= stripBox\.left \|\| box\.left >= stripBox\.right\) continue/)
  // 抬出屏幕等于把图条弄丢，必须夹住。
  assert.match(source, /return Math\.min\(lift, Math\.max\(0, most\)\)/)
  // 值没变就不写，别让 1.5s 一次的 tick 白折腾样式。
  assert.match(source, /if \(lift === lastLift\) return/)
  assert.match(source, /node\.style\.setProperty\('--dcc-strip-lift', lift \+ 'px'\)/)
  // 每次重画都要对齐一次，否则清单展开/收起后还停在旧高度。
  assert.match(source, /node\.style\.display = 'flex';[\s\S]{0,200}applyStripLift\(card, node\)/)
  // 新条子 / 换了宿主节点时必须重算，不能沿用上一根的旧位移。
  assert.match(source, /lastLift = -1/)
  // 转屏、软键盘改高度也要立刻重算。
  assert.match(source, /window\.addEventListener\('resize', onViewportChange\)/)
})

test('点缩略图在页面内看大图：不依赖 window.open，Esc / 点遮罩可关', () => {
  assert.doesNotMatch(source, /window\.open\(src, '_blank'/)
  assert.match(source, /function openViewer\(items, index, sessionId\)/)
  assert.match(source, /className = 'dcc-imgview'/)
  assert.match(source, /event\.key === 'Escape'/)
  assert.match(source, /document\.body\.appendChild\(layer\)/)
})

test('点哪张开哪张：位置必须真传进 IIFE，且非法 index 回落第一张', () => {
  // IIFE 少传 position 时 position 是 undefined，openViewer 收到 NaN，
  // 底部计数会显示「NaN / 2」且图定位不到。
  assert.match(source, /\}\)\(refs\[index\], index\)/)
  assert.match(source, /isFinite\(index\)/)
  assert.match(source, /openViewer\(items, position, sessionId\)/)
})

test('大图可左右翻：箭头 / ← → / 横向滑动，越界不动', () => {
  assert.match(source, /function stepViewer\(delta\)/)
  assert.match(source, /event\.key === 'ArrowLeft'/)
  assert.match(source, /event\.key === 'ArrowRight'/)
  assert.match(source, /Math\.abs\(dx\) < 48/)
  assert.match(source, /stepViewer\(dx < 0 \? 1 : -1\)/)
  assert.match(source, /if \(next < 0 \|\| next >= viewerItems\.length\) return/)
  assert.match(source, /dcc-imgview-nav dcc-imgview-prev/)
  assert.match(source, /dcc-imgview-nav dcc-imgview-next/)
})

test('插入输入框：把图当成一次拖放交给宿主，成功与否只看附件栏有没有多一张', () => {
  // 早先冒充「粘贴」是错的：宿主没有在 document 挂 paste 监听，粘贴走的是编辑器
  // 命令层，事件只有落在内容区才会被消费 —— 所以那条路在 Electron 下必然落空。
  // 现在走宿主真正在 document 上监听的拖放链路（installDocumentDropEvents），
  // 顺带保留隐藏 file input 作为兜底。
  assert.match(source, /function insertIntoComposer\(src, name\)/)
  assert.match(source, /new window\.DataTransfer\(\)/)
  assert.match(source, /new File\(\[blob\], filename, \{ type: blob\.type \|\| 'image\/png' \}\)/)
  assert.match(source, /function tryDropImage\(data\)/)
  assert.match(source, /new window\.DragEvent\('drop', transfer\)/)
  // 派发前先 make 一个 drag 状态：dragenter / dragover / drop 顺序发。
  assert.match(source, /new window\.DragEvent\('dragenter', transfer\)/)
  assert.match(source, /new window\.DragEvent\('dragover', transfer\)/)
  // dispatchEvent 返回 false 只说明「有人 preventDefault 接了」，宿主在
  // locked / machineBusy 时同样 preventDefault 然后直接 return，文件并不会挂上；
  // 所以判成功必须再数一次附件栏。
  assert.match(source, /return !target\.dispatchEvent\(drop\)/)
  assert.match(source, /function composerAttachmentCount\(\)/)
  assert.match(source, /document\.querySelectorAll\('\[class\*="_imageItem"\]'\)\.length/)
  assert.match(source, /function waitForAttachmentGain\(before, timeoutMs, done\)/)
  // 事件被接住就只等落地，别再补 file input —— 会插两张。
  assert.match(source, /if \(accepted\) \{\s*\n\s*waitForAttachmentGain\(before, 1500/)
  // 兜底：往 composer 里那个隐藏 file input 塞文件再触发 change。
  assert.match(source, /function tryPickImage\(data\)/)
  assert.match(source, /input\.files = data\.files/)
  assert.match(source, /input\.dispatchEvent\(new Event\('change', \{ bubbles: true \}\)\)/)
  assert.match(source, /dcc-imgview-insert/)
  // 地址必须走 Promise 现取：大图还在解码时同步取值只会拿到空串，
  // 旧代码 `if (!src) return;` 于是静默退出，看起来就是「点了没反应」。
  assert.match(source, /function viewerSrcPromise\(index, shownUrl\)/)
  assert.match(source, /var pending = viewerSrcPromise\(index, shown\)/)
  assert.match(source, /insertIntoComposer\(pending, name\)/)
  // 点完要收起预览并把光标送回输入框。
  assert.match(source, /closeViewer\(\);\s*\n\s*insertIntoComposer\(pending, name\)/)
  assert.match(source, /function focusComposer\(\)/)
  assert.match(source, /focusComposer\(\)/)
  // 按钮自己不抢焦点，否则收起预览后光标落在 body 上。
  assert.match(source, /insert\.addEventListener\('mousedown'/)
  // 名字要在 closeViewer 之前取：它清空 viewerItems 之后就只剩空串。
  assert.match(source, /var name = currentViewerName\(\);[\s\S]{0,400}closeViewer\(\)/)
})


test('底部胶片条要真的挂上引用，否则高亮和自动滚动都失效', () => {
  // 这两个变量曾经漏赋值：小样永远不亮、翻页也不跟着滚。
  assert.match(source, /viewerStrip = strip;/)
  assert.match(source, /viewerThumbs = thumbs;/)
  // 赋值要早于建图：viewerSrcAt 是异步补 src，回调里得能按位置找到节点。
  assert.match(source, /viewerThumbs = thumbs;\s*\n\s*if \(viewerItems\.length > 1\)/)
})

test('右键复制/下载：自己出菜单，不走 Electron 默认菜单', () => {
  assert.match(source, /function copyImage\(src\)/)
  assert.match(source, /new window\.ClipboardItem\(\{ 'image\/png': png \}\)/)
  assert.match(source, /function downloadImage\(src, name\)/)
  assert.match(source, /link\.download = filename/)
  assert.match(source, /function openImageMenu\(x, y, src, name\)/)
  assert.match(source, /复制图片/)
  assert.match(source, /下载图片/)
  // Esc 先收菜单，别一下把大图也关了。
  assert.match(source, /if \(closeImageMenu\(\)\) return;/)
})

test('图没解码完不许现身：破图闪帧必须挡掉', () => {
  // 直接给 <img> 赋 src，到解码完成之间浏览器会先画一帧破图（alt 文字 + 图标）。
  // 三处 <img> 都靠 data-ready 控制可见性，CSS 里默认透明。
  assert.match(source, /\.dcc-imgstrip-thumb\{[^}]*opacity:0/)
  assert.match(source, /\.dcc-imgstrip-thumb\[data-ready="true"\]\{opacity:1/)
  assert.match(source, /\.dcc-imgview>img\{[^}]*opacity:0/)
  assert.match(source, /\.dcc-imgview>img\[data-ready="true"\]\{opacity:1\}/)
  assert.match(source, /\.dcc-imgview-strip img\{[^}]*opacity:0;visibility:hidden/)
  assert.match(source, /\.dcc-imgview-strip img\[data-ready="true"\]\{opacity:\.66;visibility:visible\}/)
  // 统一入口负责摘 ready，load 回来再挂上。
  assert.match(source, /function setImageSrc\(img, url\)/)
  assert.match(source, /img\.removeAttribute\('data-ready'\);\s*\n\s*img\.src = url;/)
  assert.match(source, /full\.addEventListener\('load', function \(\) \{ full\.setAttribute\('data-ready', 'true'\); \}\)/)
  assert.match(source, /thumb\.addEventListener\('load', function \(\) \{ thumb\.setAttribute\('data-ready', 'true'\); \}\)/)
  // 高亮也得等图就绪，否则没加载出来的小样被强行点亮，破图就露出来了。
  assert.match(source, /\.dcc-imgview-strip img\[data-active="true"\]\[data-ready="true"\]/)
})
