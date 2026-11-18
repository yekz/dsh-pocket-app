package com.yekz.dshpocket.native

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.text.Editable
import android.text.SpannableString
import android.text.style.ForegroundColorSpan
import android.text.TextWatcher
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * 诊断日志页：把 Rust 侧记的桥调用、会话聚合过程、失败原因原样显示出来。
 *
 * 真机上拿不到 logcat，用户也只能拍照。所以这一页要满足三件事：
 * 1. 一进来就显示最近一批，不用等第二次刷新；
 * 2. 能复制，粘到聊天里比截图清楚；
 * 3. 等宽字体、可滚动、长行不折成一片，免得看不出是在哪一步断的；
 * 4. 能按关键字筛行，几百行里一眼找到 tailcat / timeout 那几行。
 */
@SuppressLint("ViewConstructor")
class LogView(private val activity: android.app.Activity, private val shell: NativeShell) : FrameLayout(activity) {

  private val body = TextView(activity)
  private val scroller = ScrollView(activity)
  private val title = TextView(activity)
  private val search = EditText(activity)
  /** 已加载的原文。筛选只过滤它，不重新拉日志。 */
  private var rawText = ""
  /** 当前显示给用户的正文（筛选后）。复制复制的就是它。 */
  private var shownText = ""

  /**
   * 等级筛选：null = 全部，其余为要显示的 [LEVEL] 标签（INFO/WARN/ERROR）。
   * Rust 每行写 `HH:MM:SS [LEVEL] 正文`（native_log.rs），这里按 [LEVEL] 过滤与上色。
   */
  private var levelFilter: String? = null

  /** 等级按钮，放在搜索行右侧；选中态用颜色区分。 */
  private val levelButtons = mutableListOf<TextView>()
  /** 只看含 [WEB] 的行；与等级、搜索词叠加，三者同时满足才显示。 */
  private var webOnly = false
  /** 「网页错误」快捷按钮，放在等级按钮右侧；选中态用颜色区分。 */
  private lateinit var webButton: TextView

  companion object {
    /** 搜索行高度：顶栏之下、正文之上，布局顶距与它对齐。 */
    private const val SEARCH_BAR_DP = 48f
    /** 等级标签清单，与 Rust Level::tag() 同值。顺序即按钮顺序。 */
    private val LEVEL_TAGS = listOf("INFO", "WARN", "ERROR")
    /** 每个等级对应的颜色取 Theme 的哪个字段——按名字在 palette 上取，避免写死色值。 */
    private val LEVEL_COLORS = mapOf(
      "INFO" to "muted",
      "WARN" to "clayDeep",
      "ERROR" to "off",
    )
  }

  /** 状态栏高度：整页从它下面开始画，否则标题栏会钻到通知栏底下。 */
  private var insetTop = 0

