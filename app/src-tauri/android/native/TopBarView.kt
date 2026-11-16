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
 * 吸顶的原生顶栏：平台标记 → 标题 → 内/公两行线路。
 *
 * 版式与 0.3.85 的 `#__pocket_top` 对齐：条高 44dp（安全区只吃超出 10dp 的部分），
 * 左右各 14dp，三块之间 9dp；平台标记 20dp、标题衬线 600/14.5sp、线路两行右对齐
 * 等宽 9.5sp，每行一颗 5dp 圆点。
 *
 * 子 View 在构造时一次建好，[render] 只换文字、颜色与字形。线路状态每几秒推一次，
 * 重建整条会让顶栏闪一下，也要多付一次测量与布局。
 */
class TopBarView(activity: Activity, private val shell: NativeShell) : FrameLayout(activity) {

  private val icon: Glyphs.Platform
  private val title: TextView
  private val meta: LinearLayout
  private val lanRow: LaneRow
  private val wanRow: LaneRow

  /** 已经加进 padding 的状态栏高度。挡掉重复派发，避免每来一次 inset 就重排一遍。 */
  private var insetTop = -1

  init {
    val p = Theme.palette(activity)
    setBackgroundDrawable(Theme.rounded(p.surface))

    icon = Glyphs.Platform(activity, p.ink, "unknown", ICON_DP)

    title = Theme.text(activity, 14.5f, p.ink, Theme.Face.SERIF_BOLD).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }

    lanRow = LaneRow(activity, "内", lan = true)
    wanRow = LaneRow(activity, "公", lan = false)

    meta = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL or Gravity.END
      addView(lanRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      addView(wanRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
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

    icon.setColor(p.ink)
    icon.setKind(platformKind(platform))

    title.text = when {
      !sessionTitle.isNullOrEmpty() -> sessionTitle
      current != null -> current.name.takeIf { it.isNotEmpty() } ?: saved?.name?.takeIf { it.isNotEmpty() } ?: current.id
      else -> saved?.name?.takeIf { it.isNotEmpty() } ?: "还没有添加电脑"
    }

    if (current == null) {
      // 已经加过机器、只是还没探到线路：两行都挂空，圆点退成 off 色。
      // 不写「不通」——「还没测」和「测了不通」是两件事。
      lanRow.update(false, 0)
      wanRow.update(false, 0)
      return
    }
    lanRow.update(current.lanOk, current.lanMs)
    wanRow.update(current.wanOk, current.wanMs)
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
  private class LaneRow(context: android.content.Context, label: String, private val lan: Boolean) :
    LinearLayout(context) {

    private val dot: Glyphs.Dot
    private val key: TextView
    private val value: TextView

    init {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      val p = Theme.palette(context)
      dot = Glyphs.Dot(context, p.off, 5f)
      key = Theme.text(context, 9.5f, p.faint, Theme.Face.MONO).apply {
        text = label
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

    fun update(ok: Boolean, ms: Long) {
      val p = Theme.palette(context)
      val known = ok && ms > 0
      dot.setColor(if (known) (if (lan) p.lan else p.wan) else p.off)
      key.setTextColor(if (known) p.muted else p.faint)
      value.setTextColor(if (known) p.ink2 else p.off)
      value.text = if (known) ms.toString() + "ms" else "—"
    }

    private fun dp(context: android.content.Context, value: Float): Int = Theme.dp(context, value)
  }

  private companion object {
    const val BAR_DP = 44f
    const val PAD_H_DP = 14f
    const val GAP_DP = 9f
    const val ICON_DP = 20f
  }
}
