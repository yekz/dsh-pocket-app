package com.yekz.dshpocket.native

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Typeface
import android.net.Uri
import android.text.InputType
import android.text.SpannableString
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.Locale

/**
 * 原生聊天页的消息区：只画消息流与输入区，不含顶栏与底栏。
 *
 * 顶栏（TopBarView）与底栏（FootBarView）由 NativeShell 持有，本 View 只填二者之间的剩余空间；
 * 根布局高度自适应父容器给多少就画多少，不设状态栏 padding、不复制设计稿标题。
 *
 * 一轮 = 一条用户消息 + 紧随其后的思考 / 工具 / 正文。每轮是一个独立 [Turn]，
 * 新轮不清空旧轮；折叠三态 live（进行中，只留活动行）/ folded（结束，只留统计页眉）/ open（点开）。
 *
 * 数据面两条：进会话先 GET /__dsh-pocket/native/history 拉已落盘轮次，
 * 再连 LineRelay 回环口的 /__dsh-pocket/native/stream 收实时帧。
 */
class NativeChatView(private val activity: Activity, private val shell: ShellActions) : FrameLayout(activity) {

  companion object {
    /** 消息区左右留白：设计稿 .msg-list 的 14px。 */
    private const val MSG_PAD_H_DP = 14f
    /** 发送键直径：设计稿 .send-btn 的 34px 圆钮。 */
    private const val SEND_BTN_DP = 34f
    /** 输入区小圆钮直径：设计稿 .round-btn / .tool-btn 的 32px。 */
    private const val SMALL_BTN_DP = 32f
    /** 活动行图标边长。 */
    private const val ROW_ICON_DP = 15f
    /** 一条消息最多几张图：与 lib/native/send.mjs 的 MAX_IMAGES 对齐。 */
    private const val MAX_ATTACHMENTS = 4
    /** 单图 base64 上限：与 lib/native/send.mjs 的 MAX_IMAGE_BASE64_CHARS 对齐。 */
    private const val MAX_IMAGE_BASE64_CHARS = 4 * 1024 * 1024
  }

  private val palette = Theme.palette(activity)
  private val streamClient: NativeStreamClient

  private val scroll: ScrollView
  private val msgRoot: LinearLayout
  private val input: EditText
  private val sendBtn: FrameLayout
  private val sendIcon: View
  private val stopIcon: View
  private val modelChip: LinearLayout
  private val modelLabel: TextView
  private val stateLine: TextView
  private val composerMeta: TextView
  /** 提问卡与能力弹层：模型列表、斜杠命令共用一套底部弹层。 */
  private val sheet = NativeSheet(activity, palette)
  /** 待发图片：发送前先攒在这里，发送时拼成 content part。 */
  private val attachments = ArrayList<Attachment>()
  private lateinit var attachStrip: LinearLayout
  /**
   * 附件选择走 ActivityResultRegistry 的原始注册口，而不是 registerForActivityResult。
   * 壳在日夜切换与绑定兜底时会重建整个 NativeChatView（onResume 之后），
   * 那个 API 要求「STARTED 之前注册」，重建时就抛 IllegalStateException 直接崩。
   */
  private val pickerRegistry = (activity as? androidx.activity.ComponentActivity)?.activityResultRegistry
  private val photoPickKey = "native-chat-photo-" + System.identityHashCode(this)
  private val filePickKey = "native-chat-file-" + System.identityHashCode(this)
  private val pickPhoto = pickerRegistry?.register(
    photoPickKey, androidx.activity.result.contract.ActivityResultContracts.GetContent(),
  ) { uri: Uri? -> onPicked(uri) }
  private val pickFile = pickerRegistry?.register(
    filePickKey, androidx.activity.result.contract.ActivityResultContracts.OpenDocument(),
  ) { uri: Uri? -> onPicked(uri) }
  private val attachMaxPixel = 1600
  private val cardHost: LinearLayout
  /** 已挂出的提问卡：rpcId → 视图，回答或卡片消失后移除。 */
  private val shownCards = LinkedHashMap<String, View>()
  private var cardPoll: Runnable? = null
  private var lastCommandQuery = ""
  /** 当前模型（能力端点的 current）：provider + model，用于 chip 文案与高亮。 */
  private var modelProvider = ""
  private var modelName = ""

  /** 一张待发图片：文件名 + MIME + 裸 base64。宿主 session.prompt 只认内联 base64。 */
  private data class Attachment(val name: String, val mimeType: String, val base64: String)

  /** 一条活动行：图标 + 两字标签 + 预览 + 右侧时长，明细在下方可展开区。 */
  private inner class Row(
    val kind: String,
    val rowView: LinearLayout,
    val label: TextView,
    val prev: TextView,
    val dur: TextView,
    val detail: LinearLayout,
  ) {
    var startedAt: Long = System.currentTimeMillis()
    var streaming: Boolean = true
    var ioIn: TextView? = null
    var ioOut: TextView? = null
    var body: TextView? = null
  }

