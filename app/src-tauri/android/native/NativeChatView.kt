package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Typeface
import android.net.Uri
import android.text.InputType
import android.text.Spanned
import android.text.TextPaint
import android.text.method.LinkMovementMethod
import android.text.method.ScrollingMovementMethod
import android.text.SpannableStringBuilder
import android.text.TextUtils
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.TypefaceSpan
import android.os.SystemClock
import android.util.Base64
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Locale
import java.util.UUID

/**
 * 原生聊天页的消息区：只画消息流与输入区，不含顶栏与底栏。
 *
 * 顶栏（TopBarView）与底栏（FootBarView）由 NativeShell 持有，本 View 只填二者之间的剩余空间；
 * 根布局高度自适应父容器给多少就画多少，不设状态栏 padding、不复制设计稿标题。
 *
 * 一轮 = 一条用户消息 + 紧随其后的思考 / 工具 / 正文。每轮是一个独立 [Turn]，
 * 当前轮按本机偏好显示过程。历史轮保留统计页眉，按需查看。
 *
 * 数据面两条：进会话先 GET /__dsh-pocket/native/history 拉已落盘轮次，
 * 再连 LineRelay 回环口的 /__dsh-pocket/native/stream 收实时帧。
 */
class NativeChatView(private val activity: Activity, private val shell: ShellActions) : FrameLayout(activity) {

  companion object {
    // ---- 模型目录缓存：模型列表不随会话变，开 App 先用缓存立即显示，后台定时刷新 ----
    private const val MODEL_CACHE_PREFS = "dsh_pocket_models"
    private const val MODEL_CACHE_JSON = "groups_json"
    private const val MODEL_CACHE_AT = "at"
    /** 缓存有效期 10 分钟；超过才强制重取，否则先用缓存。 */
    private const val MODEL_CACHE_TTL_MS = 10 * 60 * 1000L

    // ---- 间距规范：对齐 design/app-design/archive/native-chat/tokens.css 的 --sp-* 与 app.css 的行距 ----
    /** 最细粒度 4dp：细节内部（段间、图标与文字）。设计稿 --sp-1。 */
    private const val GAP_XS = 4f
    /** 8dp：活动行间距、块之间。设计稿 --sp-2。 */
    private const val GAP_SM = 8f
    /** 12dp：消息之间。设计稿 --sp-3 / .msg-list gap:10px 取整到 scale。 */
    private const val GAP_MD = 12f
    /** 16dp：区块之间。设计稿 --sp-4。 */
    private const val GAP_LG = 16f
    /** 细节区左缩进：设计稿 .act-detail padding-left:22px。 */
    private const val DETAIL_INSET_DP = 22f
    /** 活动行最小高度：设计稿 .act-row min-height:28px。 */
    private const val ROW_MIN_H_DP = 20f
    /** 通知卡标题灰条竖向内边距：一行 11sp 标题不需要 8dp 上下留白，收窄到 5dp。 */
    private const val NOTICE_HEADER_PAD_V_DP = 5f
    /** 通知卡副标题与正文的段间距：设计稿 --sp-1。 */
    private const val NOTICE_LINE_GAP_DP = 4f
    /** 通知卡之间的上下留白：连续两张通知卡不能贴在一起。 */
    private const val NOTICE_CARD_GAP_V_DP = 6f
    /** 工具卡与相邻行的上下留白：卡片不贴着上下文行。 */
    private const val TOOL_CARD_GAP_V_DP = 6f
    /** 工具卡卡头与明细之间的段间距。 */
    private const val TOOL_CARD_HEAD_GAP_DP = 6f
    /** 子代理行上下留白：文字回到卡头左沿后，行内还留出呼吸空间。 */
    private const val TOOL_CARD_ROW_PAD_V_DP = 8f

    /** 消息区左右留白：比设计稿 14dp 稍宽一档，文字不贴边。 */
    private const val MSG_PAD_H_DP = 18f
    /** 消息区底部留白：最后一条消息不贴着输入区。 */
    private const val MSG_PAD_BOTTOM_DP = 24f
    /** 用户气泡最大宽度：设计稿 .msg.user .bubble 的 max-width:74%。 */
    private const val MSG_BUBBLE_MAX_W = 0.74f
    /** 消息区顶部留白：贴顶时首行紧挨顶栏。 */
    private const val MSG_PAD_TOP_DP = 10f
    /** 失败摘要在终态行里的显示上限，挡住宿主一次塞长响应体把输入栏顶走。 */
    private const val END_ERROR_MAX = 160
    /** 轮内失败行的标记：回放与实时都挂它，避免同一轮重复画两块。 */
    private const val TURN_ERROR_TAG = "native-turn-error"
    /** 用户气泡上下留白：与上下一条 agent 消息拉开一档，避免两团文字贴在一起。 */
    private const val USER_BUBBLE_GAP_DP = 14f
    /** 消息区上下渐变的高度：内容在这段距离内从纸色淡入/淡出。 */
    private const val FADE_EDGE_DP = 24f
    /** 发送键点击区：34dp 不缩。弱化的是外观；陶土色只留给运行中的旋转图标。 */
    private const val SEND_BTN_DP = 34f
    /** 输入区小圆钮直径：设计稿 .round-btn / .tool-btn 的 32px。 */
    private const val SMALL_BTN_DP = 32f
    /** 输入区圆角：收起态盒高约 42dp，半径 21dp 让左右两端成半圆弧。 */
    private const val COMPOSER_RADIUS_DP = 21f
    /** 活动行图标框：设计稿 .icon-16 的 16dp；加 6dp 标签间距正好是明细缩进 22dp，标题与输出左沿同轨。 */
    private const val ROW_ICON_DP = 16f
  /** 工具行图标绘制尺寸：跟 11sp 标签同高，不再比文字大一圈。 */
  private const val TOOL_ICON_DP = 11f
    /** 一条消息最多几张图：与 lib/native/send.mjs 的 MAX_IMAGES 对齐。 */
    private const val MAX_ATTACHMENTS = 4
    /** 单图 base64 上限：与 lib/native/send.mjs 的 MAX_IMAGE_BASE64_CHARS 对齐。 */
    private const val MAX_IMAGE_BASE64_CHARS = 4 * 1024 * 1024
    /**
     * 流式落盘间隔：SSE 实测每秒 149–207 帧，逐帧解析整段 Markdown 并重排会把主线程打满。
     * 合并到 80ms 一次，观感仍是逐字，主线程只做 12 次/秒。
     */
    private const val FLUSH_INTERVAL_MS = 80L
    /** 气泡内缩略图最长边：再大就压住正文，160dp 一眼能认出是哪张图。 */
    private const val THUMB_MAX_DP = 160f
    /** 气泡内缩略图圆角：与文字气泡的 16dp 同族，取小一档。 */
    private const val THUMB_RADIUS_DP = 12f
    /** 待发附件条缩略图边长：40dp 方形，够看清又不占输入区。 */
    private const val STRIP_THUMB_DP = 40f
    /** 待发附件条缩略图圆角。 */
    private const val STRIP_RADIUS_DP = 8f
    /** 会话图片条缩略图固定尺寸：按设计稿裁成 54×38，查看器图带仍按原图宽高比。 */
    private const val SESSION_STRIP_HEIGHT_DP = 38f
    /** 会话图片条右侧给 +N 角标留的位置，角标不再压住缩略图。 */
    private const val SESSION_MORE_RESERVE_DP = 52f
    /** 未取到字节时的占位边长；取到后会话图条统一按固定尺寸裁切，查看器图带仍按原图比例。 */
    private const val SESSION_THUMB_PLACEHOLDER_DP = 44f
    /** 会话图片条缩略图圆角。 */
    private const val SESSION_THUMB_RADIUS_DP = 8f
    /** 相邻缩略图间距。 */
    private const val SESSION_THUMB_GAP_DP = 6f
    /** 会话图片条最多几张：与 lib/native/history.mjs 的 IMAGE_STRIP_LIMIT 对齐。 */
    private const val SESSION_IMAGE_LIMIT = 30
    /** 总结条横向内收：与图片条一样在 composer 的 14dp 上再补 10dp，文字左沿才对齐。 */
    /** 总结条只圆上沿，下沿与输入卡贴平。 */
    private const val SUMMARY_TOP_RADIUS_DP = 16f
    /** 卡片内容左右内缩：标题、图标计数、git 与图片共用同一条左沿。 */
    private const val SUMMARY_SIDE_DP = 14f
    /** 顶部进度条高度：设计稿 .progress 的 3px。 */
    private const val SUMMARY_PROGRESS_DP = 3f
    /** 子代理行最小高度：设计稿 .agent-tree .agent-row 的 24px。 */
    private const val SUMMARY_AGENT_ROW_DP = 24f
    /** 树脊短横长度：从 2dp 处的竖线向右伸 6dp。 */
    private const val SUMMARY_TICK_DP = 6f
    /** 查看器底部图片带高度：比会话图条小一档，仍一眼能认出是哪张。 */
    private const val VIEWER_STRIP_HEIGHT_DP = 44f
    /** 当前张的边框宽度：图片带上用来标出正在看哪张。 */
    private const val VIEWER_STRIP_ACTIVE_STROKE_DP = 2f
    /** 拍照请求码：过滤其它来源的 activity 结果。 */
    private const val CAMERA_REQUEST_CODE = 2201
    /** 到底容差：内容增长带来的高度抖动不算离底，用户得真的往上滑才暂停跟随。 */
    private const val BOTTOM_SLOP_DP = 24f
    /** 到顶容差：scrollY 落在这个范围内就算顶，手指到顶前几像素也触发加载更早。 */
    private const val TOP_SLOP_DP = 16f
    /** 每页轮数：首屏只取 3 轮，上滑一次再补 3 轮，慢链路上少等一大半字节。 */
    private const val HISTORY_PAGE_SIZE = 3
    /** 首屏分帧渲染：一帧只建这么多轮，留时间给系统绘制，切会话不顿。 */
    private const val HISTORY_CHUNK_TURNS = 2
    /** 回收占位 View 的 tag，点击后恢复该轮 block。 */
    private const val TURN_RECYCLED_TAG = "native-turn-recycled"
    /** 回到底部按钮与输入框上沿的间距。 */
    private const val TO_BOTTOM_GAP_DP = 4f
    /**
     * 中继目标就绪等待上限。端口先到、目标后到是冷启动常态；但后端长期不可达时
     * 不能一直停在「正在连接…」，到点就放行首波，让 503 的真实原因显示出来。
     * 量级对齐 NativeStreamClient 的 15s 退避上限。
     */
    private const val RELAY_READY_TIMEOUT_MS = 15_000L
    /** 通用 IO 卡每块最大高度；超出时在块内滚动，不把另一块顶出屏幕。 */
    private const val IO_MAX_HEIGHT_DP = 150f
    /** 终端结果正文的限高：比通用 IO 段高一档，一次能读到十几行终端输出。 */
    private const val PTY_MAX_HEIGHT_DP = 220f
    /** 通用 IO 卡的圆角与描边，整卡一个轮廓，中间用分割线接住两块。 */
    private const val IO_CARD_RADIUS_DP = 10f
    private const val IO_CARD_STROKE_DP = 1f

    // ---- 本轮总结卡：挂在 turn.block 末尾。统计区可折叠，产物区常驻 ----
    private const val ROUND_SUMMARY_RADIUS_DP = 12f
    private const val ROUND_SUMMARY_PAD_DP = 12f
    private const val ROUND_SUMMARY_HEADER_SP = 13f
    private const val ROUND_SUMMARY_TEXT_SP = 12f
    private const val ROUND_SUMMARY_LABEL_SP = 10f
    /** 页眉大号耗时：设计稿 .rc-time .n 用 xl 档，陶土色做视觉焦点。 */
    private const val ROUND_SUMMARY_HERO_SP = 18f
    /** 三数与 token 数值的字号：比标签大两档，拉开层级。 */
    private const val ROUND_SUMMARY_VALUE_SP = 16f
    /** token 三段堆叠条高度，设计稿 .rc-bar 7px。 */
    private const val ROUND_SUMMARY_TOKEN_BAR_DP = 7f
    /** Top5 每行进度条高度，设计稿 .track 2px。 */
    private const val ROUND_SUMMARY_TRACK_DP = 2f
    private const val ROUND_SUMMARY_ROW_GAP_DP = 4f
    /** 耗时榜最多五行，与后端 topTools 的上限对齐。 */
    private const val ROUND_SUMMARY_TOP_LIMIT = 5
    /** 产物区默认只挂前五条，其余点底部一行展开，免得几十条把消息区顶没。 */
    private const val ROUND_SUMMARY_ARTIFACT_LIMIT = 5
    /**
     * 下载图标的点击区宽度：40dp。18dp 时手指稍偏左就落到可点的文件名上进预览。
     * 宽度不撑行高，只决定手指从左数多远还算下载。
     */
    private const val ROUND_SUMMARY_ACT_W_DP = 40f
    /**
     * 下载图标的点击区高度：与设计稿 .rc-arts li 的 24px 行高一致。
     * 行高取行内子 View 的最大高度，这里一旦给 40dp，五行产物就从 22dp 行距撑到 44dp。
     */
    private const val ROUND_SUMMARY_ACT_H_DP = 24f
    /** 下载图标的视觉尺寸：比点击区小一档，与 10sp 标签同高。 */
    private const val ROUND_SUMMARY_ICON_DP = 12f
    /** 卡片的 view tag：同轮重画先按它撤掉旧卡，不叠两张。 */
    private const val ROUND_SUMMARY_TAG = "native-round-summary"
  }

  private val palette = Theme.palette(activity)
  /** 工具卡文本与高亮。壳只做转发，实现见 ChatToolText。 */
  private val toolText by lazy { ChatToolText(activity, palette) }
  /** 一轮的渲染执行器：判定留在 flushLiveTurn，渲染动作委托给它。 */
  private val turnRenderer by lazy {
    ChatTurnRenderer(
      activity, palette,
      format = { firstSentence(it) },
      renderToolInput = { name, args -> renderToolInput(name, args) },
      toolPreview = { name, args -> toolPreview(name, args) },
      onLink = { url -> handleChatLink(url) },
      onFullscreen = { rows -> shell.showTableViewer(rows) },
      onLockSwipe = { locked -> shell.lockSwipe(locked) },
    )
  }
  private val streamClient: NativeStreamClient

  private val scroll: ScrollView
  private val msgRoot: LinearLayout
  /** true=跟着新内容滚到底；用户往上翻历史时置 false，新流帧不再把视图拽回底部。 */
  private var stickToBottom = true
  /** 程序改内容（行收束/新增）的时间戳：这段窗口里的 scrollY 回落不是用户上滑。 */
  private var layoutMutationAtMs = 0L
  /** 回到底部按钮：只在暂停跟随时露出，挂在输入框右上角。 */
  private lateinit var toBottomBtn: FrameLayout
  private lateinit var processButton: FrameLayout
  private val processPrefs = activity.getSharedPreferences("chat_display", android.content.Context.MODE_PRIVATE)
  private val processDisplay = ProcessDisplay(processPrefs.getBoolean("detailed", true)) {
    processPrefs.edit().putBoolean("detailed", it).apply()
  }
  private var continuingHistory = false
  /** 到底容差换算一次，避免每次滚动事件都做 TypedValue 计算。 */
  private val bottomSlopPx by lazy { Theme.dp(activity, BOTTOM_SLOP_DP) }
  /** 到顶容差换算一次，与 bottomSlopPx 同理。 */
  private val topSlopPx by lazy { Theme.dp(activity, TOP_SLOP_DP) }
  /** 上滑补更早轮时的加载态：浮在消息区顶部，请求在途才露出，不吃触摸。 */
  private lateinit var historyLoadingBox: LinearLayout
  private val input: EditText
  private lateinit var composerRoot: LinearLayout
  private lateinit var composerBox: LinearLayout
  private lateinit var attachScrollerRoot: View
  private lateinit var barRoot: LinearLayout
  private val sendBtn: FrameLayout
  private val sendIcon: View
  private val stopIcon: View
  /** 发送中图标：中性缺口环。与陶土的停止环同形不同色，一眼分得清「在发」与「在生成」。 */
  private val sendingIcon: View
  private val modelChip: LinearLayout
  private val modelLabel: TextView
  /** 模型胶囊第一行：供应商名（第二行是 modelLabel 模型名+倍率）。 */
  private val modelProviderLabel: TextView
  private val stateLine: TextView
  /**
   * 发送失败提示：贴着消息区下沿常驻，直到用户点掉或下一次发送成功。
   *
   * 原来只弹一条 2 秒的 Toast，真机上关掉就什么都不剩，用户既不知道失败原因、
   * 也不知道草稿还在。这与 [stateLine] 分开：那是连接进度的临时状态，
   * 收起输入栏就藏，失败原因收起也要看得见。
   */
  private lateinit var sendErrorLine: TextView
  /** 会话终态：完成 / 手工停止 / 失败。挂在输入栏上方，换会话与新一轮清掉。 */
  private lateinit var endStatusLine: TextView
  private enum class EndKind { DONE, STOPPED, FAILED }
  private var endKind: EndKind? = null
  /** 会话级 error 的签名。同签名不重贴，防止上一轮失败在发「继续」后再次冒出来。 */
  private var lastSeenErrorKey: String = ""
  private val composerMeta: TextView
  /** 输入条上方的本轮总结：进度、目标、子代理与会话图片，空数据整条 GONE。 */
  private lateinit var summaryStrip: LinearLayout
  private lateinit var summaryProgress: SegmentBar
  /** 读秒前的主题色呼吸点：顶栏绿点移除后，进行中状态只在总结条上报。 */
  private lateinit var summaryPulse: Glyphs.Pulse
  private lateinit var summaryGoal: TextView
  /** 第一行右侧的标题（非数字），与耗时分开两段，字体各自一套。 */
  private lateinit var summaryTimelineTitleView: TextView
  /** 三格读数各自整体隐藏，缺数时不留 0/0 占位。 */
  private lateinit var summaryGoalCell: View
  private lateinit var summaryTimelineCell: View
  private lateinit var summaryAgentCell: View
  /** 目标数：等宽绿字，与靶心同色。 */
  private lateinit var summaryCounts: TextView
  private lateinit var summaryTimelineCount: TextView
  private lateinit var summaryAgentCount: TextView
  /** 三枚计数图标：自绘 View 换色要换实例，渲染时按状态重建。 */
  private lateinit var summaryGoalIcon: View
  private lateinit var summaryAgentIcon: View
  private lateinit var summaryTimelineIcon: View
  private lateinit var summaryWorkspace: TextView
  private lateinit var summaryGit: TextView
  /** 第一行耗时后面的活动树标题，随快照更新，节拍里只重拼文字。 */
  private var summaryTimelineTitle = ""
  private lateinit var summaryAgents: FrameLayout
  private lateinit var summaryAgentSpine: View
  private lateinit var summaryAgentRowsBox: LinearLayout
  /** 图片段上沿的分隔线：与图片条一起显隐，没有图时不画空线。 */
  private lateinit var summaryImageDivider: View
  private var composerExpanded = false
  /**
   * POST 在途的 requestId。空串表示没有发送在飞。
   * busy 说的是宿主在生成，这里说的是本地请求还没回包；弱网下两者会同时为真。
   */
  private var sendingRequestId = ""
  /** 提问卡与能力弹层：模型列表、斜杠命令共用一套底部弹层。 */
  private val sheet = NativeSheet(activity, palette)
  /** 待发图片：发送前先攒在这里，发送时拼成 content part。 */
  private val attachments = ArrayList<ChatAttachment>()
  private lateinit var attachStrip: LinearLayout
  /** 当前会话产出的图片引用（history 的 images）。与待发附件分开：点按看大图，不移除。 */
  private val sessionImages = ArrayList<JSONObject>()
  /** 查看器当前翻的不是会话图条本身：工具结果里的图用本次工具自己的清单。 */
  private var viewerRefs: List<JSONObject> = emptyList()
  /** attachmentId → 缩略图：只在本会话内复用，换会话清掉，不回收还挂在图条上的位图。 */
  private val sessionThumbs = HashMap<String, Bitmap>()
  /** 外层 FrameLayout 让 +N 角标压在横向滚动区右侧，不占滚动内容的位置。 */
  private lateinit var sessionImageStrip: FrameLayout
  /** 横向滚动区，+N 计数按它的实测宽度算未铺出的张数。 */
  private lateinit var sessionImageScroller: android.widget.HorizontalScrollView
  /** 右下角 +N：超出一屏的张数，点它滚到第一张未铺出的图。 */
  private lateinit var sessionImageMore: TextView
  /** 大图查看器底部的图片带，与会话图条同源同一套缩略图缓存。 */
  private lateinit var viewerStrip: android.widget.HorizontalScrollView
  private var viewerStripRow: LinearLayout? = null
  private var sessionImageDialog: Dialog? = null
  private var sessionImageIndex = 0
  /** 查看器持有的三样：位图归对话框独占，关窗时回收；缩略图仍留在会话缓存里。 */
  private var sessionViewerPicture: ImageView? = null
  private var sessionViewerCounter: TextView? = null
  private var sessionViewerFull: Bitmap? = null
  /** 异步缩略图/大图回调的代次：换会话或重画图条后，旧回调不许再落上来。 */
  private var sessionImageGeneration = 0
  /** 大图查看器翻页代次：慢解码的旧页不能覆盖新页（审计 K7）。 */
  private var sessionViewerGen = 0
  /** 按树 id 缓存上一次进度：变化态的旧值来自这里，工具数据本身不带前后快照。 */
  private val treeProgressCache = HashMap<String, TreeProgressSnapshot>()

  private data class TreeProgressSnapshot(
    val overall: String,
    val rows: Map<String, String>,
    val at: Long,
  )
  /**
   * 附件选择走 ActivityResultRegistry 的原始注册口，而不是 registerForActivityResult。
   * 壳在日夜切换与绑定兜底时会重建整个 NativeChatView（onResume 之后），
   * 那个 API 要求「STARTED 之前注册」，重建时就抛 IllegalStateException 直接崩。
   */
  private val pickerRegistry = (activity as? androidx.activity.ComponentActivity)?.activityResultRegistry
  private val photoPickKey = "native-chat-photo-" + System.identityHashCode(this)
  private val filePickKey = "native-chat-file-" + System.identityHashCode(this)
  private val pickPhoto = pickerRegistry?.register(
    photoPickKey, androidx.activity.result.contract.ActivityResultContracts.GetMultipleContents(),
  ) { uris: List<Uri> -> onPicked(uris) }
  private val pickFile = pickerRegistry?.register(
    filePickKey, androidx.activity.result.contract.ActivityResultContracts.OpenDocument(),
  ) { uri: Uri? -> onPicked(uri) }
  private val takePicture = pickerRegistry?.register(
    "native-chat-camera-" + System.identityHashCode(this),
    androidx.activity.result.contract.ActivityResultContracts.TakePicture(),
  ) { ok -> if (ok) cameraUri?.let { onPicked(it) } }
  /** 拍照前先请求 CAMERA 运行时权限，用户授权后再真正拉起相机。 */
  private val requestCamera = pickerRegistry?.register(
    "native-chat-camera-perm-" + System.identityHashCode(this),
    androidx.activity.result.contract.ActivityResultContracts.RequestPermission(),
  ) { granted -> if (granted) launchCamera() else Toast.makeText(context, GeneratedStrings.t("需要相机权限才能拍照"), Toast.LENGTH_SHORT).show() }
  /** 拍照落点：FileProvider 共享给系统相机，只在本会话内有效。 */
  private var cameraUri: Uri? = null
  /** 媒体行当前模式：压缩（默认，1600px 最长边）或原图（仍受 4MB 消息上限约束）。 */
  private var attachOriginal = false
  private val attachMaxPixel = 1600
  private val cardHost: LinearLayout
  /** 已挂出的提问卡：rpcId → 视图，回答或卡片消失后移除。 */
  private val shownCards = LinkedHashMap<String, View>()
  /** 排队消息坞：输入区上方，读写走 lib/native/queue，本页只画。 */
  private lateinit var queueDock: QueueDockView
  private var lastCommandQuery = ""
  /** 加号面板的完整行（静态行 + 技能 + 指令）：过滤时从这份全量派生，不被上一次过滤结果累坏。 */
  private var attachGroups: List<NativeInlinePanel.Group> = emptyList()
  /** 技能与指令两组各自异步到齐，先到的先存着，两组都到后才按固定顺序合并。 */
  private var attachSkillGroup: NativeInlinePanel.Group? = null
  private var attachCommandGroup: NativeInlinePanel.Group? = null
  /** 加号面板当前搜索词：异步行后到时按它重过滤，保住用户输入。 */
  private var attachQuery = ""
  /** 加号面板每次打开递增：异步回包只认最后一次请求，切会话/重开不会把旧目录写回面板。 */
  private var attachRequestSeq = 0
  /** 当前模型（能力端点的 current）：provider + model，用于 chip 文案与高亮。 */
  private var modelProvider = ""
  private var modelName = ""
  /** 新建会话已用过 App 记忆的会话 id：这条会话不拿宿主默认的 current 覆盖芯片。 */
  private var rememberedAppliedSessionId = ""
  /** 本进程里点选过的会话模型，切回来时优先于快照（快照可能还没更新）。 */
  private val sessionPicks = HashMap<String, NativeModelMemory.Pick>()
  /** 输入栏上方的内联面板：模型 / 权限 / 加号共用，不铺全屏遮罩。 */
  private val inlinePanel = NativeInlinePanel(activity, palette) { open -> syncInlineChrome(open) }
  // 本地已发快照归会话控制器：它跟会话身份一起清，View 不再自持一份跨会话的状态。
  private lateinit var attachBtn: FrameLayout
  private lateinit var permBtn: FrameLayout
  private lateinit var modeChip: TextView
  /** 最近一次读到的模式短名；轮次增减时据此重算显隐，避免只在加载那一刻判一次。 */
  private var modeChipLabel: String = ""
  /** 权限档位记忆：能力端点无查询 action，进会话默认对齐设计稿的「完全权限」。 */
  private var currentPermission = "danger-full-access"
  private var modelGroupsJson = JSONArray()
  /** 模型面板当前的搜索词：开关团队后按同一关键词重画，不能把用户刚敲的字吞掉。 */
  private var modelQuery = ""
  /** 智能体团队：宿主已装团队服务才显示开关；输入栏模型胶囊左侧常驻团队图标。 */
  private var teamAvailable = false
  private var teamEnabled = false
  /** 写开关在途：挡连点，避免两次请求互相覆盖。 */
  private var teamSaving = false
  /** 团队图标常驻：本会话有共享任务上主题色，否则默认色；开关状态只在模型面板里画。 */
  private lateinit var teamIcon: Glyphs.Team
  /** 当前会话是 Orca 调度的只读会话：整个输入区禁用，不能发送/改模型/模式/权限。 */
  private var readOnlySession = false
  private var readOnlyLine: TextView? = null



  /**
   * 轮次身份索引（liveId + turnIds）归 ChatRenderState，无 View 引用；
   * View 侧只留 id → TurnView 映射，按 id 取 View 渲染。见立项 S2。
   */
  private val renderState = ChatRenderState()
  /** 本屏轮次的 View 容器（状态在 renderState / ChatTurnState 里）。 */
  private val turnViews = LinkedHashMap<String, Turn>()
  /** 当前活动轮次的 View；读自 renderState.liveId。 */
  private val liveTurn: Turn? get() = renderState.liveId?.let { turnViews[it] }
  /** 被窗口回收的轮 id → 占位 View。占位保住原高度，点击后把 turn.block 重新挂回。 */
  private val recycledTurns = LinkedHashMap<String, View>()
  /** 滚动停止 300ms 后同步一次回收窗口，连续滑动只排一次。 */
  private val recycleTick = Runnable {
    recycleOutOfWindow()
    restoreVisibleTurns()
  }

  /** 只认 scrollY 真变化：追加内容改滚动范围，不该把跟随状态翻成 false。 */
  private fun initScroll() {
    scroll.setOnScrollChangeListener { v, _, scrollY, _, oldScrollY ->
      if (scrollY == oldScrollY) return@setOnScrollChangeListener
      // 先恢复进入视口的占位：滑动中要看到内容，不等停手。
      restoreVisibleTurns()
      // 布局变更窗口内的被动 scrollY 回落不是用户上滑。恢复占位本身不改这个窗口。
      if (System.currentTimeMillis() - layoutMutationAtMs < 250L) return@setOnScrollChangeListener
      val child = (v as? ViewGroup)?.getChildAt(0) ?: return@setOnScrollChangeListener
      val atBottom = scrollY + v.height >= child.measuredHeight - bottomSlopPx
      if (atBottom) setStick(true) else if (scrollY < oldScrollY) setStick(false)
      // 到顶且是用户往上滑（scrollY 变小）才拉更早。
      if (scrollY <= topSlopPx && scrollY < oldScrollY) loadOlderHistory()
      // 回收远处轮放到停手后：滑动中 measure 整棵树会掉帧。
      syncRecycledWindow()
    }
  }

  /** 连续滚动只排一次；滚动停下后回收远处轮。 */
  private fun syncRecycledWindow() {
    scroll.removeCallbacks(recycleTick)
    scroll.postDelayed(recycleTick, 300L)
  }
  /**
   * 只有新会话能改模式：DSH 的 preset 是建会话时定的，会话一旦开始就不能切。
   * 判据取「历史已装载 + 画面没有任何轮次」，有轮次就说明会话已经开始。
   */
  private val sessionCanChangeMode: Boolean
    get() = historyLoaded && turnViews.isEmpty() && msgRoot.childCount == 0
  /** 进行中刷新：绿点在顶栏、时长在统计栏；这里只刷运行中工具行的时长。 */
  private var liveTicking = false
  /**
   * 历史回放里还没等到 tool/result 的工具行：callId → 该行。
   * 结果到达时按 callId 回填同一行，否则等待结束后会再画一张「等待消息」。
   */
  private val pendingToolRows = LinkedHashMap<String, PendingToolRow>()

  /** 在途行的登记项：结果帧不带参数与工具名，回填时只能用这里存下的。 */
  private data class PendingToolRow(val name: String, val args: String, val row: Row)
  /**
   * 本地已收到 turn/end 或点了停止。会话快照经 300ms 防抖，可能晚于实时帧到达：
   * 这条闸门让迟到的 running=true 不能把停止键与呼吸点重新点亮。
   */
  private var localTerminal = false
  private val liveTick: Runnable = Runnable {
    val t = liveTurn
    val now = System.currentTimeMillis()
    // 在途行读秒用当前时刻：等结果期间没有新帧，lastFrameMs 停在调用那一刻，
    // 拿它当终点会让时长一直显示 0。
    for (pending in pendingToolRows.values) {
      if (pending.row.streaming) pending.row.dur.text = historyDuration(pending.row.startedAt, now)
    }
    val liveToolRunning = t?.rows?.any { it.streaming && !it.isBody } == true
    if (t != null && busy) shell.chatElapsed = liveElapsed(t)
    // 刷新条件不只看 busy：一次 block-end 之后结果还没到，快照的 busy 可能先翻假，
    // 但工具行还在 stream。只要还有行在跑，秒表就不能停，否则读秒冻在最后一格。
    if (liveToolRunning || (t != null && busy) || pendingToolRows.isNotEmpty()) {
      postDelayed(liveTick, 100L)
    } else {
      liveTicking = false
    }
  }
  /** 合并落盘的在途标记与调度句柄：同一拍只排一次渲染。 */
  private var flushPending = false
  private val flushTick = Runnable {
    flushPending = false
    flushLiveTurn()
    // 只有新流帧这一条路径自动滚到底；手动点行展开不在这里，避免跳底把相邻行挤出视口。
    scrollDown()
  }
  /** 滚动在途标记：同一帧只排一次 fullScroll。 */
  private var scrollPending = false

  /**
   * 会话运行时状态（身份 / 历史标记 / 生成态 / 帧计时）交给独立控制器，View 只做渲染。
   * 换会话的副作用（清屏 + 重连）由回调留在 View，控制器的判定不碰 View。
   */
  private val session by lazy {
    ChatSessionController(
      sessionIdOf = { shell.currentSessionId },
      onSessionSwitched = { resetForSession(); connect() },
      scheduler = object : ChatScheduler {
        override fun postDelayed(task: Runnable, delayMs: Long) { this@NativeChatView.postDelayed(task, delayMs) }
        override fun removeCallbacks(task: Runnable) { this@NativeChatView.removeCallbacks(task) }
      },
      onStatsTick = { loadStats() },
      onQueueTick = { loadQueue() },
      onCardTick = { pollCards() },
      onCardsCleared = { showCards(JSONArray()) },
    )
  }
  private val firstFrameMs: Long get() = session.firstFrameMs
  private val lastFrameMs: Long get() = session.lastFrameMs
  private val busy: Boolean get() = session.busy
  private val runStartedAt: Long get() = session.runStartedAt
  private var historyLoaded: Boolean get() = session.historyLoaded; set(v) { session.historyLoaded = v }
  /** 当前画面属于哪条会话：换会话要整块重画，实时帧也只认这条。 */
  private val renderedSessionId: String get() = session.renderedSessionId
  /** 底栏四项的宿主投影快照：来自 /native/stats，换会话清空。 */
  private var stats: JSONObject? = null
  /** 统计行的固定部分（轮/步/tok/s/缓存/上下文），2.5s 统计轮询才变。 */
  private var metaBase: CharSequence = GeneratedStrings.t("等待统计")

  /** 切会话计时只在第一帧打一次点：SSE 一拍几十帧，每帧都记会刷屏。 */
  private var switchFirstFrameMarked = false

  /**
   * 首屏历史分帧渲染的代次与缓冲。
   * 历史每帧只建几轮，期间到站的实时帧不能混进去（会插在半截历史中间），先缓冲，画完再重放。
   * 换会话/关页换代次，让在途的块立刻停手——旧会话的历史不能画到新会话上。
   */
  private var historyRenderGen = 0
  private var historyRendering = false
  private val pendingFrames = ArrayList<String>()

  /** 排队坞最近一次快照。点坞里的发送按钮时，按 id 找回文本与缩略图乐观上屏。 */
  private var queueSnapshot = NativeQueue.Snapshot(false, emptyList())

  var open: Boolean = false
    private set

  init {
    setBackgroundColor(palette.paper)
    val root = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    addView(root, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    scroll = ScrollView(activity).apply {
      isVerticalScrollBarEnabled = false
      setFillViewport(true)
    }
    // 消息区左右各留 14dp：贴屏会让气泡看起来被裁掉，与设计稿 .msg-list 一致。
    msgRoot = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      // 左右同宽：只给右边留，左侧文字会贴屏被裁，看起来像少了一半留白。
      // 顶部留 10dp：贴顶时第一行正文紧挨顶栏，看起来像被裁掉。
      setPadding(
        Theme.dp(activity, MSG_PAD_H_DP), Theme.dp(activity, MSG_PAD_TOP_DP),
        Theme.dp(activity, MSG_PAD_H_DP), Theme.dp(activity, MSG_PAD_BOTTOM_DP),
      )
    }
    scroll.addView(msgRoot, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    // 消息区上下各一道渐变：滚动内容在两端淡出，不再被顶栏和输入区硬切。
    // 遮罩挂在 FrameLayout 里叠在 scroll 上面，不参与布局，也不吃触摸事件。
    val scrollHost = FrameLayout(activity).apply {
      addView(scroll, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
      ))
      // 两种主题都挂渐变：内容在上下两端淡出，不被顶栏和输入区硬切。
      addView(fadeView(activity, palette.paper, top = true), FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, FADE_EDGE_DP), Gravity.TOP,
      ))
      addView(fadeView(activity, palette.paper, top = false), FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, FADE_EDGE_DP), Gravity.BOTTOM,
      ))
      // 加载态盖在渐变之上：翻页取数在慢链路上要能看见，但仍能照常上下滑。
      historyLoadingBox = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        visibility = View.GONE
        isClickable = false
        setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 5f), Theme.dp(activity, 12f), Theme.dp(activity, 5f))
        background = Theme.rounded(palette.hover, Theme.dp(activity, 999f).toFloat())
        addView(ProgressBar(activity).apply {
          isIndeterminate = true
          val size = Theme.dp(activity, 14f)
          layoutParams = LinearLayout.LayoutParams(size, size).apply { marginEnd = Theme.dp(activity, 6f) }
        })
        addView(Theme.text(activity, 11f, palette.paper).apply { text = GeneratedStrings.t("正在加载更早会话…") })
      }
      addView(historyLoadingBox, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.TOP or Gravity.CENTER_HORIZONTAL,
      ).apply { topMargin = Theme.dp(activity, 10f) })
    }
    root.addView(scrollHost, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

    // 提问卡挂在输入区上方：跟着输入区走，翻历史时不被滚走。
    cardHost = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      visibility = View.GONE
      setPadding(Theme.dp(activity, MSG_PAD_H_DP), 0, Theme.dp(activity, MSG_PAD_H_DP), Theme.dp(activity, 4f))
    }
    root.addView(cardHost, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))

    // 排队消息坞：图片条下方、输入框上方，收起时只有一行页眉；没有排队项时整条 GONE。
    // 挂在 composer 内而不是 root：root 里的位置在图片条之上，真机上会挡在图片前面。
    queueDock = QueueDockView(activity, palette) { id, kind, text ->
      val sessionId = shell.currentSessionId
      if (sessionId.isEmpty()) return@QueueDockView
      // 点排队坞的发送才乐观上屏。其余两项（编辑 / 删除）仍旧只改宿主队列。
      var steerRequestId = ""
      val steerView: View? = if (kind == "steer") {
        val steerText = text.orEmpty()
        val row = queueSnapshot.items.firstOrNull { it.id == id }
        val images = ArrayList<ChatAttachment>()
        for (image in row?.images.orEmpty()) {
          val dataUrl = image.dataUrl ?: continue
          val comma = dataUrl.indexOf(',')
          if (comma < 0) continue
          val base64 = dataUrl.substring(comma + 1)
          val bytes = runCatching { Base64.decode(base64, Base64.NO_WRAP) }.getOrNull() ?: continue
          val thumb = decodeThumb(bytes) ?: continue
          images.add(ChatAttachment(image.name, image.mediaType, base64, thumb))
        }
        steerRequestId = "native-steer-" + UUID.randomUUID().toString()
        session.addPending(steerRequestId, steerText, images)
        session.markDrawn(steerRequestId, steerText)
        setStick(true)
        addUser(steerText, images)
      } else null
      NativeQueue.update(shell.relayPort, sessionId, id, kind, text) { ok, error ->
        if (!ok && steerView != null) {
          // 宿主没接住：撤掉刚画的气泡与快照，下一轮排队坞刷新会把这条带回来。
          session.dropPending(steerRequestId)
          msgRoot.removeView(steerView)
        }
        if (!ok) Toast.makeText(context, GeneratedStrings.t("排队操作失败：") + error, Toast.LENGTH_SHORT).show()
        loadQueue()
      }
    }

    // 输入区：总结条 + 排队坞 + composer-box（圆角 21dp）+ 底部一排圆钮。
    val composer = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(palette.paper)
      // 左右 14dp：圆角胶囊两端要留足余量，10dp 时视觉上会被裁掉一点。
      setPadding(Theme.dp(activity, 14f), Theme.dp(activity, 2f), Theme.dp(activity, 14f), 0)
    }
    composerRoot = composer
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      // 输入卡不画外圈描边：它与上方总结条拼成一整块，边界由底色差与中间那条线交代，
      // 再套一圈发丝线会像嵌了第二个框。半径取收起态高度的一半，两端仍是半圆弧。
      background = Theme.rounded(palette.panel, Theme.dp(activity, COMPOSER_RADIUS_DP).toFloat())
      setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 8f), Theme.dp(activity, 10f), Theme.dp(activity, 5f))
    }
    composerBox = box
    input = EditText(activity).apply {
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
      minHeight = Theme.dp(activity, 44f)
      maxLines = 5
      setTextSize(14.5f)
      setTextColor(palette.ink)
      background = null
      gravity = Gravity.TOP
      setPadding(0, 0, 0, 0)
      visibility = View.GONE // 收起态只留底栏，点底栏才进入输入模式
    }
    // 点输入框收起面板：面板浮在输入栏上方，打字时不能再挡着视线。
    input.setOnFocusChangeListener { _, has -> if (has) inlinePanel.dismiss() }

    // 点消息区让输入框失焦并收键盘：否则光标一直亮着、键盘一直挂着。
    // 返回 false 不拦截触摸，ScrollView 的上下滑动照常工作。
    scroll.setOnTouchListener { _, ev ->
      if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN && input.hasFocus()) {
        input.clearFocus()
        val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
        imm?.hideSoftInputFromWindow(input.windowToken, 0)
        // 点消息区即退出输入模式；有草稿或附件时保留，避免误丢。
        if (input.text.isEmpty() && attachments.isEmpty()) collapseComposer()
      }
      false
    }
    initScroll()

    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    barRoot = bar
    attachBtn = roundButton(Glyphs.Plus(activity, palette.ink2, 17f), GeneratedStrings.t("添加附件")) { if (!readOnlySession) openAttachSheet() }
    bar.addView(attachBtn)
    permBtn = roundButton(Glyphs.Shield(activity, palette.ink2, 16f), GeneratedStrings.t("权限")) {
      if (!readOnlySession) openPermissionSheet()
    }
    // 权限键不画底与描边：只留图标，点击区仍由 roundButton 的 38dp 方格子撑着。
    permBtn.background = null
    bar.addView(permBtn, LinearLayout.LayoutParams(
      Theme.dp(activity, SMALL_BTN_DP), Theme.dp(activity, SMALL_BTN_DP),
    ).apply { marginStart = Theme.dp(activity, 6f) })
    // 模式 chip：显示宿主给这条会话的模式名。只有新会话能点开浮窗切换：
    // DSH 的 preset 是建会话时定的，会话一旦开始宿主不再接受改动。
    // 不再按工具名猜 PTC / 原生——那只是工具呈现方式，不是 DSH 的模式。
    modeChip = Theme.text(activity, 10.5f, palette.muted).apply {
      text = ""
      gravity = Gravity.CENTER_VERTICAL
      isClickable = true
      isFocusable = true
      setOnClickListener { if (!readOnlySession && sessionCanChangeMode) openModeSheet() }
    }
    bar.addView(modeChip, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, Theme.dp(activity, 24f),
    ).apply { marginStart = Theme.dp(activity, 6f) })
    bar.addView(View(activity), LinearLayout.LayoutParams(0, 1, 1f))

    // 模型 chip：两行（第一行供应商，第二行模型名+倍率），胶囊高度不变。
    modelChip = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = Theme.dp(activity, 32f)
      // 不画胶囊底：模型名与箭头直接落在输入区底色上，尺寸与点击区保持原样。
      setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 2f), Theme.dp(activity, 8f), Theme.dp(activity, 2f))
      val lines = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.START or Gravity.CENTER_VERTICAL
        modelProviderLabel = Theme.text(activity, 9f, palette.muted).apply { text = GeneratedStrings.t("供应商") }
        addView(modelProviderLabel)
        modelLabel = Theme.text(activity, 11f, palette.ink2, Theme.Face.SANS_BOLD).apply { text = GeneratedStrings.t("模型") }
        addView(modelLabel)
      }
      addView(lines, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      setOnClickListener { if (!readOnlySession) openModelSheet() }
    }
    // 团队图标常驻，落在模型胶囊左侧：颜色只说本会话有没有共享任务，不说开关状态。
    teamIcon = Glyphs.Team(activity, palette.ink2, 15f)
    bar.addView(teamIcon, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { marginStart = Theme.dp(activity, 6f) })
    applyTeamChip()
    bar.addView(modelChip)

    // 信息优先：发送键不涂大块陶土色，跟加号一样只留淡底和中性箭头。
    sendIcon = Glyphs.Send(activity, palette.ink, 17f)
    // 进行中的方块：沿用加号 / 权限图标的 ink2 中性色，压在 hover 圆底上能看清，
    // 又不涂陶土色抢视觉焦点；lineStrong 是描边色，在这里太淡会像 disabled。
    stopIcon = View(activity).apply {
      visibility = View.GONE
      background = Theme.rounded(palette.ink2, Theme.dp(activity, 2f).toFloat())
    }
    // 在途环用中性色：它说的是请求没回来，不是宿主在生成。
    sendingIcon = Glyphs.Spinner(activity, palette.ink2, 15f).apply { visibility = View.GONE }
    val sendInner = FrameLayout(activity).apply {
      addView(sendIcon, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
      ))
      addView(stopIcon, FrameLayout.LayoutParams(
        Theme.dp(activity, 8f), Theme.dp(activity, 8f), Gravity.CENTER,
      ))
      addView(sendingIcon, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
      ))
    }
    sendBtn = FrameLayout(activity).apply {
      background = Theme.rounded(palette.hover, Theme.dp(activity, SEND_BTN_DP / 2f).toFloat())
      addView(sendInner, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
      ))
      setOnClickListener {
        if (readOnlySession) return@setOnClickListener
        // POST 没回包时第二次点击会再开一轮：弱网下这里必须直接吞掉。
        if (sendingRequestId.isNotEmpty()) return@setOnClickListener
        if (!composerExpanded && !busy) {
          expandComposer()
          return@setOnClickListener
        }
        val composing = input.text.toString().trim().isNotEmpty() || attachments.isNotEmpty()
        if (busy && !composing) abort() else send()
      }
    }
    bar.addView(sendBtn, LinearLayout.LayoutParams(
      Theme.dp(activity, SEND_BTN_DP), Theme.dp(activity, SEND_BTN_DP),
    ).apply { marginStart = Theme.dp(activity, 6f) })
    // 收起态整行可点进输入模式；按钮各自消费点击，不会误触发。
    bar.setOnClickListener { if (!readOnlySession) expandComposer() }

    // 附件条：已选图片以小 chip 横排显示，点 chip 移除；没有附件时整条 GONE，不占高度。
    attachStrip = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      visibility = View.GONE
    }
    val attachScroller = android.widget.HorizontalScrollView(activity).apply {
      isHorizontalScrollBarEnabled = false
      addView(attachStrip)
    }
    attachScrollerRoot = attachScroller
    box.addView(attachScroller, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = Theme.dp(activity, 6f) })
    box.addView(input, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    box.addView(bar, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = Theme.dp(activity, 4f) })
    // 本轮总结条：比输入卡左右各窄 10dp，上圆角下直角，贴出「浮在输入卡上」的层次。
    // 顶部 3dp 分格条沿用底栏 SegmentBar，下面依次是目标、子代理与会话图片。
    // 本轮总结条：卡面比输入卡左右各窄 10dp，上圆角下直角，输入卡的上圆角露在外面形成吸附感。
    // 版式与 design/turn-summary-above-input 同一套数值：内容 14dp 左右内缩、顶部 10dp、
    // 两行之间 4dp、分格条 3dp 铺满卡片并被 outline 裁进圆角。
    summaryStrip = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      visibility = View.GONE
      setPadding(0, 0, 0, 0)
      val radius = Theme.dp(activity, SUMMARY_TOP_RADIUS_DP).toFloat()
      background = Theme.rounded(palette.panel, radius).apply {
        setCornerRadii(floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f))
      }
      // 分格条压着上圆角画，靠 outline 裁掉圆角外的像素，不再内缩留缺口。
      clipToOutline = true
      // 四档色与底栏完全一致：完成绿、进行中陶土、轨道、阻塞红。
      summaryProgress = SegmentBar(activity).apply {
        colors(palette.done, palette.clay, palette.lineStrong, palette.blocked)
      }
      addView(summaryProgress, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, SUMMARY_PROGRESS_DP),
      ))

      // 左列两行（耗时标题 / 图标计数），右列两行（分支 / git 改动）；行距 4dp，两列共享基线。
      val summaryBody = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        // 上下留白对齐：分格条已经占了 3dp，这里顶部再收一档，标题不至于被顶空一截。
        setPadding(
          Theme.dp(activity, SUMMARY_SIDE_DP), Theme.dp(activity, 6f),
          Theme.dp(activity, SUMMARY_SIDE_DP), Theme.dp(activity, 6f),
        )
        // 左列整块是浮窗入口：标题、计数与它们之间的空白都算，不用非得点中文字。
        val leftColumn = LinearLayout(activity).apply {
          orientation = LinearLayout.VERTICAL
          isClickable = true
          isFocusable = true
          contentDescription = GeneratedStrings.t("本轮任务与子代理，点按查看详情")
          setOnClickListener { toggleSummaryLivePanel() }
        }
        // 第一行拆成两段：时长是数字，用等宽；标题是文字，用常规字重。混在一格里字宽会跳。
        val titleRow = LinearLayout(activity).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
        }
        summaryPulse = Glyphs.Pulse(activity, palette.clay, 5f, pulsing = true).apply {
          visibility = View.GONE
        }
        titleRow.addView(summaryPulse, LinearLayout.LayoutParams(
          Theme.dp(activity, 5f), Theme.dp(activity, 5f),
        ).apply { marginEnd = Theme.dp(activity, 4f) })
        summaryGoal = Theme.text(activity, 12f, palette.ink, Theme.Face.MONO).apply {
          isSingleLine = true
        }
        titleRow.addView(summaryGoal, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ))
        summaryTimelineTitleView = Theme.text(activity, 12f, palette.ink).apply {
          isSingleLine = true
          ellipsize = TextUtils.TruncateAt.END
        }
        titleRow.addView(summaryTimelineTitleView, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ))
        leftColumn.addView(titleRow, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ))
        val icons = LinearLayout(activity).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
          // 三格可能全空（骨架态）：固定一行高度，数字到了也不会把卡片撑高。
          minimumHeight = Theme.dp(activity, 16f)
        }
        // 与左侧栏「进行中」行同一顺序与配色：目标 → 子代理 → 任务。
        // 图标本身是自绘 View，换色要换实例；这里先建三枚并登记，渲染时按状态换。
        fun chip(icon: View, color: Int): Triple<View, View, TextView> {
          val cell = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
          }
          cell.addView(icon, LinearLayout.LayoutParams(
            Theme.dp(activity, 13f), Theme.dp(activity, 13f),
          ).apply { marginEnd = Theme.dp(activity, 3f) })
          val number = Theme.text(activity, 11f, color, Theme.Face.MONO).apply { isSingleLine = true }
          cell.addView(number, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          ))
          icons.addView(cell, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          ).apply { marginEnd = Theme.dp(activity, GAP_SM) })
          return Triple(cell, icon, number)
        }
        chip(Glyphs.Target(activity, palette.lan, 13f), palette.lan).let {
          summaryGoalCell = it.first
          summaryGoalIcon = it.second
          summaryCounts = it.third
        }
        chip(Glyphs.Team(activity, palette.muted, 13f), palette.muted).let {
          summaryAgentCell = it.first
          summaryAgentIcon = it.second
          summaryAgentCount = it.third
        }
        chip(Glyphs.TaskList(activity, palette.muted, 13f), palette.muted).let {
          summaryTimelineCell = it.first
          summaryTimelineIcon = it.second
          summaryTimelineCount = it.third
        }
        leftColumn.addView(icons, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = Theme.dp(activity, 4f) })

        // 工作区与 git 同属一个可点区域：git 为空时右半依旧能打开右抽屉。
        val rightColumn = LinearLayout(activity).apply {
          orientation = LinearLayout.VERTICAL
          gravity = Gravity.END
          isClickable = true
          contentDescription = GeneratedStrings.t("工作区与改动，点按打开右侧抽屉")
          setOnClickListener { openSummaryRightDrawer() }
        }
        summaryWorkspace = Theme.text(activity, 11f, palette.muted).apply {
          isSingleLine = true
          gravity = Gravity.END
        }
        rightColumn.addView(summaryWorkspace, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ))
        summaryGit = Theme.text(activity, 11f, palette.muted, Theme.Face.MONO).apply {
          isSingleLine = true
          gravity = Gravity.END
        }
        rightColumn.addView(summaryGit, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = Theme.dp(activity, 4f) })
        addView(leftColumn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        addView(rightColumn, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { marginStart = Theme.dp(activity, GAP_SM) })
      }
      addView(summaryBody, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))

      // 子代理行：竖脊 + 每行短横，左右与统计行同一 14dp 内缩。
      summaryAgents = FrameLayout(activity).apply {
        visibility = View.GONE
        setPadding(Theme.dp(activity, SUMMARY_SIDE_DP), 0, Theme.dp(activity, SUMMARY_SIDE_DP), 0)
        summaryAgentSpine = View(activity).apply { setBackgroundColor(palette.lineStrong) }
        addView(summaryAgentSpine, FrameLayout.LayoutParams(
          Theme.dp(activity, 1f), Theme.dp(activity, SUMMARY_AGENT_ROW_DP),
        ))
        summaryAgentRowsBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        addView(summaryAgentRowsBox, FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ))
      }
      addView(summaryAgents, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 2f) })

      // 图片段上沿的分隔线与图片条同一节拍显隐：没有图时不留一条空线。
      summaryImageDivider = View(activity).apply {
        visibility = View.GONE
        setBackgroundColor(palette.line)
      }
      addView(summaryImageDivider, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, 1f),
      ).apply { topMargin = Theme.dp(activity, 2f) })
    }

    // 会话图片条：总结条的最后一子行，空时 GONE，不顶动输入区；
    // 不用浮层覆盖列表——网页版那套 pointer-events 穿透在真机上代价太大。
    sessionImageStrip = FrameLayout(activity).apply {
      visibility = View.GONE
      // 与统计行同一 14dp 左沿；上下各 10dp，缩略图不贴边。
      setPadding(
        Theme.dp(activity, SUMMARY_SIDE_DP), Theme.dp(activity, 10f),
        Theme.dp(activity, SUMMARY_SIDE_DP), Theme.dp(activity, 10f),
      )
      sessionImageScroller = imageScrollView {
        addView(LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL })
      }
      addView(sessionImageScroller, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { marginEnd = Theme.dp(activity, SESSION_MORE_RESERVE_DP) })
      sessionImageMore = Theme.text(activity, 11f, palette.muted).apply {
        visibility = View.GONE
        gravity = Gravity.CENTER
        background = Theme.rounded(palette.line, Theme.dp(activity, 10f).toFloat())
        setPadding(Theme.dp(activity, 8f), Theme.dp(activity, 4f), Theme.dp(activity, 8f), Theme.dp(activity, 4f))
        setOnClickListener { scrollToFirstHiddenImage() }
      }
      addView(sessionImageMore, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply {
        gravity = Gravity.END or Gravity.CENTER_VERTICAL
      })
    }
    // 左列整块在构造时已绑定开浮窗，右列整块绑定开抽屉；这里不再逐段挂监听。
    summaryStrip.addView(sessionImageStrip, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    // 总结条与输入卡的分界线：整宽 1dp，贴在卡片下沿，随总结条一起显隐。
    summaryStrip.addView(View(activity).apply { setBackgroundColor(palette.line) },
      LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, 1f),
      ))

    composer.addView(queueDock, 0, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = Theme.dp(activity, 6f) })
    // 与输入卡同宽：上下两块共用同一条左右边沿，中间的 1dp 线负责分界。
    composer.addView(summaryStrip, 1, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    // 发送失败提示：跟在排队坞与总结条后面，紧贴消息区下沿。收起态也常驻，
    // 因为失败原因不能只在展开输入栏时看得见；点一下收起，下一次发送成功自动清掉。
    sendErrorLine = Theme.text(activity, 11f, palette.blocked).apply {
      visibility = View.GONE
      setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 2f), Theme.dp(activity, 10f), Theme.dp(activity, 2f))
      // 长错误（HTTP 码 + 响应体片段）要能整段复制给排障，选择交给 TextView 自己。
      setTextIsSelectable(true)
      contentDescription = GeneratedStrings.t("发送失败提示，点一下收起")
      setOnClickListener { clearSendError() }
    }
    composer.addView(sendErrorLine, 2, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    // Orca 调度会话只读提示：整个输入区保持可见但禁用，文字说明不能发送与改模型。
    readOnlyLine = Theme.text(activity, 11f, palette.muted).apply {
      visibility = View.GONE
      text = GeneratedStrings.t("Orca 调度会话只读，不能发送消息或修改模型")
      contentDescription = text
      gravity = Gravity.CENTER
      setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 4f), Theme.dp(activity, 10f), Theme.dp(activity, 4f))
    }
    composer.addView(readOnlyLine, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = Theme.dp(activity, 4f) })
    // 顺序固定：排队坞 → 总结条（含图片条）→ 失败提示 → 只读提示 → 输入框 → 状态行 → 统计行。
    composer.addView(box, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    stateLine = Theme.text(activity, 9.5f, palette.muted).apply { visibility = View.GONE }
    composerMeta = Theme.text(activity, 10.5f, palette.muted, Theme.Face.MONO).apply {
      // 统计行恢复常驻；耗时同时显示在上方总结条，两处口径都来自壳投影。
      visibility = View.VISIBLE
      gravity = Gravity.CENTER
      text = GeneratedStrings.t("等待响应")
      // 统计行只占一行字高：字上下不再补内边距，离手势区的那点留白交给外层 margin。
      minimumHeight = 0
      setPadding(0, 0, 0, 0)
      // 统计行只读：模式切换入口留在顶栏读数与标题。
    }
    composer.addView(stateLine, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = Theme.dp(activity, 4f) })
    composer.addView(composerMeta, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    // 终态行：会话跑完 / 手工停掉 / 失败常驻在消息区与输入栏之间，收起输入栏也看得见。
    // 与 stateLine 分开：连接态是瞬时提示，终态要留到用户发下一句或换会话。
    endStatusLine = Theme.text(activity, 12f, palette.ink2).apply {
      visibility = View.GONE
      setPadding(Theme.dp(activity, MSG_PAD_H_DP), Theme.dp(activity, 6f),
        Theme.dp(activity, MSG_PAD_H_DP), Theme.dp(activity, 6f))
      contentDescription = GeneratedStrings.t("会话终态")
    }
    root.addView(endStatusLine, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    root.addView(composer, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))

    // 回到底部按钮：直接挂在聊天页根容器上悬浮，不占布局、不顶动输入栏。
    // bottomMargin 取输入区高度，按钮就落在输入框上沿之外；输入行数变化时跟着重算。
    toBottomBtn = FrameLayout(activity).apply {
      background = Theme.rounded(palette.hover, Theme.dp(activity, SMALL_BTN_DP / 2f).toFloat())
      addView(Glyphs.ChevronDown(activity, palette.ink2, 18f), FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
      ))
      contentDescription = GeneratedStrings.t("回到底部")
      visibility = View.GONE
      elevation = Theme.dp(activity, 2f).toFloat()
    }
    toBottomBtn.setOnClickListener { jumpToBottom() }
    addView(toBottomBtn, FrameLayout.LayoutParams(
      Theme.dp(activity, SMALL_BTN_DP), Theme.dp(activity, SMALL_BTN_DP),
      Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL,
    ).apply {
      // 挂在消息区下沿：底边距 = 输入区高度 + 间距，输入区展开/收起时跟着变。
      bottomMargin = Theme.dp(activity, TO_BOTTOM_GAP_DP)
    })
    processButton = FrameLayout(activity).apply {
      val size = Theme.dp(activity, SMALL_BTN_DP)
      val face = FrameLayout(activity).apply {
        background = Theme.rounded(palette.hover, size / 2f)
        elevation = Theme.dp(activity, 2f).toFloat()
      }
      addView(face, FrameLayout.LayoutParams(size, size, Gravity.CENTER))
      fun refresh() {
        val collapse = processDisplay.detailed
        contentDescription = if (collapse) GeneratedStrings.t("收起本轮过程") else GeneratedStrings.t("展开本轮过程")
        if (android.os.Build.VERSION.SDK_INT >= 26) tooltipText = contentDescription
        val path = if (collapse) "M6 3l6 6 6-6 M6 21l6-6 6 6" else "M6 9l6-6 6 6 M6 15l6 6 6-6"
        face.removeAllViews()
        face.addView(Glyphs.Path24(activity, palette.ink2, 18f, 2f, path),
          FrameLayout.LayoutParams(-2, -2, Gravity.CENTER))
      }
      refresh()
      setOnClickListener {
        layoutMutationAtMs = System.currentTimeMillis()
        processDisplay.toggle()
        refresh()
        scrollDown()
      }
    }
    addView(processButton, FrameLayout.LayoutParams(
      Theme.dp(activity, 48f), Theme.dp(activity, 48f), Gravity.BOTTOM or Gravity.END,
    ).apply { marginEnd = Theme.dp(activity, 4f) })
    // 输入区高度变化（展开输入框、附件条、总结条）时重新算按钮位置，
    // 否则按钮会陷进输入栏里或盖住最后一条消息。
    composer.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
      val lp = toBottomBtn.layoutParams as FrameLayout.LayoutParams
      val want = composer.height + Theme.dp(activity, TO_BOTTOM_GAP_DP)
      if (lp.bottomMargin != want) {
        lp.bottomMargin = want
        toBottomBtn.layoutParams = lp
        val buttonLp = processButton.layoutParams as FrameLayout.LayoutParams
        buttonLp.bottomMargin = composer.height
        processButton.layoutParams = buttonLp
      }
    }

    attachSlashWatcher()

    streamClient = NativeStreamClient(
      onFrame = { _, data, _ -> onFrame(data) },
      onState = { s, detail -> onState(s, detail) },
    )
  }

  /** 圆形小钮：32dp 圆底 + 居中图标，点按区不小于 44dp 的外接方块。 */
  private fun roundButton(icon: View, name: String, onClick: () -> Unit): FrameLayout =
    FrameLayout(activity).apply {
      background = Theme.rounded(palette.hover, Theme.dp(activity, SMALL_BTN_DP / 2f).toFloat())
      addView(icon, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
      ))
      contentDescription = name
      setOnClickListener { onClick() }
    }.also {
      it.layoutParams = LinearLayout.LayoutParams(
        Theme.dp(activity, SMALL_BTN_DP), Theme.dp(activity, SMALL_BTN_DP),
      )
    }

  /** 排队消息坞只读宿主 inbox；失败保留上一次画面，不闪空白。 */
  private fun loadQueue() {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) {
      session.pollDone(ChatSessionController.POLL_QUEUE, sessionId)
      return
    }
    NativeQueue.fetch(shell.relayPort, sessionId) { snap ->
      session.pollDone(ChatSessionController.POLL_QUEUE, sessionId)
      if (snap != null && session.belongsTo(sessionId)) {
        queueSnapshot = snap
        queueDock.render(snap)
      }
    }
  }

  /**
   * 中继端口未就绪时的自愈轮询。
   *
   * 冷启动时壳先叫人打开聊天页，而中继端口要等 NavTarget 落地才有值。
   * 早先这里只是记一句「本机中继未就绪」就返回，之后没人再叫，页面就一直空着。
   */
  /** 本轮等中继目标的起点。切会话/关页要清零，避免上一轮的等待时长算到新会话上。 */
  private var relayWaitStartMs = 0L

  private val connectRetry = object : Runnable {
    override fun run() {
      if (!open) return
      val waited = if (relayWaitStartMs > 0L) SystemClock.elapsedRealtime() - relayWaitStartMs else 0L
      val sessionId = shell.currentSessionId
      val targetReady = shell.lineRelayReady() && shell.lineRelayReadyFor(sessionId)
      val ready = shell.relayPort > 0 && (targetReady || waited >= RELAY_READY_TIMEOUT_MS)
      if (ready) connect() else postDelayed(this, 700L)
    }
  }

  /**
   * 壳在 nav 事件落地时唤醒：目标已经对上这条会话，不必再等 700ms 轮询。
   *
   * 只认当前正在看的会话：切会话很快时，上一条的 nav 可能迟到，不能让它把新会话
   * 的首波提前发出去。撤掉旧轮询再 connect，避免唤醒与轮询各自起一次流。
   */
  fun onNavTargetReady(sessionId: String) {
    if (!open || sessionId.isEmpty() || sessionId != shell.currentSessionId) return
    removeCallbacks(connectRetry)
    connect()
  }

  /** 壳在拿到中继端口后调：先起流，再补历史与提问卡轮询。 */
  fun connect() {
    if (shell.relayPort <= 0) {
      state(GeneratedStrings.t("等待本机中继…"))
      relayWaitStartMs = SystemClock.elapsedRealtime()
      removeCallbacks(connectRetry)
      postDelayed(connectRetry, 700L)
      return
    }
    // 端口到了不等于目标到了。NavTarget 落地前发首波，SSE 与历史都会吃「线路尚未就绪」的 503。
    // 按会话判：上一会话留下的 ready 不能放行这一条。
    if (!shell.lineRelayReadyFor(shell.currentSessionId) && relayWaitStartMs == 0L) {
      state(GeneratedStrings.t("正在连接…"))
      relayWaitStartMs = SystemClock.elapsedRealtime()
      removeCallbacks(connectRetry)
      postDelayed(connectRetry, 700L)
      return
    }
    removeCallbacks(connectRetry)
    SwitchTiming.mark("connect")
    if (!session.enterWave1()) return
    // 首波：流、历史与统计。统计读本机短路的 /native/stats（宿主投影），不依赖 SSE
    // 长连；留在 WAVE2 会让 SSE 退避 500ms→15s 期间统计行一直停在「等待统计」。
    // 就绪门已保证目标对上本会话，这里与流/历史并行发，首屏就能出真数。
    // 队列/模型/卡片仍是 WAVE2，等流连上再发，避免目标刚落地就被可选请求挤满。
    // SSE 是全宿主共享的一条长连，帧按 sessionId 过滤。同目标切会话直接复用，不掐 TCP、
    // 不重连上游——这是每切一次都慢半拍的主因。换机器端口变了，isLive 判假，照旧重连。
    if (streamClient.isLive(shell.relayPort)) {
      // 复用时不会再有 CONNECTED 回调，WAVE2 得在这里手动推进。
      if (session.enterWave2()) loadWave2()
    } else {
      streamClient.start(shell.relayPort)
    }
    // 历史仍按会话拉：它不在流里，复用流不等于复用历史。fetchHistory 用的是 start 写进的端口。
    loadHistory()
    // 进会话先按壳里已有的快照画一次，首屏就有目标与工作区。
    renderSummaryStrip()
    // 统计与轮询不等 SSE：就绪后立即拉一次并排上周期刷新。
    loadStats()
    startStatsPoll()
    // 清掉「正在连接…」：复用长连时不会再有 CONNECTED 回调来清它，
    // 不清的话即使历史已经画出来，用户仍看到「通了却一直显示正在连接」（真机实测）。
    state("")
  }

  /** 流连上后发第二波：可选数据与轮询。只在 enterWave2 成功时走一次。 */
  private fun loadWave2() {
    loadQueue()
    loadCurrentModel()
    loadCurrentMode()
    loadTeamState()
    startCardPoll()
    startQueuePoll()
  }

  /** 存下模式名并立刻显示：标签是状态，显隐要随轮次变化不断重算。 */
  private fun renderModeChip(label: String) {
    modeChipLabel = label
    modeChip.text = label
    syncModeChip()
  }

  /**
   * 新会话的芯片常显：标准模式也要露出，否则模式浮窗在空白会话里没有入口。
   * 已开始的会话不能再改模式，标准模式继续收起，不让默认态白占一行。
   * 由轮次增减、历史落地、换会话各点调用，不能只在模式加载那一刻判一次。
   */
  private fun syncModeChip() {
    modeChip.visibility = if (modeChipLabel.isEmpty() || (modeChipLabel == GeneratedStrings.t("标准") && !sessionCanChangeMode)) View.GONE else View.VISIBLE
  }

  /**
   * 模式芯片取宿主给的当前会话 preset。清单靠 [NativeModeMemory] 缓存在本机，
   * 每个进程每台机器只同步一次；带 sessionId 的那次读当前模式，每次进会话都要做。
   * 读不到模式时留空——显示一个猜出来的名字比不显示更误导。
   */
  private fun loadCurrentMode() {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    NativeModeMemory.syncOnce(context, shell.currentServerId, shell.relayPort, sessionId) { snap ->
      post {
        if (!session.belongsTo(sessionId)) return@post
        val id = snap.current.ifEmpty { snap.defaultId }
        val name = snap.modes.firstOrNull { it.id == id }?.name.orEmpty()
        renderModeChip(if (name.isEmpty()) "" else NativeModeMemory.shortName(name))
      }
    }
  }

  /** 新建会话拿到 id 后再读一次宿主：新会话的 preset 可能与宿主默认不同。 */
  fun applyCurrentMode(serverId: String, sessionId: String) {
    if (sessionId.isEmpty()) return
    NativeModeMemory.syncOnce(context, serverId, shell.relayPort, sessionId) { snap ->
      post {
        if (!session.belongsTo(sessionId)) return@post
        val id = snap.current.ifEmpty { snap.defaultId }
        val name = snap.modes.firstOrNull { it.id == id }?.name.orEmpty()
        renderModeChip(if (name.isEmpty()) "" else NativeModeMemory.shortName(name))
      }
    }
  }

  /**
   * 模式芯片点击：和权限面板共用一套内联浮窗，按网页端面板列出五项模式。
   * 清单来自宿主，中文名与说明由 [NativeModeMemory] 兜底；这里带 sessionId 读这条会话当前选了什么。
   * 当前模式为空时勾宿主默认项，与网页端首屏勾「标准模式」一致。
   */
  private fun openModeSheet() {
    if (readOnlySession || !sessionCanChangeMode) return
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    NativeModeMemory.syncOnce(context, shell.currentServerId, shell.relayPort, sessionId) { snap -> post {
      if (!session.belongsTo(sessionId)) return@post
      val rows = ArrayList<NativeInlinePanel.Row>()
      val pickedId = snap.current.ifEmpty { snap.defaultId }
      for (mode in snap.modes) {
        rows.add(NativeInlinePanel.Row(mode.name, sub = mode.description, picked = mode.id == pickedId) {
          applyMode(sessionId, mode.id, mode.name)
        })
      }
      inlinePanel.show(modeChip, NativeInlinePanel.PanelConfig(
        GeneratedStrings.t("选择模式"), groups = listOf(NativeInlinePanel.Group("", rows)),
      ))
    } }
  }

  /** 改当前会话的模式：只作用于这条会话，成功后芯片立即更新并向宿主回读确认。 */
  private fun applyMode(sessionId: String, preset: String, label: String) {
    if (readOnlySession) return
    val body = JSONObject().put("action", "modes.select")
      .put("sessionId", sessionId).put("agentPreset", preset)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (!result.optBoolean("ok")) {
        val msg = result.optJSONObject("error")?.optString("message", "") ?: ""
        Toast.makeText(context, if (msg.isEmpty()) GeneratedStrings.t("模式切换失败") else msg, Toast.LENGTH_SHORT).show()
        return@post
      }
      inlinePanel.dismiss()
      renderModeChip(NativeModeMemory.shortName(label))
      loadCurrentMode()
    } }
  }

  /** 点输入区外退出输入模式；点在 composer 内不拦，免得打断打字与按钮。 */
  override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
    if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN && composerExpanded &&
      input.text.isEmpty() && attachments.isEmpty()) {
      val pos = IntArray(2)
      composerRoot.getLocationOnScreen(pos)
      val inComposer = ev.rawX >= pos[0] && ev.rawX <= pos[0] + composerRoot.width &&
        ev.rawY >= pos[1] && ev.rawY <= pos[1] + composerRoot.height
      if (!inComposer) collapseComposer()
    }
    return super.dispatchTouchEvent(ev)
  }

  fun close() {
    open = false
    historyRenderGen += 1
    historyRendering = false
    pendingFrames.clear()
    queueSnapshot = NativeQueue.Snapshot(false, emptyList())
    removeCallbacks(connectRetry)
    relayWaitStartMs = 0L
    removeCallbacks(flushTick)
    removeCallbacks(liveTick)
    removeCallbacks(metaTick)
    recycledTurns.clear()
    scroll.removeCallbacks(recycleTick)
    liveTicking = false
    stopPendingToolRows()
    flushPending = false
    scrollPending = false
    setStick(true)
    // 关页清 busy：下次打开同一条会话不会继承停止键与呼吸点。
    setBusy(false)
    // 在途属于页面，不属于会话：关页即放弃等待，旧回包按会话归属作废。
    sendingRequestId = ""
    updateSendButton()
    renderMeta()
    hideHistoryLoading()
    visibility = View.GONE
    shell.currentWebView()?.visibility = View.VISIBLE
    streamClient.stop()
    stopCardPoll()
    stopStatsPoll()
    stopQueuePoll()
    closeSessionImageDialog()
    collapseComposer()
    setLastPrompt("")
    sheet.dismiss()
  }

  /**
   * 壳选中一条会话后调：显示本页并把画面切到那条会话。
   *
   * 换会话（含冷启动首次进来）必须先清空上一轮的画面与游标：历史只在进会话时拉一次，
   * 不清的话新会话会叠着上一条的消息，实时帧也会按旧游标续不上。
   */
  fun show() {
    SwitchTiming.mark("show")
    removeCallbacks(metaTick)
    postDelayed(metaTick, 100L)
    val target = shell.currentSessionId
    if (target.isNotEmpty() && target != renderedSessionId) {
      session.setSessionId(target)
      resetForSession()
    }
    open = true
    visibility = View.VISIBLE
    // 底栏与手势区之间那条缝里会露出底下 WebView 的页面（实测是网页版输入区），
    // 原生聊天页开着的时候把 WebView 藏掉，关页再放回来。
    shell.currentWebView()?.visibility = View.INVISIBLE
    // 首次进页时 WebView 可能还没挂上，下一帧再藏一次，否则它的页面会盖在原生页上面。
    post { shell.currentWebView()?.visibility = View.INVISIBLE }
    connect()
    // 打开一条已经在跑的会话时本地还没有 chunk：按快照补齐 busy，按钮与顶栏立即跟上。
    // 进页即开闸：上一屏的终态不能再压住这一屏的运行态。
    localTerminal = false
    syncRunning(shell.sessionRow(target))
  }

  /**
   * 快照的 running 是权威运行态。只升级不降级：进页或新快照说在跑就补 busy；
   * 结束由 turn/end 的 [finishTurn] 收口，避免旧快照把正在跑的会话熄掉。
   */
  fun syncRunning(row: SessionRow?) {
    if (!open) return
    if (row != null && row.id == shell.currentSessionId) applyReadOnly(row.readOnly)
    if (localTerminal || row == null || !row.running) return
    if (row.id != shell.currentSessionId) return
    if (!busy) setBusy(true)
  }

  /**
   * Orca 调度会话只读：整个输入区禁用，但保留统计与总结条供查看进度。
   * 切换会话或快照补丁到达时由 [syncRunning] 调用；普通会话会恢复控件可用性。
   */
  private fun applyReadOnly(next: Boolean) {
    if (readOnlySession == next) return
    readOnlySession = next
    if (next) {
      inlinePanel.dismiss()
      clearAttachments()
      if (composerExpanded) collapseComposer()
      input.clearFocus()
      val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
      imm?.hideSoftInputFromWindow(input.windowToken, 0)
    }
    input.isEnabled = !next
    input.isFocusable = !next
    input.isFocusableInTouchMode = !next
    input.isCursorVisible = !next
    attachBtn.isEnabled = !next
    permBtn.isEnabled = !next
    modeChip.isEnabled = !next
    modelChip.isEnabled = !next
    sendBtn.isEnabled = !next
    val alpha = if (next) 0.35f else 1f
    attachBtn.alpha = alpha
    permBtn.alpha = alpha
    modeChip.alpha = alpha
    modelChip.alpha = alpha
    sendBtn.alpha = alpha
    if (::teamIcon.isInitialized) teamIcon.alpha = alpha
    readOnlyLine?.visibility = if (next) View.VISIBLE else View.GONE
    if (next) {
      input.setText("")
      state("")
    }
    updateSendButton()
  }

  /**
   * 只清图片条的内容行，保留外层 HorizontalScrollView。
   * renderSessionImages 靠外层取 row；连外层一起清会让后续所有图片清单都画不出来。
   */
  private fun clearSessionImageRow() {
    (sessionImageScroller.getChildAt(0) as? LinearLayout)?.removeAllViews()
    sessionImageMore.visibility = View.GONE
  }

  /** 换会话：清消息区与所有轮次状态，重新拉历史、重连流。 */
  private fun resetForSession() {
    // 等目标的时间不能跨会话累计：新一轮从零开始等，否则旧会话的等待会吃掉新会话的窗口。
    relayWaitStartMs = 0L
    // 上一会话的发送失败原因属于那一条会话，不能跟着新会话继续挂着。
    clearSendError()
    // 旧会话的 POST 回包按会话归属作废，不能把新会话的按钮锁在在途态。
    sendingRequestId = ""
    updateSendButton()
    renderMeta()
    clearEndStatus()
    lastSeenErrorKey = ""
    // 换会话先摘掉在途节流：不清会把上一轮的正文画进新会话的第一轮。
    removeCallbacks(flushTick)
    removeCallbacks(liveTick)
    removeCallbacks(metaTick)
    // 在途行属于上一条会话：换会话后结果按 callId 认领不到，行和呼吸点一起撤。
    stopPendingToolRows()
    // 换会话把节拍摘掉了就必须重新挂上：不重挂，总结条与统计行会停在换会话那一刻的读数。
    postDelayed(metaTick, 100L)
    liveTicking = false
    flushPending = false
    scrollPending = false
    setStick(true)
    // 不在这里停流：SSE 是全宿主共享的长连，同目标切会话要复用。跨目标时 connect 的
    // isLive 判假会自己重连；真正停流只在 close() 关页时做。
    stopCardPoll()
    stopStatsPoll()
    stopQueuePoll()
    queueDock.render(NativeQueue.Snapshot(false, emptyList()))
    closeSessionImageDialog()
    sessionImageGeneration += 1
    sessionImages.clear()
    sessionThumbs.clear()
    clearSessionImageRow()
    sessionImageStrip.visibility = View.GONE
    summaryImageDivider.visibility = View.GONE
    // 总结条常驻：换会话只清内容、不摘视图，输入框上方的高度不跳。
    renderSummarySkeleton()
    input.setText("")
    // 团队开关属于会话：换会话先复位开关，等 team.get 回包再按这条会话画。
    teamAvailable = false
    teamEnabled = false
    modelQuery = ""
    // 换会话必须丢掉上一会话的待发图片，否则 collapseComposer 会因附件还在拒绝收起。
    clearAttachments()
    collapseComposer()
    setLastPrompt("")
    sheet.dismiss()
    msgRoot.removeAllViews()
    renderState.clearTurns()
    turnViews.clear()
    processDisplay.nextRound()
    continuingHistory = false
    recycledTurns.clear()
    scroll.removeCallbacks(recycleTick)
    queueSnapshot = NativeQueue.Snapshot(false, emptyList())
    historyLoaded = false
    // 换会话清空标签：新会话还没读到模式前不留上一条的名字；读到后按新会话状态重算。
    modeChipLabel = ""
    modeChip.text = ""
    syncModeChip()
    switchFirstFrameMarked = false
    historyRenderGen += 1
    historyRendering = false
    pendingFrames.clear()
    hideHistoryLoading()
    session.resetTiming()
    session.resetStartup()
    setBusy(false)
    // 统计属于会话：不清会让上一会话的轮步/tok-s 继续挂在底栏，
    // 本页按 stats.turns 拉回合总结时也会用上一会话的轮号。
    stats = null
    // 团队图标跟着会话走：上一会话的共享任务数不能留到这一条上。
    applyTeamChip()
    metaBase = GeneratedStrings.t("等待统计")
    state("")
    composerMeta.text = GeneratedStrings.t("等待响应")
  }

  /** 拉宿主真实投影统计（轮/步、tok/s、缓存命中、上下文占用）。 */
  private fun loadStats() {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) {
      session.pollDone(ChatSessionController.POLL_STATS, sessionId)
      return
    }
    streamClient.fetchStats(sessionId) { result ->
      session.pollDone(ChatSessionController.POLL_STATS, sessionId)
      if (result != null && session.belongsTo(sessionId)) {
        stats = result
        applyTeamChip()
        updateMeta()
      }
    }
  }

  /** 新建会话打开后直接进输入态。普通切会话不走这里，免得每次切都弹键盘。 */
  fun focusForNewSession() {
    if (!open || readOnlySession) return
    expandComposer()
  }

  /** 点底栏进入输入模式：输入框出现，光标落在输入框并弹键盘；统计行已移入总结条。 */
  private fun expandComposer() {
    if (readOnlySession || composerExpanded) return
    composerExpanded = true
    input.visibility = View.VISIBLE
    composerMeta.visibility = View.VISIBLE // 展开时统计行照常显示
    attachScrollerRoot.visibility = View.VISIBLE
    composerBox.setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 8f), Theme.dp(activity, 10f), Theme.dp(activity, 5f))
    barRoot.layoutParams = (barRoot.layoutParams as LinearLayout.LayoutParams).apply {
      topMargin = Theme.dp(activity, 4f)
    }
    input.requestFocus()
    val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
    imm?.showSoftInput(input, 0)
  }

  /** 回到只留底栏的收起态：清焦点、收键盘，草稿留在输入框里等下次展开。 */
  private fun collapseComposer() {
    // 待发图片还在时不收起：附件条藏在收起态里，收起等于把已选图片藏起来。
    // 发送成功会先清空附件再调这里；换会话也会先清，不会把上一会话的图带过去。
    if (attachments.isNotEmpty()) return
    composerExpanded = false
    input.visibility = View.GONE
    composerMeta.visibility = View.VISIBLE // 统计行常驻，收起也看得见轮数、速度与上下文
    stateLine.visibility = View.GONE
    // 收起后输入框与附件占位都不占高；发送按钮上下各留 5dp，不再有一截空白。
    attachScrollerRoot.visibility = View.GONE
    composerBox.setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 5f), Theme.dp(activity, 10f), Theme.dp(activity, 5f))
    barRoot.layoutParams = (barRoot.layoutParams as LinearLayout.LayoutParams).apply { topMargin = 0 }
    input.clearFocus()
    val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
    imm?.hideSoftInputFromWindow(input.windowToken, 0)
  }

  private fun state(text: String) {
    stateLine.text = text
    stateLine.visibility = if (text.isEmpty() || !composerExpanded) View.GONE else View.VISIBLE
  }

  /**
   * 发送失败留一条常驻提示：写清原因，直到用户点掉或下一次发送成功。
   *
   * 占位用 GONE/VISIBLE 而不是空文本：空文本的 TextView 仍占一行高度，
   * 输入区会凭空高出一截。
   */
  private fun showSendError(detail: String) {
    val reason = detail.trim()
    sendErrorLine.text = if (reason.isEmpty()) GeneratedStrings.t("发送失败：原因未知，点一下收起重试") else GeneratedStrings.t("发送失败：{reason}", mapOf("reason" to reason))
    sendErrorLine.visibility = View.VISIBLE
  }

  private fun clearSendError() {
    sendErrorLine.visibility = View.GONE
    sendErrorLine.text = ""
  }

  /**
   * 终态行：失败 > 停止 > 完成。
   *
   * 停止后宿主仍会补一帧 turn/end；若让 DONE 覆盖 STOPPED，用户手工停掉却被告诉「已完成」。
   * 失败来自宿主会话投影，晚到也要盖掉本地推定的态。
   */
  private fun showEndStatus(kind: EndKind, detail: String = "") {
    val rank = when (kind) {
      EndKind.FAILED -> 3
      EndKind.STOPPED -> 2
      EndKind.DONE -> 1
    }
    val endRank = when (endKind) {
      EndKind.FAILED -> 3
      EndKind.STOPPED -> 2
      EndKind.DONE -> 1
      null -> 0
    }
    if (rank <= endRank) return
    endKind = kind
    endStatusLine.text = when (kind) {
      EndKind.DONE -> GeneratedStrings.t("已完成")
      EndKind.STOPPED -> GeneratedStrings.t("已停止")
      EndKind.FAILED -> GeneratedStrings.t("失败：") + detail.take(END_ERROR_MAX)
    }
    endStatusLine.setTextColor(if (kind == EndKind.FAILED) palette.blocked else palette.ink2)
    endStatusLine.visibility = View.VISIBLE
  }

  /** 轮内失败行：live 挂 rowsBox，历史挂 contentBox；两处共用同一文案与标记。 */
  private fun renderTurnError(turn: Turn, detail: String, live: Boolean) {
    val host = if (live) turn.rowsBox else turn.contentBox
    if (host.findViewWithTag<View>(TURN_ERROR_TAG) != null) return
    host.addView(Theme.text(activity, 12f, palette.blocked).apply {
      text = GeneratedStrings.t("失败：") + detail.take(END_ERROR_MAX)
      tag = TURN_ERROR_TAG
    }, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = Theme.dp(activity, GAP_SM) })
  }

  private fun clearEndStatus() {
    endKind = null
    endStatusLine.text = ""
    endStatusLine.visibility = View.GONE
  }

  /**
   * 最近一句用户消息写到顶栏第二行副标题。
   *
   * 由 [addUser] 调用，历史回放 / 实时帧 / 本地发送三条路径都汇聚在那里。
   * 空文本（纯图片消息或换会话清空）清空副标题。
   */
  private fun setLastPrompt(text: String) {
    shell.promptHint = text.trim()
  }

  /** 千位缩写：1204 → 1.2k，2000 → 2k。 */
  private fun compactTokenCount(n: Long): String {
    if (n < 1000L) return n.toString()
    val tenths = (n + 50L) / 100L
    return if (tenths % 10L == 0L) "${tenths / 10L}k" else "${tenths / 10L}.${tenths % 10L}k"
  }

  /** 耗时取整秒；过一分钟改成分秒，避免一长串数字。 */
  private fun formatTurnDuration(ms: Long): String {
    val seconds = (ms + 500L) / 1000L
    if (seconds < 60L) return "${seconds.coerceAtLeast(0L)}s"
    return "${seconds / 60L}m ${seconds % 60L}s"
  }

  /** 输出速度与宿主一致：10 tok/s 起取整，以下保留一位小数。 */
  private fun formatTokensPerSecond(value: Double): String {
    val speed = value.coerceAtLeast(0.0)
    return if (speed >= 10.0) String.format(Locale.US, "%.0f", speed)
      else String.format(Locale.US, "%.1f", speed)
  }

  /** 首 token 平均不到一分钟时显示一位小数秒，避免整数吞掉 7.8 秒这类读数。 */
  private fun formatFirstTokenAvg(ms: Double): String {
    if (ms < 60_000.0) return String.format(Locale.US, GeneratedStrings.t("%.1f 秒"), ms.coerceAtLeast(0.0) / 1000.0)
    return formatTurnDuration(ms.toLong())
  }

  /** 统计行 TTFT：整秒显示，不写单位；超过一分钟沿用分秒格式。 */
  private fun formatTtft(ms: Double): String {
    if (ms < 60_000.0) return Math.round(ms.coerceAtLeast(0.0) / 1000.0).toString()
    return formatTurnDuration(ms.toLong())
  }

  /**
   * 本轮总结卡：turn/end 后挂在当轮 block 末尾，随该轮滚动；换会话 msgRoot.removeAllViews 自动清。
   *
   * 页眉点一下折统计区（三数 / token 明细 / 耗时 Top5），产物区常驻，点文件名预览、点图标下载。
   * 后端缺省字段是 null：这里整格不建，不画 0 也不画占位符。最近一句用户消息已收进顶栏副标题，两者互不干扰。
   */
  /**
   * 历史轮次补总结卡：画完历史后一次批量拉全部可见轮的摘要，回填到对应的 Turn。
   * 与实时轮末共用 renderRoundSummary，但取数走 fetchRoundSummaries——逐轮 GET 会让
   * 服务端按轮重读历史，首屏三张卡就是三份 200 事件。
   * 代次与会话双重判定：换会话或重画历史后，旧回包一律丢弃。
   */
  private fun loadHistoryRoundSummaries(targets: List<Pair<Int, Turn>>, gen: Int) {
    if (targets.isEmpty()) return
    val sessionId = renderedSessionId
    if (sessionId.isEmpty()) return
    streamClient.fetchRoundSummaries(sessionId, targets.map { it.first }) { summaries ->
      if (gen != historyRenderGen || !session.belongsTo(sessionId)) return@fetchRoundSummaries
      for ((roundNo, turn) in targets) {
        val data = summaries[roundNo] ?: continue
        if (turnViews[turn.id] !== turn) continue
        renderRoundSummary(turn, data)
      }
    }
  }

  /**
   * 本轮总结卡：照 design/round-summary-card/b-panel-native.html 的版式画。
   * 页眉大号耗时做焦点；三数大字；token 三段堆叠条；Top5 带排名与进度条；产物常驻。
   * 缺省 null 的字段整块不建，不画 0 也不画占位符。最近一句用户消息已收进顶栏副标题，两者互不干扰。
   */
  internal fun renderRoundSummary(turn: Turn, data: RoundSummary) {
    val old: View? = turn.block.findViewWithTag(ROUND_SUMMARY_TAG)
    if (old != null) turn.block.removeView(old)
    fun lpWrap(topDp: Float = 0f, startDp: Float = 0f) = LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply {
      if (topDp > 0f) topMargin = Theme.dp(activity, topDp)
      if (startDp > 0f) marginStart = Theme.dp(activity, startDp)
    }
    /** 分区小标题：左标题、右补充（合计 / 命中率）。 */
    fun sectionCap(title: String, end: String? = null): TextView =
      Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.muted, Theme.Face.SANS_BOLD).apply {
        text = if (end.isNullOrEmpty()) title else "$title    $end"
      }
    /** 大数值格：上标签、下大字。 */
    fun statCell(label: String, value: String, color: Int, sizeSp: Float = ROUND_SUMMARY_VALUE_SP): LinearLayout =
      LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        addView(Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.muted).apply { text = label })
        addView(Theme.text(activity, sizeSp, color, Theme.Face.MONO).apply {
          text = value
          maxLines = 1
        }, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = Theme.dp(activity, 2f) })
      }
    /** 六项统计行：标签靠左，数值靠右，缺项由调用方不建行。 */
    fun metricRow(label: String, value: String): LinearLayout =
      LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, Theme.dp(activity, GAP_XS), 0, Theme.dp(activity, GAP_XS))
        addView(Theme.text(activity, ROUND_SUMMARY_TEXT_SP, palette.muted).apply { text = label },
          LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        addView(Theme.text(activity, ROUND_SUMMARY_TEXT_SP, palette.ink2, Theme.Face.MONO).apply {
          text = value
          maxLines = 1
          gravity = Gravity.END
        }, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { marginStart = Theme.dp(activity, GAP_SM) })
      }

    val card = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      tag = ROUND_SUMMARY_TAG
      background = Theme.rounded(palette.inset, Theme.dp(activity, ROUND_SUMMARY_RADIUS_DP).toFloat())
      setPadding(
        Theme.dp(activity, ROUND_SUMMARY_PAD_DP), Theme.dp(activity, GAP_SM),
        Theme.dp(activity, ROUND_SUMMARY_PAD_DP), Theme.dp(activity, GAP_SM),
      )
      contentDescription = GeneratedStrings.t("本轮总结")
    }

    // ---- 页眉：左标题 + ROUND 小字；右大号耗时 + 「本轮耗时」----
    val header = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    val titleBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    titleBox.addView(Theme.text(activity, ROUND_SUMMARY_HEADER_SP, palette.ink, Theme.Face.SANS_BOLD).apply {
      text = GeneratedStrings.t("本轮总结")
    })
    if (data.round != null) {
      titleBox.addView(Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.muted, Theme.Face.MONO).apply {
        text = "ROUND " + data.round
      }, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 2f) })
    }
    header.addView(titleBox, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    if (data.durationMs != null) {
      val timeBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
      timeBox.addView(Theme.text(activity, ROUND_SUMMARY_HERO_SP, palette.clayText, Theme.Face.MONO).apply {
        text = formatTurnDuration(data.durationMs)
        gravity = Gravity.END
      })
      timeBox.addView(Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.muted).apply {
        text = GeneratedStrings.t("本轮耗时")
        gravity = Gravity.END
      })
      header.addView(timeBox, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
    }
    card.addView(header, lpWrap())

    // ---- 可折叠统计区 ----
    val details = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    details.visibility = View.GONE

    // 六项本轮统计：与宿主同口径，但只折当前真人 turn，历史轮卡互不污染。
    val metrics = ArrayList<LinearLayout>()
    if (data.round != null) metrics.add(metricRow(GeneratedStrings.t("回合"), data.round.toString()))
    if (data.steps != null) metrics.add(metricRow(GeneratedStrings.t("步骤"), data.steps.toString()))
    if (data.tokPerSecond != null) {
      metrics.add(metricRow(GeneratedStrings.t("输出速度"), formatTokensPerSecond(data.tokPerSecond) + " tok/s"))
    }
    if (data.firstTokenAvgMs != null) {
      metrics.add(metricRow(GeneratedStrings.t("首 token 平均"), formatFirstTokenAvg(data.firstTokenAvgMs)))
    }
    if (data.modelMs != null) metrics.add(metricRow(GeneratedStrings.t("模型用时"), formatTurnDuration(data.modelMs)))
    if (data.toolMs != null) metrics.add(metricRow(GeneratedStrings.t("工具调用用时"), formatTurnDuration(data.toolMs)))
    if (metrics.isNotEmpty()) {
      details.addView(sectionCap(GeneratedStrings.t("本轮统计")), lpWrap(GAP_LG))
      for (item in metrics) details.addView(item, lpWrap())
    }

    // 三数：思考 / 工具 / Token，三等分，大字。
    val stats = ArrayList<LinearLayout>()
    if (data.thoughts != null) stats.add(statCell(GeneratedStrings.t("思考次数"), data.thoughts.toString(), palette.ink))
    if (data.tools != null) stats.add(statCell(GeneratedStrings.t("工具调用"), data.tools.toString(), palette.ink))
    if (data.tokens.total != null) stats.add(statCell("Token", compactTokenCount(data.tokens.total), palette.clayText))
    if (stats.isNotEmpty()) {
      val row = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
      for (item in stats) {
        row.addView(item, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      }
      details.addView(row, lpWrap(GAP_LG))
    }

    // Token 明细：标题 + 三段堆叠条 + 带色点的三项数值。
    val tok = data.tokens
    if (tok.input != null || tok.output != null || tok.cacheRead != null) {
      details.addView(sectionCap(
        GeneratedStrings.t("Token 明细"),
        if (tok.hitPercent != null) GeneratedStrings.t("命中 ") + tok.hitPercent.toInt() + "%" else null,
      ), lpWrap(GAP_LG))
      val total = (tok.input ?: 0L) + (tok.output ?: 0L) + (tok.cacheRead ?: 0L)
      if (total > 0) {
        val bar = LinearLayout(activity).apply {
          orientation = LinearLayout.HORIZONTAL
          background = Theme.rounded(palette.line, Theme.dp(activity, 4f).toFloat())
          clipChildren = true
        }
        fun seg(value: Long?, color: Int) {
          if (value == null || value <= 0L) return
          val w = (value.toFloat() / total.toFloat() * 100f).toInt().coerceAtLeast(1)
          bar.addView(View(activity).apply { setBackgroundColor(color) }, LinearLayout.LayoutParams(
            0, Theme.dp(activity, ROUND_SUMMARY_TOKEN_BAR_DP), w.toFloat(),
          ))
        }
        seg(tok.input, palette.clay)
        seg(tok.output, palette.blue)
        seg(tok.cacheRead, palette.lan)
        details.addView(bar, lpWrap(GAP_XS))
        val legend = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
        fun legendItem(label: String, value: Long?, color: Int) {
          if (value == null) return
          val item = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
          }
          item.addView(View(activity).apply {
            setBackgroundColor(color)
          }, LinearLayout.LayoutParams(Theme.dp(activity, 6f), Theme.dp(activity, 6f)))
          item.addView(Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.muted).apply {
            text = " $label "
          })
          item.addView(Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.ink2, Theme.Face.MONO).apply {
            text = compactTokenCount(value)
          })
          legend.addView(item, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        legendItem(GeneratedStrings.t("输入"), tok.input, palette.clay)
        legendItem(GeneratedStrings.t("输出"), tok.output, palette.blue)
        legendItem(GeneratedStrings.t("缓存"), tok.cacheRead, palette.lan)
        details.addView(legend, lpWrap())
      }
    }

    // 耗时 Top5：分区标题 + 合计；每行「排名号 + 名称 + 时长」，下方一条细进度条。
    if (data.top.isNotEmpty()) {
      val tops = data.top.take(ROUND_SUMMARY_TOP_LIMIT)
      val sumMs = tops.sumOf { it.durationMs }
      details.addView(sectionCap(GeneratedStrings.t("耗时 Top 5"), GeneratedStrings.t("合计 ") + formatTurnDuration(sumMs)), lpWrap(GAP_LG))
      val maxMs = tops.maxOf { it.durationMs }.coerceAtLeast(1L)
      var rank = 0
      for (item in tops) {
        rank += 1
        val row = LinearLayout(activity).apply {
          orientation = LinearLayout.VERTICAL
          isClickable = true
          isFocusable = true
          setOnClickListener { showToolDetailDialog(item) }
        }
        val line = LinearLayout(activity).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
        }
        line.addView(Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.muted, Theme.Face.MONO).apply {
          text = rank.toString()
        }, LinearLayout.LayoutParams(Theme.dp(activity, 16f), ViewGroup.LayoutParams.WRAP_CONTENT))
        val nameBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        nameBox.addView(Theme.text(activity, ROUND_SUMMARY_TEXT_SP, palette.ink2).apply {
          text = toolTitle(item.name)
          maxLines = 1
          ellipsize = TextUtils.TruncateAt.END
        })
        // 工具调用名字旁的详情一行：输入里最有用的参数/命令/路径，复用 toolPreview。
        val detail = toolPreview(item.name, item.args)
        if (detail.isNotEmpty()) {
          nameBox.addView(Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.muted).apply {
            text = detail
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
          })
        }
        line.addView(nameBox, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        line.addView(Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.clayText, Theme.Face.MONO).apply {
          text = formatTurnDuration(item.durationMs)
        })
        row.addView(line)
        val track = LinearLayout(activity).apply {
          orientation = LinearLayout.HORIZONTAL
          background = Theme.rounded(palette.line, Theme.dp(activity, 2f).toFloat())
          clipChildren = true
        }
        val fillW = (item.durationMs.toFloat() / maxMs.toFloat() * 100f).toInt().coerceAtLeast(1)
        track.addView(View(activity).apply { setBackgroundColor(palette.clay) }, LinearLayout.LayoutParams(
          0, ViewGroup.LayoutParams.MATCH_PARENT, fillW.toFloat(),
        ))
        track.addView(View(activity), LinearLayout.LayoutParams(0, 1, (100 - fillW).toFloat().coerceAtLeast(0f)))
        row.addView(track, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, ROUND_SUMMARY_TRACK_DP),
        ).apply { topMargin = Theme.dp(activity, 2f) })
        details.addView(row, lpWrap(GAP_XS))
      }
    }
    if (details.childCount > 0) {
      card.addView(details, lpWrap(GAP_SM))
      header.setOnClickListener {
        val opening = details.visibility != View.VISIBLE
        details.visibility = if (opening) View.VISIBLE else View.GONE
        // 展开统计区会撑高卡片，等布局完成后把页眉带回视口，免得明细被输入区挡住。
        if (opening) revealRow(header)
      }
    }

    // ---- 产物区：常驻，不进折叠容器 ----
    if (data.artifacts.isNotEmpty()) {
      val artifactsBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
      artifactsBox.addView(sectionCap(GeneratedStrings.t("本轮产物"), data.artifacts.size.toString()))
      val port = shell.relayPort
      val base = if (port > 0) "http://" + NativeStreamClient.hostFor(port) + ":" + port else ""
      fun artifactSize(n: Long): String = when {
        n < 1024L -> n.toString() + " B"
        n < 1024L * 1024L -> (n / 1024L).toString() + " KB"
        else -> (n / (1024L * 1024L)).toString() + " MB"
      }
      // 产物到齐时已按 seq 倒序，前五条就是最新。第六条件先隐藏，记进列表供展开放开。
      var shownCount = 0
      val extraArtifactRows = mutableListOf<View>()
      for (a in data.artifacts) {
        // stat 失败（文件已被 revert 删除）时 size 为 null：置灰加删除线，预览与下载都不挂。
        val missing = a.size == null
        val display = a.name.ifBlank { a.path.substringAfterLast('/') }
        val row = LinearLayout(activity).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
        }
        // 文件名本身是预览入口；三段文字共用中线且去掉字体留白，大小与图标不再上下错开。
        val fileName = Theme.text(activity, ROUND_SUMMARY_TEXT_SP,
          if (missing) palette.faint else palette.clayText).apply {
          text = display
          maxLines = 1
          ellipsize = TextUtils.TruncateAt.END
          gravity = Gravity.CENTER_VERTICAL
          includeFontPadding = false
          if (missing) {
            paintFlags = paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
            contentDescription = GeneratedStrings.t("已删除 {name}", mapOf("name" to display))
          }
        if (!missing) {
          isClickable = true
          isFocusable = true
          contentDescription = if (RightDrawerView.isImage(display)) GeneratedStrings.t("查看图片 {name}", mapOf("name" to display)) else GeneratedStrings.t("查看 {name}", mapOf("name" to display))
          setOnClickListener {
            if (a.path.isEmpty()) return@setOnClickListener
            // 与聊天链接、右侧抽屉同一套分流：图片看图，文本看代码，其余先确认再下载。
            when {
              RightDrawerView.isImage(display) -> shell.openImageArtifact(a.path, display)
              RightDrawerView.isPreviewable(a.path) ->
                shell.openArtifact(display, a.path, "", "", "", "")
              else -> {
                val port = shell.relayPort
                if (port <= 0) {
                  shell.flash(GeneratedStrings.t("线路还没就绪，稍后再点"))
                  return@setOnClickListener
                }
                val url = "http://" + NativeStreamClient.hostFor(port) + ":" + port +
                  RightDrawerView.FILE_DOWNLOAD_PATH +
                  "?path=" + Uri.encode(a.path) + "&name=" + Uri.encode(display)
                shell.confirmDownloadArtifact(url, display, a.path)
              }
            }
          }
        }
        }
        row.addView(fileName, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (a.size != null) {
          row.addView(Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.faint, Theme.Face.MONO).apply {
            text = artifactSize(a.size)
            maxLines = 1
            gravity = Gravity.CENTER_VERTICAL
            includeFontPadding = false
          }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          ).apply { marginStart = Theme.dp(activity, GAP_XS) })
        }
        if (!missing) {
          val downloadBtn = FrameLayout(activity).apply {
            addView(Glyphs.Download(activity, palette.clayText, ROUND_SUMMARY_ICON_DP),
              FrameLayout.LayoutParams(
                Theme.dp(activity, ROUND_SUMMARY_ICON_DP), Theme.dp(activity, ROUND_SUMMARY_ICON_DP),
                Gravity.CENTER,
              ))
            isClickable = true
            isFocusable = true
            contentDescription = GeneratedStrings.t("下载 {name}", mapOf("name" to display))
            setOnClickListener {
              if (a.path.isNotEmpty() && base.isNotEmpty()) {
                shell.downloadArtifact(base + RightDrawerView.FILE_DOWNLOAD_PATH +
                  "?path=" + Uri.encode(a.path) + "&name=" + Uri.encode(display), display)
              }
            }
          }
          row.addView(downloadBtn, LinearLayout.LayoutParams(
            Theme.dp(activity, ROUND_SUMMARY_ACT_W_DP), Theme.dp(activity, ROUND_SUMMARY_ACT_H_DP),
          ).apply { marginStart = Theme.dp(activity, GAP_XS) })
        }
        // 行间不加行距：24dp 的行高本身已含文字上下留白，再加 4dp 就回到松散版式。
        artifactsBox.addView(row, lpWrap(0f))
        if (shownCount >= ROUND_SUMMARY_ARTIFACT_LIMIT) {
          row.visibility = View.GONE
          extraArtifactRows.add(row)
        }
        shownCount += 1
      }
      if (extraArtifactRows.isNotEmpty()) {
        val moreRow = Theme.text(activity, ROUND_SUMMARY_LABEL_SP, palette.muted, Theme.Face.SANS).apply {
          text = GeneratedStrings.t("全部 {count} 个文件 ▾", mapOf("count" to data.artifacts.size.toString()))
          gravity = Gravity.CENTER_VERTICAL
          isClickable = true
          isFocusable = true
          contentDescription = GeneratedStrings.t("展开全部 {count} 个产物", mapOf("count" to data.artifacts.size.toString()))
          setOnClickListener {
            val opening = extraArtifactRows.first().visibility != View.VISIBLE
            for (r in extraArtifactRows) r.visibility = if (opening) View.VISIBLE else View.GONE
            text = GeneratedStrings.t("全部 {count} 个文件 ", mapOf("count" to data.artifacts.size.toString())) + if (opening) "▴" else "▾"
            contentDescription = if (opening) GeneratedStrings.t("收起产物") else GeneratedStrings.t("展开全部 {count} 个产物", mapOf("count" to data.artifacts.size.toString()))
            // 展开会把页脚推下去，等布局完成带回视口，免得展开的行被输入区挡住。
            if (opening) revealRow(this)
          }
        }
        artifactsBox.addView(moreRow, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, ROUND_SUMMARY_ACT_H_DP),
        ).apply { topMargin = Theme.dp(activity, GAP_XS) })
      }
      card.addView(artifactsBox, lpWrap(GAP_SM))
    }
    turn.block.addView(card, lpWrap(GAP_SM))
    // 回包是异步落地的：用户还在跟随时补一次滚底，让新卡完整露出来；上滑看历史不动他。
    scrollDown()
  }

  private fun onState(s: NativeStreamClient.State, detail: String) {
    state(when (s) {
      NativeStreamClient.State.CONNECTING -> GeneratedStrings.t("正在连接…")
      NativeStreamClient.State.CONNECTED -> {
        // 流连上才发 WAVE2：可选数据与轮询。enterWave2 保证只推进一次，
        // 断线重连期间轮询若已停，这一趟会把它们重新排上。
        if (session.enterWave2()) loadWave2()
        // 首波历史若在连接前吃了 503，重连后再补一次；成功过就不再拉。
        if (!historyLoaded) loadHistory()
        // 连接恢复后按快照重画一次：早到的空态不会一直挂着。
        renderSummaryStrip()
        ""
      }
      NativeStreamClient.State.CLOSED -> GeneratedStrings.t("连接已关闭")
      NativeStreamClient.State.ERROR -> GeneratedStrings.t("连接失败：") + detail
    })
  }

  // ---- 历史 ----

  /** 进会话先拉已落盘轮次：重进会话时屏幕上不能只有新消息。 */
  private fun loadHistory() {
    if (historyLoaded) return
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    historyLoaded = true
    syncModeChip()
    // 从发起历史请求起就开缓冲：复用长连时，新会话的帧可能在历史回包前就到。
    // 若等 renderHistory 才开，这段帧会先画进旧画面、再被 removeAllViews 抹掉，用户看到闪一下。
    // 重试时窗已经开着，不能再清——那批帧是本会话的真帧，清了就再也补不回来。
    if (!historyRendering) pendingFrames.clear()
    historyRendering = true
    // 首屏只拉最近 3 轮：慢链路上少等一大半字节，更早的靠上滑分页补。
    streamClient.fetchHistoryPage(sessionId, 0, HISTORY_PAGE_SIZE) { body ->
      // 回调可能跨会话落地：不是当前会话的历史一律不画，否则上一会话的消息会串进新会话。
      if (!session.belongsTo(sessionId)) return@fetchHistoryPage
      SwitchTiming.mark("history")
      if (body == null || !body.optBoolean("ok", false)) {
        // 上游失败要回滚标记并问控制器是否重试。ok:false 的响应体不算成功，
        // 否则空轮次会被当成「这个会话本来就是空的」，首屏再也不会补。
        historyLoaded = false
        syncModeChip()
        if (session.retryHistory()) postDelayed({ loadHistory() }, 400L)
        return@fetchHistoryPage
      }
      renderHistory(body.optJSONArray("turns") ?: JSONArray())
      // 图片清单与轮次同一次请求拿到，分页只裁正文；历史失败时这里也不会走到。
      renderSessionImages(sessionId, body.optJSONArray("images") ?: JSONArray())
      // 首屏游标：nextBefore 只作「还有更早」的标记，真正的翻页位置用宿主 seq。
      // 尾部窗口派生刚好 limit 轮时轮序号会归零，只认它就会把上滑锁死。
      val nextBefore = body.optInt("nextBefore", 0)
      session.historyBefore = nextBefore
      session.historyBeforeSeq = body.optInt("nextBeforeSeq", 0)
      session.historyHasMore = nextBefore > 0
    }
  }

  private fun renderHistory(turns: JSONArray) {
    // 按文本计数，而不是去重集合：连发两条相同文本时，历史里只落了一条，
    // 集合会把两条本地快照都当成已落盘，第二条气泡就凭空消失。
    val historyUserCounts = HashMap<String, Int>()
    for (i in 0 until turns.length()) {
      val t = turns.optJSONObject(i) ?: continue
      if (t.optString("role") == "user") {
        val text = t.optString("text")
        historyUserCounts[text] = (historyUserCounts[text] ?: 0) + 1
      }
    }
    msgRoot.removeAllViews()
    renderState.clearTurns()
    turnViews.clear()
    processDisplay.nextRound()
    continuingHistory = false
    // 旧的在途行随视图一起撤掉：结果到达时按 callId 认领不到就不会画到新页上。
    pendingToolRows.clear()
    // 末尾是新问题时，上一轮已属于历史。
    var lastAssistant = -1
    for (i in 0 until turns.length()) {
      when (turns.optJSONObject(i)?.optString("role")) {
        "assistant" -> lastAssistant = i
        "user" -> lastAssistant = -1
      }
    }
    // 历史轮次 → 真人轮号。优先用宿主事件的权威 data.turn（history 已带在 turn 上），
    // 没有才退回窗口内 user 计数——后者每次分页都从 1 重数，会让人看到「总是第 1 轮」。
    // 建轮时记下 (轮号, Turn)，画完统一拉摘要回填卡片。
    val historyRoundOf = HashMap<Int, Int>()
    var historyRoundNo = 0
    for (i in 0 until turns.length()) {
      val t = turns.optJSONObject(i) ?: continue
      if (t.optString("role") == "user") historyRoundNo += 1
      else if (t.optString("role") == "assistant") {
        val authoritative = t.optInt("turn", 0)
        historyRoundOf[i] = if (authoritative > 0) authoritative else historyRoundNo
      }
    }
    val historyCardTargets = ArrayList<Pair<Int, Turn>>()
    // 进行中会话的历史尾部轮还没有 turn/end：不给它补总结卡，等 finishTurn 画。
    // 尾部必须是 assistant——后面还跟着 user 时，上一轮已经收口，卡片照旧补。
    val runningTail = busy && turns.length() > 0
      && turns.optJSONObject(turns.length() - 1)?.optString("role") == "assistant"
    continuingHistory = runningTail
    // 本地未落盘气泡先只读快照（快照归控制器，换会话已清），分帧画完再补回。
    // 不清快照：服务端帧随后到达时还要按 id 认领，不能当成外部消息再画一遍。
    val pending = session.peekPending()
    fun restoreLocalBubbles() {
      for (p in pending) {
        val landed = historyUserCounts[p.text] ?: 0
        if (landed > 0) {
          // 已落盘的那条由历史负责画，快照与 id 都撤掉，免得帧回放再画第二遍。
          historyUserCounts[p.text] = landed - 1
          session.dropPending(p.id)
          continue
        }
        // 还在排队的消息不能进会话窗口。只有点过坞里发送、已经画过气泡的才补回。
        if (p.drawn) addUser(p.text, p.images)
      }
    }
    // 换代次：在途的旧块作废。渲染窗由 loadHistory 在取数前就打开，期间到的实时帧
    // 已经进了 pendingFrames，这里绝不能清——清了就把历史回包前到的帧丢了。
    val gen = ++historyRenderGen
    historyRendering = true
    // 一帧只建几轮：8 轮 markdown 全在一帧 inflate 是切会话卡顿的直接来源。
    // 每块结束 post 下一块，把主线程还给系统绘制一遍，用户看到的是逐步铺开而非一次顿住。
    fun drawChunk(from: Int) {
      if (gen != historyRenderGen || !session.belongsTo(renderedSessionId)) return
      val to = minOf(from + HISTORY_CHUNK_TURNS, turns.length())
      for (i in from until to) {
        val turn = turns.optJSONObject(i) ?: continue
        val built = buildHistoryTurn(turn, currentRound = i == lastAssistant, tailPending = runningTail && i == lastAssistant)
        val roundNo = historyRoundOf[i]
        if (built != null && roundNo != null && !(runningTail && i == lastAssistant)) {
          historyCardTargets.add(roundNo to built)
        }
      }
      if (to < turns.length()) {
        post { drawChunk(to) }
        return
      }
      // 全部历史画完：补回本地气泡，再重放缓冲的实时帧，收尾滚动与计时。
      restoreLocalBubbles()
      historyRendering = false
      val buffered = pendingFrames.toList()
      pendingFrames.clear()
      for (frame in buffered) onFrame(frame)
      scrollDown()
      // 历史落地后轮次不再为空：重算模式芯片，标准模式在已开始会话里要收起。
      syncModeChip()
      // 历史轮次补总结卡：与实时轮末同一份取数与画卡，只是按轮号拉。
      loadHistoryRoundSummaries(historyCardTargets, gen)
    }
    if (turns.length() == 0) {
      // 空历史也要关窗、补气泡、放 buffered，否则首连前的帧永远卡在缓冲里。
      restoreLocalBubbles()
      historyRendering = false
      val buffered = pendingFrames.toList()
      pendingFrames.clear()
      for (frame in buffered) onFrame(frame)
      scrollDown()
      syncModeChip()
    } else {
      drawChunk(0)
    }
  }

  /**
   * 画一轮历史：user 走气泡，assistant 走活动行容器。
   * insertIndex<0 追加到末尾（首屏/追加页），>=0 插到指定位置（上滑 prepend）。
   * 首屏当前轮跟随过程按钮，更早页默认折叠。
   */
  private fun buildHistoryTurn(
    turn: JSONObject, currentRound: Boolean = false, insertIndex: Int = -1, tailPending: Boolean = false,
  ): Turn? {
    if (turn.optString("role") == "user") {
      val t = turn.optLong("time", 0L)
      val refs = ArrayList<JSONObject>()
      val images = turn.optJSONArray("images") ?: JSONArray()
      for (i in 0 until minOf(images.length(), MAX_ATTACHMENTS)) {
        val ref = images.optJSONObject(i) ?: continue
        if (ref.optString("attachmentId", "").isEmpty()) continue
        refs.add(ref)
      }
      addUser(
        turn.optString("text"), emptyList(), if (t > 0) t else null,
        insertIndex = insertIndex, updatePrompt = insertIndex < 0, refs = refs,
      )
      return null
    }
    val activeId = renderState.liveId
    val block = newTurn(insertIndex = insertIndex, history = true)
    block.historyMode = true
    block.answerBox.visibility = View.GONE
    block.rowsBox.visibility = View.GONE
    block.contentBox.visibility = View.VISIBLE
    val blocks = turn.optJSONArray("blocks") ?: JSONArray()
    // 严格按 blocks 原始顺序交错：正文段 → TextView；思考/工具 → 可点开的活动行。
    // 整轮一次性建好（sub 要嵌进父行，必须整轮处理）；折叠由每个内容组自己的页眉管。
    buildHistoryContent(block, blocks, currentRound, tailPending)
    renderState.setLiveId(activeId)
    return block
  }

  private fun showHistoryLoading() {
    if (!::historyLoadingBox.isInitialized) return
    historyLoadingBox.visibility = View.VISIBLE
  }

  private fun hideHistoryLoading() {
    if (!::historyLoadingBox.isInitialized) return
    historyLoadingBox.visibility = View.GONE
  }

  /** 上滑到顶：拉更早的一页。锁在控制器里，回调跨会话与失败都要放锁。 */
  private fun loadOlderHistory() {
    if (session.historyLoading || !session.historyHasMore || session.historyBefore <= 0) return
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty() || !session.belongsTo(sessionId)) return
    session.historyLoading = true
    showHistoryLoading()
    val before = session.historyBefore
    streamClient.fetchHistoryPage(sessionId, before, HISTORY_PAGE_SIZE, session.historyBeforeSeq) { body ->
      session.historyLoading = false
      // 回包无论成败都收起加载态：失败若留着转圈，用户会以为一直还在取。
      hideHistoryLoading()
      // 请求在途期间可能切了会话，旧页一律不画。
      if (!session.belongsTo(sessionId)) return@fetchHistoryPage
      if (body == null || !body.optBoolean("ok", false)) return@fetchHistoryPage
      val turns = body.optJSONArray("turns") ?: JSONArray()
      prependHistory(turns)
      val next = body.optInt("nextBefore", 0)
      session.historyBefore = next
      session.historyBeforeSeq = body.optInt("nextBeforeSeq", 0)
      // seq 只是可选游标：宿主没有更早事件时为 0，但轮窗口里还有更早轮，照旧能翻页。
      session.historyHasMore = next > 0
    }
  }

  /**
   * 更早的一页插到 msgRoot 顶部，不清空当前轮次。
   *
   * 插入会把现有内容往下推，scrollY 不动就会看到旧位置的新内容（视觉跳）。
   * 做法：记插入前的高度与 scrollY，插完后按新增高度补偿 scrollY。
   * 补偿会触发滚动监听，必须写 layoutMutationAtMs，让那 250ms 窗口内的 scrollY 回落不被当成用户上滑。
   */
  private fun prependHistory(turns: JSONArray) {
    if (turns.length() == 0) return
    val oldHeight = msgRoot.height
    val oldTop = scroll.scrollY
    // 后端按从旧到新返回；都插到索引 0 会让顺序反转，所以用 base+i 保持原顺序。
    var index = 0
    for (i in 0 until turns.length()) {
      val turn = turns.optJSONObject(i) ?: continue
      buildHistoryTurn(turn, insertIndex = index)
      index += 1
    }
    layoutMutationAtMs = System.currentTimeMillis()
    // 新 View 要等一帧测量完成才读得到高度；与 scrollDown 同款两层 post，避免落在旧布局上。
    scroll.post {
      scroll.post {
        val grown = msgRoot.height - oldHeight
        if (grown > 0) scroll.scrollY = oldTop + grown
      }
    }
    // 不加状态文案：1.2s 后清空的定时器会抹掉正在生成的「正在思考」，且翻页本就静默。
  }

  /**
   * 窗口化回收：msgRoot 只保留窗口内的轮 block，远离视口的历史轮折叠为占位。
   * 超大会话（287 轮）不回收会让 View 树无界增长，点页眉展开时整树 measure 超单帧预算。
   * 占位保留原高度，滚动位置不跳；点占位把该轮 block 重新挂回。
   * liveTurn 与已展开的轮不回收，避免打断进行中的渲染与用户正在看的内容。
   */
  private fun recycleOutOfWindow() {
    if (turnViews.isEmpty()) return
    val viewportPx = scroll.height
    if (viewportPx <= 0) return
    // 可见窗口上下各留一屏 buffer；buffer 内的轮不回收，回滑时不会看到空白。
    val bufferPx = viewportPx
    val top = scroll.scrollY - bufferPx
    val bottom = scroll.scrollY + viewportPx + bufferPx
    val liveId = renderState.liveId
    var changed = false
    for ((id, turn) in turnViews) {
      if (id == liveId || recycledTurns.containsKey(id)) continue
      val block = turn.block
      if (block.parent !== msgRoot) continue
      val index = msgRoot.indexOfChild(block)
      if (index < 0) continue
      val blockTop = block.top
      val blockBottom = blockTop + block.height
      // 与视口有交集（含 buffer）就保留。
      if (blockBottom >= top && blockTop <= bottom) continue
      val height = block.height
      if (height <= 0) continue
      val placeholder = View(activity).apply {
        tag = TURN_RECYCLED_TAG
        layoutParams = LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, height,
        )
        setOnClickListener { restoreTurn(id) }
      }
      msgRoot.removeView(block)
      msgRoot.addView(placeholder, index)
      recycledTurns[id] = placeholder
      changed = true
    }
    if (changed) layoutMutationAtMs = System.currentTimeMillis()
  }

  /** 回到视口的占位自动恢复：不等用户点，避免内容看起来空白。 */
  private fun restoreVisibleTurns() {
    if (recycledTurns.isEmpty()) return
    val viewportPx = scroll.height
    if (viewportPx <= 0) return
    val bufferPx = viewportPx
    val top = scroll.scrollY - bufferPx
    val bottom = scroll.scrollY + viewportPx + bufferPx
    for (id in recycledTurns.keys.toList()) {
      val placeholder = recycledTurns[id] ?: continue
      val placeholderTop = placeholder.top
      val placeholderBottom = placeholderTop + placeholder.height
      if (placeholderBottom < top || placeholderTop > bottom) continue
      restoreTurn(id)
    }
  }

  /** 点占位恢复该轮：把 block 换回占位位置，清掉回收记录。 */
  private fun restoreTurn(id: String) {
    val turn = turnViews[id] ?: return
    val placeholder = recycledTurns[id] ?: return
    val index = msgRoot.indexOfChild(placeholder)
    if (index < 0) return
    val block = turn.block
    msgRoot.removeView(placeholder)
    msgRoot.addView(block, index, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    recycledTurns.remove(id)
  }

  // ---- 轮次 ----

  // ---- 工具卡文本与高亮：实现委托给 ChatToolText，这里保留同签名转发 ----
  private fun renderToolInput(name: String, args: String): CharSequence = toolText.renderToolInput(name, args)
  private fun renderToolOutput(raw: String): CharSequence = toolText.renderToolOutput(raw)
  private fun renderDiff(diff: String): CharSequence = toolText.renderDiff(diff)
  private fun diffFromArgs(args: String): String = toolText.diffFromArgs(args)

  /** 从实时结果的 meta.diffs[] 拼 diff：每项有 oldText / newText。 */
  private fun diffFromMeta(meta: JSONObject?): String {
    if (meta == null) return ""
    val single = meta.optString("diff", "")
    if (single.isNotEmpty()) return single
    val arr = meta.optJSONArray("diffs") ?: return ""
    val out = StringBuilder()
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      val oldText = o.optString("oldText", "")
      val newText = o.optString("newText", "")
      if (oldText.isEmpty() && newText.isEmpty()) continue
      out.append(toolText.diffFromTexts(oldText, newText)).append('\n')
    }
    return out.toString().trim()
  }
  private fun setDiff(stat: TextView, diff: String) = toolText.setDiff(stat, diff)
  private fun toolTitle(name: String): String = toolText.toolTitle(name)
  private fun humanizeToolName(name: String): String = toolText.humanizeToolName(name)
  private fun toolPreview(name: String, args: String): String = toolText.toolPreview(name, args)

  // ---- 聊天页文件路径点击 → App 内原生查看器 ----

  /**
   * Markdown 链接分流：外链交系统，文本进查看器，图片进图片查看器，其余走下载。
   *
   * 为什么必须分四档：openExternal 底层是系统 ACTION_VIEW，只认带 scheme 的 URL。
   * 消息里的交付文件是裸绝对路径（`/Users/.../x.apk`），没有 scheme，交出去只会
   * 弹「打不开这个链接」。所以非 http 的本地文件一条都不能落到 openExternal。
   *
   * 判顺序是硬要求：先图片、后文本。png 塞进文本查看器只会显示乱码；
   * 反过来文本也不会被当成图片。两者都不中才走下载。
   */
  private fun handleChatLink(url: String) {
    val raw = url.trim()
    if (raw.isEmpty()) return
    val lower = raw.lowercase(Locale.ROOT)
    if (lower.startsWith("http://") || lower.startsWith("https://") ||
      lower.startsWith("mailto:") || lower.startsWith("tel:") ||
      lower.startsWith("dshpocket://") || lower.startsWith("file://")) {
      shell.openExternal(raw)
      return
    }
    // 绝对路径（POSIX / Windows 盘符 / 用户目录）才有拉到手机看的意义。
    val isAbs = raw.startsWith("/") || raw.startsWith("~") ||
      Regex("^[A-Za-z]:[\\\\/]").containsMatchIn(raw)
    if (!isAbs) {
      // 相对路径没有解析基准：显式说明，别让系统弹一句「打不开」就算完。
      shell.flash(GeneratedStrings.t("这个路径没有起点，打不开"))
      return
    }
    val display = raw.substringAfterLast('/').substringAfterLast('\\')
    when {
      RightDrawerView.isImage(raw) -> shell.openImageArtifact(raw, display)
      RightDrawerView.isPreviewable(raw) -> openFilePath(raw)
      else -> {
        // 取字节与下载都收敛在 shell 一处，这里只负责按类型分流。
        val port = shell.relayPort
        if (port <= 0) {
          shell.flash(GeneratedStrings.t("线路还没就绪，稍后再点"))
          return
        }
        val url = "http://" + NativeStreamClient.hostFor(port) + ":" + port +
          RightDrawerView.FILE_DOWNLOAD_PATH +
          "?path=" + Uri.encode(raw) + "&name=" + Uri.encode(display)
        shell.confirmDownloadArtifact(url, display, raw)
      }
    }
  }

  /**
   * read / edit 卡路径点击的统一动作：拉文件内容到手机本地，开 App 内原生查看器。
   * 不再拼 WebView 预览 URL——服务端 403 时会把 JSON 错误页直接显示给用户。
   * [diff] 由 edit 卡从工具参数生成，预览态/差异态在查看器里切换。
   */
  private fun openFilePath(path: String, diff: String = "") {
    val raw = path.trim()
    if (raw.isEmpty()) return
    if (!RightDrawerView.isPreviewable(raw)) {
      shell.flash(GeneratedStrings.t("这个文件不支持在手机上预览"))
      return
    }
    val display = raw.substringAfterLast('/').substringAfterLast('\\')
    shell.fetchFile(shell.currentServerId, raw, display) { result ->
      val obj = runCatching { JSONObject(result) }.getOrNull()
      if (obj == null || !obj.optBoolean("ok", false)) {
        val error = obj?.optString("error", "")?.ifEmpty { GeneratedStrings.t("拉取失败") } ?: GeneratedStrings.t("拉取失败")
        activity.runOnUiThread { shell.flash(GeneratedStrings.t("打不开文件：{error}", mapOf("error" to error))) }
        return@fetchFile
      }
      // 内容先落盘到 App 私有目录，查看器只读本地文件，离线也能反复看。
      // 键由 CodeViewCache 单点生成，和 shell 拉取端、查看器读取端完全一致。
      CodeViewCache.store(shell.currentServerId, raw, obj.optString("content", ""))
      activity.runOnUiThread { shell.showCodeViewer(display, raw, diff) }
    }
  }

  /** 从工具参数里取文件路径：read/edit/write 的字段名按工具实现取第一个非空。 */
  private fun pathFromArgs(args: String): String {
    if (args.isBlank()) return ""
    val obj = runCatching { JSONObject(args) }.getOrNull() ?: return ""
    for (key in arrayOf("path", "file_path", "filePath")) {
      val v = obj.optString(key, "")
      if (v.isNotEmpty() && v != "null") return v
    }
    return ""
  }

  /**
   * edit 卡头部加一行可点路径。路径用强调色与下划线，点击打开预览页；
   * 只有可预览的文本文件才可点，其余画成普通文字，免得点了没反应。
   */
  private fun clickablePathHeader(path: String, body: CharSequence, diff: String = ""): CharSequence {
    val display = toolText.relativePath(path)
    val out = SpannableStringBuilder(display).append('\n').append(body)
    if (!RightDrawerView.isPreviewable(path)) return out
    out.setSpan(object : ClickableSpan() {
      override fun onClick(widget: View) { openFilePath(path, diff) }
      override fun updateDrawState(ds: TextPaint) {
        ds.color = palette.clayText
        ds.isUnderlineText = true
      }
    }, 0, display.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return out
  }
  private fun relativePath(raw: String): String = toolText.relativePath(raw)
  private fun jstr(o: JSONObject?, key: String, fallback: String = ""): String = toolText.jstr(o, key, fallback)
  private fun oneLine(raw: String): String = toolText.oneLine(raw)
  private fun normalizeKind(kind: String): String = toolText.normalizeKind(kind)
  private fun kindFromToolName(name: String): String = toolText.kindFromToolName(name)
  private fun historyDuration(start: Long, end: Long): String = toolText.historyDuration(start, end)

  private var turnSeq = 0
  /** insertIndex>=0 时插到指定位置（上滑分页用，插到顶部），否则追加到末尾。 */
  private fun newTurn(step: Boolean = false, insertIndex: Int = -1, history: Boolean = false): Turn {
    if (!history) {
      if (liveTurn == null && !continuingHistory) processDisplay.nextRound()
      continuingHistory = false
    }
    // 新一轮开始：上一轮的终态不再成立，先清掉再画。
    clearEndStatus()
    val id = "turn-" + (++turnSeq) + "-" + System.currentTimeMillis()
    val turn = Turn(id, activity, palette, GAP_MD)
    renderState.newTurn(turn.id)
    turnViews[turn.id] = turn
    // step 只是同一轮回答里的分段：rowsBox 自带的 12dp 会在思考与工具之间多出一道空行。
    if (step) (turn.rowsBox.layoutParams as? LinearLayout.LayoutParams)?.topMargin = 0
    // 轮次不再自带顶边距：间距由第一个可见段（answerBox / rowsBox / contentBox 子段）各带一份，
    // 否则步边界处 turn.block 与 rowsBox 的 12dp 会叠成 24dp。
    val lp = LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    )
    if (insertIndex >= 0) msgRoot.addView(turn.block, insertIndex, lp) else msgRoot.addView(turn.block, lp)
    syncModeChip()
    return turn
  }



  /**
   * 历史交错渲染（对齐网页版结构）：
   *   正文 → [N次思考 M次工具 折叠页眉] → 正文 → [页眉] → 正文 …
   * 连续的非正文块（思考/工具/子工具）合成一组，组页眉显示该组的思考/工具总数，
   * 点页眉展开该组明细（工具行各自还能点开看详情）。正文段始终可见。
   */
  private fun buildHistoryContent(
    turn: Turn, blocks: JSONArray, currentRound: Boolean = false, tailPending: Boolean = false,
  ) {
    var textBuf = StringBuilder()
    fun flushText() {
      val answer = textBuf.toString().trim()
      if (answer.isNotEmpty()) {
        // 用 renderInto：表格会渲染成原生 TableLayout，其它块仍是 TextView span。
        val host = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        Markdown.renderInto(activity, palette, host, answer, thinking = false,
          onLink = { url -> handleChatLink(url) },
          onFullscreen = { rows -> shell.showTableViewer(rows) },
          onLockSwipe = { locked -> shell.lockSwipe(locked) })
        // 跨 TextView 的段间距靠容器 margin：正文与正文、正文与工具统一 12dp。
        turn.contentBox.addView(host, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = Theme.dp(activity, GAP_MD) })
      }
      textBuf.setLength(0)
    }
    var segStart = 0
    while (segStart < blocks.length()) {
      val first = blocks.optJSONObject(segStart) ?: break
      // 失败块是轮末结论，不进「N次思考 M次工具」折叠组：老轮次也要一眼看到。
      if (first.optString("kind") == "error") {
        flushText()
        renderTurnError(turn, first.optString("text"), live = false)
        segStart++
        continue
      }
      if (first.optString("kind") == "text") {
        while (segStart < blocks.length() && blocks.optJSONObject(segStart)?.optString("kind") == "text") {
          textBuf.append(blocks.optJSONObject(segStart)?.optString("text") ?: "")
          segStart++
        }
        flushText()
      } else {
        val start = segStart
        while (segStart < blocks.length() && blocks.optJSONObject(segStart)?.optString("kind") !in setOf("text", "error")) {
          segStart++
        }
        val group = (start until segStart).mapNotNull { blocks.optJSONObject(it) }
        addCollapsibleGroup(turn, group, currentRound, tailPending)
      }
    }
  }

  /** 连续非正文块 → 一个可折叠组：页眉「X次思考 Y次工具调用」，点开才 inflate 明细。 */
  private fun addCollapsibleGroup(
    turn: Turn, group: List<JSONObject>, currentRound: Boolean, tailPending: Boolean,
  ) {
    if (group.isEmpty()) return
    val thoughts = group.count { it.optString("kind") == "thought" }
    val tools = group.count { it.optString("kind") !in setOf("thought", "text") }
    val (_, label) = processGroup(turn.contentBox, currentRound, GAP_MD, tailPending) {
      buildActivityRows(turn, group, it, tailPending)
    }
    label.text = processCounts(thoughts, tools)
  }

  private fun processCounts(thoughts: Int, tools: Int) =
    GeneratedStrings.t("进行了 {thoughts} 次思考，{tools} 次工具调用", mapOf("thoughts" to thoughts.toString(), "tools" to tools.toString()))

  private fun processGroup(
    host: LinearLayout, currentRound: Boolean, gap: Float, pending: Boolean = false, inflateRows: (LinearLayout) -> Unit,
  ): Pair<LinearLayout, TextView> {
    val wrap = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    val header = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = Theme.dp(activity, 28f)
      isClickable = true
    }
    val label = Theme.text(activity, 11f, palette.muted)
    header.addView(label, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    header.addView(Glyphs.ChevronDown(activity, palette.muted, 12f), LinearLayout.LayoutParams(
      Theme.dp(activity, 12f), Theme.dp(activity, 12f),
    ))
    val detail = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      visibility = View.GONE
    }
    var inflated = false
    fun show(opening: Boolean) {
      if (opening && !inflated) {
        inflated = true
        inflateRows(detail)
      }
      detail.visibility = if (opening) View.VISIBLE else View.GONE
      header.getChildAt(1).rotation = if (opening) 180f else 0f
    }
    header.setOnClickListener {
      val opening = detail.visibility != View.VISIBLE
      show(opening)
      // 展开后内容向下延伸，可能被输入区挡住；等布局完成把页眉带回视口上方。
      if (opening) revealRow(header)
    }
    // 隐藏的在途工具也要登记 callId，才能认领结果。
    if (pending) { inflateRows(detail); inflated = true }
    if (currentRound) processDisplay.bind { detailed ->
      header.visibility = if (detailed) View.GONE else View.VISIBLE
      show(detailed)
    }
    wrap.addView(header)
    wrap.addView(detail)
    host.addView(wrap, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = Theme.dp(activity, gap) })
    return detail to label
  }

  /**
   * 唯一活动行构建函数：把一组历史工具/思考块建成活动行挂进 [host]。
   * [tailPending] 只给进行中会话的尾部轮：这一轮最后一条工具块可能还在等结果。
   */
  private fun buildActivityRows(
    turn: Turn, list: List<JSONObject>, host: LinearLayout, tailPending: Boolean = false,
  ) {
    val lastToolRows = HashMap<String, Row>()
    val callIdRows = HashMap<String, Row>()
    for ((index, b) in list.withIndex()) {
      // 只有尾部轮的最后一条块才可能在等结果：前面的空结果块是历史窗口缺结果，不算在跑。
      val pending = tailPending && index == list.size - 1
      // PTC 子调用按 parentCallId 认：write/edit/read/命令各有自己的 kind，
      // 只看 kind=sub 会把 write 这类子调用画成与父工具平级的一行。
      if (jstr(b, "parentCallId").isNotEmpty()) {
        addToolRow(turn, b, host, lastToolRows, callIdRows, indent = true, tailPending = pending)
        continue
      }
      when (val kind = b.optString("kind")) {
        "sub" -> addToolRow(turn, b, host, lastToolRows, callIdRows, indent = true, tailPending = pending)
        "notice" -> {
          addNoticeCard(turn, b.optString("name"), b.optString("subtitle"), b.optString("text"), host)
        }
        "error" -> {
          renderTurnError(turn, b.optString("text"), live = false)
        }
        "context" -> {
          val row = addRow(turn, "context", b.optString("name"), GeneratedStrings.t("上下文注入"), host)
          val body = Theme.selectableText(activity, 11f, palette.ink2, Theme.Face.MONO)
          body.text = b.optString("text")
          row.detail.addView(body, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          ))
          row.body = body
          finishRow(row)
        }
        "thought" -> {
          val full = b.optString("text")
          val row = addRow(turn, "thought", firstSentence(full), container = host)
          // 与正文共用 renderInto：只有字号与颜色由 thinking 参数切换，块效果一致。
          // 历史长思考同样限高，展开后只自己在区内滚动，不把整段消息顶走。
          val scroller = ThoughtScrollView(activity) { scroll.height }
          val body = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
          Markdown.renderInto(activity, palette, body, full, thinking = true,
            onLink = { url -> handleChatLink(url) })
          scroller.addView(body, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          ))
          row.detail.addView(scroller, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          ))
          scroller.post { scroller.requestLayout() }
          row.bodyContainer = body
          row.thoughtScroller = scroller
          finishRow(row)
        }
        else -> addToolRow(turn, b, host, lastToolRows, callIdRows, indent = false, tailPending = pending)
      }
    }
  }

  /**
   * 工具结果渲染的唯一入口：判定 read/diff 专用卡、填输入/输出/预览、收束。
   * 历史回放与实时流都调它，hasDiff/hasRead 判定与卡片选择只此一处。
   * [output] 传工具输出（read 走专用卡解析）；[error] 非空时覆盖输出。
   * [images] 是结果内容里的图片引用：读取图片这类工具要当场画出来。
   */
  private fun applyToolResult(
    row: Row, name: String, args: String, output: String, diff: String, error: String, label: String,
    lazyDetail: Boolean = false, images: List<JSONObject> = emptyList(),
  ) {
    val kind = kindFromToolName(name)
    val readResult = if (kind == "read") ReadRender.parse(output) else null
    val hasRead = readResult != null
    // 只有编辑类工具显示 diff：run_code 等代码工具不变成 diff 卡。
    val hasDiff = diff.isNotEmpty() && !hasRead && kind == "edit"
    // 时间线、子代理、消息投递、目标等工具都用浮窗卡的版式画数据，不再让用户读原始 JSON。
    val subagentTool = ToolCallCard.isSubagentTool(name)
    val messageTool = ToolCallCard.isMessageTool(name)
    val goalTool = ToolCallCard.isGoalTool(name)
    val deliverTool = ToolCallCard.isDeliverTool(name)
    val createTree = name.equals("timeline_tree", ignoreCase = true)
    val jobTool = ToolCallCard.isJobTool(name)
    // 终端类结果（读取任务输出 / 读取终端等）单独成卡：结果是一段终端文本 + 尾部元信息。
    val ptyTool = ToolCallCard.isPtyTool(name)
    // 提问工具的题目与选择各有语义，别把 questions/answers 两段 JSON 摊在聊天里。
    val askTool = ToolCallCard.isAskTool(name)
    var timeline = if (askTool) {
      ToolCallCard.parseAsk(args, output, label)
    } else if (ToolCallCard.isTimelineTool(name) || subagentTool || messageTool || goalTool || deliverTool || jobTool || ptyTool) {
      ToolCallCard.parse(args, output, label, subagentTool, goalTool, deliverTool, createTree, jobTool, messageTool, ptyTool)
    } else null
    // 历史回放也按顺序写缓存：同一棵树前一次更新的读数就是这一次的旧值。
    // 重开会话时缓存从空开始，最早那张卡没有旧值，之后的卡照常画出旧 > 新。
    val isTimelineResult = timeline?.hasData == true && timeline?.kind == ToolCardKind.TIMELINE
    if (isTimelineResult) {
      timeline = attachProgressDelta(timeline!!)
    }
    if (timeline?.hasData == true) row.timelineData = timeline
    val cardData = if (timeline?.hasData == true) timeline else row.timelineData
    // 预览与 +N -N 属于收起态也要看到的信息，必须立即算；卡片正文可以等点开。
    if (!hasDiff && !hasRead && args.isNotEmpty()) {
      row.prev.text = toolPreview(name, args).ifEmpty { label }
    }
    // 只有真拿到结果才用卡片摘要顶掉预览。没有结果时卡片是从参数里推的，
    // 顶上去就会变成假读数：等待消息的参数只有超时，摘要却写着「0 在跑 · 1位」。
    if (cardData != null && (output.isNotEmpty() || diff.isNotEmpty() || error.isNotEmpty()) && !askTool) {
      row.prev.text = cardData.summary.ifEmpty { label }
      // 失败结果整行转失败色：折叠态也要一眼看出这次调用没成功。
      row.prev.setTextColor(if (cardData.failed) palette.blocked else palette.muted)
    }
    if (hasDiff) setDiff(row.diffStat, diff)
    val rawOut = when {
      error.isNotEmpty() -> GeneratedStrings.t("错误：") + error
      diff.isNotEmpty() -> diff
      else -> output
    }.ifEmpty { "{ }" }
    val build = {
      when {
        // 结果里有图：图就是这一步的产出。先撤掉流式攒下的通用 IO 卡，
        // 再把图铺出来——原始入参与信封正文都不该压在图片下面。
        images.isNotEmpty() -> {
          clearIoCard(row)
          renderToolImages(row, images)
          if (error.isNotEmpty()) row.detail.addView(toolErrorRow(error))
        }
        cardData != null -> {
          val body = renderToolCallCard(row, cardData, label)
          if (error.isNotEmpty()) body.addView(toolErrorRow(error))
        }
        hasDiff || hasRead -> {
          // 专用卡只留一张：撤掉流式攒下的通用 IO 卡。
          useSpecialCard(row)
          if (hasDiff) {
            row.card?.text = renderDiff(diff)
            // edit 卡：diff 正文上方补一行可点的文件路径，点了看完整文件。
            val path = pathFromArgs(args)
            val card = row.card
            if (card != null && path.isNotEmpty()) {
              card.text = clickablePathHeader(path, card.text, diff)
              card.movementMethod = LinkMovementMethod.getInstance()
            }
          } else {
            val card = row.card
            if (card != null) {
              card.text = ReadRender.render(activity, palette, readResult!!) { openFilePath(it) }
              card.movementMethod = LinkMovementMethod.getInstance()
            }
          }
        }
        else -> {
          if (row.ioCard == null) addIoCard(row)
          if (args.isNotEmpty()) row.ioIn?.text = renderToolInput(name, args)
          row.ioOut?.text = renderToolOutput(rawOut)
        }
      }
      row.detailBuilt = true
    }
    // 结果里有图：明细不再懒建，直接展开，不让用户再点一次才看见图。
    if (images.isNotEmpty()) {
      row.userOpen = true
      row.detail.visibility = View.VISIBLE
      build()
      finishRow(row)
      return
    }
    if (cardData != null && (cardData.kind == ToolCardKind.SUBAGENT || cardData.kind == ToolCardKind.GOAL)) {
      // 等待消息卡无法指出在等哪个代理，目标卡结果也只是一行摘要：
      // 先给折叠行的摘要，点开这一行才建卡，别让这类卡一结果就占满屏幕。
      if (!lazyDetail || row.detailBuilt) build() else row.lazyDetail = build
    } else if (cardData != null) {
      // 任务树等其它卡直接显示：标成用户已展开，finishRow 就不会自动折回去。
      row.userOpen = true
      row.detail.visibility = View.VISIBLE
      build()
    } else if (!lazyDetail || row.detailBuilt) {
      build()
    } else if (row.detail.visibility == View.VISIBLE) {
      // 历史回放里若这一行已经展开，直接建，不等下一次点击。
      build()
    } else {
      row.lazyDetail = build
    }
    finishRow(row)
  }

  /**
   * 工具结果里的图片引用：与历史派生、会话图片条同一判据。
   * 认 `type=image`，以及 mediaType 以 image 开头的 `type=file`；按 attachmentId 去重。
   * 历史行读块上的 `images` 数组，实时帧读结果的 `content` 数组，两处都收敛到这里。
   */
  private fun toolImageRefs(content: JSONArray?): List<JSONObject> {
    if (content == null) return emptyList()
    val out = LinkedHashMap<String, JSONObject>()
    for (i in 0 until content.length()) {
      val block = content.optJSONObject(i) ?: continue
      val attachment = block.optJSONObject("attachment") ?: continue
      val id = attachment.optString("attachmentId", "")
      if (id.isEmpty() || out.containsKey(id)) continue
      val image = block.optString("type") == "image" ||
        attachment.optString("mediaType", "").startsWith("image/")
      if (image) out[id] = attachment
    }
    return out.values.toList()
  }

  /**
   * 工具行明细顶部的图片：读取图片读到的图直接画出来，不再只留一行路径。
   * 字节按引用现取、后台采样解码，缩略图进 [sessionThumbs] 与会话图片条共用一份；
   * 同一行重复回调只建一次容器。点图打开会话查看器（引用不在清单里时保持静态）。
   */
  private fun renderToolImages(row: Row, images: List<JSONObject>) {
    if (images.isEmpty()) return
    row.imageIds = images.map { it.optString("attachmentId", "") }.toSet()
    val sessionId = renderedSessionId
    if (row.imagesBox == null) {
      // 消息区左右各留 MSG_PAD_H_DP：图再宽也不能顶出屏幕。
      val maxWidthPx = (resources.displayMetrics.widthPixels - Theme.dp(activity, MSG_PAD_H_DP) * 2)
        .coerceAtLeast(Theme.dp(activity, 96f))
      val box = ToolImageCard.container(activity)
      for ((index, ref) in images.withIndex()) {
        val id = ref.optString("attachmentId", "")
        val cached = sessionThumbs[id]
        val view = ToolImageCard.image(
          activity, palette, cached,
          GeneratedStrings.t("工具图片 ") + ref.optString("name", "").ifEmpty { id.take(8) },
        ) {
          // 工具图未必在会话图条里（图条只收 30 张正文图），按本次工具自己的清单开窗。
          showSessionImage(index, images)
        }
        box.addView(view, ToolImageCard.params(activity, cached, index > 0, maxWidthPx))
        if (cached != null) continue
        NativeAttachment.fetch(shell.relayPort, sessionId, ref) { dataUrl ->
          if (dataUrl.isNullOrEmpty() || !session.belongsTo(sessionId)) return@fetch
          Thread({
            val thumb = runCatching {
              decodeThumb(Base64.decode(dataUrl.substring(dataUrl.indexOf(',') + 1), Base64.NO_WRAP))
            }.getOrNull()
            post {
              if (!session.belongsTo(sessionId) || view.parent == null) return@post
              if (thumb != null) {
                sessionThumbs[id] = thumb
                view.setImageBitmap(thumb)
                view.layoutParams = ToolImageCard.params(activity, thumb, index > 0, maxWidthPx)
              }
            }
          }, "native-tool-image").apply { isDaemon = true; start() }
        }
      }
      row.detail.addView(box, 0, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { bottomMargin = Theme.dp(activity, GAP_SM) })
      row.imagesBox = box
    }
    // 图片是这一行的结果：明细默认展开，finishRow 不再把它折回去。
    row.userOpen = true
    row.detail.visibility = View.VISIBLE
  }

  /** 工具行统一构建：所有工具平级，输入/输出/diff/错误/结果合并。 */
  private fun addToolRow(
    turn: Turn, b: JSONObject, container: LinearLayout,
    lastToolRows: HashMap<String, Row>, callIdRows: HashMap<String, Row>, indent: Boolean = false,
    tailPending: Boolean = false,
  ) {
    val name = jstr(b, "name")
    val args = jstr(b, "text")
    val output = jstr(b, "output")
    val diff = jstr(b, "diff")
    val error = jstr(b, "error")
    val callId = jstr(b, "callId")
    val label = toolTitle(name)
    val startMs = b.optLong("startMs", 0L)
    val endMs = b.optLong("endMs", 0L)
    // 历史里「发起调用」与「结果」是同名两条块：结果块没有参数，合并进同名上一张卡，
    // 否则一次工具调用会拆成两张，用户会以为调了两次。
    val merged = if (args.isEmpty() && (output.isNotEmpty() || diff.isNotEmpty() || error.isNotEmpty())) {
      lastToolRows[name]
    } else {
      null
    }
    val row = merged ?: addRow(turn, kindFromToolName(name), toolPreview(name, args), label,
      container, indent = indent).apply {
      lastToolRows[name] = this
      if (callId.isNotEmpty()) callIdRows[callId] = this
    }
    // 在途调用：历史里只有 tool/call，没有 tool/result。别走结果渲染，否则一见面就收束：
    // 没有呼吸点、没有读秒，预览还会被参数造出的假摘要顶掉（「0 在跑 · 1位」）。
    // 判据取尾部块 + 没有结果终点 + 没有任何结果内容，三个条件同时成立才算在等。
    if (tailPending && endMs == 0L && output.isEmpty() && diff.isEmpty() && error.isEmpty()) {
      // 这一行要按实时时钟算时长，所以不标历史：finishRow 才会用当前时刻收口。
      row.isHistory = false
      row.streaming = true
      row.startedAt = if (startMs > 0L) startMs else System.currentTimeMillis()
      // 提问工具等待时先画题目卡；结果到达后同一行改写成已回答。
      // 其它工具保留通用 IO 卡，点开能看到这次调用发了什么。
      val askData = if (ToolCallCard.isAskTool(name)) ToolCallCard.parseAsk(args, "", label) else null
      if (askData?.hasData == true) {
        row.timelineData = askData
        row.prev.text = askData.tasks.firstOrNull()?.title.orEmpty().ifEmpty { label }
        row.userOpen = true
        row.detail.visibility = View.VISIBLE
        renderToolCallCard(row, askData, label)
      } else {
        addIoCard(row)
        if (args.isNotEmpty()) row.ioIn?.text = renderToolInput(name, args)
      }
      row.detailBuilt = true
      markRowRunning(turn, row)
      if (callId.isNotEmpty()) pendingToolRows[callId] = PendingToolRow(name, args, row)
      if (!liveTicking) {
        liveTicking = true
        postDelayed(liveTick, 100L)
      }
      return
    }
    // 历史行只认事件时间：标记来源，别让 finishRow 拿 lastFrameMs 当终点。
    row.isHistory = true
    row.endedAt = endMs
    if (startMs > 0L && endMs >= startMs) {
      row.dur.text = historyDuration(startMs, endMs)
      row.startedAt = startMs
    }
    // 结果渲染（含 read/diff 判定、卡片、收束）只走统一入口。
    // 历史工具行：折叠组展开只建轻量行，输入/输出卡等点开这一行再构建。
    applyToolResult(row, name, args, output, diff, error, label, lazyDetail = true,
      images = toolImageRefs(b.optJSONArray("images")))
  }

  // ---- 帧分派 ----

  private fun onFrame(data: String) {
    // 首屏历史还在分帧画：这时的实时帧先缓冲，画完再按到达顺序重放。
    // 直接画会插在半截历史中间（历史按 from..to 追加，帧却落在末尾），顺序全乱。
    if (historyRendering) {
      pendingFrames.add(data)
      return
    }
    // 协议解析、跨会话过滤、双层 type 分派都在控制器；这里只按动作调渲染 handler。
    if (!switchFirstFrameMarked) {
      switchFirstFrameMarked = true
      SwitchTiming.end("first-frame")
    }
    when (val event = session.parseFrame(data)) {
      is FrameEvent.Assistant -> handleAssistant(event.data)
      is FrameEvent.User -> handleUserMessage(event.data)
      is FrameEvent.ToolResult -> handleToolResult(event.data)
      is FrameEvent.SubCall -> handleSubCall(event.data, event.done)
      is FrameEvent.Chunk -> handleChunkData(event.data)
      is FrameEvent.TurnEnd -> {
        finishTurn(turnEndErrorOf(event.data))
        // 一轮结束可能落了新图（截图、生成图），图片条跟着刷新一次。
        refreshSessionImages()
        // 目标、时间线与子代理随轮末更新，总结条同一拍按快照重画。
        renderSummaryStrip()
      }
      // 同一轮的多个 step 共用过程偏好，各自保留独立的行容器。
      FrameEvent.StepStart -> newTurn(step = true)
      is FrameEvent.Step -> handleStepEvent(event.event)
      FrameEvent.Dropped -> Unit
    }
  }

  private fun noteTime(t: Long) {
    if (t <= 0L) return
    session.noteTime(t)
  }

  private fun currentTurn(): Turn = liveTurn ?: newTurn()

  /** assistant/message：usage 出统计，stream[] 在没有实时 chunk 时补正文与思考摘要。 */
  private fun handleAssistant(data: JSONObject?) {
    val d = data ?: return
    val turn = currentTurn()
    d.optJSONObject("usage")?.let {
      turn.lastUsage = it
      updateMeta()
    }
    val stream = d.optJSONArray("stream") ?: return
    for (i in 0 until stream.length()) {
      val part = stream.optJSONObject(i) ?: continue
      val text = part.optString("text", part.optString("delta", ""))
      if (text.isEmpty()) continue
      when (part.optString("type")) {
        "reasoning-delta", "reasoning" -> if (!turn.thoughtFromChunks) appendThought(turn, text)
        "text-delta", "text", "content" -> if (!turn.answerFromChunks) appendAnswer(turn, text, showLive = false)
      }
    }
  }

  /**
   * user/message 实时帧：外部会话（含网页/桌面同源会话）的用户消息要即时上屏。
   * 与 lib/native/history.mjs 同口径：非 user 来源逐条画上下文注入行。
   * 本机刚发的那条在 send() 里已经画好气泡：宿主把 requestId 写成 source.rpcId，
   * 命中本机 id 就跳过；旧插件不回显时退回文本判据，两者都不画第二遍。
   */
  private fun handleUserMessage(data: JSONObject?) {
    val d = data ?: return
    val source = d.optJSONObject("source")
    val kind = source?.optString("kind", "") ?: ""
    if (kind != "user") {
      val meta = noticeMeta(kind, source?.optString("form", "") ?: "")
      if (meta != null) {
        addNoticeCard(currentTurn(), meta.first, meta.second, noticeText(source, d.optJSONArray("content")))
        return
      }
      addContextInjection(source, kind, d.optJSONArray("content"))
      return
    }
    val text = textOfContent(d.optJSONArray("content")) ?: d.optString("text", "")
    // 电脑发的图片+问号：content 里既有 text part 也有 image part。图片引用按同一帧取，
    // 纯图片（无文字）消息也要上屏，不能因为 text 空就丢掉整帧。
    val refs = userImageRefsFromContent(d.optJSONArray("content"))
    if (text.isEmpty() && refs.isEmpty()) return
    // 真人发出下一句：上一轮的终态不再成立，先清掉再画气泡。
    clearEndStatus()
    // 宿主把 requestId 写成 user/message 的 source.rpcId。排队坞点发送时已画过气泡，
    // 这里只跳过重复帧；主输入框发送的气泡要等这一帧才画，并带原缩略图。
    val rpcId = d.optJSONObject("source")?.optString("rpcId", "") ?: ""
    if (session.isDrawn(rpcId, text)) return
    val pending = session.pendingFor(rpcId, text)
    if (pending != null) {
      session.markDrawn(rpcId, text)
      addUser(text, pending.images)
      return
    }
    addUser(text, refs = refs)
  }

  /** 电脑发的图片+文字：从 user/message.content 取图片引用，只收真人消息里的图片块。 */
  private fun userImageRefsFromContent(content: JSONArray?): List<JSONObject> {
    if (content == null) return emptyList()
    val out = LinkedHashMap<String, JSONObject>()
    for (i in 0 until content.length()) {
      val block = content.optJSONObject(i) ?: continue
      val attachment = block.optJSONObject("attachment") ?: continue
      val id = attachment.optString("attachmentId", "")
      if (id.isEmpty() || out.containsKey(id)) continue
      val image = block.optString("type", "") == "image" ||
        attachment.optString("mediaType", "").startsWith("image/")
      if (image) out[id] = attachment
      if (out.size >= MAX_ATTACHMENTS) break
    }
    return out.values.toList()
  }

  /** 任务通知白名单：与 lib/native/history.mjs 的 NOTICE_META 同源，只认固定的 kind + form。 */
  private fun noticeMeta(kind: String, form: String): Pair<String, String>? = when {
    kind == "subagent-settled" && form == "notice" -> GeneratedStrings.t("子智能体已完成任务") to GeneratedStrings.t("已完成")
    kind == "agent-message" && form == "relay" -> GeneratedStrings.t("收到任务消息") to GeneratedStrings.t("子智能体来信")
    else -> null
  }

  /** 正文口径与数据层一致：去掉英文摘要与转发前缀，只留真正的回报正文。 */
  private fun noticeText(source: JSONObject?, content: JSONArray?): String {
    val texts = ArrayList<String>()
    if (content != null) {
      for (i in 0 until content.length()) {
        val part = content.optJSONObject(i) ?: continue
        val text = part.optString("text", "")
        if (text.isNotEmpty()) texts.add(text)
      }
    }
    val body = if (source?.optString("kind", "") == "subagent-settled") {
      val marker = texts.indexOfFirst { it.matches(Regex("(?i)^Its closing message:\\s*$")) }
      if (marker >= 0) texts.drop(marker + 1) else texts.drop(1)
    } else {
      texts.filterNot { it.matches(Regex("(?i)^Agent\\s+.+\\s+sent a message:\\s*$")) }
    }
    return body.joinToString("\n").trim().ifEmpty { textOfContent(content).orEmpty() }
  }

  /** 任务通知卡：中文标题 + 副标题 + 正文；历史回放与实时帧共用同一张卡。 */
  private fun addNoticeCard(
    turn: Turn, name: String, subtitle: String, text: String, container: LinearLayout? = null,
  ) {
    val row = addRow(turn, "notice", "", name, container, false)
    val p = palette
    (row.rowView.layoutParams as? LinearLayout.LayoutParams)?.apply {
      topMargin = Theme.dp(activity, NOTICE_CARD_GAP_V_DP)
    }
    row.rowView.background = Theme.rounded(p.inset, Theme.dp(activity, 10f).toFloat(), p.line, 1f)
    // 横向留 0：标题从 addRow 的 16dp 图标槽加 6dp 间距起，正好落在明细的 22dp 左沿。
    row.rowView.setPadding(
      0, Theme.dp(activity, NOTICE_HEADER_PAD_V_DP), 0, Theme.dp(activity, NOTICE_HEADER_PAD_V_DP),
    )
    row.label.setTextColor(p.clayText)
    row.prev.visibility = View.GONE
    row.dur.visibility = View.GONE
    row.detail.visibility = View.VISIBLE
    if (subtitle.isNotEmpty()) {
      row.detail.addView(
        Theme.text(activity, 10.5f, p.clayText, bold = true).apply { this.text = subtitle },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          bottomMargin = Theme.dp(activity, NOTICE_LINE_GAP_DP)
        },
      )
    }
    Markdown.renderInto(activity, p, row.detail, text, thinking = false, compact = true,
      onLink = { url -> handleChatLink(url) })
    (row.detail.layoutParams as? LinearLayout.LayoutParams)?.apply {
      bottomMargin = Theme.dp(activity, NOTICE_CARD_GAP_V_DP)
    }
    row.userOpen = true
    scrollDown()
  }

  /**
   * 上下文注入行：标题取 source.kind，展开显示 sections[] 或模型可见正文。
   * 网页版逐条渲染所有非 user 来源，这里按同一口径，不按首个 section 猜标题。
   */
  private fun addContextInjection(source: JSONObject?, kind: String, content: JSONArray?) {
    val sections = source?.optJSONArray("sections") ?: JSONArray()
    val turn = currentTurn()
    val row = addRow(turn, "context", kind.ifEmpty { GeneratedStrings.t("上下文注入") }, GeneratedStrings.t("上下文注入"))
    val md = StringBuilder()
    for (i in 0 until sections.length()) {
      val sec = sections.optJSONObject(i) ?: continue
      val name = sec.optString("name", "")
      val text = sec.optString("text", "")
      if (md.isNotEmpty()) md.append("\n\n")
      if (name.isNotEmpty()) md.append("· ").append(name).append("\n")
      md.append(text)
    }
    if (md.isEmpty()) {
      val text = content?.let { textOfContent(it) }.orEmpty()
      md.append(text)
    }
    if (md.isEmpty()) md.append(GeneratedStrings.t("（无可见正文）"))
    Markdown.renderInto(activity, palette, row.detail, md.toString(), thinking = false, compact = true,
      onLink = { url -> handleChatLink(url) })
    finishRow(row)
    scrollDown()
  }

  /** 从 ContentBlock[] 取纯文本，形状与历史接口一致（type=text 的块）。 */
  private fun textOfContent(content: JSONArray?): String? {
    if (content == null) return null
    val sb = StringBuilder()
    for (i in 0 until content.length()) {
      val part = content.optJSONObject(i) ?: continue
      if (part.optString("type", "") != "text") continue
      val t = part.optString("text", "")
      if (t.isNotEmpty()) sb.append(t)
    }
    val joined = sb.toString()
    return joined.ifEmpty { null }
  }

  /** chunk 分派：正文 / 思考逐字追加，工具参数逐字入参，block-end 收束当前块。 */
  private fun handleChunkData(data: JSONObject?) {
    val d = data ?: return
    if (d.optString("type") != "chunk") return
    val chunk = d.optJSONObject("chunk") ?: return
    val turn = currentTurn()
    // 外部会话没有 send() 这一步；收到任何流式帧就说明会话正在跑，进行中图标要跟着亮。
    if (!busy) setBusy(true)
    when (chunk.optString("type")) {
      "text-delta" -> {
        val text = chunk.optString("text")
        if (text.isNotEmpty()) {
          renderState.markAnswerFromChunks(turn.state)
          appendAnswer(turn, text, showLive = true)
        }
      }
      "reasoning-delta" -> {
        val text = chunk.optString("text")
        if (text.isNotEmpty()) {
          renderState.markThoughtFromChunks(turn.state)
          appendThought(turn, text)
          markLive(turn)
        }
      }
      "tool-call-delta" -> {
        // 同一条消息可有几个工具调用；chunk.id 稳定，等于 tool/call.callId。
        val callId = chunk.optString("id").ifEmpty { turn.currentToolName }
        val name = chunk.optString("name")
        if (name.isNotEmpty()) renderState.setToolName(turn.state, callId, name)
        val delta = chunk.optString("argumentsDelta", chunk.optString("text", ""))
        if (delta.isNotEmpty() || name.isNotEmpty()) {
          ensureTool(turn, callId)
          if (delta.isNotEmpty()) {
            renderState.appendToolArgs(turn.state, callId, delta)
            refreshTool(turn, callId)
          }
        }
      }
      "block-end" -> finishBlocks(turn)
    }
  }

  /** 落盘后的 tool/result：出结果，带 diff 时同时标增删行数。 */
  private fun handleToolResult(data: JSONObject?) {
    val d = data ?: return
    val message = d.optJSONObject("message")
    val name = message?.optString("name") ?: ""
    val error = d.optString("error", "")
    // 宿主把这次调用的 id 写在结果里：先按它认领历史回放画出的在途行。
    // 认领不到才回到老路——结果里的 toolCallId 与 chunk.id 不是同一个值，按到达顺序回填。
    val resultCallId = message?.optJSONObject("source")?.optString("callId", "").orEmpty()
      .ifEmpty { message?.optString("toolCallId", "").orEmpty() }
    val pending = if (resultCallId.isNotEmpty()) pendingToolRows.remove(resultCallId) else null
    // 认领到在途行时不需要实时轮：凭空开一轮只会在消息区尾部留一条空行。
    val turn = liveTurn ?: if (pending == null) newTurn() else null
    // 子工具已经进了同一个 toolRows：结果自带 callId 时精确认领，
    // 不再让「第一个没结束的键」把父结果塞进子行。
    val exactKey = if (turn != null && pending == null && resultCallId.isNotEmpty()
      && turn.toolRows.containsKey(resultCallId)) resultCallId else ""
    if (exactKey.isNotEmpty() && turn != null) renderState.markToolDone(turn.state, exactKey)
    val key = when {
      exactKey.isNotEmpty() -> exactKey
      turn != null && pending == null -> renderState.pickResultKey(turn.state, turn.toolRows.keys)
      else -> ""
    }
    val turnArgs = turn?.toolArgsById?.get(key)?.toString() ?: turn?.toolArgs?.toString() ?: ""
    val args = pending?.args ?: turnArgs
    // 宿主真实 diff 在 meta.diffs[]（每项 oldText/newText），优先读它；
    // 没有才退回 meta.diff 单数字段，最后从编辑入参补——与历史回放同口径。
    val meta = d.optJSONObject("meta")
    var diff = diffFromMeta(meta)
    if (diff.isEmpty() && kindFromToolName(name) == "edit") diff = diffFromArgs(args)
    val kind = kindFromToolName(name)
    val resultText = textOfContent(message?.optJSONArray("content")) ?: message?.optString("content", "") ?: ""
    val row = when {
      pending != null -> pending.row
      turn != null && key.isNotEmpty() -> {
        turn.toolRow = turn.toolRows[key]
        turn.toolRows[key]!!
      }
      turn != null -> {
        // 没见到 delta（例如历史回放）：新建一张结果行。
        val created = addRow(turn, kind, name.ifEmpty { GeneratedStrings.t("调用") }, toolTitle(name))
        renderState.bumpToolCount(turn.state)
        created
      }
      else -> return
    }
    if (name.isNotEmpty() && turn != null) renderState.setCurrentToolName(turn.state, name)
    val toolName = pending?.name?.takeIf { it.isNotEmpty() }
      ?: turn?.toolNamesById?.get(key) ?: name.ifEmpty { turn?.currentToolName ?: "" }
    // 结果渲染（含 read/diff 判定、卡片、收束）与历史共用统一入口。
    // 父工具摘要常把子调用结果再带一份：子行已经画过的图不再画到父行。
    val claimed = turn?.toolRows?.values?.filter { it.isSubTool }?.flatMap { it.imageIds }?.toSet().orEmpty()
    val images = toolImageRefs(message?.optJSONArray("content"))
      .filterNot { claimed.contains(it.optString("attachmentId", "")) }
    applyToolResult(row, toolName, args, resultText, diff, error, toolTitle(toolName), images = images)
    scrollDown()
  }

  /** 直接的 step 类事件也归一到五类活动行；其余事件类型不画。 */
  private fun handleStepEvent(ev: JSONObject) {
    val t = ev.optString("type")
    val known = setOf("thought", "reasoning", "thinking", "tool", "tool_call", "toolCall",
      "edit", "edit_file", "write", "read", "read_file", "code")
    if (t !in known) return
    val turn = currentTurn()
    val d = ev.optJSONObject("data")
    val preview = d?.optString("text", "")?.ifEmpty { d.optString("name", "") } ?: ""
    val row = addRow(turn, normalizeKind(t), preview)
    if (normalizeKind(t) == "thought") renderState.bumpThoughtCount(turn.state) else renderState.bumpToolCount(turn.state)
    finishRow(row)
    scrollDown()
  }

  // ---- 活动行 ----

  private fun addRow(
    turn: Turn, kind: String, preview: String, labelOverride: String? = null,
    container: LinearLayout? = null, showIcon: Boolean = true, indent: Boolean = false,
  ): Row {
    val host = container ?: turn.processDetail ?: processGroup(turn.rowsBox, true, 0f) {}.let { (detail, label) ->
      turn.processDetail = detail
      turn.processLabel = label
      detail
    }
    val label = labelOverride ?: when (kind) {
      "thought" -> GeneratedStrings.t("思考")
      "edit" -> GeneratedStrings.t("编辑")
      "read" -> GeneratedStrings.t("读取")
      "code" -> GeneratedStrings.t("代码")
      "cmd" -> GeneratedStrings.t("命令")
      else -> GeneratedStrings.t("工具")
    }
    val icon: View = when (kind) {
      "thought" -> Glyphs.Brain(activity, palette.clayText, TOOL_ICON_DP)
      "edit" -> Glyphs.EditBox(activity, palette.ink2, TOOL_ICON_DP)
      "read" -> Glyphs.File(activity, palette.ink2, TOOL_ICON_DP)
      "code" -> Glyphs.Code(activity, palette.ink2, TOOL_ICON_DP)
      "cmd" -> Glyphs.Terminal(activity, palette.ink2, TOOL_ICON_DP)
      "text" -> View(activity) // 正文段无图标，留空占位保持对齐
      else -> if (showIcon) Glyphs.Tool(activity, palette.ink2, TOOL_ICON_DP) else View(activity)
    }
    val labelColor = if (kind == "thought") palette.clayText else palette.ink2

    // 运行中标题后的呼吸点：默认隐藏，只有当前正在运行的那一行才显示主题色圆圈。
    val pulseDot = Glyphs.Pulse(activity, palette.clay, 5f, pulsing = true).apply {
      visibility = View.GONE
    }

    val rowView = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = Theme.dp(activity, ROW_MIN_H_DP)
      // 活动行之间不留空行：正文容器自带上下 margin，工具行紧贴即可。
      setPadding(0, 0, 0, 0)
    }
    // 自绘图标的 Path24.onMeasure 只认自己的 size，直接塞进 ROW_ICON_DP 的 LayoutParams
    // 会被压回 11dp，标签就从 17dp 起，卡片底色从 22dp 起，左沿差 5dp。
    // 套一层固定 16dp 的槽，标签左沿才真的等于 icon + gap，与明细缩进同一条线。
    val iconSlot = FrameLayout(activity).apply {
      addView(icon, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
      ))
    }
    rowView.addView(iconSlot, LinearLayout.LayoutParams(
      Theme.dp(activity, ROW_ICON_DP), Theme.dp(activity, ROW_ICON_DP),
    ))
    val labelView = Theme.text(activity, 11f, labelColor, kind == "thought").apply {
      text = label
      gravity = Gravity.CENTER_VERTICAL // 与图标、预览严格同一条中线
      // 三栏统一关字体留白：留白会把中文基线抬高，与居中的图标错开（MuMu 真机实测）。
      includeFontPadding = false
    }
    rowView.addView(labelView, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, Theme.dp(activity, ROW_ICON_DP),
    ).apply { marginStart = Theme.dp(activity, 6f) })
    rowView.addView(pulseDot, LinearLayout.LayoutParams(
      Theme.dp(activity, 5f), Theme.dp(activity, 5f),
    ).apply { marginStart = Theme.dp(activity, 5f) })
    val prev = Theme.text(activity, 11f, palette.muted).apply {
      text = preview
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      gravity = Gravity.CENTER_VERTICAL
      includeFontPadding = false
    }
    rowView.addView(prev, LinearLayout.LayoutParams(0, Theme.dp(activity, ROW_ICON_DP), 1f).apply {
      marginStart = Theme.dp(activity, 6f)
    })
    val diffStat = Theme.text(activity, 11f, palette.muted).apply {
      visibility = View.GONE
      maxLines = 1
      gravity = Gravity.END or Gravity.CENTER_VERTICAL
      includeFontPadding = false
    }
    rowView.addView(diffStat, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, Theme.dp(activity, ROW_ICON_DP),
    ).apply { marginStart = Theme.dp(activity, 6f) })
    val dur = Theme.text(activity, 9.5f, palette.muted).apply {
      gravity = Gravity.END or Gravity.CENTER_VERTICAL
      includeFontPadding = false
    }
    rowView.addView(dur, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, Theme.dp(activity, ROW_ICON_DP),
    ).apply { marginStart = Theme.dp(activity, 6f) })

    val detail = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      visibility = View.GONE
      setPadding(Theme.dp(activity, DETAIL_INSET_DP), 0, 0, Theme.dp(activity, GAP_XS))
    }
    val row = Row(kind, rowView, labelView, prev, diffStat, dur, detail)
    // 子工具的唯一差别：建行时多一段左缩进。其余渲染路径与普通工具完全相同。
    row.isSubTool = indent
    if (indent) {
      rowView.setPadding(Theme.dp(activity, DETAIL_INSET_DP), rowView.paddingTop, 0, rowView.paddingBottom)
    }
    row.pulse = pulseDot
    rowView.setOnClickListener {
      val opening = detail.visibility != View.VISIBLE
      if (opening && row.lazyDetail != null) {
        row.lazyDetail?.invoke()
        row.detailBuilt = true
        row.lazyDetail = null
      }
      detail.visibility = if (opening) View.VISIBLE else View.GONE
      row.userOpen = opening
      // 点行只定位被点的这一行，不再 fullScroll 跳底；否则展开/收起会让上下相邻行消失。
      revealRow(rowView)
    }
    host.addView(rowView, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    host.addView(detail, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    turn.rows.add(row)
    turn.processLabel?.let { label ->
      val thoughts = turn.rows.count { it.kind == "thought" }
      label.text = processCounts(thoughts, turn.rows.size - thoughts)
    }
    return row
  }

  /**
   * 只让当前这一行显示主题色呼吸点：会话进行中时，正在流式的思考/工具才算运行中。
   * 其余行（含已完成的）一律隐藏，避免满屏绿点。
   */
  private fun markRowRunning(turn: Turn, active: Row?) {
    for (row in turn.rows) {
      val on = row === active && row.streaming
      row.pulse?.visibility = if (on) View.VISIBLE else View.GONE
      if (on) row.pulse?.setRunning(true)
    }
  }

  /** 单行收束：完成后明细自动收起，只留一行预览与时长。 */
  private fun finishRow(row: Row) {
    // 收束会收起明细、消息区变矮：标记布局变更并补一次滚底，别把被动的
    // scrollY 回落当作用户上滑，否则工具跑完后跟随就断了。
    layoutMutationAtMs = System.currentTimeMillis()
    row.streaming = false
    // 用户点开过的明细保持打开：自动收束只作用于没被手动展开的行。
    if (!row.userOpen) row.detail.visibility = View.GONE
    // 有 diff 的工具行（编辑）行尾保留 +N -N，别被时长覆盖。
    // 历史行的终点只能是事件时间；亚秒或没终点就留空，不用 lastFrameMs 冒充执行时长。
    if (row.dur.text.isNullOrEmpty() && !row.isHistory) row.dur.text = duration(row.startedAt)
    if (row.isHistory && row.dur.text.isNullOrEmpty()
      && row.startedAt > 0L && row.endedAt >= row.startedAt) {
      row.dur.text = historyDuration(row.startedAt, row.endedAt)
    }
    // 收束后不再运行：隐藏呼吸点并停动画。
    row.pulse?.setRunning(false)
    row.pulse?.visibility = View.GONE
    scrollDown()
  }

  /**
   * 在途行散场：结果没来也要收掉呼吸点。
   * 轮末、关页、换会话、重画历史都走这里，否则页面上留一颗永远在呼吸的死点。
   */
  private fun stopPendingToolRows() {
    for (pending in pendingToolRows.values) {
      pending.row.streaming = false
      pending.row.pulse?.setRunning(false)
      pending.row.pulse?.visibility = View.GONE
    }
    pendingToolRows.clear()
  }

  private fun ensureThought(turn: Turn): Row {
    turn.thoughtRow?.let { return it }
    val row = addRow(turn, "thought", "")
    // 思考逐字流式时默认展开明细，让用户实时看到内容；结束后 finishRow/foldThought 再收起留首句。
    row.detail.visibility = View.VISIBLE
    // 限高区内滚动：正文增长只撑满会话显示区的一半，上面的轮次不被顶走。
    // 视口现取 scroll.height；横竖屏切换后下一次测量自动跟上。
    val scroller = ThoughtScrollView(activity) { scroll.height }
    // 共用 renderInto 容器：块效果与正文一致，只有 thinking 参数切换字号与颜色。
    val body = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    scroller.addView(body, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    row.detail.addView(scroller, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    // 首次测量时视口可能还是 0，补一次测量让限高立刻生效。
    scroller.post { scroller.requestLayout() }
    row.bodyContainer = body
    row.thoughtScroller = scroller
    turn.thoughtRow = row
    turn.thoughtCount += 1
    return row
  }

  private fun appendThought(turn: Turn, text: String) {
    // 状态写入交给 ChatRenderState；View 侧只保留建行与调度。
    renderState.appendThought(turn.state, text)
    val row = ensureThought(turn)
    markRowRunning(turn, row)
    scheduleFlush()
  }

  private fun ensureTool(turn: Turn, callId: String = "", indent: Boolean = false): Row {
    val key = callId.ifEmpty { turn.currentToolName }
    turn.toolRows[key]?.let {
      turn.toolRow = it
      // 同一张卡的参数继续到：秒表可能被上一拍停过，先确保它还在走。
      ensureLiveTicking()
      return it
    }
    val name = turn.toolNamesById[key] ?: turn.currentToolName
    // 前面已经有「工具」标签，预览再写「工具调用」就成了「工具 工具调用」。
    val row = addRow(turn, kindFromToolName(name), name.ifEmpty { GeneratedStrings.t("调用") }, toolTitle(name), indent = indent)
    addIoCard(row)
    // 工具行默认收起，用户点行才展开明细。
    turn.toolRows[key] = row
    turn.toolArgsById.getOrPut(key) { StringBuilder() }
    turn.toolRow = row
    turn.toolCount += 1
    markRowRunning(turn, row)
    // 一轮可能从工具调用开始，没有思考行先点亮计时：这里自己把秒表挂上。
    ensureLiveTicking()
    return row
  }

  /** 专用卡（diff / read）：整块圆角描边，不画「输入」「输出」标签，只留内容本身。 */
  private fun addIoBlock(parent: LinearLayout, label: String): TextView {
    val value = Theme.selectableText(activity, 10.5f, palette.ink2, Theme.Face.MONO).apply {
      background = Theme.card(activity, palette.inset, Theme.dp(activity, IO_CARD_RADIUS_DP).toFloat(), palette.line, IO_CARD_STROKE_DP)
      setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 8f), Theme.dp(activity, 10f), Theme.dp(activity, 8f))
    }
    parent.addView(value, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    return value
  }

  /**
   * 通用输入/输出共用一张卡：上下圆角与描边在同一轮廓上，中间一条分割线接住两块。
   * 两块各自限高 [IO_MAX_HEIGHT_DP]，超出时块内滚动，不会把另一块顶没。
   */
  private fun addIoCard(row: Row) {
    val card = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      background = Theme.card(activity, palette.inset, Theme.dp(activity, IO_CARD_RADIUS_DP).toFloat(), palette.line, IO_CARD_STROKE_DP)
    }
    row.ioIn = addIoSection(card)
    card.addView(View(activity).apply { background = Theme.rounded(palette.lineStrong, 0f) },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1))
    row.ioOut = addIoSection(card)
    row.detail.addView(card, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    row.ioCard = card
  }

  /** 卡内一段：限高 + 触屏可滚，长入参不会把结果顶出屏幕。 */
  private fun addIoSection(parent: LinearLayout): TextView {
    val value = Theme.selectableText(activity, 10.5f, palette.ink2, Theme.Face.MONO).apply {
      maxHeight = Theme.dp(activity, IO_MAX_HEIGHT_DP)
      movementMethod = ScrollingMovementMethod.getInstance()
      setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 8f), Theme.dp(activity, 10f), Theme.dp(activity, 8f))
    }
    allowInnerScroll(value)
    parent.addView(value, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    return value
  }

  /**
   * 段内可滚的等宽文本块：外层 ScrollView 默认抢走竖向手势，块自己就滚不了。
   * 这里只在段内还有内容可滚时拦父级；滑到边界就交还，外层消息流照常上下滑。
   * 返回 false 让 TextView 的 ScrollingMovementMethod 自己完成滚动。
   */
  private fun allowInnerScroll(value: TextView) {
    var downY = 0f
    value.setOnTouchListener { v, ev ->
      val tv = v as TextView
      when (ev.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downY = ev.y
          if (tv.canScrollVertically(1) || tv.canScrollVertically(-1)) {
            tv.parent?.requestDisallowInterceptTouchEvent(true)
          }
        }
        MotionEvent.ACTION_MOVE -> {
          val goingDown = ev.y < downY
          val canScroll = if (goingDown) tv.canScrollVertically(1) else tv.canScrollVertically(-1)
          if (!canScroll) tv.parent?.requestDisallowInterceptTouchEvent(false)
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          tv.parent?.requestDisallowInterceptTouchEvent(false)
        }
      }
      false
    }
  }

  /**
   * 专门渲染（diff / read）替代通用输入/输出：撤掉流式攒下的卡或两块，只留一张专用卡。
   * 历史结果块合并进调用行时也会走到这里，所以按视图移除而不是只清引用。
   */
  /**
   * 自渲染卡接管这一行时，撤掉流式攒下的通用入参/输出卡。
   * 只删视图不清 [Row.card]：专用卡由各自分支按需新建，这里不凭空造一张空卡。
   */
  private fun clearIoCard(row: Row) {
    row.ioCard?.let { row.detail.removeView(it) }
    row.ioIn?.let { row.detail.removeView(it) }
    row.ioOut?.let { row.detail.removeView(it) }
    row.ioIn = null
    row.ioOut = null
    row.ioCard = null
  }

  private fun useSpecialCard(row: Row) {
    row.ioCard?.let { row.detail.removeView(it) }
    row.ioIn?.let { row.detail.removeView(it) }
    row.ioOut?.let { row.detail.removeView(it) }
    row.ioIn = null
    row.ioOut = null
    row.ioCard = null
    if (row.card == null) row.card = addIoBlock(row.detail, "card")
  }

  /** 工具卡时间行：HH:mm，读不到起始时刻就写「—」，不编造相对时间。 */
  private fun formatTime(ts: Long): String {
    if (ts <= 0L) return "—"
    val c = java.util.Calendar.getInstance().apply { timeInMillis = ts }
    return "%02d:%02d".format(Locale.getDefault(),
      c.get(java.util.Calendar.HOUR_OF_DAY), c.get(java.util.Calendar.MINUTE))
  }

  /** 按树 id 对比上一次读数，给任务树卡附上变化态；没有变化就不附。 */
  private fun attachProgressDelta(data: ToolCallCardData): ToolCallCardData {
    val tree = data.treeId.ifEmpty { data.heading }
    if (tree.isEmpty()) return data
    val overall = data.overall.ifEmpty { progressPercent(data.tasks) }
    val rows = data.tasks.associate { it.title to it.rowPercent }
    val now = System.currentTimeMillis()
    val old = treeProgressCache[tree]
    treeProgressCache[tree] = TreeProgressSnapshot(overall, rows, now)
    if (old == null || (old.overall == overall && old.rows == rows)) return data
    return data.copy(progressDelta = ToolProgressDelta(old.overall, overall, old.rows, old.at))
  }

  /**
   * 工具卡入口：撤掉流式攒下的旧块，再按类别分派绘制。
   * 版式由数据类别决定：完成率与时间只属于任务树，其余工具按自己的字段画。
   */
  private fun renderToolCallCard(row: Row, data: ToolCallCardData, label: String): LinearLayout {
    row.ioCard?.let { row.detail.removeView(it) }
    row.ioIn?.let { row.detail.removeView(it) }
    row.ioOut?.let { row.detail.removeView(it) }
    row.card?.let { row.detail.removeView(it) }
    row.toolCard?.let { row.detail.removeView(it) }
    row.ioIn = null
    row.ioOut = null
    row.ioCard = null
    row.card = null

    val body = when (data.kind) {
      ToolCardKind.TIMELINE -> renderTimelineCard(row, data, label)
      ToolCardKind.SUBAGENT -> renderSubagentCard(data, label)
      ToolCardKind.MESSAGE -> renderMessageCard(data, label)
      ToolCardKind.GOAL -> renderGoalCard(data, label)
      ToolCardKind.DELIVER -> renderDeliverCard(data, label)
      ToolCardKind.JOB -> renderJobCard(data, label)
      ToolCardKind.PTY -> renderPtyCard(data, label)
      ToolCardKind.TREE_CREATE -> renderTreeCreateCard(data, label)
      ToolCardKind.ASK -> renderAskCard(data, label)
    }
    row.detail.addView(body, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply {
      topMargin = Theme.dp(activity, TOOL_CARD_GAP_V_DP)
      bottomMargin = Theme.dp(activity, TOOL_CARD_GAP_V_DP)
    })
    row.toolCard = body
    return body
  }

  /** 五类工具卡共用的卡壳：圆角描边 + 内边距 + 标题行，返回卡与标题行。 */
  private fun toolCardShell(title: String, summary: String): Pair<LinearLayout, LinearLayout> {
    val card = toolCardBox()
    val head = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    head.addView(Theme.text(activity, 12f, palette.ink, bold = true).apply {
      text = title
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    if (summary.isNotEmpty()) {
      head.addView(Theme.text(activity, 10f, palette.faint, Theme.Face.MONO).apply {
        text = summary
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
      })
    }
    card.addView(head, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    return card to head
  }

  /** 工具卡的空壳：圆角描边 + 内边距，不带卡头。折叠行已是卡头时用它，避免标题写两遍。 */
  private fun toolCardBox(): LinearLayout = LinearLayout(activity).apply {
    orientation = LinearLayout.VERTICAL
    background = Theme.card(activity, palette.inset, Theme.dp(activity, IO_CARD_RADIUS_DP).toFloat(), palette.line, IO_CARD_STROKE_DP)
    setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 8f), Theme.dp(activity, 10f), Theme.dp(activity, 8f))
  }

  /**
   * 创建任务树卡：与其它工具卡共用卡壳，卡头给工具名与「已创建」，卡内是树名与树 id。
   * 新建时没有任务行，不画完成率、调用时刻和分隔线，避免留下空字段。
   */
  private fun renderTreeCreateCard(data: ToolCallCardData, label: String): LinearLayout {
    val (card, _) = toolCardShell(label.ifEmpty { GeneratedStrings.t("创建任务树") }, GeneratedStrings.t("已创建"))
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(0, Theme.dp(activity, 6f), 0, Theme.dp(activity, 2f))
    }
    box.addView(Theme.text(activity, 14f, palette.ink).apply {
      text = data.heading.ifEmpty { label }
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
    })
    if (data.treeId.isNotEmpty()) {
      box.addView(Theme.text(activity, 10f, palette.faint, Theme.Face.MONO).apply {
        text = data.treeId
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = Theme.dp(activity, 4f) })
    }
    card.addView(box)
    return card
  }

  /** 任务树卡：卡头完成率（有变化时画旧 > 新）+ 调用时刻，任务行带状态点与行进度。 */
  private fun renderTimelineCard(row: Row, data: ToolCallCardData, label: String): LinearLayout {
    val (card, head) = toolCardShell(data.heading.ifEmpty { label }, "")
    // 没有任务时别留空分隔线与「距离上次更新」时间行，那会读成漏画了内容。
    if (data.tasks.isEmpty()) {
      card.addView(toolEmptyRow(GeneratedStrings.t("没有任务")))
      return card
    }
    val delta = data.progressDelta
    if (data.tasks.isNotEmpty()) {
      if (delta != null) {
        val box = LinearLayout(activity).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
        }
        box.addView(Theme.text(activity, 16f, palette.faint).apply {
          text = delta.oldOverall
          paintFlags = paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
        })
        box.addView(Theme.text(activity, 14f, palette.faint).apply { text = " > " })
        box.addView(Theme.text(activity, 20f, palette.done, bold = true).apply {
          text = delta.newOverall
        })
        head.addView(box)
      } else {
        head.addView(Theme.text(activity, 20f, palette.ink, bold = true).apply {
          text = data.overall.ifEmpty { progressPercent(data.tasks) }
          maxLines = 1
        })
      }
    }
    card.addView(Theme.text(activity, 10f, palette.faint, Theme.Face.MONO).apply {
      text = if (delta != null) {
        val mins = (System.currentTimeMillis() - delta.lastAt) / 60_000L
        val gap = if (mins < 1L) "< 1" else mins.toString()
        GeneratedStrings.t("{time} · 距离上次更新任务树 {minutes} 分钟", mapOf("time" to formatTime(row.startedAt), "minutes" to gap.toString()))
      } else formatTime(row.startedAt)
      gravity = Gravity.END
    }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
      topMargin = Theme.dp(activity, 2f)
    })
    card.addView(View(activity).apply {
      background = Theme.rounded(palette.line, 0f)
    }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1).apply {
      topMargin = Theme.dp(activity, 6f)
      bottomMargin = Theme.dp(activity, 2f)
    })
    for (task in data.tasks) {
      card.addView(timelineToolTaskRow(task, delta?.oldRows?.get(task.title)))
    }
    return card
  }

  /** 子代理卡：卡头下面先留一段间距，再逐行画代理；代理没有完成百分比。 */
  private fun renderSubagentCard(data: ToolCallCardData, label: String): LinearLayout {
    val (card, _) = toolCardShell(data.heading.ifEmpty { label }, data.summary)
    if (data.tasks.isEmpty()) card.addView(toolEmptyRow(GeneratedStrings.t("没有子代理")))
    else {
      card.addView(View(activity), LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, TOOL_CARD_HEAD_GAP_DP)))
      for (task in data.tasks) card.addView(toolAgentRow(task))
    }
    return card
  }

  /**
   * 子代理行：文字从卡头同一条左沿起，状态点与状态文案收在行尾。
   * 通用状态行把圆点放在文字前面，会把代理名整体右推 15dp，跟卡头不对齐。
   */
  private fun toolAgentRow(task: ToolCallRow): View {
    val done = task.isDone
    val dotColor = when {
      done -> palette.done
      task.status == "blocked" -> palette.blocked
      task.status == "active" || task.status == "in_progress" -> palette.clay
      else -> palette.lineStrong
    }
    val line = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, Theme.dp(activity, TOOL_CARD_ROW_PAD_V_DP),
        0, Theme.dp(activity, TOOL_CARD_ROW_PAD_V_DP))
    }
    val body = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    body.addView(Theme.text(activity, 11.5f, if (done) palette.faint else palette.ink2).apply {
      text = task.title
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
      if (done) paintFlags = paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
    })
    if (task.note.isNotEmpty()) {
      body.addView(Theme.text(activity, 10f, palette.faint).apply {
        text = task.note
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = Theme.dp(activity, GAP_XS) })
    }
    line.addView(body, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    line.addView(LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      addView(View(activity).apply {
        background = Theme.rounded(dotColor, Theme.dp(activity, 3f).toFloat())
      }, LinearLayout.LayoutParams(Theme.dp(activity, 7f), Theme.dp(activity, 7f)))
      addView(Theme.text(activity, 10f, if (done) palette.faint else palette.clay, Theme.Face.MONO).apply {
        text = task.statusText
        maxLines = 1
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = Theme.dp(activity, GAP_XS) })
    }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = Theme.dp(activity, GAP_SM) })
    return line
  }

  /**
   * 消息投递卡：跟网页端同一套信息层级。卡头给代理名，卡内先写「调用结果」，
   * 结果行是状态点 + 代理名 + 送达状态，最后一行是消息全文，不省略号截断。
   */
  private fun renderMessageCard(data: ToolCallCardData, label: String): LinearLayout {
    val (card, _) = toolCardShell(label.ifEmpty { GeneratedStrings.t("发送消息") }, data.summary)
    card.addView(Theme.text(activity, 10f, palette.faint).apply {
      text = GeneratedStrings.t("调用结果")
    }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = Theme.dp(activity, 6f) })
    val msg = data.tasks.firstOrNull()
    if (msg == null) {
      card.addView(toolEmptyRow(GeneratedStrings.t("没有消息")))
      return card
    }
    val statusColor = when (msg.status) {
      "done" -> palette.done
      "active" -> palette.clay
      else -> palette.blocked
    }
    val head = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, Theme.dp(activity, 6f), 0, 0)
    }
    head.addView(View(activity).apply {
      background = Theme.rounded(statusColor, Theme.dp(activity, 3f).toFloat())
    }, LinearLayout.LayoutParams(Theme.dp(activity, 7f), Theme.dp(activity, 7f)).apply {
      rightMargin = Theme.dp(activity, 8f)
    })
    head.addView(Theme.text(activity, 12f, palette.ink, bold = true).apply {
      text = msg.title
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    head.addView(Theme.text(activity, 10f, statusColor).apply {
      text = msg.statusText
      maxLines = 1
    }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = Theme.dp(activity, 6f) })
    card.addView(head)
    if (msg.note.isNotEmpty()) {
      card.addView(Theme.text(activity, 11.5f, palette.ink2).apply {
        text = msg.note
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = Theme.dp(activity, 6f) })
    }
    return card
  }

  /**
   * 提问工具卡：卡头两态，卡内逐题画题目与已选答案。
   * 等待期间也能看到问了什么；结果到达后同一张卡改写为「已回答」，不另起一张。
   */
  private fun renderAskCard(data: ToolCallCardData, label: String): LinearLayout {
    val (card, _) = toolCardShell(label.ifEmpty { GeneratedStrings.t("提问") }, data.summary)
    if (data.tasks.isEmpty()) {
      card.addView(toolEmptyRow(GeneratedStrings.t("需要你的确认")))
      return card
    }
    for (task in data.tasks) {
      val answered = task.status == "done"
      val tone = if (answered) palette.done else palette.clay
      val head = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, Theme.dp(activity, 7f), 0, 0)
      }
      head.addView(View(activity).apply {
        background = Theme.rounded(tone, Theme.dp(activity, 3f).toFloat())
      }, LinearLayout.LayoutParams(Theme.dp(activity, 7f), Theme.dp(activity, 7f)))
      head.addView(Theme.text(activity, 11.5f, palette.ink2).apply {
        text = task.title
        maxLines = 4
        ellipsize = TextUtils.TruncateAt.END
      }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
        leftMargin = Theme.dp(activity, 8f)
      })
      head.addView(Theme.text(activity, 10f, tone).apply {
        text = task.statusText
        maxLines = 1
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = Theme.dp(activity, 6f) })
      card.addView(head, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT))
      if (task.note.isNotEmpty()) {
        card.addView(Theme.text(activity, 11f, if (answered) palette.ink2 else palette.faint).apply {
          text = task.note
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          topMargin = Theme.dp(activity, 4f)
          leftMargin = Theme.dp(activity, 15f)
        })
      }
    }
    return card
  }

  /** 目标卡：目标正文 + 阶段小字，只有一条，不画进度与时间。 */
  private fun renderGoalCard(data: ToolCallCardData, label: String): LinearLayout {
    val (card, _) = toolCardShell(data.heading.ifEmpty { label }, data.summary)
    val goal = data.tasks.firstOrNull()
    if (goal == null) {
      card.addView(toolEmptyRow(GeneratedStrings.t("还没有目标")))
    } else {
      val box = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, Theme.dp(activity, 6f), 0, Theme.dp(activity, 2f))
      }
      box.addView(Theme.text(activity, 14f, palette.ink).apply {
        text = goal.title
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
      })
      if (goal.note.isNotEmpty()) {
        box.addView(Theme.text(activity, 10f, palette.faint, Theme.Face.MONO).apply {
          text = goal.note
          maxLines = 1
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = Theme.dp(activity, 4f) })
      }
      card.addView(box)
    }
    return card
  }

  /** 交付文件卡：类型角标 + 文件名 + 说明，文件没有状态点与进度。 */
  private fun renderDeliverCard(data: ToolCallCardData, label: String): LinearLayout {
    val (card, _) = toolCardShell(data.heading.ifEmpty { label }, data.summary)
    if (data.tasks.isEmpty()) {
      card.addView(toolEmptyRow(GeneratedStrings.t("没有交付文件")))
    } else {
      for (task in data.tasks) {
        val line = LinearLayout(activity).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
          setPadding(0, Theme.dp(activity, 5f), 0, Theme.dp(activity, 5f))
        }
        line.addView(Theme.text(activity, 9f, palette.ink2, Theme.Face.MONO).apply {
          text = fileExt(task.title)
          background = Theme.rounded(palette.line, Theme.dp(activity, 3f).toFloat())
          setPadding(Theme.dp(activity, 5f), Theme.dp(activity, 2f), Theme.dp(activity, 5f), Theme.dp(activity, 2f))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
          ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = Theme.dp(activity, 8f) })
        val body = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        body.addView(Theme.text(activity, 11.5f, palette.ink2).apply {
          text = task.title.substringAfterLast('/')
          maxLines = 2
          ellipsize = TextUtils.TruncateAt.END
        })
        if (task.note.isNotEmpty()) {
          body.addView(Theme.text(activity, 10f, palette.faint).apply {
            text = task.note
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
          }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = Theme.dp(activity, 2f) })
        }
        line.addView(body, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        card.addView(line)
      }
    }
    return card
  }

  /** 后台任务卡：作业名 + 状态，输出单独成块，等宽可显示多行。 */
  private fun renderJobCard(data: ToolCallCardData, label: String): LinearLayout {
    val (card, _) = toolCardShell(data.heading.ifEmpty { label }, data.summary)
    if (data.tasks.isEmpty()) {
      card.addView(toolEmptyRow(GeneratedStrings.t("没有后台任务")))
      return card
    }
    for (task in data.tasks) {
      card.addView(toolStatusRow(task))
      if (task.note.isNotEmpty()) {
        card.addView(Theme.text(activity, 10f, palette.ink2, Theme.Face.MONO).apply {
          text = task.note
          maxLines = 8
          ellipsize = TextUtils.TruncateAt.END
          background = Theme.rounded(palette.line, Theme.dp(activity, 4f).toFloat())
          setPadding(Theme.dp(activity, 8f), Theme.dp(activity, 6f),
            Theme.dp(activity, 8f), Theme.dp(activity, 6f))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          leftMargin = Theme.dp(activity, 15f)
          topMargin = Theme.dp(activity, 2f)
          bottomMargin = Theme.dp(activity, 4f)
        })
      }
    }
    return card
  }

  /**
   * 终端类结果卡：与网页端同一套层级。
   * 折叠行已经是「工具名 · 会话 id」的卡头，卡内不再重复标题，直接从「调用结果」开始：
   * 结果行是状态点 + id + 中文状态，元信息一行（wait / 第 A-B 行，共 N 行），
   * 正文用等宽块，限高可滚。失败结果没有正文：整段错误文本独占结果行并转失败色。
   */
  private fun renderPtyCard(data: ToolCallCardData, label: String): LinearLayout {
    val name = label.ifEmpty { GeneratedStrings.t("终端") }
    val card = toolCardBox()
    card.addView(Theme.text(activity, 10f, palette.faint).apply {
      text = GeneratedStrings.t("调用结果")
    }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT))
    val statusColor = when (data.status) {
      "done" -> palette.done
      "active" -> palette.clay
      "blocked" -> palette.blocked
      else -> palette.faint
    }
    val head = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, Theme.dp(activity, TOOL_CARD_ROW_PAD_V_DP), 0, 0)
    }
    if (data.status.isNotEmpty()) {
      head.addView(View(activity).apply {
        background = Theme.rounded(statusColor, Theme.dp(activity, 3f).toFloat())
      }, LinearLayout.LayoutParams(Theme.dp(activity, 7f), Theme.dp(activity, 7f)).apply {
        rightMargin = Theme.dp(activity, 8f)
      })
    }
    head.addView(Theme.selectableText(activity, 12f, if (data.failed) palette.blocked else palette.ink,
      Theme.Face.MONO).apply {
      text = if (data.failed) data.summary else data.target.ifEmpty { name }
      maxLines = if (data.meta.isEmpty() && data.body.isEmpty()) 6 else 1
      ellipsize = TextUtils.TruncateAt.END
    }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    if (!data.failed && data.status.isNotEmpty()) {
      head.addView(Theme.text(activity, 10f, statusColor).apply {
        text = statusLabel(data.status)
        maxLines = 1
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = Theme.dp(activity, GAP_SM) })
    }
    card.addView(head)
    for (line in data.meta) {
      card.addView(Theme.text(activity, 10f, palette.faint, Theme.Face.MONO).apply {
        text = line
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = Theme.dp(activity, GAP_XS) })
    }
    if (data.body.isEmpty()) return card
    val body = if (data.bodyCode) ptyBodyBlock(data.body) else Theme.text(activity, 11.5f, palette.ink2).apply {
      text = data.body
    }
    card.addView(body, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = Theme.dp(activity, TOOL_CARD_HEAD_GAP_DP) })
    return card
  }

  /** 终端输出块：等宽、可选中、限高可滚，滚动口径与通用 IO 段一致；SGR 序列落成颜色。 */
  private fun ptyBodyBlock(body: String): TextView {
    val value = Theme.selectableText(activity, 10f, palette.ink2, Theme.Face.MONO).apply {
      text = AnsiText.render(body, Theme.isDark(activity), palette.ink2, palette.line)
      maxHeight = Theme.dp(activity, PTY_MAX_HEIGHT_DP)
      movementMethod = ScrollingMovementMethod.getInstance()
      background = Theme.rounded(palette.line, Theme.dp(activity, GAP_XS).toFloat())
      setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 8f),
        Theme.dp(activity, 10f), Theme.dp(activity, 8f))
    }
    allowInnerScroll(value)
    return value
  }

  /** 状态行：状态点 + 标题 + 说明 + 中文状态，任务树之外复用。 */
  private fun toolStatusRow(task: ToolCallRow): View {
    val done = task.isDone
    val dotColor = when {
      done -> palette.done
      task.status == "blocked" -> palette.blocked
      task.status == "active" || task.status == "in_progress" -> palette.clay
      else -> palette.lineStrong
    }
    val line = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.TOP
      setPadding(0, Theme.dp(activity, 5f), 0, Theme.dp(activity, 5f))
    }
    line.addView(View(activity).apply {
      background = Theme.rounded(dotColor, Theme.dp(activity, 3f).toFloat())
    }, LinearLayout.LayoutParams(Theme.dp(activity, 7f), Theme.dp(activity, 7f)).apply {
      topMargin = Theme.dp(activity, 4f)
      rightMargin = Theme.dp(activity, 8f)
    })
    val body = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    body.addView(Theme.text(activity, 11.5f, if (done) palette.faint else palette.ink2).apply {
      text = task.title
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
      if (done) paintFlags = paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
    })
    if (task.note.isNotEmpty()) {
      body.addView(Theme.text(activity, 10f, palette.faint).apply {
        text = task.note
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = Theme.dp(activity, 2f) })
    }
    line.addView(body, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    if (task.status.isNotEmpty() && task.status != "pending") {
      line.addView(Theme.text(activity, 10f, if (done) palette.faint else palette.clay, Theme.Face.MONO).apply {
        text = task.statusText
        maxLines = 1
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = Theme.dp(activity, 6f) })
    }
    return line
  }

  /** 类别没取到数据时给一句说明，不画空卡。 */
  private fun toolEmptyRow(text: String): View = Theme.text(activity, 11.5f, palette.faint).apply {
    this.text = text
    setPadding(0, Theme.dp(activity, 8f), 0, Theme.dp(activity, 8f))
  }

  /** 工具调用失败：卡片里给一句中文摘要，英文原文留在展开的 IO 里。 */
  private fun toolErrorRow(error: String): View = Theme.text(activity, 11f, palette.blocked).apply {
    text = GeneratedStrings.t("调用失败：") + toolErrorText(error)
    setPadding(0, Theme.dp(activity, 4f), 0, Theme.dp(activity, 2f))
  }

  /** 一行任务：左点、标题（详情小字在下面）、右侧优先级与行进度。 */
  private fun timelineToolTaskRow(task: ToolCallRow, oldPercent: String? = null): View {
    val done = task.status == "done" || task.status == "completed"
    val dotColor = when (task.status) {
      "done", "completed" -> palette.done
      "blocked" -> palette.blocked
      "active", "in_progress" -> palette.clay
      else -> palette.lineStrong
    }
    val line = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.TOP
      setPadding(0, Theme.dp(activity, 5f), 0, Theme.dp(activity, 5f))
    }
    line.addView(View(activity).apply {
      background = Theme.rounded(dotColor, Theme.dp(activity, 3f).toFloat())
    }, LinearLayout.LayoutParams(Theme.dp(activity, 7f), Theme.dp(activity, 7f)).apply {
      topMargin = Theme.dp(activity, 4f)
      rightMargin = Theme.dp(activity, 8f)
    })
    val body = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    body.addView(Theme.text(activity, 11.5f, if (done) palette.faint else palette.ink2).apply {
      text = task.title
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
      if (done) paintFlags = paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
    })
    if (task.note.isNotEmpty()) {
      body.addView(Theme.text(activity, 10f, palette.faint).apply {
        text = task.note
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = Theme.dp(activity, 2f)
      })
    }
    line.addView(body, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    if (task.priority == "P0" || task.priority == "P1") {
      line.addView(Theme.text(activity, 10f, palette.clay, Theme.Face.MONO).apply {
        text = task.priority
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = Theme.dp(activity, 6f)
      })
    }
    if (task.status.isNotEmpty() && task.status != "pending") {
      line.addView(Theme.text(activity, 10f, if (done) palette.faint else palette.clay, Theme.Face.MONO).apply {
        text = task.badgeText
        maxLines = 1
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = Theme.dp(activity, 6f)
      })
    }
    // 行尾百分比：旧值是「—」表示当时没有真实读数，不能画成一次变化。
    val old = oldPercent?.takeIf { it.isNotBlank() && it != "—" }
    val changed = old != null && old != task.rowPercent
    line.addView(Theme.text(activity, 10f, if (changed) palette.done else palette.faint, Theme.Face.MONO).apply {
      text = if (old != null && old != task.rowPercent) "$old > ${task.rowPercent}" else task.rowPercent
      maxLines = 1
    }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
      leftMargin = Theme.dp(activity, 6f)
    })
    return line
  }




  /**
   * 流式参数先读到题目时就把提问行换成待答卡。JSON 还没流完整时解析不出题目，
   * 留着通用 IO 卡；每次参数变化才重建，避免逐字刷新把卡片反复掀掉。
   */
  private fun refreshAskCards(turn: Turn) {
    for ((callId, row) in turn.toolRows) {
      val args = turn.toolArgsById[callId]?.toString().orEmpty()
      val name = turn.toolNamesById[callId].orEmpty().ifEmpty { turn.currentToolName }
      if (!ToolCallCard.isAskTool(name)) continue
      val data = ToolCallCard.parseAsk(args, "", name)
      if (!data.hasData || data == row.timelineData) continue
      row.timelineData = data
      row.prev.text = data.tasks.firstOrNull()?.title.orEmpty().ifEmpty { row.label.text.toString() }
      row.userOpen = true
      row.detail.visibility = View.VISIBLE
      renderToolCallCard(row, data, row.label.text.toString())
    }
  }

  private fun refreshTool(turn: Turn, callId: String = "") {
    val key = callId.ifEmpty { turn.currentToolName }
    if (!turn.toolRows.containsKey(key) && turn.toolRow == null) return
    renderState.markToolDirty(turn.state)
    scheduleFlush()
  }

  private fun finishBlocks(turn: Turn) {
    // 收束前先落盘：折叠后正文不再重排，脏标记留着就永远画不出最后一截。
    flushNow()
    foldThought(turn)
    // block-end 只表示这一批 chunk 收完，工具这时候才开始跑，结果还在后面。
    // 工具行的终点是 tool/result（收在 applyToolResult）或轮末与停止（收在 finishToolRows）。
    // 这里收束会把呼吸点和读秒一起停掉，等待期间看起来就像已经跑完。
    turn.liveRow.visibility = View.GONE
  }

  /** 收掉本轮所有工具行：没等到结果的按此刻收口，呼吸点停、时长停。 */
  private fun finishToolRows(turn: Turn) {
    for (row in turn.toolRows.values) finishRow(row)
  }

  /** 思考收束：明细折回，预览留首句。 */
  private fun foldThought(turn: Turn) {
    turn.thoughtRow?.let { row ->
      row.prev.text = firstSentence(turn.thoughtText.toString())
      finishRow(row)
      turn.thoughtRow = null
    }
  }

  private fun appendAnswer(turn: Turn, text: String, showLive: Boolean) {
    renderState.appendAnswer(turn.state, text)
    turn.answerBox.visibility = View.VISIBLE
    if (showLive) markLive(turn) else turn.liveRow.visibility = View.GONE
    scheduleFlush()
  }

  /** 进行中文案带实时耗时：整轮运行总时间（跨 step），只到整数秒。 */
  private fun liveElapsed(turn: Turn): String {
    val start = if (runStartedAt > 0) runStartedAt else turn.startedAt
    val secs = (System.currentTimeMillis() - start) / 1000L
    return if (secs >= 60) (secs / 60).toString() + GeneratedStrings.t("分") + (secs % 60).toString() + GeneratedStrings.t("秒")
      else secs.toString() + " s"
  }

  /** 标记进行中：绿点与时长交给顶栏与统计栏，消息区的 liveRow 不再显示。 */
  private fun markLive(turn: Turn) {
    turn.liveRow.visibility = View.GONE
    setBusy(true)
    shell.chatElapsed = liveElapsed(turn)
    ensureLiveTicking()
  }

  /** 秒表挂上，幂等：思考、正文、工具行谁先到都能开始读秒，不用互相等。 */
  private fun ensureLiveTicking() {
    if (liveTicking) return
    liveTicking = true
    postDelayed(liveTick, 100L)
  }

  /** turn/end：本轮结束，隐藏进行中行，活动行保持展开。 */
  private fun finishTurn(error: String = "") {
    continuingHistory = false
    // 历史在途行不属于实时轮：轮末先收掉，再判有没有实时轮可收。
    stopPendingToolRows()
    val turn = liveTurn ?: return
    flushNow()
    finishBlocks(turn)
    // 轮末兜底：等不到结果的行（取消或链路断了）在这里收，别留一颗长期呼吸的点。
    finishToolRows(turn)
    turn.liveRow.visibility = View.GONE
    setBusy(false)
    localTerminal = true
    if (error.isNotEmpty()) {
      // 失败落在这一轮里：实时与历史共用同一行，用户往上翻也能找到。
      renderTurnError(turn, error, live = true)
      showEndStatus(EndKind.FAILED, error)
    } else {
      showEndStatus(EndKind.DONE)
    }
    // 释放活动容器，让下一轮开始时收起本轮所有步骤。
    renderState.setLiveId(null)
    scrollDown()
    // 本轮总结卡走一次性 HTTP，不碰 SSE。回包判空，并确认会话与本轮都还挂着：
    // 换会话会 turnViews.clear()/msgRoot.removeAllViews()，旧回包不能再画上去。
    val sessionId = renderedSessionId
    if (sessionId.isEmpty()) return
    // 轮号取统计投影里的会话累计轮数：历史窗口每次分页从 1 重数，不能用它当当前轮。
    val roundNo = stats?.optLong("turns", 0L)?.toInt() ?: 0
    streamClient.fetchRoundSummary(sessionId, roundNo) { data ->
      if (data == null || !session.belongsTo(sessionId) || turnViews[turn.id] !== turn) return@fetchRoundSummary
      renderRoundSummary(turn, data)
    }
  }

  // ---- 会话图片条：引用来自 history，字节按引用现取，点按看大图 ----

  /** 一轮结束或自己发完图后只重取清单；历史正文已经画过，不再重画消息区。 */
  private fun refreshSessionImages() {
    val sessionId = renderedSessionId
    if (sessionId.isEmpty()) return
    streamClient.fetchImages(sessionId) { images ->
      if (images != null && session.belongsTo(sessionId)) renderSessionImages(sessionId, images)
    }
  }

  /** 空态时总结条整条 GONE，这两个入口先判可见，避免把上一会话的面板点开。 */
  private fun toggleSummaryLivePanel() {
    if (summaryStrip.visibility != View.VISIBLE) return
    shell.toggleLivePanel()
  }

  private fun openSummaryRightDrawer() {
    if (summaryStrip.visibility != View.VISIBLE) return
    shell.openRightDrawer()
  }

  /** 第一行左侧：只在进行中显示耗时，后面接活动树标题；每一次 metaTick 都重拼。 */
  /**
   * 总结条显示时把输入卡上沿拉直，两块拼成「上圆角 + 下圆角」的一整块；
   * 没有总结条时恢复四角圆角，单独一张输入卡仍然成立。
   */
  private fun setComposerTopSquare(square: Boolean) {
    val r = Theme.dp(activity, COMPOSER_RADIUS_DP).toFloat()
    Theme.setRadii(
      composerBox.background,
      if (square) floatArrayOf(0f, 0f, 0f, 0f, r, r, r, r) else floatArrayOf(r, r, r, r, r, r, r, r),
    )
  }

  /**
   * 进行中的时长：与左侧栏「进行中」行同一份口径，都走 sessionElapsedText。
   * 起点是本轮 turn/start（turnAt）：中途插话不会重置，与网页端计时一致。
   * 插件没观测到这一轮才回退最后一次提问（promptAt）——两处仍报同一个数。
   */
  private fun elapsedText(): String {
    // 归属门：刚建出的会话还没进快照，上一会话的 busy 与行不能把旧耗时带过来。
    if (!session.busy || !session.belongsTo(renderedSessionId)) {
      shell.chatElapsed = ""
      return ""
    }
    val row = shell.sessionRow(renderedSessionId)
    val text = if (row != null && row.id == renderedSessionId && sessionStartOf(row) > 0L) {
      sessionElapsedText(row, System.currentTimeMillis())
    } else {
      ""
    }
    shell.chatElapsed = text
    return text
  }

  private fun updateSummaryElapsed() {
    if (summaryStrip.visibility != View.VISIBLE) return
    val elapsed = elapsedText()
    // 项目名只是空态兜底：耗时或活动树标题有内容时都不许和它并排拼在一起。
    val label = when {
      elapsed.isNotEmpty() -> elapsed
      summaryTimelineTitle.isEmpty() -> shell.stripProjectName(renderedSessionId)
      else -> ""
    }
    summaryGoal.text = label
    summaryGoal.visibility = if (label.isEmpty()) View.GONE else View.VISIBLE
    summaryGoal.setTextColor(if (elapsed.isEmpty()) palette.muted else palette.ink)
    summaryPulse.visibility = if (elapsed.isEmpty()) View.GONE else View.VISIBLE
    summaryPulse.setRunning(elapsed.isNotEmpty())
    // 标题前面补分隔点：时长不显示时也不留孤零零的「·」。
    summaryTimelineTitleView.text = when {
      summaryTimelineTitle.isEmpty() -> ""
      elapsed.isEmpty() -> summaryTimelineTitle
      else -> " · $summaryTimelineTitle"
    }
    summaryTimelineTitleView.visibility =
      if (summaryTimelineTitle.isEmpty()) View.GONE else View.VISIBLE
  }

  /**
   * 画总结条：直接读壳里已经推到位的 live 与 artifacts 快照，不另发请求。
   * 与浮窗、右抽屉同一份数据；顶部分格条复用底栏的 SegmentBar。
   */
  /**
   * 空骨架：进度条清空、三格与 git 收起，耗时/标题留空行。
   * 换会话与冷启动先用它占位，输入框上方的高度不会跳。
   */
  private fun renderSummarySkeleton() {
    summaryStrip.visibility = View.VISIBLE
    setComposerTopSquare(true)
    summaryProgress.setSegments(emptyList())
    summaryGoal.text = ""
    summaryTimelineTitleView.text = ""
    summaryGoalCell.visibility = View.GONE
    summaryAgentCell.visibility = View.GONE
    summaryTimelineCell.visibility = View.GONE
    summaryWorkspace.text = ""
    summaryGit.visibility = View.GONE
    summaryAgents.visibility = View.GONE
  }

  private fun renderSummaryStrip() {
    val sessionId = renderedSessionId
    val live = if (sessionId.isEmpty()) null else shell.stripLive(sessionId)
    val project = shell.stripProject()
    // 任务与子代理计数取抽屉同一份会话行：它随每次 sessions 推送更新，不受 /live 会话门影响。
    val row = if (sessionId.isEmpty()) null else shell.sessionRow(sessionId)
    val goal = live?.goal
    val git = project?.git ?: GitInfo()
    val goalCompleted = goal?.roundsStarted ?: 0
    val goalTotal = goal?.maxRounds ?: 0
    // 计数两路都读：会话行随 sessions 推送更新，/live 快照是同一份投影的会话级视图。
    // 空闲会话的会话行常常不带 tasks（宿主只为在跑的会话观察），这时用 /live 的数补上。
    val liveTimeline = live?.timeline
    val rowTasks = row?.tasks?.takeIf { it.total > 0 }
    val rowAgents = row?.agents?.takeIf { it.total > 0 }
    val timelineTotal = rowTasks?.total ?: (liveTimeline?.total ?: 0)
    val timelineCompleted = (rowTasks?.completed ?: liveTimeline?.completed ?: 0)
      .coerceIn(0, timelineTotal)
    val agentTotal = rowAgents?.total ?: (live?.agentTotal ?: 0)
    // 两路边跑的子代理折成同一形状（名字 + 起点），画法只认这一份。
    val running: List<Pair<String, Long>> = rowAgents?.rows?.takeIf { it.isNotEmpty() }
      ?.map { it.label to it.startAt }
      ?: live?.agents?.filter { it.running }?.map { it.label to it.startAt }.orEmpty()
    val tasks = rowTasks
    // 显示条件只看「本轮有没有可报的读数」：进行中（有耗时）、目标、任务、子代理任一存在才画。
    // 新会话三样都空时不整条撑在那里——只剩一列 git 的空白块比没有更碍眼，
    // 右侧的 git 读数在右抽屉里照样看得到。
    // 时长先现算一次：本方法也会被非节拍路径调用，不能指望 shell.chatElapsed 已经是最新值。
    // 这一块常驻：读数据期间先把框架占住，数字到了再填，不在切会话时抽掉一条高度。
    summaryStrip.visibility = View.VISIBLE
    setComposerTopSquare(true)
    // 与底栏同一套画法：带逐条段位就按段位画（含进行中 / 阻塞各自的颜色），
    // 没有段位才退回「前 completed 绿、接着 inProgress 陶土」的计数画法。
    val cells = tasks?.segments?.takeIf { it.isNotEmpty() }
      ?: liveTimeline?.segments?.takeIf { it.isNotEmpty() }
    if (cells != null) {
      summaryProgress.setSegments(cells)
    } else {
      val inProgress = tasks?.inProgress ?: liveTimeline?.inProgress ?: 0
      summaryProgress.setCounts(timelineTotal, timelineCompleted, inProgress)
    }
    // 第一行左侧是耗时与活动树标题，目标标题不再占这一行。
    summaryTimelineTitle = live?.timeline?.activeTreeTitle.orEmpty()
    updateSummaryElapsed()
    // 没有总数的读数组整格隐藏，不写 0/0 占位。
    // 三格与左侧栏同口径：目标 轮次/上限（绿）、子代理 在跑/总数（在跑的陶土、否则灰）、
    // 任务 完成/总数（完成过就绿，否则灰）。总数为 0 时整格不画，不写 0/0。
    summaryGoalCell.visibility = if (goalTotal > 0) View.VISIBLE else View.GONE
    summaryAgentCell.visibility = if (agentTotal > 0) View.VISIBLE else View.GONE
    summaryTimelineCell.visibility = if (timelineTotal > 0) View.VISIBLE else View.GONE
    summaryCounts.text = goalCompleted.toString() + "/" + goalTotal
    (summaryGoalIcon as? Glyphs.Target)?.setColor(palette.lan)
    summaryCounts.setTextColor(palette.lan)

    val agentWorking = row?.agents?.working ?: live?.agents?.count { it.running } ?: 0
    summaryAgentCount.text = agentWorking.toString() + "/" + agentTotal
    val agentBusy = agentWorking > 0
    (summaryAgentIcon as? Glyphs.Team)?.setColor(if (agentBusy) palette.clayText else palette.muted)
    summaryAgentCount.setTextColor(if (agentBusy) palette.ink2 else palette.muted)

    summaryTimelineCount.text = timelineCompleted.toString() + "/" + timelineTotal
    val taskTone = if (timelineCompleted > 0) palette.lan else palette.muted
    (summaryTimelineIcon as? Glyphs.TaskList)?.setColor(taskTone)
    summaryTimelineCount.setTextColor(taskTone)

    // 右上角与右抽屉同一份项目快照。
    summaryWorkspace.text = project?.branch.orEmpty()
    val gitFiles = git.staged.size + git.changed.size
    if (gitFiles <= 0) {
      summaryGit.visibility = View.GONE
    } else {
      summaryGit.visibility = View.VISIBLE
      val prefix = gitFiles.toString() + GeneratedStrings.t(" 文件 ")
      val add = "+" + git.additions
      val del = "-" + git.deletions
      val git = SpannableStringBuilder(prefix).append(add).append(' ').append(del)
      git.setSpan(ForegroundColorSpan(palette.diffAdd), prefix.length, prefix.length + add.length,
        Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      val delStart = prefix.length + add.length + 1
      git.setSpan(ForegroundColorSpan(palette.diffDel), delStart, delStart + del.length,
        Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      summaryGit.text = git
    }

    summaryAgentRowsBox.removeAllViews()
    if (running.isEmpty()) {
      summaryAgents.visibility = View.GONE
      return
    }
    summaryAgents.visibility = View.VISIBLE
    // 竖脊高度按行数给足：父容器是 wrap_content，MATCH_PARENT 在这里量不出高度。
    summaryAgentSpine.layoutParams = FrameLayout.LayoutParams(
      Theme.dp(activity, 1f), Theme.dp(activity, SUMMARY_AGENT_ROW_DP) * running.size,
    ).apply { leftMargin = Theme.dp(activity, 2f) }
    for ((agentLabel, agentStartAt) in running) {
      val holder = FrameLayout(activity).apply {
        minimumHeight = Theme.dp(activity, SUMMARY_AGENT_ROW_DP)
      }
      // 树脊短横：从 2dp 处的竖线向右伸 6dp，落在每行垂心。
      holder.addView(View(activity).apply { setBackgroundColor(palette.lineStrong) }, FrameLayout.LayoutParams(
        Theme.dp(activity, SUMMARY_TICK_DP), Theme.dp(activity, 1f), Gravity.START or Gravity.CENTER_VERTICAL,
      ).apply { leftMargin = Theme.dp(activity, 2f) })
      val line = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(Theme.dp(activity, 10f), 0, 0, 0)
      }
      // 只画 running 的子代理，状态点沿用左侧栏的进行中色。
      line.addView(Glyphs.Dot(activity, palette.clay, 6f), LinearLayout.LayoutParams(
        Theme.dp(activity, 6f), Theme.dp(activity, 6f),
      ).apply { marginEnd = Theme.dp(activity, GAP_SM) })
      line.addView(Theme.text(activity, 12f, palette.ink2).apply {
        text = agentLabel
        isSingleLine = true
        ellipsize = TextUtils.TruncateAt.END
      }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      // 时长与抽屉一致：从开始那一刻算到现在，抽屉没给起点就写破折号。
      val elapsedMs = if (agentStartAt > 0) System.currentTimeMillis() - agentStartAt else null
      line.addView(Theme.text(activity, 12f, palette.muted, Theme.Face.MONO).apply {
        text = formatStripDuration(elapsedMs)
        gravity = Gravity.END
      }, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { marginStart = Theme.dp(activity, GAP_SM) })
      holder.addView(line, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_VERTICAL,
      ))
      summaryAgentRowsBox.addView(holder, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
    }
  }

  /** 子代理耗时：毫秒 → m:ss，缺时长给破折号。 */
  private fun formatStripDuration(ms: Long?): String {
    if (ms == null) return "—"
    val seconds = maxOf(0L, ms / 1000L)
    return String.format(Locale.US, "%d:%02d", seconds / 60L, seconds % 60L)
  }

  /**
   * 画出当前会话的图片条：缩略图固定 54×38 居中裁切，右侧 +N 另留位置。
   * 查看器图带仍按真实宽高比，两者共用缓存但不共用布局口径。清单变了就换代次。
   */
  private fun renderSessionImages(sessionId: String, images: JSONArray) {
    val generation = ++sessionImageGeneration
    sessionImages.clear()
    for (i in 0 until minOf(images.length(), SESSION_IMAGE_LIMIT)) {
      val ref = images.optJSONObject(i) ?: continue
      if (ref.optString("attachmentId", "").isEmpty()) continue
      sessionImages.add(ref)
    }
    val row = sessionImageScroller.getChildAt(0) as? LinearLayout ?: return
    row.removeAllViews()
    if (sessionImages.isEmpty()) {
      sessionImageStrip.visibility = View.GONE
      summaryImageDivider.visibility = View.GONE
      return
    }
    sessionImageStrip.visibility = View.VISIBLE
    summaryImageDivider.visibility = View.VISIBLE
    val stripHeightPx = Theme.dp(activity, SESSION_STRIP_HEIGHT_DP)
    for ((index, ref) in sessionImages.withIndex()) {
      val id = ref.optString("attachmentId", "")
      val cached = sessionThumbs[id]
      val view = sessionThumbView(cached, GeneratedStrings.t("会话图片 ") + ref.optString("name", "").ifEmpty { id.take(8) }) {
        showSessionImage(index)
      }
      // 每张按自己的宽高比定宽：横幅更宽、竖幅更窄，不统一裁成同一格。
      row.addView(view, thumbParams(cached, stripHeightPx, index > 0))
      if (cached != null) continue
      NativeAttachment.fetch(shell.relayPort, sessionId, ref) { dataUrl ->
        if (!session.belongsTo(sessionId) || generation != sessionImageGeneration || dataUrl.isNullOrEmpty()) return@fetch
        Thread({
          val thumb = runCatching {
            val bytes = Base64.decode(dataUrl.substring(dataUrl.indexOf(',') + 1), Base64.NO_WRAP)
            decodeThumb(bytes)
          }.getOrNull()
          post {
            if (!session.belongsTo(sessionId) || generation != sessionImageGeneration) return@post
            if (thumb != null) {
              sessionThumbs[id] = thumb
              setSessionThumb(view, thumb, stripHeightPx)
              refreshSessionImageMore()
            }
          }
        }, "native-session-thumb").apply { isDaemon = true; start() }
      }
    }
    // 图片宽度可能异步变化，布局完成后再算一次未铺出的张数。
    row.post { refreshSessionImageMore() }
    if (stickToBottom) post { scrollDown() }
  }

  /**
   * 图片条用的横滚容器：无滚动条，且起手就锁住 Activity 的画布手势。
   *
   * Activity 的 dispatchTouchEvent 在 ACTION_DOWN 先复位锁、再 super 分发到这里，
   * 这里立刻锁上，后续 MOVE 就不会被判成开左右侧栏。不锁的话横滑图片会同时把
   * 抽屉拖出来——用户看到图片没怎么动、侧栏先滑进来了。
   */
  private fun imageScrollView(build: android.widget.HorizontalScrollView.() -> Unit) =
    android.widget.HorizontalScrollView(activity).apply {
      isHorizontalScrollBarEnabled = false
      setOnTouchListener { _, event ->
        if (event.actionMasked == MotionEvent.ACTION_DOWN) shell.lockSwipe(true)
        false
      }
      build()
    }

  /** 两处图条共用的缩略图：圆角一致；会话图条按固定尺寸裁切，查看器保留整张图。 */
  private fun sessionThumbView(bitmap: Bitmap?, description: String, crop: Boolean = false, onClick: () -> Unit): ImageView =
    ImageView(activity).apply {
      scaleType = if (crop) ImageView.ScaleType.CENTER_CROP else ImageView.ScaleType.FIT_CENTER
      // 图片条按直角铺满，不画圆角底也不裁轮廓。
      contentDescription = description
      bitmap?.let { setImageBitmap(it) }
      setOnClickListener { onClick() }
    }

  /** 缩略图布局宽度：会话图条固定 54dp；查看器按真实宽高比，未取到时方形占位。 */
  private fun thumbParams(
    bitmap: Bitmap?, heightPx: Int, withGap: Boolean, fixedWidthPx: Int? = null,
  ): LinearLayout.LayoutParams {
    val widthPx = fixedWidthPx ?: if (bitmap == null) {
      Theme.dp(activity, SESSION_THUMB_PLACEHOLDER_DP)
    } else {
      (heightPx.toFloat() * bitmap.width / bitmap.height.coerceAtLeast(1))
        .toInt().coerceAtLeast(Theme.dp(activity, 20f))
    }
    return LinearLayout.LayoutParams(widthPx, heightPx).apply {
      if (withGap) marginStart = Theme.dp(activity, SESSION_THUMB_GAP_DP)
    }
  }

  /** 位图到齐后换图不改点击与代次；宽度口径按调用方（会话图条固定，查看器按宽高比）。 */
  private fun setSessionThumb(view: ImageView, bitmap: Bitmap, heightPx: Int, fixedWidthPx: Int? = null) {
    view.setImageBitmap(bitmap)
    val withGap = (view.layoutParams as? LinearLayout.LayoutParams)?.marginStart ?: 0 > 0
    view.layoutParams = thumbParams(bitmap, heightPx, withGap, fixedWidthPx)
  }

  /**
   * 右侧 +N：用滚动区实测宽度与每张布局宽度算还有几张没铺出来。
   * 只算「完全落在可视区右侧」的，露出一点点的不算。没有溢出就藏起来。
   */
  private fun refreshSessionImageMore() {
    if (sessionImages.isEmpty()) {
      sessionImageMore.visibility = View.GONE
      return
    }
    val row = sessionImageScroller.getChildAt(0) as? LinearLayout ?: return
    // 首帧宽度可能还是 0：主动量一次，别让角标一直不出现。
    if (sessionImageScroller.width <= 0) {
      sessionImageScroller.measure(
        View.MEASURED_STATE_TOO_SMALL, View.MEASURED_STATE_TOO_SMALL,
      )
    }
    val visible = sessionImageScroller.width - sessionImageScroller.paddingLeft - sessionImageScroller.paddingRight
    if (visible <= 0) return
    val rightEdge = sessionImageScroller.scrollX + visible
    var edge = 0
    var hidden = 0
    for (i in 0 until row.childCount) {
      val child = row.getChildAt(i)
      val lp = child.layoutParams as? LinearLayout.LayoutParams ?: continue
      edge += lp.marginStart + lp.width
      if (edge > rightEdge) hidden += 1
    }
    if (hidden > 0) {
      sessionImageMore.text = "+$hidden"
      sessionImageMore.visibility = View.VISIBLE
    } else {
      sessionImageMore.visibility = View.GONE
    }
  }

  /** 点 +N 滚到第一张还没完整铺出来的图，让被藏起来的那些进入视野。 */
  private fun scrollToFirstHiddenImage() {
    val row = sessionImageScroller.getChildAt(0) as? LinearLayout ?: return
    val visible = sessionImageScroller.width
    var edge = sessionImageScroller.paddingLeft
    for (i in 0 until row.childCount) {
      val child = row.getChildAt(i)
      val lp = child.layoutParams as? LinearLayout.LayoutParams ?: continue
      val start = edge + lp.marginStart
      edge = start + lp.width
      if (start + lp.width > visible) {
        sessionImageScroller.smoothScrollTo(start, 0)
        return
      }
    }
  }

  /**
   * 看大图：整屏 Dialog + 前后翻页，Esc / 返回键先收它。
   * [refs] 缺省是会话图条；工具结果里的图传本次工具自己的清单，
   * 这样即使图条没收到这张，点击也能放大。
   */
  private fun showSessionImage(index: Int, refs: List<JSONObject> = sessionImages) {
    if (refs.isEmpty() || index !in refs.indices) return
    viewerRefs = refs
    closeSessionImageDialog()
    sessionImageIndex = index
    val dialog = Dialog(activity)
    sessionImageDialog = dialog
    val picture = ImageView(activity).apply {
      scaleType = ImageView.ScaleType.FIT_CENTER
      contentDescription = GeneratedStrings.t("会话大图")
      // 左右滑切图：横向位移够一档就翻页，纵向或点击交给原来的 dismiss。
      var downX = 0f
      var downY = 0f
      setOnTouchListener { _, ev ->
        when (ev.actionMasked) {
          MotionEvent.ACTION_DOWN -> { downX = ev.x; downY = ev.y; false }
          MotionEvent.ACTION_UP -> {
            val dx = ev.x - downX
            val dy = ev.y - downY
            if (kotlin.math.abs(dx) > Theme.dp(activity, 48f) && kotlin.math.abs(dx) > kotlin.math.abs(dy)) {
              stepSessionImage(if (dx < 0) 1 else -1)
              true // 吞掉这次 up，别再触发 onClick 把查看器关掉
            } else false
          }
          else -> false
        }
      }
      setOnClickListener { dialog.dismiss() }
    }
    sessionViewerPicture = picture
    val counter = Theme.text(activity, 10.5f, palette.muted).apply { gravity = Gravity.CENTER }
    sessionViewerCounter = counter
    val nav = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      addView(Theme.text(activity, 22f, palette.ink2).apply {
        text = "‹"
        setPadding(Theme.dp(activity, 18f), 0, Theme.dp(activity, 18f), 0)
        setOnClickListener { stepSessionImage(-1) }
      })
      addView(counter, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      addView(Theme.text(activity, 22f, palette.ink2).apply {
        text = "›"
        setPadding(Theme.dp(activity, 18f), 0, Theme.dp(activity, 18f), 0)
        setOnClickListener { stepSessionImage(1) }
      })
    }
    // 查看器底部图片带：与会话图条同一套缩略图，点哪张就跳到哪张，当前张描边高亮。
    viewerStripRow = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
    viewerStrip = imageScrollView {
      setBackgroundColor(palette.paper)
      addView(viewerStripRow, ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
      setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 6f), Theme.dp(activity, 10f), Theme.dp(activity, 6f))
    }
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(palette.paper)
      addView(picture, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f,
      ))
      addView(nav, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { bottomMargin = Theme.dp(activity, 8f) })
      addView(viewerStrip, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
      setOnClickListener { dialog.dismiss() }
    }
    dialog.setContentView(box)
    dialog.window?.setBackgroundDrawableResource(android.R.color.transparent)
    dialog.window?.setLayout(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
    )
    dialog.setOnDismissListener {
      picture.setImageDrawable(null)
      sessionViewerFull?.let { bitmap -> if (!bitmap.isRecycled) bitmap.recycle() }
      sessionViewerFull = null
      sessionViewerPicture = null
      sessionViewerCounter = null
      viewerStripRow?.removeAllViews()
      viewerStripRow = null
      if (sessionImageDialog === dialog) sessionImageDialog = null
    }
    dialog.show()
    refreshSessionViewer(dialog)
  }

  /** 大图翻页：越界不动，和网页版查看器同一口径。 */
  private fun stepSessionImage(delta: Int) = selectSessionImage(sessionImageIndex + delta)

  /** 查看器内换张：越界不动，只换内容与图片带高亮，不重建 Dialog。 */
  private fun selectSessionImage(index: Int) {
    if (index < 0 || index >= viewerRefs.size) return
    sessionImageIndex = index
    sessionImageDialog?.let { refreshSessionViewer(it) }
  }

  /** 按当前下标取字节并解清晰版：每张对话框独占一份位图，关闭时回收。 */
  private fun refreshSessionViewer(dialog: Dialog) {
    val sessionId = renderedSessionId
    val gen = ++sessionViewerGen
    val ref = viewerRefs.getOrNull(sessionImageIndex) ?: return
    sessionViewerCounter?.text = (sessionImageIndex + 1).toString() + " / " + viewerRefs.size.toString()
    sessionThumbs[ref.optString("attachmentId", "")]?.let { sessionViewerPicture?.setImageBitmap(it) }
    renderViewerStrip()
    NativeAttachment.fetch(shell.relayPort, sessionId, ref) { dataUrl ->
      if (sessionImageDialog !== dialog || gen != sessionViewerGen || !session.belongsTo(sessionId) || dataUrl.isNullOrEmpty()) return@fetch
      Thread({
        val full = runCatching {
          // decodeFull 收 base64 字符串（它内部自己解字节并算采样率）；此前误传了解好的
          // ByteArray，Kotlin 编译期类型不匹配，导致整个 release 构建起不来。
          val base64 = dataUrl.substring(dataUrl.indexOf(',') + 1)
          decodeFull(base64, resources.displayMetrics.widthPixels.coerceAtLeast(1))
        }.getOrNull()
        post {
          // 翻页会递增代次：旧页的慢解码结果必须丢弃并回收，否则盖住新图。
          if (sessionImageDialog !== dialog || gen != sessionViewerGen) {
            full?.recycle()
            return@post
          }
          if (full != null) {
            sessionViewerFull?.let { old -> if (!old.isRecycled) old.recycle() }
            sessionViewerFull = full
            sessionViewerPicture?.setImageBitmap(full)
          }
        }
      }, "native-session-full").apply { isDaemon = true; start() }
    }
  }

  /**
   * 查看器底部图片带：每会话只画这一条，当前张描边高亮、横向居中滚动到可见位置。
   * 缩略图来自会话缓存，缺字节的先放占位，后台按引用补齐后只更新那一格。
   */
  private fun renderViewerStrip() {
    val row = viewerStripRow ?: return
    row.removeAllViews()
    val stripHeightPx = Theme.dp(activity, VIEWER_STRIP_HEIGHT_DP)
    for ((index, ref) in viewerRefs.withIndex()) {
      val id = ref.optString("attachmentId", "")
      val cached = sessionThumbs[id]
      val active = index == sessionImageIndex
      // 查看器已开着：只切当前张并重画图片带，不能再次 showSessionImage 重开一个 Dialog。
      val view = sessionThumbView(cached, GeneratedStrings.t("查看第 ") + (index + 1) + GeneratedStrings.t(" 张")) { selectSessionImage(index) }
      view.background = Theme.rounded(
        palette.inset,
        Theme.dp(activity, SESSION_THUMB_RADIUS_DP).toFloat(),
        if (active) palette.clay else palette.line,
        if (active) Theme.dp(activity, VIEWER_STRIP_ACTIVE_STROKE_DP).toFloat() else 0f,
      )
      row.addView(view, thumbParams(cached, stripHeightPx, index > 0))
      if (cached != null) continue
      NativeAttachment.fetch(shell.relayPort, renderedSessionId, ref) { dataUrl ->
        if (dataUrl.isNullOrEmpty() || viewerStripRow !== row || sessionImageDialog == null) return@fetch
        Thread({
          val thumb = runCatching {
            val bytes = Base64.decode(dataUrl.substring(dataUrl.indexOf(',') + 1), Base64.NO_WRAP)
            decodeThumb(bytes)
          }.getOrNull()
          post {
            if (viewerStripRow !== row || sessionImageDialog == null) return@post
            if (thumb != null) {
              sessionThumbs[id] = thumb
              setSessionThumb(view, thumb, stripHeightPx)
              refreshSessionImageMore()
            }
          }
        }, "native-viewer-thumb").apply { isDaemon = true; start() }
      }
    }
    viewerStrip.post {
      val child = row.getChildAt(sessionImageIndex) ?: return@post
      val target = child.left + child.width / 2 - viewerStrip.width / 2
      viewerStrip.smoothScrollTo(target.coerceAtLeast(0), 0)
    }
  }

  /** 关页与换会话共用：Dialog 的 dismiss 回调负责回收独占位图。 */
  private fun closeSessionImageDialog() {
    sessionImageDialog?.dismiss()
    sessionImageDialog = null
  }

  /**
   * 用户气泡：文字在上，「时间 · 复制」紧跟文字，图片缩略图在最下，整体右对齐。
   *
   * [images] 传本机刚发出去、缩略图已解好的那批 [ChatAttachment]。
   * [refs] 传电脑侧消息的 attachment 引用，按 id 现取字节；历史与实时帧都走这条。
   */
  private fun addUser(
    text: String,
    images: List<ChatAttachment> = emptyList(),
    timeMs: Long? = null,
    insertIndex: Int = -1,
    updatePrompt: Boolean = true,
    refs: List<JSONObject> = emptyList(),
  ): View {
    val wrap = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.END
    }
    if (text.isBlank() && images.isEmpty() && refs.isEmpty()) return wrap
    // 三条用户消息路径（历史 / 实时 / 本地确认）都经这里，提示卡在这一点更新。
    // 上滑分页插的是更早消息，不能让它把「最后一轮」覆盖成旧句。
    if (updatePrompt) setLastPrompt(text)
    if (text.isNotBlank()) {
      // 宽度上限按消息区内容宽算：整屏宽乘 0.74 比可用宽还大，气泡永远顶满整行。
      val maxBubble = (
        (resources.displayMetrics.widthPixels - Theme.dp(activity, MSG_PAD_H_DP) * 2) * MSG_BUBBLE_MAX_W
      ).toInt()
      val bubble = Theme.selectableText(activity, Theme.BODY_TEXT_SP, palette.ink).apply {
        this.text = text
        background = Theme.card(activity, palette.inset, Theme.dp(activity, 16f).toFloat(), palette.line)
        setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 6f), Theme.dp(activity, 12f), Theme.dp(activity, 6f))
        maxWidth = maxBubble
      }
      // 竖向 LinearLayout 的默认 LayoutParams 是 MATCH_PARENT：不给显式 WRAP_CONTENT，
      // 子视图按 EXACTLY 测量，maxWidth 直接失效（真机实测气泡 1356px 占满整行）。
      wrap.addView(bubble, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
      // 时间 + 复制紧跟文字气泡：与设计稿一致，右对齐贴着气泡。
      val messageText = text // lambda 里的 text 会被 TextView.text 遮蔽，先存一份。
      // 时间取事件里的时间戳；本地刚发的用当前时间。
      val ts = timeMs ?: System.currentTimeMillis()
      val time = java.text.SimpleDateFormat("HH:mm", Locale.getDefault()).format(java.util.Date(ts))
      val meta = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
      }
      meta.addView(Theme.text(activity, 9.5f, palette.muted).apply { this.text = time })
      val copyLabel = Theme.text(activity, 9.5f, palette.muted).apply {
        this.text = GeneratedStrings.t("复制")
        setPadding(Theme.dp(activity, 8f), 0, 0, 0)
        setOnClickListener {
          val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
          cm?.setPrimaryClip(ClipData.newPlainText(GeneratedStrings.t("消息"), messageText))
          Toast.makeText(context, GeneratedStrings.t("已复制"), Toast.LENGTH_SHORT).show()
        }
      }
      meta.addView(copyLabel)
      wrap.addView(meta, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 2f) })
    }
    if (images.isNotEmpty()) {
      // 缩略图单独一行，放在时间/复制行下面：塞进文字气泡里会把正文挤成窄条。
      wrap.addView(buildUserThumbs(images), LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 4f) })
    } else if (refs.isNotEmpty()) {
      // 来自电脑的实时帧/历史重画：只有引用没有字节，按 id 现取后画缩略图。
      wrap.addView(buildUserRefThumbs(refs), LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 4f) })
    }
    // 当前一轮永远在最后：用户消息插到它前面，新轮再追加到末尾。
    // 上滑分页传 insertIndex=0 把更早的用户气泡插到消息区顶部，不走贴底逻辑。
    val index = if (insertIndex >= 0) insertIndex
      else if (liveTurn != null) msgRoot.childCount - 1 else msgRoot.childCount
    msgRoot.addView(wrap, index, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply {
      topMargin = Theme.dp(activity, USER_BUBBLE_GAP_DP)
      bottomMargin = Theme.dp(activity, USER_BUBBLE_GAP_DP)
    })
    // 用户气泡落地后会话不再为空：重算模式芯片，标准模式要收起。
    syncModeChip()
    // prepend 更早历史时不能贴底：用户正在看顶部，跳到底会把刚加载的内容全划走。
    if (insertIndex < 0) scrollDown()
    return wrap
  }

  /**
   * 气泡下的缩略图行：一张独立显示，多张横向排。
   *
   * 多张用 HorizontalScrollView：4 张 160dp 一定超屏宽，换行会让气泡高度抖两倍，
   * 横滑只多一条手势，且和附件条的交互一致。
   */
  private fun buildUserThumbs(images: List<ChatAttachment>): View {
    val row = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
    for ((index, image) in images.withIndex()) {
      val size = thumbSize(image.thumb)
      val view = ImageView(activity).apply {
        scaleType = ImageView.ScaleType.FIT_CENTER
        setImageBitmap(image.thumb)
        contentDescription = GeneratedStrings.t("图片 ") + image.name
        background = Theme.rounded(palette.inset, Theme.dp(activity, THUMB_RADIUS_DP).toFloat())
        clipToOutline = true
        outlineProvider = object : ViewOutlineProvider() {
          override fun getOutline(target: View, outline: Outline) {
            val radius = Theme.dp(activity, THUMB_RADIUS_DP).toFloat()
            outline.setRoundRect(0, 0, target.width, target.height, radius)
          }
        }
        setOnClickListener { showImageFull(image) }
      }
      row.addView(view, LinearLayout.LayoutParams(size.first, size.second).apply {
        if (index > 0) marginStart = Theme.dp(activity, 6f)
      })
    }
    if (images.size == 1) return row
    return android.widget.HorizontalScrollView(activity).apply {
      isHorizontalScrollBarEnabled = false
      addView(row)
    }
  }

  /**
   * 电脑发的图片只有 attachment 引用，没有本地字节。按引用现取缩略图，复用会话图片缓存。
   * 先画方框占位，解码后换成真实宽高比；跨会话或历史重画的旧回调按代次丢弃。
   */
  private fun buildUserRefThumbs(refs: List<JSONObject>): View {
    val row = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
    val sessionId = renderedSessionId
    val gen = historyRenderGen
    fun params(bitmap: Bitmap?, withGap: Boolean): LinearLayout.LayoutParams {
      val size = bitmap?.let { thumbSize(it) }
        ?: Pair(Theme.dp(activity, THUMB_MAX_DP), Theme.dp(activity, THUMB_MAX_DP))
      return LinearLayout.LayoutParams(size.first, size.second).apply {
        if (withGap) marginStart = Theme.dp(activity, 6f)
      }
    }
    for ((index, ref) in refs.withIndex()) {
      val id = ref.optString("attachmentId", "")
      if (id.isEmpty()) continue
      val cached = sessionThumbs[id]
      val view = sessionThumbView(cached, GeneratedStrings.t("图片 ") + ref.optString("name", "").ifEmpty { id.take(8) }) {
        showUserRefImage(ref, id, gen, sessionId)
      }
      row.addView(view, params(cached, index > 0))
      if (cached != null) continue
      NativeAttachment.fetch(shell.relayPort, sessionId, ref) { dataUrl ->
        if (dataUrl.isNullOrEmpty() || gen != historyRenderGen || !session.belongsTo(sessionId)) return@fetch
        Thread({
          val thumb = runCatching {
            val bytes = Base64.decode(dataUrl.substring(dataUrl.indexOf(',') + 1), Base64.NO_WRAP)
            decodeThumb(bytes)
          }.getOrNull()
          post {
            if (gen != historyRenderGen || !session.belongsTo(sessionId) || thumb == null) return@post
            sessionThumbs[id] = thumb
            view.setImageBitmap(thumb)
            view.layoutParams = params(thumb, index > 0)
          }
        }, "native-user-thumb").apply { isDaemon = true; start() }
      }
    }
    if (row.childCount <= 1) return row
    return android.widget.HorizontalScrollView(activity).apply {
      isHorizontalScrollBarEnabled = false
      addView(row)
    }
  }

  /** 用户气泡里的图片点开看大图：按引用取清晰版，与会话查看器同一口径。 */
  private fun showUserRefImage(ref: JSONObject, id: String, gen: Int, sessionId: String) {
    if (!session.belongsTo(sessionId) || gen != historyRenderGen) return
    val thumb = sessionThumbs[id] ?: return
    NativeAttachment.fetch(shell.relayPort, sessionId, ref) { dataUrl ->
      if (dataUrl.isNullOrEmpty() || !session.belongsTo(sessionId) || gen != historyRenderGen) return@fetch
      val base64 = dataUrl.substring(dataUrl.indexOf(',') + 1)
      showImageFull(ChatAttachment(
        ref.optString("name", "").ifEmpty { id.take(8) },
        ref.optString("mediaType", "image/png"), base64, thumb,
      ))
    }
  }

  /** 缩略图按原图宽高比缩到最长边 [THUMB_MAX_DP]：直接给方形会拉扁。 */
  private fun thumbSize(bitmap: Bitmap): Pair<Int, Int> {
    val longest = maxOf(bitmap.width, bitmap.height).coerceAtLeast(1)
    val ratio = Theme.dp(activity, THUMB_MAX_DP).toFloat() / longest
    val width = (bitmap.width * ratio).toInt().coerceAtLeast(1)
    val height = (bitmap.height * ratio).toInt().coerceAtLeast(1)
    return Pair(width, height)
  }

  /**
   * 点缩略图看大图：整屏 Dialog 里放一张 ImageView，点一下关闭，不做手势缩放。
   *
   * 先显示气泡里那张缩略图，再在后台线程按屏宽重解一张清晰版换上。
   * 重解带 inSampleSize 且不在主线程：直接在主线程解原图会卡住整屏。
   */
  private fun showImageFull(image: ChatAttachment) {
    val dialog = Dialog(activity)
    val box = FrameLayout(activity).apply {
      setBackgroundColor(palette.paper)
      setOnClickListener { dialog.dismiss() }
    }
    val picture = ImageView(activity).apply {
      scaleType = ImageView.ScaleType.FIT_CENTER
      setImageBitmap(image.thumb)
      contentDescription = image.name
      setOnClickListener { dialog.dismiss() }
    }
    box.addView(picture, FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
    ).apply {
      setMargins(
        Theme.dp(activity, 12f), Theme.dp(activity, 12f),
        Theme.dp(activity, 12f), Theme.dp(activity, 12f),
      )
    })
    dialog.setContentView(box)
    // 系统默认窗口背景是圆角白卡：不清掉，整屏查看时四边会露出白边。
    dialog.window?.setBackgroundDrawableResource(android.R.color.transparent)
    dialog.window?.setLayout(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
    )
    dialog.show()

    // 清晰版是这张对话框独占的位图：关窗时先摘掉引用再回收，避免绘制到已回收的位图。
    var fullBitmap: Bitmap? = null
    dialog.setOnDismissListener {
      val full = fullBitmap ?: return@setOnDismissListener
      picture.setImageDrawable(null)
      full.recycle()
      fullBitmap = null
    }
    val target = resources.displayMetrics.widthPixels.coerceAtLeast(1)
    val base64 = image.base64
    Thread({
      val full = runCatching { decodeFull(base64, target) }.getOrNull() ?: return@Thread
      post {
        if (!dialog.isShowing) {
          full.recycle()
          return@post
        }
        fullBitmap = full
        picture.setImageBitmap(full)
      }
    }, "native-image-full").apply { isDaemon = true; start() }
  }

  /** 全屏查看用的清晰版：按目标宽采样解一张，仍然走 inSampleSize。 */
  private fun decodeFull(base64: String, targetPx: Int): Bitmap? {
    val bytes = Base64.decode(base64, Base64.NO_WRAP)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val longest = maxOf(bounds.outWidth, bounds.outHeight)
    if (longest <= 0) return null
    var sample = 1
    while (longest / (sample * 2) >= targetPx) sample *= 2
    val decoded = BitmapFactory.decodeByteArray(
      bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample },
    ) ?: return null
    val scaled = scaleDown(decoded, targetPx)
    if (scaled !== decoded) decoded.recycle()
    return scaled
  }

  /**
   * 从原图字节解一张缩略图：先 inJustDecodeBounds 读边界，再按目标边长算 inSampleSize。
   *
   * 调用点在 [readImage] 的后台线程里，主线程只拿到解好的小位图。
   */
  private fun decodeThumb(bytes: ByteArray): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val longest = maxOf(bounds.outWidth, bounds.outHeight)
    if (longest <= 0) return null
    val target = Theme.dp(activity, THUMB_MAX_DP).coerceAtLeast(1)
    var sample = 1
    while (longest / (sample * 2) >= target) sample *= 2
    val decoded = BitmapFactory.decodeByteArray(
      bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample },
    ) ?: return null
    val scaled = scaleDown(decoded, target)
    if (scaled !== decoded) decoded.recycle()
    return scaled
  }

  /** debug 通道专用：只转发到现有停止逻辑，不改 abort 行为。 */
  fun debugStop() {
    abort()
  }

  /** debug 通道专用：先写输入框，再走现有发送逻辑，触发自然结束路径。 */
  fun debugSend(text: String) {
    input.setText(text)
    send()
  }

  private fun send() {
    // 只读会话连程序化入口也不能发消息。
    if (readOnlySession) return
    // 在途门：按钮点击已挡一层，这里再挡一层，防止别的入口绕过按钮连发。
    if (sendingRequestId.isNotEmpty()) return
    val text = input.text.toString().trim()
    if (text.isEmpty() && attachments.isEmpty()) return
    // 附件只快照成 parts，界面上的文本与附件要等发送成功后才清。
    // 发送是异步的，失败必须保留用户编辑内容，不能在请求发出前就抹掉。
    val parts = JSONArray()
    val images = ArrayList<ChatAttachment>(attachments)
    for (a in images) {
      parts.put(JSONObject()
        .put("type", "image")
        .put("mediaType", a.mimeType)
        .put("data", a.base64)
        .put("name", a.name))
    }
    // 主输入框发送一律进宿主队列。排队消息只出现在排队坞，不能先画进会话窗口。
    // id 经 send 端点进 session.prompt，宿主写成 user/message 的 source.rpcId，
    // 帧到达时按它认领快照并画一次，重复帧跳过。
    val requestId = "native-send-" + UUID.randomUUID().toString()
    // 在途态先上屏，再发请求。弱网下这段等待必须有可见反馈，且不可再次点击。
    sendingRequestId = requestId
    updateSendButton()
    renderMeta()
    setStick(true)
    session.addPending(requestId, text, images)
    newTurn()
    setBusy(true)
    // 本地事件先改会话列表，不等插件往返；随后 SSE 补丁或全量快照再收敛。
    shell.setLocalSessionRunning(true)
    markLive(liveTurn!!)
    // 捕获发送那一刻的会话：慢链路上回包可能在新会话里落地，
    // 那时 setBusy(false) / collapseComposer() 会改到别人的界面（审计 K5）。
    val sessionId = shell.currentSessionId
    streamClient.sendMessage(sessionId, text, requestId, parts) { ok, error ->
      // 不管成功、失败还是会话作废，先清在途。只清自己那条，别误清新会话的在途。
      if (sendingRequestId == requestId) {
        sendingRequestId = ""
        updateSendButton()
        renderMeta()
      }
      // 切会话后回包作废：当前输入框属于新会话，不能动它的草稿。
      if (!session.belongsTo(sessionId)) return@sendMessage
      if (!ok) {
        setBusy(false)
        // 失败保留草稿与附件，用户改完可重发；没画过气泡，只需撤掉快照。
        session.dropPending(requestId)
        // Toast 只够提示一瞬间，真机上错过就什么都不剩：原因同时写进常驻提示条。
        showSendError(error)
        Toast.makeText(context, GeneratedStrings.t("发送失败：") + error, Toast.LENGTH_SHORT).show()
      } else {
        // 只清本次发出去的内容。POST 在途期间用户可能又打了新草稿或加了新附件，
        // 无条件 input.setText("") 会把新内容一起抹掉——先比对当前文本。
        clearSendError()
        val draftChanged = input.text.toString().trim() != text
        if (!draftChanged) {
          input.setText("")
          clearAttachments()
          input.clearFocus()
          val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
          imm?.hideSoftInputFromWindow(input.windowToken, 0)
        }
        // 排队发送不会立刻上屏正文，坞里要能马上看到这条待发消息。
        loadQueue()
        // 自己刚发的图也要进会话图片条，不等下一轮 turn/end。
        refreshSessionImages()
        // 新轮开始的目标与工作区状态也跟着刷新。
        renderSummaryStrip()
        // 有新草稿时保持输入栏展开，别把用户刚打的字一起收掉。
        if (!draftChanged) collapseComposer()
      }
    }
  }

  // ---- 附件：相册 / 文件选择与图片压缩 ----

  /**
   * 加号菜单：静态行 + 当前会话可见的全部技能 + 宿主命令目录，共用一个带搜索框的面板。
   *
   * 输入框出现行首或空白后的 `/` 时 [attachSlashWatcher] 也调这里，把斜杠后的词作为 [query]
   * 注入搜索框：展开的是同一个面板，不是另起的命令弹层。所有命令行点击统一走 [insertSlash]
   * 替换斜杠指令并保留前面正文，用户补完参数再发送，没有点选即提交的路径。
   */
  private fun openAttachSheet(query: String = "") {
    if (readOnlySession) return
    if (inlinePanel.isOpen("attach")) {
      // 面板已展开（边打字边过滤）：只同步搜索词，不重复拉两份目录。
      attachQuery = query
      inlinePanel.setQuery(query)
      return
    }
    val seq = ++attachRequestSeq
    attachQuery = query
    attachSkillGroup = null
    attachCommandGroup = null
    val rows = ArrayList<NativeInlinePanel.Row>()
    val topActions = listOf(
      NativeInlinePanel.TopAction(GeneratedStrings.t("图片"), "photo") {
        inlinePanel.dismiss()
        pickPhoto?.launch("image/*") ?: toastNoPicker()
      },
      NativeInlinePanel.TopAction(GeneratedStrings.t("拍照"), "camera") { launchCamera() },
      NativeInlinePanel.TopAction(GeneratedStrings.t("文件"), "file") {
        val launcher = pickFile
        if (launcher == null) toastNoPicker() else launcher.launch(arrayOf("*/*"))
      },
    )
    // 命令态（输入 `/` 触发）只要指令列表：图片/拍照/文件三颗按钮来自加号菜单，
    // 在命令窗口里既占高度又与「选一条指令」的意图无关，一并隐藏。
    val actions = if (query.isEmpty()) topActions else emptyList()
    rows.add(NativeInlinePanel.Row(GeneratedStrings.t("目标 /goal"), sub = GeneratedStrings.t("设置或查看长期任务目标")) { runHostCommand("/goal") })
    rows.add(NativeInlinePanel.Row(GeneratedStrings.t("计划 /plan"), sub = GeneratedStrings.t("进入或退出计划模式")) { runHostCommand("/plan") })
    rows.add(NativeInlinePanel.Row(GeneratedStrings.t("压缩 /compact"), sub = GeneratedStrings.t("压缩以上对话内容")) { runHostCommand("/compact") })
    if (attachments.isNotEmpty()) {
      rows.add(NativeInlinePanel.Row(GeneratedStrings.t("清空已选图片"), sub = attachments.size.toString() + GeneratedStrings.t(" 张")) { clearAttachments() })
    }
    val localGroups = listOf(NativeInlinePanel.Group("", rows))
    attachGroups = localGroups
    inlinePanel.show(attachBtn, NativeInlinePanel.PanelConfig(
      "",
      searchHint = GeneratedStrings.t("搜索技能与指令"),
      topActions = actions,
      groups = localGroups,
      onQueryChanged = { q -> filterAttachGroups(q) },
      tag = "attach",
    ))
    if (query.isNotEmpty()) inlinePanel.setQuery(query)
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    fetchAttachCatalogs(sessionId, seq, localGroups)
  }

  /** 技能与指令各自异步拉取：任一失败只省掉对应分组，不影响静态行与另一个目录。 */
  private fun fetchAttachCatalogs(sessionId: String, seq: Int, localGroups: List<NativeInlinePanel.Group>) {
    val skillsBody = JSONObject().put("action", "skills.list").put("sessionId", sessionId)
    NativeCapabilities.call(shell.relayPort, skillsBody) { result -> post {
      if (seq != attachRequestSeq || !inlinePanel.isOpen("attach")) return@post
      if (!result.optBoolean("ok")) return@post
      val items = result.optJSONArray("items") ?: JSONArray()
      val skills = ArrayList<NativeInlinePanel.Row>()
      for (i in 0 until items.length()) {
        val s = items.optJSONObject(i) ?: continue
        val name = s.optString("name", "")
        if (name.isEmpty()) continue
        val line = "/" + name
        val desc = s.optString("description", "")
        val whenToUse = s.optString("whenToUse", "")
        val sub = if (whenToUse.isNotEmpty() && whenToUse != desc) desc + " · " + whenToUse else desc
        skills.add(NativeInlinePanel.Row(line, sub = sub) { insertSlash(line) })
      }
      if (skills.isNotEmpty()) attachSkillGroup = NativeInlinePanel.Group(GeneratedStrings.t("技能"), skills)
      mergeAttachGroups(localGroups, seq)
    } }
    val commandsBody = JSONObject().put("action", "commands.list").put("sessionId", sessionId)
    NativeCapabilities.call(shell.relayPort, commandsBody) { result -> post {
      if (seq != attachRequestSeq || !inlinePanel.isOpen("attach")) return@post
      if (!result.optBoolean("ok")) return@post
      val items = result.optJSONArray("items") ?: JSONArray()
      val commands = ArrayList<NativeInlinePanel.Row>()
      for (i in 0 until items.length()) {
        val c = items.optJSONObject(i) ?: continue
        val name = c.optString("name", "")
        if (name.isEmpty()) continue
        val line = if (name.startsWith("/")) name else "/" + name
        val desc = c.optString("description", "")
        commands.add(NativeInlinePanel.Row(line, sub = desc) { insertSlash(line) })
      }
      if (commands.isNotEmpty()) attachCommandGroup = NativeInlinePanel.Group(GeneratedStrings.t("指令"), commands)
      mergeAttachGroups(localGroups, seq)
    } }
  }

  /** 两组都按「技能 → 指令」的固定顺序合并；先到的先存，不按网络回包顺序排。 */
  private fun mergeAttachGroups(localGroups: List<NativeInlinePanel.Group>, seq: Int) {
    if (seq != attachRequestSeq || !inlinePanel.isOpen("attach")) return
    val groups = ArrayList<NativeInlinePanel.Group>(localGroups)
    attachSkillGroup?.let { groups.add(it) }
    attachCommandGroup?.let { groups.add(it) }
    attachGroups = groups
    filterAttachGroups(attachQuery)
  }

  /** 面板内本地过滤：名称与描述都参与，忽略大小写；空分组不画，行数变了由 updateGroups 重算高度。 */
  private fun filterAttachGroups(query: String) {
    attachQuery = query
    val q = query.trim().lowercase(Locale.ROOT)
    val filtered = if (q.isEmpty()) attachGroups else attachGroups.mapNotNull { group ->
      val rows = group.rows.filter { row ->
        (row.label + " " + row.sub.orEmpty()).lowercase(Locale.ROOT).contains(q)
      }
      if (rows.isEmpty()) null else group.copy(rows = rows)
    }
    inlinePanel.updateGroups(filtered)
  }

  /** 点选技能 / 指令行：只替换输入框里的斜杠指令，保留前面的正文并聚焦。 */
  private fun insertSlash(line: String) {
    inlinePanel.dismiss()
    val text = input.text.toString()
    val token = commandToken(text)
    val kept = if (token == null) "" else text.substring(0, token.first)
    val next = kept + line + " "
    // setText 会同步触发 watcher：去重键必须先写好，否则 watcher 把整行又注入面板搜索框。
    lastCommandQuery = next.trimEnd()
    expandComposer()
    input.setText(next)
    input.setSelection(input.text.length)
  }

  /**
   * 宿主用户命令（/goal /plan /compact）必须经 commands.execute 直接执行。
   * 它们是 ctx.commands 注册的命令，不是发给模型的普通文本：填进输入框走
   * session.prompt 只会把字面量送进模型，宿主命令不会触发。/permission 已走这条路。
   * 执行后刷新会话快照，让 /plan 的徽标与 /compact 的状态跟上宿主。
   */
  private fun runHostCommand(line: String) {
    inlinePanel.dismiss()
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) {
      Toast.makeText(context, GeneratedStrings.t("请先打开一条会话"), Toast.LENGTH_SHORT).show()
      return
    }
    val body = JSONObject().put("action", "commands.execute").put("sessionId", sessionId).put("line", line)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (!result.optBoolean("ok")) {
        Toast.makeText(context, line + GeneratedStrings.t(" 执行失败：") + result.optString("error", GeneratedStrings.t("未知原因")), Toast.LENGTH_SHORT).show()
      } else {
        shell.refreshSessions()
      }
    } }
  }

  /** 权限预设档位的机器值 → 中文文案，供 header 与预设行共用。 */
  private val permissionPresets = arrayOf(
    arrayOf("read-only", GeneratedStrings.t("仅可查看"), GeneratedStrings.t("只读，不改文件")),
    arrayOf("workspace-write", GeneratedStrings.t("工作区内修改"), GeneratedStrings.t("写操作需审批")),
    arrayOf("danger-full-access", GeneratedStrings.t("完全权限"), GeneratedStrings.t("全盘读写，无审批")),
    arrayOf("auto", GeneratedStrings.t("自动审查"), GeneratedStrings.t("每次调用前模型审查")),
  )

  /**
   * 从 `commands.execute` 的结果里找宿主回报的当前档位。
   * 不同宿主版本把命令正文放在 `execution.result.text` 或更深的 result 里，
   * 所以这里在整个结果 JSON 上找 `current preset <name>`；不认识的值不认。
   */
  private fun parseCurrentPermission(result: JSONObject): String? {
    val match = Regex("current preset ([a-z-]+)").find(result.toString()) ?: return null
    val value = match.groupValues[1]
    return if (permissionPresets.any { it[0] == value }) value else null
  }

  /**
   * 权限面板只列四档：标题、当前值与分组名都是重复信息，已去掉。
   * 当前档位由预设行自己的勾表示，不再单独占一行。
   */
  private fun buildPermissionGroups(): List<NativeInlinePanel.Group> {
    val rows = ArrayList<NativeInlinePanel.Row>()
    for (p in permissionPresets) {
      val value = p[0]
      val label = p[1]
      val hint = p[2]
      rows.add(NativeInlinePanel.Row(label, sub = hint, picked = value == currentPermission) {
        if (value == "danger-full-access" || value == "auto") showPermissionConfirm(value, label)
        else applyPermission(value)
      })
    }
    return listOf(NativeInlinePanel.Group("", rows))
  }

  /** 切到某档：成功后同步本地缓存与面板状态，不弹成功 Toast；失败保留提示。 */
  private fun applyPermission(value: String) {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    val body = JSONObject().put("action", "commands.execute").put("sessionId", sessionId)
      .put("line", "/permission " + value)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (result.optBoolean("ok")) currentPermission = value
      else Toast.makeText(context, GeneratedStrings.t("权限切换失败"), Toast.LENGTH_SHORT).show()
      renderPermissionSheet()
    } }
  }

  /** 高风险档在面板内二次确认，不另起对话框。 */
  private fun showPermissionConfirm(value: String, label: String) {
    val confirmRows = listOf(
      NativeInlinePanel.Row(GeneratedStrings.t("确认使用「") + label + "」", sub = GeneratedStrings.t("风险：放宽文件权限或跳过逐次审查")) {
        applyPermission(value)
      },
      NativeInlinePanel.Row(GeneratedStrings.t("取消")) { renderPermissionSheet() },
    )
    inlinePanel.show(permBtn, NativeInlinePanel.PanelConfig(
      GeneratedStrings.t("风险确认"), groups = listOf(NativeInlinePanel.Group("", confirmRows)),
    ))
  }

  /** 切换 + 宿主查询共用一次渲染：面板、header、勾选只从 currentPermission 派生。 */
  private fun renderPermissionSheet() {
    inlinePanel.show(permBtn, NativeInlinePanel.PanelConfig(
      "",
      groups = buildPermissionGroups(),
    ))
  }

  /** 权限预设：走宿主 /permission 命令；成功后同时更新本地缓存与面板里的状态。 */
  private fun openPermissionSheet() {
    if (readOnlySession) return
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return

    // 本地缓存只作首帧；宿主有会话级真实值，查到就以它为准。
    renderPermissionSheet()
    val query = JSONObject().put("action", "commands.execute").put("sessionId", sessionId)
      .put("line", "/permission")
    NativeCapabilities.call(shell.relayPort, query) { result -> post {
      parseCurrentPermission(result)?.let { currentPermission = it }
      renderPermissionSheet()
    } }
  }

  private fun toastNoPicker() {
    Toast.makeText(context, GeneratedStrings.t("当前系统不支持选择图片"), Toast.LENGTH_SHORT).show()
  }

  /**
   * 拍照：TakePicture contract 内部走 ACTION_IMAGE_CAPTURE，先把落点文件建在 cache/Pictures，
   * 再用 FileProvider 转成 content:// 共享给系统相机。成功回调里读这个 URI；
   * 相机不可用时退回相册并提示，不让加号行变成死路。
   */
  private fun launchCamera() {
    // 先请求运行时权限；授权回调里会再次调用 launchCamera。
    val perm = requestCamera
    if (perm != null && androidx.core.content.ContextCompat.checkSelfPermission(
        activity, android.Manifest.permission.CAMERA,
      ) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
      perm.launch(android.Manifest.permission.CAMERA)
      return
    }
    val launcher = takePicture
    if (launcher == null) {
      Toast.makeText(context, GeneratedStrings.t("当前系统不支持拍照，已改用相册"), Toast.LENGTH_SHORT).show()
      pickPhoto?.launch("image/*") ?: toastNoPicker()
      return
    }
    val dir = File(activity.cacheDir, "Pictures").apply { mkdirs() }
    val file = File(dir, "camera-" + System.currentTimeMillis() + ".jpg")
    val uri = runCatching {
      FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file)
    }.getOrNull()
    if (uri == null) {
      Toast.makeText(context, GeneratedStrings.t("拍照文件无法共享，已改用相册"), Toast.LENGTH_SHORT).show()
      pickPhoto?.launch("image/*") ?: toastNoPicker()
      return
    }
    cameraUri = uri
    runCatching { launcher.launch(uri) }.onFailure {
      cameraUri = null
      Toast.makeText(context, GeneratedStrings.t("系统相机不可用，已改用相册"), Toast.LENGTH_SHORT).show()
      pickPhoto?.launch("image/*") ?: toastNoPicker()
    }
  }

  /** 拍照与添加文件仍是单张：转成一批交给批量入口，共用同一条读取与写回路径。 */
  private fun onPicked(uri: Uri?) {
    if (uri != null) onPicked(listOf(uri))
  }

  /**
   * 相册多选回调：读取与压缩都在后台线程，主线程只刷新一次附件条。
   * 一次系统选图可能超出每条消息上限，先按剩余名额截断，不让超限批次把附件条塞爆。
   */
  private fun onPicked(uris: List<Uri>) {
    if (uris.isEmpty()) return
    val room = MAX_ATTACHMENTS - attachments.size
    if (room <= 0) {
      Toast.makeText(context, GeneratedStrings.t("一条消息最多 ") + MAX_ATTACHMENTS + GeneratedStrings.t(" 张图片"), Toast.LENGTH_SHORT).show()
      return
    }
    val chosen = uris.take(room)
    if (chosen.size < uris.size) {
      Toast.makeText(context, GeneratedStrings.t("一条消息最多 ") + MAX_ATTACHMENTS + GeneratedStrings.t(" 张图片，已取前 ") + room + GeneratedStrings.t(" 张"), Toast.LENGTH_SHORT).show()
    }
    Thread({
      val picked = ArrayList<ChatAttachment>(chosen.size)
      for (uri in chosen) {
        val attachment = runCatching { readImage(uri) }.getOrNull()
        if (attachment != null) picked.add(attachment)
      }
      post {
        if (picked.isEmpty()) {
          Toast.makeText(context, GeneratedStrings.t("图片读取失败"), Toast.LENGTH_SHORT).show()
        } else {
          attachments.addAll(picked)
          renderAttachStrip()
          // 加号在收起态也能点：选完图必须展开，否则附件条与输入框都看不见。
          expandComposer()
        }
      }
    }, "native-attach").apply { isDaemon = true; start() }
  }

  /**
   * 读一张图片并压成 base64。
   *
   * 宿主发送端点只收内联 base64（lib/native/send.mjs），一张 8 MB 原图 base64 后
   * 超过 lib/native/send.mjs 的 4 MB 上限会被回 413，所以这里先按最长边采样，
   * 再按体积回退更小尺寸与更低画质，直到落进上限。
   */
  private fun readImage(uri: Uri): ChatAttachment? {
    val resolver = activity.contentResolver
    val mime = (resolver.getType(uri) ?: "").ifEmpty { "image/png" }
    if (!mime.startsWith("image/")) return null
    val bytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: return null
    val name = displayName(uri).ifEmpty { GeneratedStrings.t("图片") }.take(60)
    // 缩略图在这一步解好：本函数整个跑在 onPicked 的后台线程里。
    val thumb = decodeThumb(bytes) ?: return null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val longest = maxOf(bounds.outWidth, bounds.outHeight)
    // 解码失败的分支要把已经解好的缩略图还回去，否则这张位图没人再引用。
    if (longest <= 0) {
      thumb.recycle()
      return null
    }
    // 原图档只受 4MB 消息上限约束，不按 1600px 预采样；压缩档维持原行为。
    val targetPx = if (attachOriginal) Int.MAX_VALUE else attachMaxPixel
    var sample = 1
    while (longest / (sample * 2) >= targetPx) sample *= 2
    val bitmap = BitmapFactory.decodeByteArray(
      bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample },
    )
    if (bitmap == null) {
      thumb.recycle()
      return null
    }
    var maxPx = targetPx
    while (true) {
      val scaled = scaleDown(bitmap, maxPx)
      val png = mime == "image/png"
      val payload = encode(scaled, if (png) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG, if (png) 100 else 88)
      val base64 = Base64.encodeToString(payload, Base64.NO_WRAP)
      if (base64.length <= MAX_IMAGE_BASE64_CHARS || maxPx <= 480 || attachOriginal) {
        if (scaled !== bitmap) scaled.recycle()
        return if (base64.length <= MAX_IMAGE_BASE64_CHARS) {
          ChatAttachment(name, if (png) "image/png" else "image/jpeg", base64, thumb)
        } else {
          thumb.recycle()
          null
        }
      }
      if (scaled !== bitmap) scaled.recycle()
      maxPx /= 2
    }
  }

  private fun scaleDown(source: Bitmap, maxPx: Int): Bitmap {
    val longest = maxOf(source.width, source.height)
    if (longest <= maxPx) return source
    val ratio = maxPx.toFloat() / longest
    return Bitmap.createScaledBitmap(
      source,
      (source.width * ratio).toInt().coerceAtLeast(1),
      (source.height * ratio).toInt().coerceAtLeast(1),
      true,
    )
  }

  private fun encode(bitmap: Bitmap, format: Bitmap.CompressFormat, quality: Int): ByteArray {
    val out = ByteArrayOutputStream()
    bitmap.compress(format, quality, out)
    return out.toByteArray()
  }

  /** 系统给的展示名，取不到就退回路径末段。 */
  private fun displayName(uri: Uri): String {
    val projection = arrayOf(android.provider.OpenableColumns.DISPLAY_NAME)
    runCatching {
      activity.contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          val index = cursor.getColumnIndex(projection[0])
          if (index >= 0) {
            val value = cursor.getString(index)
            if (!value.isNullOrEmpty()) return value
          }
        }
      }
    }
    return uri.lastPathSegment ?: ""
  }

  /**
   * 清空待发附件：只丢列表引用，不 recycle 位图。
   *
   * 发送后同一个 Bitmap 还挂在刚建好的用户气泡 ImageView 上（send 里把快照交给 addUser）。
   * 在这里 recycle 会让气泡缩略图变空白，或在下一帧绘制时抛「Canvas: trying to use a recycled bitmap」。
   * 未发送就清空时，位图随列表引用一起交给 GC，代价是几十 KB 的小对象，比回收竞态划算。
   */
  private fun clearAttachments() {
    attachments.clear()
    renderAttachStrip()
  }

  /**
   * 附件条：每张待发图一个 40dp 方形缩略图，点一下移除。
   *
   * 只画缩略图不画文件名：输入区高度有限，文件名截断后反而分不清是哪张。
   */
  private fun renderAttachStrip() {
    attachStrip.removeAllViews()
    attachStrip.visibility = if (attachments.isEmpty()) View.GONE else View.VISIBLE
    for (index in attachments.indices) {
      val attachment = attachments[index]
      val thumbView = ImageView(activity).apply {
        scaleType = ImageView.ScaleType.CENTER_CROP
        setImageBitmap(attachment.thumb)
        contentDescription = GeneratedStrings.t("移除附件 ") + attachment.name
        background = Theme.rounded(palette.inset, Theme.dp(activity, STRIP_RADIUS_DP).toFloat())
        clipToOutline = true
        outlineProvider = object : ViewOutlineProvider() {
          override fun getOutline(target: View, outline: Outline) {
            val radius = Theme.dp(activity, STRIP_RADIUS_DP).toFloat()
            outline.setRoundRect(0, 0, target.width, target.height, radius)
          }
        }
        setOnClickListener {
          attachments.removeAt(index)
          renderAttachStrip()
        }
      }
      val side = Theme.dp(activity, STRIP_THUMB_DP)
      attachStrip.addView(thumbView, LinearLayout.LayoutParams(side, side).apply {
        marginEnd = Theme.dp(activity, 6f)
      })
    }
  }

  /** 停止生成：请求宿主取消本轮，本地先把界面收回可发送态。 */
  private fun abort() {
    if (readOnlySession) return
    val turn = liveTurn
    // 捕获点停止那一刻的会话：取消是异步的，慢链路上回包可能落进另一条会话。
    val sessionId = shell.currentSessionId
    streamClient.cancelRun(sessionId) { ok, error ->
      // 与 send() 同一条归属规则：旧会话的确认不能在新会话里画「已停止」。
      if (!session.belongsTo(sessionId)) return@cancelRun
      if (!ok) {
        if (error.isNotEmpty()) Toast.makeText(context, GeneratedStrings.t("停止失败：") + error, Toast.LENGTH_SHORT).show()
        return@cancelRun
      }
      // 宿主确认取消才落「已停止」；它随后补的 turn/end 不能再改成「已完成」。
      showEndStatus(EndKind.STOPPED)
    }
    if (turn != null) {
      finishBlocks(turn)
      finishToolRows(turn)
    }
    setBusy(false)
    shell.setLocalSessionRunning(false)
    localTerminal = true
  }

  private fun setBusy(next: Boolean) {
    session.setBusy(next)
    if (next) localTerminal = false
    shell.onChatBusyChanged(next)
    // 轮末保留耗时：总结条左上角要一直显示本轮运行时间。
    updateSendButton()
  }

  /** POST 在途优先于生成态；其次进行中输入了内容就让按钮变发送（插话），空输入才是停止。 */
  private fun updateSendButton() {
    val composing = input.text.toString().trim().isNotEmpty() || attachments.isNotEmpty()
    val showSend = !busy || composing
    val sending = sendingRequestId.isNotEmpty()
    val readOnly = readOnlySession
    sendIcon.visibility = if (!sending && (showSend || readOnly)) View.VISIBLE else View.GONE
    stopIcon.visibility = if (!sending && !showSend && !readOnly) View.VISIBLE else View.GONE
    sendingIcon.visibility = if (sending && !readOnly) View.VISIBLE else View.GONE
    sendBtn.isEnabled = !readOnly && !sending
    sendBtn.contentDescription = if (readOnly) GeneratedStrings.t("Orca 调度会话只读，不能发送消息或修改模型") else if (sending) GeneratedStrings.t("正在发送") else if (showSend) GeneratedStrings.t("发送") else GeneratedStrings.t("停止生成")
  }

  // ---- 统计与小工具 ----

  /** 底栏四项统一显示 /native/stats 的投影值；没有投影时显示占位，不再用 usage 反算。 */
  private fun updateMeta() {
    val s = stats
    if (s == null || !s.optBoolean("ok", false)) {
      metaBase = GeneratedStrings.t("等待统计")
      renderMeta()
      return
    }
    val turns = s.optLong("turns", -1L)
    val steps = s.optLong("steps", -1L)
    // tok/s 是小数：宿主投影给 201.4，optLong 会截成 201，读数对不上桌面端。
    val tps = s.optDouble("tokPerSecond", -1.0)
    // 首 token 平均由端点折好（ttftMs / ttftSteps），这里只负责显示；缺样本时端点给 null，JSON 里读不到就是缺省。
    val ttft = s.optDouble("ttftAverageMs", -1.0)
    val hit = s.optLong("cacheHitPercent", -1L)
    val ctx = s.optLong("contextPercent", -1L)
    val used = s.optLong("contextUsedTokens", -1L)
    val win = s.optLong("contextWindow", -1L)
    // 轮步紧凑来省空间；段间与单位前仍留一格，别把读数挤成一团。
    val count = if (turns >= 0L && steps >= 0L) turns.toString() + GeneratedStrings.t("轮") + steps.toString() + GeneratedStrings.t("步") else ""
    val speed = if (tps >= 0.0) speedText(tps) + " t/s" else "— t/s"
    // 命中率只留数字与百分号；缺数整段省略，不画占位文字。
    val cache = if (hit >= 0L) hit.toString() + "%" else ""
    val usage = if (used >= 0L && win > 0L) "~" + compact(used) + "/" + compact(win) else ""
    // TTFT 紧跟轮步排第二：它是最常被盯的读数，放在速度前面。缺样本时整段省略。
    val ttftText = if (ttft >= 0.0) "TTFT " + formatTtft(ttft) else ""
    // 统计行：轮步 / TTFT / t/s / 命中率 / token 用量；段间留一格，空段不画。
    val parts = listOf(count, ttftText, speed, cache, usage).filter { it.isNotEmpty() }
    val base = SpannableStringBuilder()
    base.append(parts.joinToString(" · "))
    if (ctx >= 0L) {
      // 圆环与用量之间留一格：空格得在 span 外，span 覆盖的字符会被圆环绘制替代。
      base.append(" ")
      val ringStart = base.length
      base.append(" ")
      base.setSpan(
        ContextRingSpan(ctx.toInt(), contextRingColor(ctx.toInt()), Theme.palette(activity).lineStrong,
          Theme.dp(activity, 10f)),
        ringStart, base.length, SpannableStringBuilder.SPAN_EXCLUSIVE_EXCLUSIVE,
      )
    }
    metaBase = base
    renderMeta()
  }

  /** 上下文占比分档：<1/3 绿，1/3~2/3 陶土，>2/3 红。 */
  private fun contextRingColor(percent: Int): Int {
    val p = Theme.palette(activity)
    return when {
      percent < 33 -> p.lan
      percent < 66 -> p.clay
      else -> p.off
    }
  }

  /** 线路读数：当前线路的延时 + 实时网速，与顶栏同一份 LineStatus 口径。 */
  private fun lineReadout(): String {
    val current = shell.statuses.firstOrNull { it.id == shell.currentServerId }
      ?: shell.statuses.firstOrNull { it.online }
      ?: shell.statuses.firstOrNull()
      ?: return ""
    val label = when (current.channel) {
      "lan" -> GeneratedStrings.t("内网")
      "relay", "wan" -> GeneratedStrings.t("中转")
      "tailcat" -> "Tailcat"
      else -> ""
    }
    val ms = if (current.ms > 0L) current.ms.toString() + "ms" else "—"
    val rate = LineRelay.bytesPerSecond().let { bps ->
      when {
        bps >= 1024L * 1024L -> String.format(Locale.US, "%.1f MB/s", bps / 1024.0 / 1024.0)
        bps >= 1024L -> String.format(Locale.US, "%.0f KB/s", bps / 1024.0)
        else -> bps.toString() + " B/s"
      }
    }
    return listOf(label, ms, rate).filter { it.isNotEmpty() }.joinToString(" · ")
  }

  /** 统计行 = 固定统计 + 实时线路读数。网速由 metaTick 每 0.7s 重画。 */
  private fun renderMeta() {
    val parts = ArrayList<String>()
    if (sendingRequestId.isNotEmpty()) parts.add(GeneratedStrings.t("正在发送"))
    // 时长只在总结条左上角显示，统计行不再重复一遍。
    elapsedText()
    val line = ""
    val suffix = parts.joinToString(" · ")
    composerMeta.text = if (suffix.isEmpty()) metaBase else SpannableStringBuilder(metaBase).append(" · ").append(suffix)
    // 统计行每次重画都同步一次总结条耗时：谁先刷新都不会让两处各报一个时长。
    updateSummaryElapsed()
  }

  private val metaTick = object : Runnable {
    override fun run() {
      if (shell.bootstrap.viewMode == "native") {
        renderMeta()
        // 总结条直接读壳里已推到位的 sessions / artifacts 快照，每拍重画一次。
        renderSummaryStrip()
        // 失败摘要只在宿主会话投影里，SSE 流不带它；搭这条已有节拍读一次，不另起轮询。
        val sessionId = renderedSessionId
        if (sessionId.isNotEmpty()) {
          val row = shell.sessionRow(sessionId)
          val error = row?.error.orEmpty()
          if (error.isEmpty()) {
            // 权威信号清掉后允许下一次失败重新上屏；不清当前终态，让它留到下一句或换会话。
            lastSeenErrorKey = ""
          } else {
            val key = "$sessionId|${row?.updatedAt ?: 0L}|$error"
            if (key != lastSeenErrorKey) {
              lastSeenErrorKey = key
              showEndStatus(EndKind.FAILED, error)
            }
          }
        }
        postDelayed(this, 700L)
      }
    }
  }

  /** tok/s 文本：四舍五入成整数，不保留小数。 */
  private fun speedText(tps: Double): String {
    return Math.round(tps).toString()
  }

  private fun compact(n: Long): String = when {
    n >= 1_000_000L -> if (n % 1_000_000L == 0L) (n / 1_000_000L).toString() + "M"
      else String.format(Locale.CHINA, "%.1f", n / 1_000_000.0) + "M"
    n >= 1000L -> (n / 1000).toString() + "K"
    else -> n.toString()
  }

  /**
   * 消息区边缘的渐变遮罩：从纸色过渡到透明（或反向）。
   *
   * 用 GradientDrawable 的线性渐变，不用半透明纯色：纯色会在边缘留一条硬线。
   * 不设 clickable：触摸穿透到下面的 ScrollView，滚动照常。
   */
  private fun fadeView(context: android.content.Context, paper: Int, top: Boolean): View =
    View(context).apply {
      // 透明端必须与纸色同 RGB，否则 ARGB 插值会在中间画出灰带。
      val clear = paper and 0x00FFFFFF
      // GradientDrawable 的方向指「第一个颜色在哪一端」：
      // 顶部遮罩实色在上 → TOP_BOTTOM；底部遮罩实色在下 → BOTTOM_TOP。
      // 两端都用 [实色, 透明]，别再给底部反着排颜色，否则渐变上下颠倒。
      background = android.graphics.drawable.GradientDrawable().apply {
        shape = android.graphics.drawable.GradientDrawable.RECTANGLE
        orientation = if (top) android.graphics.drawable.GradientDrawable.Orientation.TOP_BOTTOM
          else android.graphics.drawable.GradientDrawable.Orientation.BOTTOM_TOP
        colors = intArrayOf(paper, clear)
      }
    }

  private fun duration(start: Long): String {
    val end = if (lastFrameMs > 0L) lastFrameMs else System.currentTimeMillis()
    return historyDuration(start, end)
  }


  private fun firstSentence(text: String): String {
    val cut = text.indexOfFirst { it == '。' || it == '！' || it == '？' || it == '\n' }
    val first = if (cut > 0) text.substring(0, cut + 1) else text
    // 不再硬截 24 字符：压成单行后交给 TextView 按可用宽度 ellipsize，宽屏显示更多、窄屏自动截断。
    return oneLine(first)
  }



  /**
   * 子调用（tool/ptc-dispatch*）：宿主把 run_code 内部的 get_goal 等按 subCallId 嵌在父行下。
   * arguments 已是解析好的对象，折叠行用 toolTitle 显示子工具标题。
   */
  /**
   * 子调用（tool/ptc-dispatch*）：与普通工具共用 toolRows 键空间、参数表和结果渲染，
   * 唯一差别是建行时多一段缩进（Row.isSubTool）。
   */
  private fun handleSubCall(data: JSONObject?, done: Boolean) {
    val d = data ?: return
    val subId = d.optString("subCallId", "")
    val name = d.optString("name", "")
    if (subId.isEmpty() && name.isEmpty()) return
    val turn = currentTurn()
    val argsStr = d.optJSONObject("arguments")?.toString().orEmpty()
    val label = toolTitle(name)
    // 先按 subCallId 登记工具名，ensureTool 建行时才能取到本次的标签与图标；
    // 晚一步登记会让子行沿用上一个工具的「代码 / 写入」。
    if (name.isNotEmpty()) renderState.setToolName(turn.state, subId, name)
    val row = ensureTool(turn, subId, indent = true)
    if (!done) {
      if (argsStr.isNotEmpty()) {
        turn.toolArgsById[subId] = StringBuilder(argsStr)
        row.prev.text = toolPreview(name, argsStr).ifEmpty { label }
      }
      scrollDown()
      return
    }
    val toolName = turn.toolNamesById[subId] ?: name
    val args = turn.toolArgsById[subId]?.toString().orEmpty().ifEmpty { argsStr }
    val err = d.optBoolean("isError", false)
    val out = textOfContent(d.optJSONArray("content"))
      ?: d.optJSONArray("content")?.optJSONObject(0)?.optString("text", "")
      ?: ""
    renderState.markToolDone(turn.state, subId)
    applyToolResult(
      row, toolName, args, out, diffFromMeta(d.optJSONObject("meta")),
      if (err) out else "", toolTitle(toolName),
      images = toolImageRefs(d.optJSONArray("content")),
    )
    scrollDown()
  }








  // ---- 能力端点：模型 / 命令 / 提问卡 ----

  /** 会话投影里的模型：每条会话各自一份，不随宿主全局默认变。 */
  private fun sessionModelTag(sessionId: String): ModelTag? = shell.sessionRow(sessionId)?.model

  /** 团队开关行：宿主没装团队服务时不画（返回 null），面板只剩模型列表。 */
  private fun teamRow(): NativeInlinePanel.Row? {
    if (!teamAvailable) return null
    return NativeInlinePanel.Row(
      GeneratedStrings.t("智能体团队协作"),
      sub = if (teamEnabled) GeneratedStrings.t("队友可领任务，共享任务板") else GeneratedStrings.t("复杂任务可分给队友并行"),
      toggle = teamEnabled,
    ) { setTeamEnabled(!teamEnabled) }
  }

  /** 读宿主团队开关：可用性与状态一起回来，壳据此决定画不画入口。 */
  private fun loadTeamState() {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    val body = JSONObject().put("action", "team.get").put("sessionId", sessionId)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      // 回包时可能已经切了会话：按 sessionId 对号，不把上一条的状态画到这条上。
      if (!result.optBoolean("ok") || shell.currentSessionId != sessionId) return@post
      teamAvailable = result.optBoolean("available", false)
      teamEnabled = result.optBoolean("enabled", false)
      if (inlinePanel.isOpen()) showModelPanel()
    } }
  }

  /**
   * 团队图标只说一件事：本会话有没有共享任务。
   *
   * 读壳里的 /live 快照而不是 /native/stats——后者只有轮步、token 与上下文，不带
   * 共享任务数。开关「开」但还没派任务不算真用了团队，所以颜色不读 teamEnabled。
   * 图标常驻，有任务上主题色，没有回默认色。
   */
  private fun applyTeamChip() {
    if (!::teamIcon.isInitialized) return
    val sessionId = shell.currentSessionId
    val used = sessionId.isNotEmpty() && shell.teamTaskTotal(sessionId) > 0
    teamIcon.setColor(if (used) palette.clayText else palette.ink2)
    teamIcon.contentDescription = if (used) GeneratedStrings.t("当前会话用了智能体团队") else GeneratedStrings.t("当前会话未用智能体团队")
    teamIcon.visibility = View.VISIBLE
  }

  /**
   * 写团队开关：先按目标状态画，宿主回包再对账。
   * 失败回滚并提示——开关画着「开」而宿主仍是关的，比慢半拍更难查。
   */
  private fun setTeamEnabled(enabled: Boolean) {
    if (teamSaving) return
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    teamSaving = true
    val previous = teamEnabled
    teamEnabled = enabled
    if (inlinePanel.isOpen()) showModelPanel()
    val body = JSONObject()
      .put("action", "team.set").put("sessionId", sessionId).put("enabled", enabled)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      teamSaving = false
      if (!result.optBoolean("ok")) {
        teamEnabled = previous
        if (inlinePanel.isOpen()) showModelPanel()
        val why = result.optJSONObject("error")?.optString("message", "").orEmpty()
        Toast.makeText(
          context,
          if (why.isEmpty()) GeneratedStrings.t("团队开关保存失败") else GeneratedStrings.t("团队开关保存失败：") + why,
          Toast.LENGTH_SHORT,
        ).show()
        return@post
      }
      teamAvailable = result.optBoolean("available", teamAvailable)
      teamEnabled = result.optBoolean("enabled", enabled)
      if (inlinePanel.isOpen()) showModelPanel()
    } }
  }

  /** 进会话先按会话投影显示模型；投影还没到才回退 capabilities 的全局默认。 */
  private fun loadCurrentModel() {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    // 0.2.x 的 models.list.current 是宿主全局默认，切会话时用它会把所有会话显示成同一个模型。
    val picked = sessionPicks[sessionId]
    val tag = if (picked == null) sessionModelTag(sessionId) else null
    if (picked != null) {
      modelProvider = picked.provider
      applyModelLabel(picked.label)
      rememberedAppliedSessionId = sessionId
      return
    }
    if (tag != null && tag.model.isNotEmpty()) {
      modelProvider = tag.provider
      applyModelLabel(tag.model)
      rememberedAppliedSessionId = sessionId
      return
    }
    val body = JSONObject().put("action", "models.list").put("sessionId", sessionId)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (!result.optBoolean("ok")) return@post
      val current = result.optJSONObject("current") ?: return@post
      // 新建会话已按 App 记忆选过模型：0.2.x 的 current 是宿主全局默认，回读会把芯片改回去。
      if (sessionId == rememberedAppliedSessionId) return@post
      modelProvider = current.optString("provider", modelProvider)
      val label = current.optString("model", "")
      if (label.isNotEmpty()) applyModelLabel(label)
    } }
  }

  /** 模型弹层：先用缓存立即显示，后台刷新；按 provider 分组 + 搜索，点一行切 models.select。 */
  private fun openModelSheet() {
    if (readOnlySession) return
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) {
      Toast.makeText(context, GeneratedStrings.t("还没有打开的会话"), Toast.LENGTH_SHORT).show()
      return
    }
    // 1) 先显示缓存（若有）——开 App 首次点开不用等网络。
    val cached = loadModelCache()
    if (cached != null) {
      modelGroupsJson = cached.optJSONArray("groups") ?: JSONArray()
      // 高亮规则在模型行组装时就算进 kwGroup：冷启走缓存也要 adopt，否则要等下次网络回包才上色。
      ModelDecorations.adopt(cached)
      cached.optJSONObject("current")?.let { applyCurrentModel(it) }
      showModelPanel()
    }
    // 2) 后台刷新：缓存超过 TTL 才重取（新鲜直接用缓存），避免每次开 App 都拉。
    val prefs = activity.getSharedPreferences(MODEL_CACHE_PREFS, android.content.Context.MODE_PRIVATE)
    val age = System.currentTimeMillis() - prefs.getLong(MODEL_CACHE_AT, 0L)
    if (cached != null && age < MODEL_CACHE_TTL_MS) return
    val body = JSONObject().put("action", "models.list").put("sessionId", sessionId)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (!result.optBoolean("ok")) {
        if (cached == null) {
          val why = result.optJSONObject("error")?.optString("message", "") ?: ""
          android.util.Log.i("DshPocket", "models.list 失败 " + why)
          Toast.makeText(context, GeneratedStrings.t("模型列表拉取失败"), Toast.LENGTH_SHORT).show()
        }
        return@post
      }
      modelGroupsJson = result.optJSONArray("groups") ?: JSONArray()
      result.optJSONObject("current")?.let { applyCurrentModel(it) }
      saveModelCache(result)
      // 有缓存时面板可能已被用户关掉（点遮罩，或刚选中模型后收起）：只刷新仍开着的面板，
      // 不重新弹开。无缓存时面板还没出现过，回包后才第一次 show。
      if (cached == null) showModelPanel()
      else if (inlinePanel.isOpen()) inlinePanel.updateGroups(buildModelGroups(""))
    } }
  }

  /** 用 current 更新当前模型的高亮信息（provider + name）。 */
  private fun applyCurrentModel(current: JSONObject) {
    if (shell.currentSessionId == rememberedAppliedSessionId) return
    modelProvider = current.optString("provider", modelProvider)
    val cur = current.optString("model", "")
    if (cur.isNotEmpty()) applyModelLabel(cur)
  }

  private fun showModelPanel() {
    inlinePanel.show(modelChip, NativeInlinePanel.PanelConfig(
      "",
      searchHint = GeneratedStrings.t("搜索模型"), groups = buildModelGroups(modelQuery),
      onQueryChanged = { q ->
        modelQuery = q
        inlinePanel.updateGroups(buildModelGroups(q))
      },
      quickSearches = listOf("V4.1", "flash", "free", "hy4"),
      // 团队开关置顶：它是「是否启用」的会话级选择，不跟模型列表一起滚。
      pinnedRow = teamRow(),
      initialQuery = modelQuery,
    ))
  }

  private fun loadModelCache(): JSONObject? = try {
    val prefs = activity.getSharedPreferences(MODEL_CACHE_PREFS, android.content.Context.MODE_PRIVATE)
    val json = prefs.getString(MODEL_CACHE_JSON, null) ?: return null
    JSONObject(json)
  } catch (_: Throwable) { null }

  private fun saveModelCache(result: JSONObject) {
    try {
      val prefs = activity.getSharedPreferences(MODEL_CACHE_PREFS, android.content.Context.MODE_PRIVATE)
      prefs.edit()
        .putString(MODEL_CACHE_JSON, result.toString())
        .putLong(MODEL_CACHE_AT, System.currentTimeMillis())
        .apply()
    } catch (_: Throwable) {}
  }

  /** 把 models.list 的 groups 拍成面板行；query 命中 id 或 name，分组固定。 */
  private fun buildModelGroups(query: String): List<NativeInlinePanel.Group> {
    val sessionId = shell.currentSessionId
    val keyword = query.trim().lowercase(java.util.Locale.ROOT)
    val searchActive = keyword.isNotEmpty()
    val serverId = shell.currentServerId
    val out = ArrayList<NativeInlinePanel.Group>()
    for (i in 0 until modelGroupsJson.length()) {
      val group = modelGroupsJson.optJSONObject(i) ?: continue
      val provider = group.optString("id", "")
      // 分组标题画宿主给的渠道名：id 是机器键（deepseek-account），不给人看。
      val channelName = group.optString("name", "").ifEmpty { provider }
      val models = group.optJSONArray("models") ?: JSONArray()
      val rows = ArrayList<NativeInlinePanel.Row>()
      for (j in 0 until models.length()) {
        val m = models.optJSONObject(j) ?: continue
        val id = m.optString("id", "")
        if (id.isEmpty()) continue
        val name = m.optString("name", id)
        if (keyword.isNotEmpty() && !id.lowercase(java.util.Locale.ROOT).contains(keyword) &&
          !name.lowercase(java.util.Locale.ROOT).contains(keyword)) continue
        val desc = m.optString("description", "")
        // 当前模型高亮必须同时满足：供应商一致 + （id 或 name 一致）。
        // 只按名字匹配会把多个供应商的同名模型一起点亮。
        val sameProvider = modelProvider.isNotEmpty() && provider == modelProvider
        val picked = sameProvider && (id == modelName || name == modelName)
        // 倍率徽章：先取宿主显式字段（badge/multiplier/price/context）；
        // 宿主也常把倍率拼在名字尾部（"Qwen4-Max · x0.40"），这时拆出来当 badge、名字只留主体。
        var badge = m.optString("badge", "").ifEmpty { m.optString("multiplier", "") }
          .ifEmpty { m.optString("price", "") }.ifEmpty { m.optString("context", "") }
        // 促销/状态标签（免费 / 夜间折扣 / 限时免费）：放模型名右侧的 inlineTag，
        // 不并入 badge（badge 是右侧倍率）。
        val tags = m.optJSONArray("tags")
        val tagText = if (tags != null && tags.length() > 0) {
          (0 until tags.length()).mapNotNull { tags.optString(it, "").ifEmpty { null } }
            .joinToString(" ")
        } else ""
        var label = name
        // 倍率拼在名字尾部（"模型名 · x0.11"）时必须拆出来放右侧 badge，
        // 名字只留主体。之前只在 badge 为空时才拆，导致倍率留在名字里、促销标签占右侧——反了。
        val parts = name.split("·")
        if (parts.size >= 2) {
          val tail = parts.last().trim()
          if (tail.matches(Regex("x[0-9]+([.][0-9]+)?", RegexOption.IGNORE_CASE))) {
            badge = tail
            label = parts.dropLast(1).joinToString("·").trim()
          }
        }
        rows.add(NativeInlinePanel.Row(
          label = label,
          // 没有描述就留空：用 provider 硬凑会每行重复「Trae / WorkBuddy」，浪费两行空间。
          sub = desc.ifEmpty { null },
          badge = badge.ifEmpty { null },
          picked = picked,
          inlineTag = tagText.ifEmpty { null },
          // 关键词高亮只给模型行算一次，命令行/技能行不查模型规则，避免复用面板时串色。
          kwGroup = ModelDecorations.groupOf(label),
          // 品牌图标由 models.list 给出（与抽屉会话行同一份 brandOf 推导）；
          // 旧缓存没有这两个字段时留空，面板不画图标而不是画错一个。
          brand = m.optString("brand", "").ifEmpty { null },
          mark = m.optString("mark", "").ifEmpty { null },
        ) { selectModel(sessionId, provider, id, name) })
      }
      if (rows.isNotEmpty()) {
        val credits = group.optString("credits", "")
        val trailing = if (credits.isEmpty()) null else GeneratedStrings.t("积分 {credits}", mapOf("credits" to credits.toString()))
        // 折叠状态按机器 + 渠道记在本机；搜索时临时展开命中组，且不写记忆。
        val foldKey = provider.ifEmpty { channelName }
        val collapsed = if (searchActive || foldKey.isEmpty()) false
          else NativeModelMemory.collapsed(activity, serverId, foldKey)
        val onFold: ((Boolean) -> Unit)? = if (searchActive || foldKey.isEmpty()) null
          else { next -> NativeModelMemory.rememberCollapsed(activity, serverId, foldKey, next) }
        out.add(NativeInlinePanel.Group(channelName, rows, tint = true, trailing = trailing,
          collapsed = collapsed, onToggle = onFold))
      }
    }
    return out
  }

  /** 新建会话沿用这台电脑上次的模型：走既有 models.select，芯片同步更新。 */
  fun applyRememberedModel(serverId: String, sessionId: String) {
    if (readOnlySession) return
    val pick = NativeModelMemory.last(activity, serverId) ?: return
    if (sessionId.isEmpty()) return
    val body = JSONObject().put("action", "models.select").put("sessionId", sessionId)
      .put("provider", pick.provider).put("model", pick.model)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (!result.optBoolean("ok")) {
        val msg = result.optJSONObject("error")?.optString("message", "") ?: ""
        android.util.Log.i("DshPocket", "新建会话沿用上次模型失败 $msg")
        return@post
      }
      if (!session.belongsTo(sessionId)) return@post
      modelProvider = pick.provider
      applyModelLabel(pick.label)
      sessionPicks[sessionId] = pick
      rememberedAppliedSessionId = sessionId
    } }
  }

  private fun selectModel(sessionId: String, provider: String, model: String, label: String) {
    if (readOnlySession) return
    val body = JSONObject().put("action", "models.select").put("sessionId", sessionId)
      .put("provider", provider).put("model", model)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (result.optBoolean("ok")) {
        modelProvider = provider
        applyModelLabel(label)
        val pick = NativeModelMemory.Pick(provider, model, label)
        NativeModelMemory.remember(activity, shell.currentServerId, pick)
        sessionPicks[sessionId] = pick
        // 对齐网页版：选中即收起面板，不弹成功 Toast。失败保留面板让用户改选并提示。
        inlinePanel.dismiss()
      } else {
        val msg = result.optJSONObject("error")?.optString("message", "") ?: ""
        Toast.makeText(context, if (msg.isEmpty()) GeneratedStrings.t("切换失败") else msg, Toast.LENGTH_LONG).show()
      }
    } }
  }

  private fun applyModelLabel(label: String) {
    modelName = label
    // 胶囊第一行供应商（短名），第二行模型名+倍率。
    modelProviderLabel.text = if (modelProvider.isEmpty()) GeneratedStrings.t("供应商") else modelProvider.replace('-', ' ').take(14)
    val short = if (label.length > 18) label.take(17) + "…" else label
    modelLabel.text = short
  }

  /**
   * 找输入框里最后一个可用的斜杠指令：斜杠必须在行首或空白后。
   * 这条约束挡住 URL（http://）与分数（3/4）里的斜杠；搜索词取到下一个空白。
   */
  private fun commandToken(text: String): Pair<Int, String>? {
    var from = text.length
    while (from > 0) {
      val slash = text.lastIndexOf('/', from - 1)
      if (slash < 0) return null
      if (slash == 0 || text[slash - 1].isWhitespace()) {
        var end = slash + 1
        while (end < text.length && !text[end].isWhitespace()) end += 1
        return Pair(slash, text.substring(slash + 1, end))
      }
      from = slash
    }
    return null
  }

  /** 输入框任意位置出现可用斜杠就展开加号面板，把斜杠后的词注入搜索框边打边过滤。 */
  private fun attachSlashWatcher() {
    input.addTextChangedListener(object : android.text.TextWatcher {
      override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
      override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
      override fun afterTextChanged(s: android.text.Editable?) {
        updateSendButton()
        val text = s?.toString() ?: return
        val token = commandToken(text)
        if (token == null) {
          lastCommandQuery = ""
          return
        }
        // 整行去重：insertSlash 补完指令后 watcher 会再跑一次，不能把面板弹回来。
        val key = text.trimEnd()
        if (key == lastCommandQuery) return
        lastCommandQuery = key
        openAttachSheet(token.second)
      }
    })
  }

  // ---- 轮询调度委托给 ChatSessionController，tick 的具体取数经回调留在本页 ----
  private fun startCardPoll() = session.startCardPoll()
  private fun stopCardPoll() = session.stopCardPoll()
  private fun startStatsPoll() = session.startStatsPoll()
  private fun stopStatsPoll() = session.stopStatsPoll()
  private fun startQueuePoll() = session.startQueuePoll()
  private fun stopQueuePoll() = session.stopQueuePoll()


  /**
   * 壳换了目标会话就跟上：抽屉选新会话、冷启动补登最新会话都走这里。
   *
   * 不跟随的话，loadStats 会按新会话取数又被 renderedSessionId 判据丢掉，
   * 底栏永久停在旧会话读数上——用户看到的就是「这些数据不对」。
   */
  private fun syncFromShell(): Boolean = session.syncFromShell()



  private fun pollCards() {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty() || shell.relayPort <= 0) {
      session.pollDone(ChatSessionController.POLL_CARD, sessionId)
      return
    }
    val body = JSONObject().put("action", "question.cards").put("sessionId", sessionId)
    NativeCapabilities.call(shell.relayPort, body) { result ->
      session.pollDone(ChatSessionController.POLL_CARD, sessionId)
      if (!result.optBoolean("ok")) return@call
      val cards = result.optJSONArray("cards") ?: JSONArray()
      post {
        // 回包在工作线程，切会话后旧卡不能画进新会话的 cardHost（审计 K6）。
        if (!session.belongsTo(sessionId)) return@post
        showCards(cards)
      }
    }
  }

  /** 按 rpcId 对齐卡片：新卡加入，消失的移除，重复的保留原视图。 */
  private fun showCards(cards: JSONArray) {
    val alive = LinkedHashSet<String>()
    for (i in 0 until cards.length()) {
      val card = cards.optJSONObject(i) ?: continue
      val rpcId = card.optString("rpcId", "")
      if (rpcId.isEmpty()) continue
      alive.add(rpcId)
      if (shownCards.containsKey(rpcId)) continue
      val view = NativeChatWidgets.questionCard(
        activity, palette, card,
        onSubmit = { answers -> answerCard(rpcId, answers) },
      )
      shownCards[rpcId] = view
      cardHost.addView(view, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 4f) })
    }
    val stale = shownCards.keys.filter { !alive.contains(it) }
    for (id in stale) {
      shownCards.remove(id)?.let { cardHost.removeView(it) }
    }
    cardHost.visibility = if (shownCards.isEmpty()) View.GONE else View.VISIBLE
  }

  /** 一次提交整张卡：每题恰好一条 {id, selected[]}，与宿主 normalizeAnswers 契约一致。 */
  private fun answerCard(rpcId: String, answers: List<Pair<String, List<String>>>) {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    val answersArr = JSONArray()
    for ((qid, values) in answers) {
      answersArr.put(JSONObject().put("id", qid).put("selected", JSONArray(values)))
    }
    val answer = JSONObject().put("answers", answersArr)
    val body = JSONObject().put("action", "question.answer").put("sessionId", sessionId)
      .put("rpcId", rpcId).put("answer", answer)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (result.optBoolean("ok")) {
        shownCards.remove(rpcId)?.let { cardHost.removeView(it) }
        cardHost.visibility = if (shownCards.isEmpty()) View.GONE else View.VISIBLE
      } else {
        val msg = result.optJSONObject("error")?.optString("message", "") ?: ""
        Toast.makeText(context, if (msg.isEmpty()) GeneratedStrings.t("回答失败") else msg, Toast.LENGTH_LONG).show()
      }
    } }
  }

  /** 能力回调在线程池线程上回来，统一切主线程再碰视图。 */
  private fun post(block: () -> Unit) {
    activity.runOnUiThread { block() }
  }

  /**
   * 滚到底：同一帧内只排一次。
   *
   * fullScroll 会触发整棵消息区的测量与布局；200 帧/秒时它自己就够把主线程打满。
   */
  private fun scrollDown() {
    if (!stickToBottom) return
    if (scrollPending) return
    scrollPending = true
    scroll.post {
      scrollPending = false
      // 排队期间用户可能刚上滑，落盘前再确认一次，别把他拽回底部。
      // 再等一帧：新增思考文本这一帧才完成布局，直接 fullScroll 会落在旧底部，
      // 把「正在思考」顶到输入区下面，下一拍又追回来，真机上就是闪烁。
      if (stickToBottom) scroll.post {
        if (stickToBottom) scroll.fullScroll(ScrollView.FOCUS_DOWN)
      }
    }
  }

  /** 跟随状态单一写入口：按钮显隐只由它决定，避免两处各写一次 visibility。 */
  private fun setStick(value: Boolean) {
    if (stickToBottom == value) return
    stickToBottom = value
    toBottomBtn.visibility = if (value) View.GONE else View.VISIBLE
  }

  /**
   * 面板开合时同步回到底部按钮。面板浮在输入栏上方，遮罩盖住消息区，
   * 此时圆形回到底部按钮留在屏幕上会落在面板之外，看着像没关掉的浮标。
   * 面板关闭后恢复跟随状态对应的显隐：用户此前上滑看历史，关面板仍应看到该按钮。
   */
  private fun syncInlineChrome(panelOpen: Boolean) {
    processButton.visibility = if (panelOpen) View.GONE else View.VISIBLE
    if (panelOpen) {
      toBottomBtn.visibility = View.GONE
    } else {
      toBottomBtn.visibility = if (stickToBottom) View.GONE else View.VISIBLE
    }
  }

  /** 点回到底部按钮：先恢复跟随，再整屏跳底。 */
  private fun jumpToBottom() {
    setStick(true)
    scrollDown()
  }

  /**
   * 手动点行后只把这一行带回视口，不做整屏跳转。
   * 整屏跳底会把刚点开行的上下相邻行一起挤出视口，看起来像「其它行消失了」。
   */
  private fun revealRow(row: View) {
    // 展开会撑高行内容，必须等这一帧测量完再定位，否则按旧高度算出的 scrollY 会让
    // 展开部分落在输入框下面。定位到可视区偏上，给展开内容留出向下的空间。
    row.post {
      if (row.parent == null) return@post
      val rowLoc = IntArray(2)
      row.getLocationOnScreen(rowLoc)
      val scrollLoc = IntArray(2)
      scroll.getLocationOnScreen(scrollLoc)
      val topInScroll = rowLoc[1] - scrollLoc[1]
      val target = scroll.scrollY + topInScroll - Theme.dp(activity, 24f)
      // 定点定位：smoothScrollTo 会对整棵 msgRoot 做逐帧 measure，287 轮时单帧超预算弹 ANR。
      scroll.scrollTo(0, if (target < 0) 0 else target)
    }
  }

  /**
   * Top5 行点开的详情弹窗：输入与输出直接复用会话里工具调用的渲染逻辑。
   *
   * 不另写一套解析——会话里怎么高亮命令/JSON/错误，这里就怎么画，避免两处显示不一致。
   */
  private fun showToolDetailDialog(item: RoundTop) {
    val dialog = Dialog(activity).apply {
      setCancelable(true)
      setCanceledOnTouchOutside(true)
    }
    val body = DialogStyle.card(activity).apply {
      setPadding(
        Theme.dp(activity, 20f), Theme.dp(activity, 18f),
        Theme.dp(activity, 20f), Theme.dp(activity, 16f),
      )
    }
    val header = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    val titleBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    titleBox.addView(Theme.text(activity, 16f, palette.ink, Theme.Face.SANS_BOLD).apply {
      text = GeneratedStrings.t("工具调用详情")
    })
    titleBox.addView(Theme.text(activity, 12f, palette.muted).apply {
      text = toolTitle(item.name) + " · " + formatTurnDuration(item.durationMs)
      setPadding(0, Theme.dp(activity, 4f), 0, 0)
    })
    header.addView(titleBox, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    header.addView(Theme.text(activity, 20f, palette.ink2).apply {
      text = "×"
      gravity = Gravity.CENTER
      contentDescription = GeneratedStrings.t("关闭")
      setOnClickListener { dialog.dismiss() }
    }, LinearLayout.LayoutParams(
      Theme.dp(activity, 44f), Theme.dp(activity, 44f),
    ))
    body.addView(header)

    val content = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    fun section(label: String, text: String, error: Boolean = false) {
      content.addView(Theme.text(activity, 11f, palette.muted, Theme.Face.SANS_BOLD).apply {
        this.text = label
        setPadding(0, Theme.dp(activity, 16f), 0, Theme.dp(activity, 6f))
      })
      content.addView(Theme.text(
        activity, 12f, if (error) palette.blocked else palette.ink2, Theme.Face.MONO,
      ).apply {
        this.text = text
        background = Theme.rounded(palette.inset, Theme.dp(activity, 8f).toFloat())
        setPadding(
          Theme.dp(activity, 12f), Theme.dp(activity, 10f),
          Theme.dp(activity, 12f), Theme.dp(activity, 10f),
        )
        setLineSpacing(Theme.dp(activity, 3f).toFloat(), 1.15f)
        setTextIsSelectable(true)
      })
    }
    section(GeneratedStrings.t("输入"), renderToolInput(item.name, item.args).ifEmpty { GeneratedStrings.t("无输入") }.toString())
    val out = if (item.error.isNotEmpty()) GeneratedStrings.t("错误：") + item.error else item.output.ifEmpty { GeneratedStrings.t("无输出") }
    section(GeneratedStrings.t("输出"), renderToolOutput(out).toString(), item.error.isNotEmpty())

    val scroll = ScrollView(activity).apply {
      setFillViewport(true)
      clipToPadding = false
      isVerticalScrollBarEnabled = true
      overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
      addView(content)
    }
    body.addView(scroll, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f,
    ).apply { topMargin = Theme.dp(activity, 12f) })

    dialog.setContentView(body)
    dialog.window?.apply {
      setBackgroundDrawableResource(android.R.color.transparent)
      setGravity(Gravity.CENTER)
      setDimAmount(0.55f)
      addFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND)
      setLayout(
        (resources.displayMetrics.widthPixels * 0.92f).toInt(),
        (resources.displayMetrics.heightPixels * 0.78f).toInt(),
      )
    }
    dialog.show()
  }

  /**
   * 合并落盘：把这一拍攒下的脏标记一次性画出来。
   *
   * SSE 实测每秒 149–207 帧，逐帧解析整段 Markdown 会 ANR（真机 7.6 s 无响应）。
   * 这里按 [FLUSH_INTERVAL_MS] 合并，正文仍是逐字增长，主线程只做 12 次/秒。
   */
  private fun scheduleFlush() {
    if (flushPending) return
    flushPending = true
    postDelayed(flushTick, FLUSH_INTERVAL_MS)
  }

  /** 立刻落盘并取消在途调度：收束、换会话、关页都要用。 */
  private fun flushNow() {
    removeCallbacks(flushTick)
    flushPending = false
    flushLiveTurn()
  }

  private fun flushLiveTurn() {
    val turn = liveTurn ?: return
    // 判定与清标记留在 View；渲染动作委托给 ChatTurnRenderer，两条职责不再混在一个方法里。
    if (turn.answerDirty) {
      turn.answerDirty = false
      turnRenderer.renderAnswer(turn.answerBox, turn.answerText.toString())
    }
    if (turn.thoughtDirty) {
      turn.thoughtDirty = false
      val row = turn.thoughtRow
      if (row != null) {
        val full = turn.thoughtText.toString()
        turn.thoughtRenderedLen = turnRenderer.renderThought(
          row.bodyContainer, row.prev, full, turn.thoughtRenderedLen,
        )
        row.thoughtScroller?.followBottom()
      }
    }
    if (turn.toolDirty) {
      turn.toolDirty = false
      turnRenderer.refreshToolRows(turn.toolRows, turn.toolArgsById, turn.toolNamesById, turn.currentToolName)
      refreshAskCards(turn)
    }
    // 落盘不再滚动：滚动由调用方按场景决定。
  }
}
