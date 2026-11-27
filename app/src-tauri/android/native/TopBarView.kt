package com.yekz.dshpocket.native

import android.app.Activity
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * 吸顶的原生顶栏：平台标记 → 标题 → 计划徽标 → 当前线路的延时。
 *
 * 版式与 0.3.85 的 `#__pocket_top` 对齐：条高 44dp（安全区只吃超出 10dp 的部分），
 * 左右各 14dp，三块之间 9dp；平台标记 15dp、标题衬线 600/14.5sp、线路一行右对齐
 * 等宽 9.5sp，带一颗 5dp 圆点。
 *
 * 线路只显示一条：线路状态里已经有「现在走的是哪条」（`LineStatus.channel`），
 * 并排两行要人自己比哪行亮着，还白占一行高度、把标题挤窄。
 *
 * 子 View 在构造时一次建好，[render] 只换文字、颜色与字形。线路状态每几秒推一次，
 * 重建整条会让顶栏闪一下，也要多付一次测量与布局。
 */
class TopBarView(activity: Activity, private val shell: ShellActions) : FrameLayout(activity) {

  private val title: TextView
  /** 会话进行中：标题左侧的呼吸绿点，取代消息区的「正在思考」行。 */
  private val livePulse: Glyphs.Pulse
  /** 计划模式：标题右侧的主题色方框，文字写 plan。不占第三行，只随会话态显隐。 */
  private val planBadge: TextView
  /** 标题可用宽度。徽标出现时让出一段，免得长标题把它挤出顶栏。 */
  private var titleMax: Int = 0
  /** 顶栏第二行：最近一句用户消息，字号与聊天页统计行一致。 */
  private val subtitle: TextView
  private val meta: LinearLayout
  private val laneRow: LaneRow
  /** 实时下载速率：线路读数下面一行，安静的时候写 0 B/s。 */
  private val speed: TextView

  /** 已经加进 padding 的状态栏高度。挡掉重复派发，避免每来一次 inset 就重排一遍。 */
  private var insetTop = -1