  /** 一轮：统计页眉 + 活动行区 + 正文 + 进行中一行。 */
  private inner class Turn {
    val block = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    val foldRow = LinearLayout(activity)
    val foldText: TextView
    val rowsBox = LinearLayout(activity)
    val answerView: TextView
    val liveRow = LinearLayout(activity)
    val liveText: TextView
    val rows = mutableListOf<Row>()
    /** 历史轮次先只记原始 block，点开才建行：158 轮累计上千行会把主线程卡到 ANR。 */
    val pendingRows = ArrayList<JSONObject>()
    var thoughtCount = 0
    var toolCount = 0
    var mode = "live"
    val thoughtText = StringBuilder()
    val answerText = StringBuilder()
    val toolArgs = StringBuilder()
    var thoughtRow: Row? = null
    var toolRow: Row? = null
    var thoughtFromChunks = false
    var answerFromChunks = false
    var currentToolName = ""
    var lastUsage: JSONObject? = null
    var startedAt = System.currentTimeMillis()

    init {
      block.setPadding(0, 0, 0, Theme.dp(activity, 4f))
      foldText = Theme.text(activity, 13.5f, palette.muted)
      val chev = Glyphs.ChevronDown(activity, palette.muted, 12f)
      foldRow.apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = Theme.dp(activity, 28f)
        addView(foldText, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        addView(chev, LinearLayout.LayoutParams(Theme.dp(activity, 12f), Theme.dp(activity, 12f)))
      }
      answerView = Theme.text(activity, 14.5f, palette.ink).apply { visibility = View.GONE }
      val pulse = Glyphs.Pulse(activity, palette.pulse, 6f, true)
      liveText = Theme.text(activity, 13.5f, palette.muted).apply { text = "" }
      liveRow.apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        visibility = View.GONE
        addView(pulse, LinearLayout.LayoutParams(Theme.dp(activity, 6f), Theme.dp(activity, 6f)))
        addView(liveText, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { marginStart = Theme.dp(activity, 6f) })
      }
      block.addView(foldRow)
      block.addView(rowsBox)
      block.addView(answerView, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 4f) })
      block.addView(liveRow, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 4f) })
      foldRow.setOnClickListener { setFold(this, if (mode == "open") "folded" else "open") }
    }
  }

  private var liveTurn: Turn? = null
  private var firstFrameMs = 0L
  private var lastFrameMs = 0L
  private var busy = false
  private var historyLoaded = false
  /** 当前画面属于哪条会话：换会话要整块重画，实时帧也只认这条。 */
  private var renderedSessionId = ""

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
      setPadding(Theme.dp(activity, MSG_PAD_H_DP), 0, Theme.dp(activity, MSG_PAD_H_DP), Theme.dp(activity, 6f))
    }
    scroll.addView(msgRoot, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

    // 提问卡挂在输入区上方：跟着输入区走，翻历史时不被滚走。
    cardHost = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      visibility = View.GONE
      setPadding(Theme.dp(activity, MSG_PAD_H_DP), 0, Theme.dp(activity, MSG_PAD_H_DP), Theme.dp(activity, 4f))
    }
    root.addView(cardHost, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))

    // 输入区：设计稿 composer-box（圆角 18dp）+ 底部一排圆钮 + 统计行。
    val composer = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(palette.paper)
      setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 2f), Theme.dp(activity, 10f), Theme.dp(activity, 2f))
    }
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      background = Theme.rounded(palette.surface2, Theme.dp(activity, 18f).toFloat())
      setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 8f), Theme.dp(activity, 10f), Theme.dp(activity, 5f))
    }
    input = EditText(activity).apply {
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
      minHeight = Theme.dp(activity, 44f)
      maxLines = 5
      setTextSize(14.5f)
      setTextColor(palette.ink)
      setHint("发消息或创建任务")
      setHintTextColor(palette.muted)
      background = null
      gravity = Gravity.TOP
      setPadding(0, 0, 0, 0)
    }

    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    bar.addView(roundButton(Glyphs.Plus(activity, palette.ink2, 17f), "添加附件") { openAttachSheet() })
    bar.addView(roundButton(Glyphs.Shield(activity, palette.ink2, 16f), "权限") {
      Toast.makeText(context, "权限设置待接入", Toast.LENGTH_SHORT).show()
    }, LinearLayout.LayoutParams(
      Theme.dp(activity, SMALL_BTN_DP), Theme.dp(activity, SMALL_BTN_DP),
    ).apply { marginStart = Theme.dp(activity, 6f) })
    bar.addView(View(activity), LinearLayout.LayoutParams(0, 1, 1f))

    // 模型 chip：宿主 Bootstrap 没有模型名，显示「模型」占位，不编造具体 id。
    modelChip = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = Theme.dp(activity, 32f)
      background = Theme.rounded(palette.current, Theme.dp(activity, 16f).toFloat())
      setPadding(Theme.dp(activity, 10f), 0, Theme.dp(activity, 8f), 0)
      modelLabel = Theme.text(activity, 13.5f, palette.ink2).apply { text = "模型" }
      addView(modelLabel)
      addView(Glyphs.ChevronDown(activity, palette.muted, 11f), LinearLayout.LayoutParams(
        Theme.dp(activity, 11f), Theme.dp(activity, 11f),
      ).apply { marginStart = Theme.dp(activity, 4f) })
      setOnClickListener { openModelSheet() }
    }
    bar.addView(modelChip)

    sendIcon = Glyphs.Send(activity, palette.paper, 17f)
    stopIcon = Glyphs.Stop(activity, palette.paper, 12f).apply { visibility = View.GONE }
    val sendInner = FrameLayout(activity).apply {
      addView(sendIcon, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
      ))
      addView(stopIcon, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
      ))
    }
    sendBtn = FrameLayout(activity).apply {
      background = Theme.rounded(palette.clay, Theme.dp(activity, SEND_BTN_DP / 2f).toFloat())
      addView(sendInner, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
      ))
      setOnClickListener { if (busy) abort() else send() }
    }
    bar.addView(sendBtn, LinearLayout.LayoutParams(
      Theme.dp(activity, SEND_BTN_DP), Theme.dp(activity, SEND_BTN_DP),
    ).apply { marginStart = Theme.dp(activity, 6f) })

    // 附件条：已选图片以小 chip 横排显示，点 chip 移除；没有附件时整条 GONE，不占高度。
    attachStrip = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      visibility = View.GONE
    }
    val attachScroller = android.widget.HorizontalScrollView(activity).apply {
      isHorizontalScrollBarEnabled = false
      addView(attachStrip)
    }
    box.addView(attachScroller, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = Theme.dp(activity, 6f) })
    box.addView(input, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    box.addView(bar, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = Theme.dp(activity, 4f) })
    composer.addView(box, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))

    stateLine = Theme.text(activity, 10.5f, palette.muted).apply { visibility = View.GONE }
    composerMeta = Theme.text(activity, 11.5f, palette.muted).apply {
      gravity = Gravity.CENTER
      text = "等待响应"
      setPadding(0, Theme.dp(activity, 4f), 0, 0)
    }
    composer.addView(stateLine, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = Theme.dp(activity, 4f) })
    composer.addView(composerMeta, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    root.addView(composer, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))

    attachSlashWatcher()

    streamClient = NativeStreamClient(
      onFrame = { _, data, _ -> onFrame(data) },
      onState = { s, detail -> onState(s, detail) },
    )
  }

  /** 圆形小钮：32dp 圆底 + 居中图标，点按区不小于 44dp 的外接方块。 */
  private fun roundButton(icon: View, name: String, onClick: () -> Unit): FrameLayout =
    FrameLayout(activity).apply {
      background = Theme.rounded(palette.current, Theme.dp(activity, SMALL_BTN_DP / 2f).toFloat())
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

  /**
   * 中继端口未就绪时的自愈轮询。
   *
   * 冷启动时壳先叫人打开聊天页，而中继端口要等 NavTarget 落地才有值。
   * 早先这里只是记一句「本机中继未就绪」就返回，之后没人再叫，页面就一直空着。
   */
  private val connectRetry = object : Runnable {
    override fun run() {
      if (!open) return
      if (shell.relayPort > 0) connect() else postDelayed(this, 700L)
    }
  }

  /** 壳在拿到中继端口后调：先起流，再补历史与提问卡轮询。 */
  fun connect() {
    if (shell.relayPort <= 0) {
      state("等待本机中继…")
      removeCallbacks(connectRetry)
      postDelayed(connectRetry, 700L)
      return
    }
    removeCallbacks(connectRetry)
    // 先起流再拉历史：fetchHistory 用的是 start() 里才写进去的端口，
    // 顺序反了第一次请求拿到的端口是 0，回调 null 之后没人再补。
    streamClient.start(shell.relayPort)
    loadHistory()
    startCardPoll()
  }

  fun close() {
    open = false
    removeCallbacks(connectRetry)
    visibility = View.GONE
    shell.currentWebView()?.visibility = View.VISIBLE
    streamClient.stop()
    stopCardPoll()
    sheet.dismiss()
  }

  /**
   * 壳选中一条会话后调：显示本页并把画面切到那条会话。
   *
   * 换会话（含冷启动首次进来）必须先清空上一轮的画面与游标：历史只在进会话时拉一次，
   * 不清的话新会话会叠着上一条的消息，实时帧也会按旧游标续不上。
   */
  fun show() {

    val target = shell.currentSessionId
    if (target.isNotEmpty() && target != renderedSessionId) {
      renderedSessionId = target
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
  }

  /** 换会话：清消息区与所有轮次状态，重新拉历史、重连流。 */
  private fun resetForSession() {
    streamClient.stop()
    stopCardPoll()
    sheet.dismiss()
    msgRoot.removeAllViews()
    liveTurn = null
    historyLoaded = false
    firstFrameMs = 0L
    lastFrameMs = 0L
    setBusy(false)
    state("")
    composerMeta.text = "等待响应"
  }

  private fun state(text: String) {
    stateLine.text = text
    stateLine.visibility = if (text.isEmpty()) View.GONE else View.VISIBLE
  }

  private fun onState(s: NativeStreamClient.State, detail: String) {
    state(when (s) {
      NativeStreamClient.State.CONNECTING -> "正在连接…"
      NativeStreamClient.State.CONNECTED -> {
        // 首连成功补一次历史：连接之前那次可能吃 503（中继目标还没落地）。
        loadHistory()
        ""
      }
      NativeStreamClient.State.CLOSED -> "连接已关闭"
      NativeStreamClient.State.ERROR -> "连接失败：" + detail
    })
  }

  // ---- 历史 ----

  /** 进会话先拉已落盘轮次：重进会话时屏幕上不能只有新消息。 */
  private fun loadHistory() {
    if (historyLoaded) return
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    historyLoaded = true
    streamClient.fetchHistory(sessionId) { turns ->
      if (turns == null) {
        historyLoaded = false
        return@fetchHistory
      }
      renderHistory(turns)
    }
  }

  private fun renderHistory(turns: JSONArray) {
    msgRoot.removeAllViews()
    liveTurn = null
    for (i in 0 until turns.length()) {
      val turn = turns.optJSONObject(i) ?: continue
      if (turn.optString("role") == "user") {
        addUser(turn.optString("text"))
        continue
      }
      val block = newTurn()
      val blocks = turn.optJSONArray("blocks") ?: JSONArray()
      for (j in 0 until blocks.length()) {
        val b = blocks.optJSONObject(j) ?: continue
        when (b.optString("kind")) {
          "text" -> block.answerText.append(b.optString("text"))
          "thought" -> {
            block.thoughtCount += 1
            block.pendingRows.add(b)
          }
          else -> {
            block.toolCount += 1
            block.pendingRows.add(b)
          }
        }
      }
      // 历史正文常以空行开头（分块之间留白），原样灌进去会在气泡上方留一大片空。
      val answer = block.answerText.toString().trim()
      if (answer.isNotEmpty()) {
        block.answerView.text = Markdown.render(activity, palette, answer)
        block.answerView.visibility = View.VISIBLE
      }
      refreshFold(block)
      // 历史轮次是已完成态：只留统计页眉。
      setFold(block, "folded")
      liveTurn = null
    }
    scrollDown()
  }

  // ---- 轮次 ----

  private fun newTurn(): Turn {
    val turn = Turn()
    liveTurn = turn
    msgRoot.addView(turn.block, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = Theme.dp(activity, 6f) })
    refreshFold(turn)
    setFold(turn, "live")
    return turn
  }

  /** 折叠三态：进行中只留活动行，结束态只留页眉，点页眉展开成两者并存。 */
  private fun setFold(turn: Turn, mode: String) {
    turn.mode = mode
    when (mode) {
      "live" -> {
        turn.foldRow.visibility = View.GONE
        turn.rowsBox.visibility = View.VISIBLE
      }
      "folded" -> {
        turn.foldRow.visibility = View.VISIBLE
        turn.rowsBox.visibility = View.GONE
      }
      "open" -> {
        materialize(turn)
        turn.foldRow.visibility = View.VISIBLE
        turn.rowsBox.visibility = View.VISIBLE
      }
    }
    refreshFold(turn)
  }

  /** 点开历史轮次时才把 block 建成活动行；折叠态只留页眉，不占视图也不耗布局。 */
  private fun materialize(turn: Turn) {
    if (turn.pendingRows.isEmpty()) return
    val list = ArrayList(turn.pendingRows)
    turn.pendingRows.clear()
    for (b in list) {
      val kind = b.optString("kind")
      if (kind == "thought") {
        val row = addRow(turn, "thought", firstSentence(b.optString("text")))
        row.body?.text = b.optString("text")
        finishRow(row)
      } else {
        val name = b.optString("name")
        val preview = name.ifEmpty { previewOf(b.optString("text")) }.ifEmpty { "调用" }
        finishRow(addRow(turn, kind, preview))
      }
    }
    refreshFold(turn)
  }

  private fun refreshFold(turn: Turn) {
    turn.foldText.text = "进行了 " + turn.thoughtCount + " 次思考，" + turn.toolCount + " 次工具调用"
  }

  // ---- 帧分派 ----

  private fun onFrame(data: String) {
    val frame = runCatching { JSONObject(data) }.getOrNull() ?: return
    // 流是全宿主共享的：别的会话的帧不能画进这一屏（否则切走的那条还在往下长）。
    val frameSession = frame.optString("sessionId", "")
    if (frameSession.isNotEmpty() && renderedSessionId.isNotEmpty() && frameSession != renderedSessionId) return
    noteTime(frame.optLong("time", 0L))
    when (frame.optString("type")) {
      "session/event" -> {
        val ev = frame.optJSONObject("event") ?: return
        noteTime(ev.optLong("time", 0L))
        when (ev.optString("type")) {
          "assistant/message" -> handleAssistant(ev.optJSONObject("data"))
          "tool/result" -> handleToolResult(ev.optJSONObject("data"))
          "agent/assistant-stream" -> handleChunkData(ev.optJSONObject("data"))
          "turn/end" -> finishTurn()
          else -> handleStepEvent(ev)
        }
      }
      "agent/assistant-stream" -> handleChunkData(frame.optJSONObject("data"))
    }
  }

  private fun noteTime(t: Long) {
    if (t <= 0L) return
    if (firstFrameMs == 0L) firstFrameMs = t
    lastFrameMs = maxOf(lastFrameMs, t)
  }

  private fun currentTurn(): Turn = liveTurn ?: newTurn()

  /** assistant/message：usage 出统计，stream[] 在没有实时 chunk 时补正文与思考摘要。 */
  private fun handleAssistant(data: JSONObject?) {
    val d = data ?: return
    val turn = currentTurn()
    d.optJSONObject("usage")?.let {
      turn.lastUsage = it
      updateMeta(turn)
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

  /** chunk 分派：正文 / 思考逐字追加，工具参数逐字入参，block-end 收束当前块。 */
  private fun handleChunkData(data: JSONObject?) {
    val d = data ?: return
    if (d.optString("type") != "chunk") return
    val chunk = d.optJSONObject("chunk") ?: return
    val turn = currentTurn()
    when (chunk.optString("type")) {
      "text-delta" -> {
        val text = chunk.optString("text")
        if (text.isNotEmpty()) {
          turn.answerFromChunks = true
          appendAnswer(turn, text, showLive = true)
        }
      }
      "reasoning-delta" -> {
        val text = chunk.optString("text")
        if (text.isNotEmpty()) {
          turn.thoughtFromChunks = true
          appendThought(turn, text)
          live(turn, "深度求索中")
        }
      }
      "tool-call-delta" -> {
        val name = chunk.optString("name")
        if (name.isNotEmpty()) turn.currentToolName = name
        val delta = chunk.optString("argumentsDelta", chunk.optString("text", ""))
        if (delta.isNotEmpty()) {
          ensureTool(turn)
          turn.toolArgs.append(delta)
          refreshTool(turn)
        }
      }
      "block-end" -> finishBlocks(turn)
    }
  }

  /** 落盘后的 tool/result：出结果，带 diff 时同时标增删行数。 */
  private fun handleToolResult(data: JSONObject?) {
    val d = data ?: return
    val turn = currentTurn()
    val message = d.optJSONObject("message")
    val name = message?.optString("name") ?: ""
    val error = d.optString("error", "")
    val diff = d.optJSONObject("meta")?.optString("diff") ?: ""
    val kind = kindFromToolName(name)

    val row = turn.toolRow ?: run {
      val created = addRow(turn, kind, name.ifEmpty { "调用" })
      turn.toolCount += 1
      refreshFold(turn)
      created
    }
    if (name.isNotEmpty()) turn.currentToolName = name
    row.ioIn?.text = turn.toolArgs.toString().ifEmpty { "{}" }
    row.ioOut?.text = when {
      error.isNotEmpty() -> "错误：" + error
      diff.isNotEmpty() -> diff
      else -> message?.optString("content", "") ?: ""
    }.ifEmpty { "{ }" }
    finishRow(row)
    if (diff.isNotEmpty()) setDiff(row.dur, diff)
    turn.toolRow = null
    turn.toolArgs.setLength(0)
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
    if (normalizeKind(t) == "thought") turn.thoughtCount += 1 else turn.toolCount += 1
    refreshFold(turn)
    finishRow(row)
    scrollDown()
  }

  // ---- 活动行 ----

  private fun addRow(turn: Turn, kind: String, preview: String): Row {
    val label = when (kind) {
      "thought" -> "思考"
      "edit" -> "编辑"
      "read" -> "读取"
      "code" -> "代码"
      else -> "工具"
    }
    val icon: View = when (kind) {
      "thought" -> Glyphs.Brain(activity, palette.clayText, ROW_ICON_DP)
      "edit" -> Glyphs.Pencil(activity, palette.ink2, ROW_ICON_DP)
      "read" -> Glyphs.File(activity, palette.ink2, ROW_ICON_DP)
      "code" -> Glyphs.Code(activity, palette.ink2, ROW_ICON_DP)
      else -> Glyphs.Tool(activity, palette.ink2, ROW_ICON_DP)
    }
    val labelColor = if (kind == "thought") palette.clayText else palette.ink2

    val rowView = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = Theme.dp(activity, 28f)
      setPadding(0, Theme.dp(activity, 4f), 0, Theme.dp(activity, 4f))
    }
    rowView.addView(icon, LinearLayout.LayoutParams(
      Theme.dp(activity, ROW_ICON_DP), Theme.dp(activity, ROW_ICON_DP),
    ))
    val labelView = Theme.text(activity, 13.5f, labelColor, kind == "thought").apply { text = label }
    rowView.addView(labelView, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { marginStart = Theme.dp(activity, 6f) })
    val prev = Theme.text(activity, 13.5f, palette.muted).apply {
      text = preview
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    rowView.addView(prev, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
      marginStart = Theme.dp(activity, 6f)
    })
    val dur = Theme.text(activity, 10.5f, palette.muted).apply { gravity = Gravity.END }
    rowView.addView(dur, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { marginStart = Theme.dp(activity, 6f) })

    val detail = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      visibility = View.GONE
      setPadding(Theme.dp(activity, 21f), 0, 0, Theme.dp(activity, 6f))
    }
    val row = Row(kind, rowView, labelView, prev, dur, detail)
    rowView.setOnClickListener {
      detail.visibility = if (detail.visibility == View.VISIBLE) View.GONE else View.VISIBLE
    }
    turn.rowsBox.addView(rowView, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    turn.rowsBox.addView(detail, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    turn.rows.add(row)
    return row
  }

  /** 单行收束：完成后明细自动收起，只留一行预览与时长。 */
  private fun finishRow(row: Row) {
    row.streaming = false
    row.detail.visibility = View.GONE
    row.dur.text = duration(row.startedAt)
  }

  private fun ensureThought(turn: Turn): Row {
    turn.thoughtRow?.let { return it }
    val row = addRow(turn, "thought", "")
    val body = Theme.text(activity, 14f, palette.clay, Theme.Face.SERIF)
    body.typeface = Typeface.create("serif", Typeface.NORMAL)
    row.detail.addView(body, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    row.body = body
    turn.thoughtRow = row
    turn.thoughtCount += 1
    refreshFold(turn)
    return row
  }

  private fun appendThought(turn: Turn, text: String) {
    turn.thoughtText.append(text)
    val row = ensureThought(turn)
    row.body?.text = turn.thoughtText.toString()
    row.prev.text = firstSentence(turn.thoughtText.toString())
    scrollDown()
  }

  private fun ensureTool(turn: Turn): Row {
    turn.toolRow?.let { return it }
    // 前面已经有「工具」标签，预览再写「工具调用」就成了「工具 工具调用」。
    val row = addRow(turn, "tool", turn.currentToolName.ifEmpty { "调用" })
    row.ioIn = addIoBlock(row.detail, "输入")
    row.ioOut = addIoBlock(row.detail, "输出")
    turn.toolRow = row
    turn.toolCount += 1
    refreshFold(turn)
    return row
  }

  private fun addIoBlock(parent: LinearLayout, label: String): TextView {
    parent.addView(Theme.text(activity, 10.5f, palette.muted).apply { text = label })
    val value = Theme.text(activity, 11.5f, palette.ink2, Theme.Face.MONO).apply {
      background = Theme.rounded(palette.current, Theme.dp(activity, 6f).toFloat())
      setPadding(Theme.dp(activity, 7f), Theme.dp(activity, 5f), Theme.dp(activity, 7f), Theme.dp(activity, 5f))
    }
    parent.addView(value, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = Theme.dp(activity, 2f) })
    return value
  }

  private fun refreshTool(turn: Turn) {
    val row = turn.toolRow ?: return
    row.ioIn?.text = turn.toolArgs.toString().ifEmpty { "{}" }
    row.prev.text = (if (turn.currentToolName.isEmpty()) "工具调用" else turn.currentToolName) +
      " · " + turn.toolArgs.toString().take(16)
    scrollDown()
  }

  private fun finishBlocks(turn: Turn) {
    foldThought(turn)
    turn.toolRow?.let { row ->
      finishRow(row)
      turn.toolRow = null
      turn.toolArgs.setLength(0)
    }
    turn.liveRow.visibility = View.GONE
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
    turn.answerText.append(text)
    turn.answerView.text = Markdown.render(activity, palette, turn.answerText.toString().trimStart())
    turn.answerView.visibility = View.VISIBLE
    if (showLive) live(turn, "深度求索中") else turn.liveRow.visibility = View.GONE
    scrollDown()
  }

  private fun live(turn: Turn, label: String) {
    turn.liveText.text = label
    turn.liveRow.visibility = View.VISIBLE
  }

  /** turn/end：本轮结束，收成统计页眉。 */
  private fun finishTurn() {
    val turn = liveTurn ?: return
    finishBlocks(turn)
    turn.liveRow.visibility = View.GONE
    setFold(turn, "folded")
    setBusy(false)
    scrollDown()
  }

  private fun addUser(text: String, attachNames: List<String> = emptyList()) {
    if (text.isBlank() && attachNames.isEmpty()) return
    val wrap = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.END
    }
    if (text.isNotBlank()) {
      val bubble = Theme.text(activity, 14.5f, palette.ink).apply {
        this.text = text
        background = Theme.rounded(palette.current, Theme.dp(activity, 16f).toFloat())
        setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 6f), Theme.dp(activity, 12f), Theme.dp(activity, 6f))
        maxWidth = (context.resources.displayMetrics.widthPixels * 0.74f).toInt()
      }
      wrap.addView(bubble)
    }
    // 图片附件单独一行小字：气泡里塞文件名会让正文读起来像乱码。
    if (attachNames.isNotEmpty()) {
      wrap.addView(Theme.text(activity, 10.5f, palette.muted).apply {
        this.text = "图片：" + attachNames.joinToString("、")
        setPadding(Theme.dp(activity, 4f), Theme.dp(activity, 3f), Theme.dp(activity, 2f), 0)
      })
    }
    // 当前一轮永远在最后：用户消息插到它前面，新轮再追加到末尾。
    val index = if (liveTurn != null) msgRoot.childCount - 1 else msgRoot.childCount
    msgRoot.addView(wrap, index, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = Theme.dp(activity, 6f) })
    scrollDown()
  }

  private fun send() {
    val text = input.text.toString().trim()
    if (text.isEmpty() && attachments.isEmpty()) return
    // 附件先快照成 parts 再清空界面：发送是异步的，清空后不能再读 attachments。
    val parts = JSONArray()
    val names = ArrayList<String>()
    for (a in attachments) {
      parts.put(JSONObject()
        .put("type", "image")
        .put("mediaType", a.mimeType)
        .put("data", a.base64)
        .put("name", a.name))
      names.add(a.name)
    }
    addUser(text, names)
    input.setText("")
    clearAttachments()
    newTurn()
    setBusy(true)
    live(liveTurn!!, "深度求索中")
    streamClient.sendMessage(shell.currentSessionId, text, parts) { ok, error ->
      if (!ok) {
        setBusy(false)
        Toast.makeText(context, "发送失败：" + error, Toast.LENGTH_SHORT).show()
      }
    }
  }

  // ---- 附件：相册 / 文件选择与图片压缩 ----

  /** 加号菜单：两条来源分开列，都是图片。 */
  private fun openAttachSheet() {
    val rows = ArrayList<NativeSheet.Item>()
    rows.add(NativeSheet.Item("从相册选图片", "png / jpg，发送前压到 1600px 以内") {
      val launcher = pickPhoto
      if (launcher == null) toastNoPicker() else launcher.launch("image/*")
    })
    rows.add(NativeSheet.Item("从文件选图片", "支持 png / jpg / webp") {
      val launcher = pickFile
      if (launcher == null) toastNoPicker() else launcher.launch(arrayOf("image/*"))
    })
    if (attachments.isNotEmpty()) {
      rows.add(NativeSheet.Item("清空已选图片", attachments.size.toString() + " 张") { clearAttachments() })
    }
    sheet.show(this, "添加附件", rows)
  }

  private fun toastNoPicker() {
    Toast.makeText(context, "当前系统不支持选择图片", Toast.LENGTH_SHORT).show()
  }

  /** 选完回调：读取与压缩都在后台线程，主线程只更新附件条。 */
  private fun onPicked(uri: Uri?) {
    if (uri == null) return
    if (attachments.size >= MAX_ATTACHMENTS) {
      Toast.makeText(context, "一条消息最多 " + MAX_ATTACHMENTS + " 张图片", Toast.LENGTH_SHORT).show()
      return
    }
    Thread({
      val attachment = runCatching { readImage(uri) }.getOrNull()
      post {
        if (attachment == null) {
          Toast.makeText(context, "图片读取失败", Toast.LENGTH_SHORT).show()
        } else {
          attachments.add(attachment)
          renderAttachStrip()
        }
      }
    }, "native-attach").apply { isDaemon = true; start() }
  }

  /**
   * 读一张图片并压成 base64。
   *
   * 宿主 session.prompt 只收内联 base64（lib/agui.mjs:278-282），一张 8 MB 原图 base64 后
   * 超过 lib/native/send.mjs 的 4 MB 上限会被回 413，所以这里先按最长边采样，
   * 再按体积回退更小尺寸与更低画质，直到落进上限。
   */
  private fun readImage(uri: Uri): Attachment? {
    val resolver = activity.contentResolver
    val mime = (resolver.getType(uri) ?: "").ifEmpty { "image/png" }
    if (!mime.startsWith("image/")) return null
    val bytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: return null
    val name = displayName(uri).ifEmpty { "图片" }.take(60)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    var longest = maxOf(bounds.outWidth, bounds.outHeight)
    if (longest <= 0) return null
    var sample = 1
    while (longest / (sample * 2) >= attachMaxPixel) sample *= 2
    var bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
      ?: return null
    var maxPx = attachMaxPixel
    while (true) {
      val scaled = scaleDown(bitmap, maxPx)
      val png = mime == "image/png"
      val payload = encode(scaled, if (png) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG, if (png) 100 else 88)
      val base64 = Base64.encodeToString(payload, Base64.NO_WRAP)
      if (base64.length <= MAX_IMAGE_BASE64_CHARS || maxPx <= 480) {
        if (scaled !== bitmap) scaled.recycle()
        return if (base64.length <= MAX_IMAGE_BASE64_CHARS) {
          Attachment(name, if (png) "image/png" else "image/jpeg", base64)
        } else {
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

  private fun clearAttachments() {
    attachments.clear()
    renderAttachStrip()
  }

  /** 附件条：每张图一个小 chip，带文件名与 ×，点一下移除。 */
  private fun renderAttachStrip() {
    attachStrip.removeAllViews()
    attachStrip.visibility = if (attachments.isEmpty()) View.GONE else View.VISIBLE
    for (index in attachments.indices) {
      val attachment = attachments[index]
      val chip = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = Theme.dp(activity, 30f)
        background = Theme.rounded(palette.current, Theme.dp(activity, 15f).toFloat())
        setPadding(Theme.dp(activity, 10f), 0, Theme.dp(activity, 8f), 0)
        contentDescription = "移除附件 " + attachment.name
        addView(Theme.text(activity, 11.5f, palette.ink2).apply {
          text = if (attachment.name.length > 14) attachment.name.take(13) + "…" else attachment.name
        })
        addView(Theme.text(activity, 11.5f, palette.muted).apply { text = "  ×" })
        setOnClickListener {
          attachments.removeAt(index)
          renderAttachStrip()
        }
      }
      attachStrip.addView(chip, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { marginEnd = Theme.dp(activity, 6f) })
    }
  }

  /** 停止生成：请求宿主取消本轮，本地先把界面收回可发送态。 */
  private fun abort() {
    val turn = liveTurn
    streamClient.cancelRun(shell.currentSessionId) { ok, error ->
      if (!ok && error.isNotEmpty()) Toast.makeText(context, "停止失败：" + error, Toast.LENGTH_SHORT).show()
    }
    if (turn != null) {
      finishBlocks(turn)
      setFold(turn, "folded")
    }
    setBusy(false)
  }

  private fun setBusy(next: Boolean) {
    busy = next
    sendIcon.visibility = if (next) View.GONE else View.VISIBLE
    stopIcon.visibility = if (next) View.VISIBLE else View.GONE
  }

  // ---- 统计与小工具 ----

  /** tok/s / 缓存命中 / 上下文占用，算法与 lib/native/stats.mjs 一致。 */
  private fun updateMeta(turn: Turn) {
    val u = turn.lastUsage ?: return
    val inputTokens = u.optLong("inputTokens", 0L)
    val cacheRead = u.optLong("cacheReadTokens", 0L)
    val cacheWrite = u.optLong("cacheWriteTokens", 0L)
    val output = u.optLong("outputTokens", 0L)
    val window = u.optLong("contextWindow", 0L)
    val total = inputTokens + cacheRead + cacheWrite
    val tps = if (firstFrameMs > 0L && lastFrameMs > firstFrameMs) {
      output * 1000.0 / (lastFrameMs - firstFrameMs)
    } else 0.0
    val hit = if (total > 0L) cacheRead * 100.0 / total else 0.0
    val used = total + output
    val ctx = if (window > 0L) used * 100.0 / window else 0.0
    val win = if (window > 0L) compact(window) else "—"
    composerMeta.text = tps.toLong().toString() + " tok/s · 缓存命中 " + hit.toLong().toString() +
      "% · 上下文 " + ctx.toLong().toString() + "% · ~" + compact(used) + "/" + win
  }

  private fun compact(n: Long): String = when {
    n >= 1_000_000L -> if (n % 1_000_000L == 0L) (n / 1_000_000L).toString() + "M"
      else String.format(Locale.CHINA, "%.1f", n / 1_000_000.0) + "M"
    n >= 1000L -> (n / 1000).toString() + "K"
    else -> n.toString()
  }

  private fun duration(start: Long): String {
    val end = if (lastFrameMs > 0L) lastFrameMs else System.currentTimeMillis()
    val seconds = (end - start).coerceAtLeast(0L) / 1000.0
    return String.format(Locale.CHINA, "%.1f", seconds) + " s"
  }

  private fun firstSentence(text: String): String {
    val cut = text.indexOfFirst { it == '。' || it == '！' || it == '？' || it == '\n' }
    val first = if (cut > 0) text.substring(0, cut + 1) else text
    return first.take(24)
  }

  private fun previewOf(text: String): String = text.replace('\n', ' ').take(28)

  private fun setDiff(tv: TextView, diff: String) {
    var add = 0
    var del = 0
    diff.lineSequence().forEach { line ->
      when {
        line.startsWith("+++") || line.startsWith("---") -> Unit
        line.startsWith("+") -> add += 1
        line.startsWith("-") -> del += 1
      }
    }
    val text = "+" + add + "  -" + del
    val split = text.indexOf("  ")
    val span = SpannableString(text)
    span.setSpan(ForegroundColorSpan(palette.diffAdd), 0, split, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    span.setSpan(ForegroundColorSpan(palette.diffDel), split, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    tv.text = span
  }

  /** 与 lib/native/steps.mjs 的 normalizeStepKind 对齐；未知类型归工具。 */
  private fun normalizeKind(kind: String): String = when (kind) {
    "reasoning", "thought", "thinking" -> "thought"
    "tool", "tool_call", "toolCall" -> "tool"
    "edit", "edit_file", "write" -> "edit"
    "read", "read_file" -> "read"
    "code" -> "code"
    else -> "tool"
  }

  /** 工具结果按名字补出编辑 / 读取 / 代码行；认不出仍是工具行。 */
  private fun kindFromToolName(name: String): String {
    val n = name.lowercase(Locale.ROOT)
    return when {
      n.contains("edit") || n.contains("write") || n.contains("patch") || n.contains("save") -> "edit"
      n.contains("read") || n.contains("cat") || n.contains("open") -> "read"
      n.contains("code") || n.contains("exec") || n.contains("shell") -> "code"
      else -> "tool"
    }
  }


  // ---- 能力端点：模型 / 命令 / 提问卡 ----

  /** 模型弹层：拉 models.list，点一行切 models.select。 */
  private fun openModelSheet() {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) {
      Toast.makeText(context, "还没有打开的会话", Toast.LENGTH_SHORT).show()
      return
    }
    val body = JSONObject().put("action", "models.list").put("sessionId", sessionId)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (!result.optBoolean("ok")) {
        val why = result.optJSONObject("error")?.optString("message", "") ?: ""
        android.util.Log.i("DshPocket", "models.list 失败 " + why)
        Toast.makeText(context, "模型列表拉取失败", Toast.LENGTH_SHORT).show()
        return@post
      }
      val groups = result.optJSONArray("groups") ?: JSONArray()
      val items = ArrayList<NativeSheet.Item>()
      for (i in 0 until groups.length()) {
        val group = groups.optJSONObject(i) ?: continue
        val provider = group.optString("id", "")
        val models = group.optJSONArray("models") ?: JSONArray()
        for (j in 0 until models.length()) {
          val m = models.optJSONObject(j) ?: continue
          val id = m.optString("id", "")
          if (id.isEmpty()) continue
          val name = m.optString("name", id)
          val desc = m.optString("description", "")
          val picked = id == modelName || (!modelName.isEmpty() && name == modelName) ||
            (modelProvider.isNotEmpty() && provider == modelProvider && id == modelName)
          items.add(NativeSheet.Item(
            label = name,
            sub = if (desc.isNotEmpty()) desc else provider,
            picked = picked,
          ) {
            selectModel(sessionId, provider, id, name)
          })
        }
      }
      val current = result.optJSONObject("current")
      if (current != null) {
        modelProvider = current.optString("provider", modelProvider)
        val cur = current.optString("model", "")
        if (cur.isNotEmpty()) applyModelLabel(cur)
      }
      sheet.show(this, "选择模型", items)
    } }
  }

  private fun selectModel(sessionId: String, provider: String, model: String, label: String) {
    val body = JSONObject().put("action", "models.select").put("sessionId", sessionId)
      .put("provider", provider).put("model", model)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (result.optBoolean("ok")) {
        modelProvider = provider
        applyModelLabel(label)
        Toast.makeText(context, "已切换 " + label, Toast.LENGTH_SHORT).show()
      } else {
        val msg = result.optJSONObject("error")?.optString("message", "") ?: ""
        Toast.makeText(context, if (msg.isEmpty()) "切换失败" else msg, Toast.LENGTH_LONG).show()
      }
    } }
  }

  private fun applyModelLabel(label: String) {
    modelName = label
    val short = if (label.length > 16) label.take(15) + "…" else label
    modelLabel.text = short
  }

  /** 输入框以 / 开头就查命令列表：命令由宿主执行，选中后清空输入。 */
  private fun attachSlashWatcher() {
    input.addTextChangedListener(object : android.text.TextWatcher {
      override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
      override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
      override fun afterTextChanged(s: android.text.Editable?) {
        val text = s?.toString()?.trim() ?: return
        if (text.isEmpty() || !text.startsWith("/") || text.contains(' ') || text.contains('\n')) {
          lastCommandQuery = ""
          return
        }
        if (text == lastCommandQuery) return
        lastCommandQuery = text
        openCommandSheet(text)
      }
    })
  }

  private fun openCommandSheet(query: String) {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    val body = JSONObject().put("action", "commands.list").put("sessionId", sessionId)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (!result.optBoolean("ok")) {
        android.util.Log.i("DshPocket", "commands.list 失败")
        return@post
      }
      val items = result.optJSONArray("items") ?: JSONArray()
      val rows = ArrayList<NativeSheet.Item>()
      for (i in 0 until items.length()) {
        val c = items.optJSONObject(i) ?: continue
        val name = c.optString("name", "")
        if (name.isEmpty()) continue
        val line = if (name.startsWith("/")) name else "/" + name
        if (query.length > 1 && !line.lowercase(Locale.ROOT).startsWith(query.lowercase(Locale.ROOT))) continue
        val hint = c.optJSONObject("input")?.optString("hint", "") ?: ""
        val desc = c.optString("description", "")
        rows.add(NativeSheet.Item(label = line, sub = if (hint.isNotEmpty()) hint else desc) {
          input.setText("")
          runCommand(line)
        })
      }
      if (rows.isNotEmpty()) sheet.show(this, "命令", rows)
    } }
  }

  /** 执行一条斜杠命令，结果回一行系统提示（宿主执行结果不保证有正文）。 */
  private fun runCommand(line: String) {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    val body = JSONObject().put("action", "commands.execute").put("sessionId", sessionId).put("line", line)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      val note = if (result.optBoolean("ok")) "命令 " + line + " 已执行"
      else "命令执行失败：" + (result.optJSONObject("error")?.optString("message", "") ?: "")
      val tv = Theme.text(activity, 11.5f, palette.muted).apply { text = note }
      msgRoot.addView(tv, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 4f) })
      scrollDown()
    } }
  }

  /** 轮询提问卡：宿主是否给卡由宿主决定，没卡时什么也不显示。 */
  private fun startCardPoll() {
    stopCardPoll()
    val task = object : Runnable {
      override fun run() {
        pollCards()
        postDelayed(this, 2500)
      }
    }
    cardPoll = task
    postDelayed(task, 800)
  }

  private fun stopCardPoll() {
    cardPoll?.let { removeCallbacks(it) }
    cardPoll = null
    showCards(JSONArray())
  }

  private fun pollCards() {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty() || shell.relayPort <= 0) return
    val body = JSONObject().put("action", "question.cards").put("sessionId", sessionId)
    NativeCapabilities.call(shell.relayPort, body) { result ->
      if (!result.optBoolean("ok")) return@call
      val cards = result.optJSONArray("cards") ?: JSONArray()
      post { showCards(cards) }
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
        onAnswer = { qid, value -> answerCard(rpcId, qid, listOf(value)) },
        onMulti = { qid, values -> answerCard(rpcId, qid, values) },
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

  private fun answerCard(rpcId: String, questionId: String, values: List<String>) {
    val sessionId = shell.currentSessionId
    if (sessionId.isEmpty()) return
    val answer = JSONObject().put("answers", JSONArray().put(JSONObject()
      .put("id", questionId).put("selected", JSONArray(values))))
    val body = JSONObject().put("action", "question.answer").put("sessionId", sessionId)
      .put("rpcId", rpcId).put("answer", answer)
    NativeCapabilities.call(shell.relayPort, body) { result -> post {
      if (result.optBoolean("ok")) {
        shownCards.remove(rpcId)?.let { cardHost.removeView(it) }
        cardHost.visibility = if (shownCards.isEmpty()) View.GONE else View.VISIBLE
      } else {
        val msg = result.optJSONObject("error")?.optString("message", "") ?: ""
        Toast.makeText(context, if (msg.isEmpty()) "回答失败" else msg, Toast.LENGTH_LONG).show()
      }
    } }
  }

  /** 能力回调在线程池线程上回来，统一切主线程再碰视图。 */
  private fun post(block: () -> Unit) {
    activity.runOnUiThread { block() }
  }

  private fun scrollDown() {
    scroll.post { scroll.fullScroll(ScrollView.FOCUS_DOWN) }
  }
}
