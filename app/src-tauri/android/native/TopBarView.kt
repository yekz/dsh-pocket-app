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
 * 吸顶的原生顶栏：平台标记 → 标题 → 当前线路的延时。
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

  private val icon: Glyphs.Platform
  private val title: TextView
  private val meta: LinearLayout
  private val laneRow: LaneRow
  /** 实时下载速率：线路读数下面一行，安静的时候写 0 B/s。 */
  private val speed: TextView
  /** 原生/网页模式切换：文案显示「下一个模式」（当前原生→显示网页），点击经壳切换。 */
  private val modeBtn: TextView

  /** 已经加进 padding 的状态栏高度。挡掉重复派发，避免每来一次 inset 就重排一遍。 */
  private var insetTop = -1

  init {
    val p = Theme.palette(activity)
    setBackgroundDrawable(Theme.rounded(p.surface))

    // 平台图标只是「这是台什么机器」的标记，用次要色 + 小尺寸，别和标题抢视线。
    icon = Glyphs.Platform(activity, p.muted, "unknown", ICON_DP)

    title = Theme.text(activity, 14.5f, p.ink, Theme.Face.SERIF_BOLD).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }

    laneRow = LaneRow(activity)

    speed = Theme.text(activity, 9.5f, p.faint, Theme.Face.MONO).apply {
      gravity = Gravity.END
      text = ""
    }

    // 模式按钮放在 meta（线路读数）右侧。用 TextView 而非自绘，点击区补 padding
    // 撑到手指够得着；顶栏 onTouchEvent 吞空白处触摸，但按钮自身的 OnClick 照常触发。
    modeBtn = Theme.text(activity, 11f, p.clayDeep, Theme.Face.SANS_BOLD).apply {
      text = "网页"
      isClickable = true
      isFocusable = true
      setPadding(dp(8f), dp(4f), dp(4f), dp(4f))
      setOnClickListener { shell.toggleViewMode() }
    }

    meta = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL or Gravity.END
      addView(laneRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      // 速率紧贴在线路读数下面：想知道「现在到底在传什么」时，眼睛不用挪。
      addView(speed, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(PAD_H_DP), 0, dp(PAD_H_DP), 0)
      addView(icon, LinearLayout.LayoutParams(dp(ICON_DP), dp(ICON_DP)))
      addView(
        title,
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
          leftMargin = dp(GAP_DP)
          rightMargin = dp(GAP_DP)
        },
      )
      addView(meta, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      addView(
        modeBtn,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          leftMargin = dp(GAP_DP)
        },
      )
    }
    addView(row, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(BAR_DP)))

    val divider = View(activity).apply { setBackgroundDrawable(Theme.rounded(p.line)) }
    addView(divider, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f), Gravity.BOTTOM))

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
  ) {
    val p = Theme.palette(context)
    setBackgroundDrawable(Theme.rounded(p.surface))
    title.setTextColor(p.ink)
    // 文案显示「下一个模式」：当前原生 → 可切网页；当前网页 → 可切原生。
    // 权威值来自 Rust settings.json，随 bootstrap.viewMode 下发。
    modeBtn.text = if (bootstrap.viewMode == "native") "网页" else "原生"

    // 顶栏说的是「当前正在看的这台」。早先取 `statuses` 里第一个在线的机器，
    // 地址簿第一台是 Mac 时，点开别的机器会话，图标和两条线路读数都还停在 Mac 上。
    // [serverId] 为空（还没打开过任何机器）才退回「第一个在线」。
    val current = statuses.firstOrNull { it.id == serverId }
      ?: statuses.firstOrNull { it.online }
      ?: statuses.firstOrNull()
    val saved = bootstrap.servers.firstOrNull { it.id == serverId }
      ?: bootstrap.servers.firstOrNull { it.id == current?.id }
      ?: bootstrap.servers.firstOrNull()

    // 扫码添加的机器在地址簿里没有 platform（只有 id / 名字 / 两条线路），
    // 但会话快照里那台机器带 platform——抽屉的机器行能画对图标就是靠它。
    // 顶栏早先只读地址簿，于是这类机器一律落到 unknown（方框）。
    val platform = saved?.platform?.takeIf { it.isNotEmpty() }
      ?: hostPlatform.takeIf { it.isNotEmpty() }
      ?: bootstrap.platform

    icon.setColor(p.muted)
    icon.setKind(platformKind(platform))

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

  /** 平台字段五花八门：`darwin`/`macos`/`MacIntel` 都算 mac，`win32`/`Windows_NT` 都算 win。 */
  private fun platformKind(platform: String): String {
    val v = platform.lowercase()
    return when {
      v.contains("mac") || v.contains("darwin") || v.contains("apple") || v.contains("ios") -> "mac"
      v.contains("win") -> "win"
      v.contains("linux") || v.contains("android") -> "linux"
      else -> "unknown"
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

    private val dot: Glyphs.Dot
    private val key: TextView
    private val value: TextView

    init {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      val p = Theme.palette(context)
      dot = Glyphs.Dot(context, p.off, 5f)
      key = Theme.text(context, 9.5f, p.faint, Theme.Face.MONO).apply {
        text = ""
        maxLines = 1
      }
      value = Theme.text(context, 9.5f, p.faint, Theme.Face.MONO).apply {
        text = "—"
        maxLines = 1
        gravity = Gravity.END or Gravity.CENTER_VERTICAL
      }
      addView(dot, LayoutParams(dp(context, 5f), LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(context, 3f) })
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
      dot.setColor(if (known) p.pulse else p.off)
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
    const val GAP_DP = 9f
    const val ICON_DP = 15f
  }
}

/** 速率写法：整段都按 KB/s、MB/s 折，别混着来，一眼能比大小。 */
private fun speedText(bps: Long): String = when {
  bps >= 1024L * 1024L -> String.format(java.util.Locale.US, "%.1f MB/s", bps / 1024.0 / 1024.0)
  bps >= 1024L -> String.format(java.util.Locale.US, "%.0f KB/s", bps / 1024.0)
  else -> "$bps B/s"
}

private const val SPEED_TICK_MS = 700L