  init {
    setBackgroundColor(Theme.palette(activity).surface)
    addView(header(), FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, 52f), Gravity.TOP,
    ))
    addView(searchBar(), FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, SEARCH_BAR_DP), Gravity.TOP,
    ))
    // 输入即筛选：只重绘已加载的内容，不发 shell.log。
    search.addTextChangedListener(object : TextWatcher {
      override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
      override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
      override fun afterTextChanged(s: Editable?) = render()
    })
    body.setTextColor(Theme.palette(activity).ink)
    body.textSize = 11f
    body.typeface = android.graphics.Typeface.MONOSPACE
    // 长按选中一段日志再复制：整页复制拿不到「就这一条错误」，排查时要的是那几行。
    body.setTextIsSelectable(true)
    body.setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 8f), Theme.dp(activity, 12f), Theme.dp(activity, 24f))
    scroller.addView(body, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    addView(scroller, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    // 横屏时状态栏被隐藏、inset 归零；竖屏时它至少有一截。
    // 这个页没有顶栏兜底，不自己让出这块就会被系统栏压住第一行。
    // 用 ViewCompat 那一套，与 SettingsView / DrawerView 保持同一口径。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      applyInsets(insets.getInsets(WindowInsetsCompat.Type.statusBars()).top)
      insets
    }
    ViewCompat.requestApplyInsets(this)
    addSwipeBack()
    // 初始化等级按钮选中态（默认「全部」），并先渲染一次空正文。
    setLevelFilter(null)
  }

  fun applyInsets(top: Int) {
    if (top == insetTop) return
    insetTop = top
    val headerBar = getChildAt(0)
    (headerBar?.layoutParams as? FrameLayout.LayoutParams)?.let {
      it.topMargin = top
      headerBar.layoutParams = it
    }
    val searchBar = getChildAt(1)
    (searchBar?.layoutParams as? FrameLayout.LayoutParams)?.let {
      it.topMargin = top + Theme.dp(activity, 52f)
      searchBar.layoutParams = it
    }
    val scroll = getChildAt(2)
    (scroll?.layoutParams as? FrameLayout.LayoutParams)?.let {
      it.topMargin = top + Theme.dp(activity, 52f) + Theme.dp(activity, SEARCH_BAR_DP)
      scroll.layoutParams = it
    }
  }

  private fun header(): View {
    val p = Theme.palette(activity)
    val bar = LinearLayout(activity)
    bar.orientation = LinearLayout.HORIZONTAL
    bar.gravity = Gravity.CENTER_VERTICAL
    bar.setPadding(Theme.dp(activity, 12f), 0, Theme.dp(activity, 12f), 0)
    Theme.tag(bar, "log-head")

    val back = TextView(activity)
    back.text = "←"
    back.textSize = 20f
    back.setTextColor(p.ink)
    back.setPadding(Theme.dp(activity, 8f), Theme.dp(activity, 8f), Theme.dp(activity, 12f), Theme.dp(activity, 8f))
    back.setOnClickListener { shell.closeLog() }
    bar.addView(back)

    title.text = "日志"
    title.textSize = 16f
    title.typeface = android.graphics.Typeface.DEFAULT_BOLD
    title.setTextColor(p.ink)
    bar.addView(title, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

    bar.addView(action("刷新") { reload() })
    bar.addView(action("复制") { copy() })
    return bar
  }

  /** 搜索行：输入即时筛选已加载的日志，不重新请求。 */
  private fun searchBar(): View {
    val p = Theme.palette(activity)
    val bar = LinearLayout(activity)
    bar.orientation = LinearLayout.HORIZONTAL
    bar.gravity = Gravity.CENTER_VERTICAL
    bar.setBackgroundColor(p.surface2)
    bar.setPadding(Theme.dp(activity, 12f), 0, Theme.dp(activity, 12f), 0)
    Theme.tag(bar, "log-search")

    search.hint = "筛选日志（如 tailcat / timeout）"
    search.textSize = 13f
    search.setTextColor(p.ink)
    search.setHintTextColor(p.muted)
    search.setBackgroundColor(android.graphics.Color.TRANSPARENT)
    search.setSingleLine(true)
    search.includeFontPadding = false
    bar.addView(search, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

    // 等级筛选按钮：全部 / INFO / WARN / ERROR，点一下切到该等级，再点回全部。
    for (tag in listOf("ALL") + LEVEL_TAGS) {
      val btn = TextView(activity)
      btn.text = tag
      btn.textSize = 10f
      btn.setPadding(Theme.dp(activity, 5f), Theme.dp(activity, 4f), Theme.dp(activity, 5f), Theme.dp(activity, 4f))
      btn.setOnClickListener { setLevelFilter(if (tag == "ALL") null else tag) }
      levelButtons.add(btn)
      bar.addView(btn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    // 网页错误快捷按钮：点一下只显示含 [WEB] 的行，再点回全部。
    webButton = TextView(activity)
    webButton.text = "网页错误"
    webButton.textSize = 10f
    webButton.setTextColor(p.muted)
    webButton.setPadding(Theme.dp(activity, 5f), Theme.dp(activity, 4f), Theme.dp(activity, 5f), Theme.dp(activity, 4f))
    webButton.setOnClickListener { setWebOnly(!webOnly) }
    bar.addView(webButton, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    return bar
  }

  /** 切换等级筛选并重绘；更新按钮选中态（选中项用 clay 底色强调）。 */
  private fun setLevelFilter(level: String?) {
    levelFilter = level
    val p = Theme.palette(activity)
    for (btn in levelButtons) {
      val thisLevel = if (btn.text == "ALL") null else btn.text.toString()
      val selected = thisLevel == level
      btn.setTextColor(if (selected) p.clayDeep else p.muted)
      btn.setTypeface(null, if (selected) android.graphics.Typeface.BOLD else android.graphics.Typeface.NORMAL)
    }
    render()
  }

  /** 切换网页错误筛选并重绘；选中态参照等级按钮用 clay 底色强调。 */
  private fun setWebOnly(on: Boolean) {
    webOnly = on
    val p = Theme.palette(activity)
    webButton.setTextColor(if (on) p.clayDeep else p.muted)
    webButton.setTypeface(null, if (on) android.graphics.Typeface.BOLD else android.graphics.Typeface.NORMAL)
    render()
  }

  /** 按名字取主题色，避免把色值写死在日志页。 */
  private fun colorForTag(tag: String, p: Theme.Palette): Int = when (LEVEL_COLORS[tag]) {
    "clayDeep" -> p.clayDeep
    "off" -> p.off
    else -> p.muted
  }

  private fun action(label: String, run: () -> Unit): View {
    val p = Theme.palette(activity)
    val v = TextView(activity)
    v.text = label
    v.textSize = 13f
    v.setTextColor(p.clayDeep)
    v.setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 8f), Theme.dp(activity, 10f), Theme.dp(activity, 8f))
    v.setOnClickListener { run() }
    return v
  }

  /** 进页面就拉一次；桥是同步的，所以要挂到数据桥自己的线程上，别堵 UI。 */
  fun reload() {
    title.text = "日志 · 读取中"
    NativeShellBridge.submit("shell.log").whenComplete { raw, err ->
      val next = when {
        err != null -> "读日志失败：${err.message ?: err.toString()}"
        raw == null -> "读日志失败：空响应"
        else -> SessionParser.parseLog(raw).ifEmpty { "（还没有日志）" }
      }
      activity.runOnUiThread {
        rawText = next
        render()
      }
    }
  }

  /** 从一行日志里取出 [LEVEL] 标签（INFO/WARN/ERROR），没有就是 null（老日志/普通行）。 */
  private fun levelOf(line: String): String? = LEVEL_TAGS.firstOrNull { "[$it]" in line }

  /** 按搜索词 + 等级 + 网页错误逐行过滤，再给等级标签上色；输入与点筛选按钮都走这条，不拉日志。 */
  private fun render() {
    val q = search.text?.toString()?.trim().orEmpty()
    val total = rawText.lines().size
    // 三个条件叠加：等级筛（null=全部）、搜索词、网页错误（只看含 [WEB] 的行）。
    val lines = rawText.lines().filter {
      (levelFilter == null || levelOf(it) == levelFilter) &&
        (q.isEmpty() || it.contains(q, ignoreCase = true)) &&
        (!webOnly || "[WEB]" in it)
    }
    val filtered = webOnly || q.isNotEmpty() || levelFilter != null
    shownText = if (lines.isEmpty() && filtered) "（没有匹配的行）" else lines.joinToString("\n")
    val label = when {
      webOnly && levelFilter != null && q.isNotEmpty() -> "日志 · $levelFilter 网页错误 命中 ${lines.size} / $total 行"
      webOnly && levelFilter != null -> "日志 · $levelFilter 网页错误 ${lines.size} / $total 行"
      webOnly && q.isNotEmpty() -> "日志 · 网页错误 命中 ${lines.size} / $total 行"
      webOnly -> "日志 · 网页错误 ${lines.size} / $total 行"
      levelFilter != null && q.isNotEmpty() -> "日志 · $levelFilter 命中 ${lines.size} / $total 行"
      levelFilter != null -> "日志 · $levelFilter ${lines.size} / $total 行"
      q.isNotEmpty() -> "日志 · 命中 ${lines.size} / $total 行"
      else -> "日志 · $total 行"
    }
    title.text = label
    body.text = colorizeLevels(shownText)
    scroller.post { scroller.fullScroll(View.FOCUS_DOWN) }
  }

  /** 给每行的 [LEVEL] 标签上色：ERROR 红、WARN 琥珀、INFO 中性。正文本身保持原色。 */
  private fun colorizeLevels(text: String): SpannableString {
    val span = SpannableString(text)
    val p = Theme.palette(activity)
    var from = 0
    while (from < text.length) {
      val eol = text.indexOf('\n', from).let { if (it < 0) text.length else it }
      val level = levelOf(text.substring(from, eol))
      if (level != null) {
        val tagStart = text.indexOf("[$level]", from)
        if (tagStart in from until eol) {
          span.setSpan(
            ForegroundColorSpan(colorForTag(level, p)),
            tagStart, tagStart + level.length + 2,
            android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
          )
        }
      }
      from = eol + 1
    }
    return span
  }

  private fun copy() {
    if (shownText.isEmpty()) return
    val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    cm.setPrimaryClip(ClipData.newPlainText("dsh-pocket 日志", shownText))
    shell.flash("日志已复制")
  }

  /**
   * 右滑返回：从屏幕左缘起手、向右拖过半屏就退出这一页。
   *
   * 只认「起手点落在左缘 40dp 内」的横向拖动，否则会和日志正文的上下滚动打架。
   * 不给手势加动画：这一页是一次性诊断视图，直接收起比滑回过渡更省事。
   */
  private fun addSwipeBack() {
    val edge = Theme.dp(activity, 40f)
    val threshold = resources.displayMetrics.widthPixels * 0.5f
    var startX = 0f
    var startY = 0f
    var dragging = false
    setOnTouchListener { view, ev ->
      when (ev.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          startX = ev.rawX
          startY = ev.rawY
          dragging = startX <= edge
          false
        }
        MotionEvent.ACTION_MOVE -> {
          if (!dragging) {
            false
          } else {
            val dx = ev.rawX - startX
            // 只要横向位移压过纵向，就吃掉这次手势，避免正文跟着滚。
            if (dx > 0f && dx > kotlin.math.abs(ev.rawY - startY)) {
              view.parent?.requestDisallowInterceptTouchEvent(true)
              true
            } else {
              false
            }
          }
        }
        MotionEvent.ACTION_UP -> {
          val goBack = dragging && ev.rawX - startX > threshold
          dragging = false
          if (goBack) shell.closeLog()
          goBack
        }
        MotionEvent.ACTION_CANCEL -> {
          dragging = false
          false
        }
        else -> false
      }
    }
  }
}