  init {
    val p = Theme.palette(activity)
    setBackgroundDrawable(topBarBackground(p))

    title = Theme.text(activity, 14.5f, p.ink, Theme.Face.SERIF_BOLD).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      gravity = Gravity.CENTER
    }
    livePulse = Glyphs.Pulse(activity, p.pulse, 8f, pulsing = true).apply {
      visibility = View.GONE
    }
    planBadge = Theme.text(activity, 9.5f, p.clay, Theme.Face.MONO).apply {
      text = "plan"
      gravity = Gravity.CENTER
      setPadding(dp(4f), dp(1f), dp(4f), dp(1f))
      // 方框套字：主题色描边、透明底。纸色深浅由父视图底色透上来。
      background = Theme.rounded(android.graphics.Color.TRANSPARENT, dp(3f).toFloat(), p.clay, 1f)
      visibility = View.GONE
    }
    // 副标题与统计行同字号 10.5f，只显示最近一句用户消息的一行摘要。
    subtitle = Theme.text(activity, 10.5f, p.muted, Theme.Face.SANS).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      gravity = Gravity.CENTER
      visibility = View.GONE
    }

    laneRow = LaneRow(activity)

    speed = Theme.text(activity, 9.5f, p.faint, Theme.Face.MONO).apply {
      gravity = Gravity.END
      text = ""
    }

    meta = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL or Gravity.END
      // 点击右上角的网络延时读数切换原生/网页模式（取代原「网页/原生」文字按钮）。
      isClickable = true
      isFocusable = true
      setOnClickListener { shell.toggleViewMode() }
      addView(laneRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      // 速率紧贴在线路读数下面：想知道「现在到底在传什么」时，眼睛不用挪。
      addView(speed, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(PAD_H_DP), 0, dp(PAD_H_DP), 0)
      addView(meta, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    addView(row, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(BAR_DP)))

    // 标题组绝对居中：标题 + 第二行副标题一起放在外层 FrameLayout，
    // 左右读数宽度变化不把它推偏。标题组在 row 之后 addView，绘制层级更高。
    val titleRow = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      // 整体居中：绿点与标题文字贴在一起，不再因 title 占满剩余宽度而空出半行。
      gravity = Gravity.CENTER
      // 原生模式线路读数已移到统计行，这里点标题就是切回网页模式的入口。
      isClickable = true
      isFocusable = true
      setOnClickListener { shell.toggleViewMode() }
      addView(livePulse, LinearLayout.LayoutParams(dp(8f), dp(8f)).apply { marginEnd = dp(3f) })
      addView(title, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
      addView(planBadge, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { marginStart = dp(5f) })
    }
    // 长标题限宽，别把绿点和徽标挤出屏幕；省略号由 title 自己处理。
    titleMax = (activity.resources.displayMetrics.widthPixels * 0.5f).toInt()
    title.maxWidth = titleMax
    val titleBox = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      addView(titleRow)
      addView(subtitle, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = dp(1f) })
    }
    addView(titleBox, FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
    ).apply {
      width = (activity.resources.displayMetrics.widthPixels * 0.5f).toInt()
      leftMargin = dp(PAD_H_DP)
      rightMargin = dp(PAD_H_DP)
    })

    // 安全区只吃超出 10dp 的那部分：状态栏本身约 24dp，全吃进去整个顶栏会高出一截，
    // 和 0.3.85 的量出来的 44dp 对不上。横屏沉浸时 inset 为 0，同一个式子仍然成立。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      val top = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top
      val extra = (top - dp(10f)).coerceAtLeast(0)
      if (top != insetTop) {
        insetTop = top
        setPadding(paddingLeft, extra, paddingRight, paddingBottom)
      }
      insets
    }
    ViewCompat.requestApplyInsets(this)
  }

  /**
   * 只刷标题左侧的呼吸点。busy 是即时信号，走 [render] 要等下一次导航/快照，
   * 真机上就表现为「在跑却没呼吸」；这里让聊天页一变 busy 就能点亮。
   */
  fun setBusy(busy: Boolean) {
    livePulse.visibility = if (busy) View.VISIBLE else View.GONE
    livePulse.setRunning(busy)
  }

  /** 计划模式随当前会话切换：不等下一次 render，直接改徽标可见性与标题限宽。 */
  fun setPlanMode(active: Boolean) {
    planBadge.visibility = if (active) View.VISIBLE else View.GONE
    title.maxWidth = if (active) (titleMax - dp(38f)).coerceAtLeast(dp(90f)) else titleMax
  }

  /**
   * 同一份数据重复调用只改文字，不增删子 View；一台机器都没有时也不白屏。
   *
   * [sessionTitle] 非空说明正在看某条会话，标题换成会话名——0.3.85 里顶栏标题
   * 会跟着 `document.title` 走，那正是会话标题。
   */
  fun render(
    bootstrap: Bootstrap,
    statuses: List<LineStatus>,
    sessionTitle: String? = null,
    hostPlatform: String = "",
    serverId: String = "",
    promptHint: String = "",
  ) {
    val p = Theme.palette(context)
    setBackgroundDrawable(topBarBackground(p))
    title.setTextColor(p.ink)
    // 原生模式：延时与网速移到聊天页统计行，顶栏只留标题与副标题。
    // 网页模式：顶栏恢复线路读数，聊天页不显示，读数回到这里。
    meta.visibility = if (bootstrap.viewMode == "native") View.GONE else View.VISIBLE
    setBusy(shell.chatBusy)
    subtitle.text = promptHint
    subtitle.visibility = if (promptHint.isEmpty()) View.GONE else View.VISIBLE
    // 顶栏说的是「当前正在看的这台」。早先取 `statuses` 里第一个在线的机器，
    // 地址簿第一台是 Mac 时，点开别的机器会话，图标和两条线路读数都还停在 Mac 上。
    // [serverId] 为空（还没打开过任何机器）才退回「第一个在线」。
    val current = statuses.firstOrNull { it.id == serverId }
      ?: statuses.firstOrNull { it.online }
      ?: statuses.firstOrNull()
    val saved = bootstrap.servers.firstOrNull { it.id == serverId }
      ?: bootstrap.servers.firstOrNull { it.id == current?.id }
      ?: bootstrap.servers.firstOrNull()

    title.text = when {
      !sessionTitle.isNullOrEmpty() -> sessionTitle
      current != null -> current.name.takeIf { it.isNotEmpty() } ?: saved?.name?.takeIf { it.isNotEmpty() } ?: current.id
      else -> saved?.name?.takeIf { it.isNotEmpty() } ?: "还没有添加电脑"
    }

    if (current == null) {
      // 已经加过机器、只是还没探到线路：读数挂空，圆点退成 off 色。
      // 不写「不通」——「还没测」和「测了不通」是两件事。
      laneRow.update("", false, 0, false)
      return
    }
    // 只显示正在用的那条：channel 是线路选择的结果（lan / relay / tailcat / offline），
    // 不是我们自己猜「哪个数小就用哪个」——实际走的路由由它决定。
    // 名字用全称（内网/中转/Tailcat），与抽屉、设置页同一套称呼。
    // 换网中写「切换中」：此刻读数还是上一张网的，显示出来会骗人。
    val switching = current.switching
    val label = when (current.channel) {
      "lan" -> "内网"
      "relay", "wan" -> "中转"
      "tailcat" -> "Tailcat"
      else -> ""
    }
    val ok = when (current.channel) {
      "lan" -> current.lanOk
      "relay", "wan" -> current.wanOk
      "tailcat" -> current.tailcatOk
      else -> false
    }
    // 读数取 status.ms（当前线路的纯链路耗时）。别在这里按 channel 各挑一套完整请求
    // 字段：顶栏、抽屉、诊断面板各挑一次，同一时刻就会显示三个数，用户读不出「现在多快」。
    val ms = current.ms
    laneRow.update(label, ok && !switching, ms, switching)
  }

  /**
   * 顶栏自己吃掉空白处的触摸。宿主是盖在 WebView 上的 FrameLayout，
   * 这里不接的话，点顶栏空白会落到下面那一层 WebView 上。
   */
  override fun onTouchEvent(ev: MotionEvent): Boolean = true

  /**
   * 顶栏背景：纸色从上到下渐隐，正文在顶栏下缘自然淡出，不是一条硬切边。
   *
   * 透明端必须与纸色同 RGB，否则 ARGB 插值会把中间染成灰带。
   */
  /**
   * 顶栏背景：深色主题用纸色向下渐隐，内容在顶栏下缘自然淡出；
   * 浅色主题纸色是纯白，白→透明的渐变叠在白底上只会把文字糊成一片，改用实色。
   */
  private fun topBarBackground(p: Theme.Palette): android.graphics.drawable.Drawable {
    if (!Theme.isDark(context)) return Theme.rounded(p.surface)
    return android.graphics.drawable.GradientDrawable().apply {
      shape = android.graphics.drawable.GradientDrawable.RECTANGLE
      orientation = android.graphics.drawable.GradientDrawable.Orientation.TOP_BOTTOM
      colors = intArrayOf(p.surface, p.surface and 0x00FFFFFF)
    }
  }

  private fun dp(value: Float): Int = Theme.dp(context, value)

  /**
   * 一行线路读数：`● 内          39ms`。
   *
   * 标签靠左、数值靠右，两端撑满整列（0.3.85 的 `.meta` 是两列 grid，`justify-content:end`
   * 加 `justify-self:end` 的数值列）——这样「内 39ms」和「公 173ms」的数字末尾对齐，
   * 一眼能比出内外网差多少；标签也跟着左对齐成一条竖线。离线写 `—` 而不是 0ms，
   * 「没测到」不能冒充「0 毫秒」。
   */
  private val speedTick = object : Runnable {
    override fun run() {
      speed.text = speedText(LineRelay.bytesPerSecond())
      postDelayed(this, SPEED_TICK_MS)
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    removeCallbacks(speedTick)
    post(speedTick)
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(speedTick)
    super.onDetachedFromWindow()
  }

  private class LaneRow(context: android.content.Context) : LinearLayout(context) {

    private val key: TextView
    private val value: TextView

    init {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      val p = Theme.palette(context)
      key = Theme.text(context, 9.5f, p.faint, Theme.Face.MONO).apply {
        text = ""
        maxLines = 1
      }
      value = Theme.text(context, 9.5f, p.faint, Theme.Face.MONO).apply {
        text = "—"
        maxLines = 1
        gravity = Gravity.END or Gravity.CENTER_VERTICAL
      }
      // 标签吃掉剩余宽度，数值贴右——这就是 space-between 的等价写法。
      addView(key, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
      addView(value, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
    }

    /**
     * 换一行的内容。
     *
     * [label] 是当前线路的全称（内网 / 中转 / Tailcat），取不到线路时给空串。
     * [switching] 是换网中：此时读数还是上一张网的，写「切换中」而不写数字。
     * 圆点颜色只看通不通：通是 [Theme.Palette.pulse]，不通是 off。
     */
    fun update(label: String, ok: Boolean, ms: Long, switching: Boolean) {
      val p = Theme.palette(context)
      val known = ok && ms > 0 && !switching
      key.text = label
      key.setTextColor(if (known) p.muted else p.faint)
      value.setTextColor(if (known) p.ink2 else p.off)
      // 换网中写「切换中」：旧数字还在，但那不是当前这张网的读数。
      value.text = when {
        switching -> "切换中"
        known -> ms.toString() + "ms"
        else -> "—"
      }
    }

    private fun dp(context: android.content.Context, value: Float): Int = Theme.dp(context, value)
  }

  private companion object {
    const val BAR_DP = 44f
    const val PAD_H_DP = 14f
  }
}

/** 速率写法：整段都按 KB/s、MB/s 折，别混着来，一眼能比大小。 */
private fun speedText(bps: Long): String = when {
  bps >= 1024L * 1024L -> String.format(java.util.Locale.US, "%.1f MB/s", bps / 1024.0 / 1024.0)
  bps >= 1024L -> String.format(java.util.Locale.US, "%.0f KB/s", bps / 1024.0)
  else -> "$bps B/s"
}

private const val SPEED_TICK_MS = 700L