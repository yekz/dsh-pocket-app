package com.yekz.dshpocket.native

import android.app.Activity
import android.text.Spannable
import android.text.SpannableString
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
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
 * 吸顶的原生顶栏：汉堡 → 当前机器名与内/公线路 → 刷新。
 *
 * 子 View 在构造时一次建好，[render] 只换文字与颜色。线路状态每几秒推一次，
 * 重建整条会让顶栏闪一下，也要多付一次测量与布局
 * （方案 §4.1 的判据：切机器时名字与延迟同步）。
 */
class TopBarView(activity: Activity, private val shell: NativeShell) : FrameLayout(activity) {

  private val name: TextView
  private val lines: TextView

  /** 已经加进 padding 的状态栏高度。挡掉重复派发，避免每来一次 inset 就重排一遍。 */
  private var insetTop = -1

  init {
    val p = Theme.palette(activity)
    setBackgroundDrawable(Theme.rounded(p.surface))

    val burger = Theme.text(activity, 22f, p.ink).apply {
      text = "≡"
      gravity = Gravity.CENTER
      includeFontPadding = false
      setPadding(dp(14f), 0, dp(12f), 0)
      isClickable = true
      isFocusable = true
      setOnClickListener { shell.openDrawer() }
    }
    Theme.tag(burger, "工作区")

    name = Theme.text(activity, 14.5f, p.ink, bold = true).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    lines = Theme.text(activity, 11.5f, p.faint).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }

    val center = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      addView(
        name,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
      addView(
        lines,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }

    val refresh = Theme.text(activity, 18f, p.muted).apply {
      text = "↻"
      gravity = Gravity.CENTER
      includeFontPadding = false
      setPadding(dp(10f), 0, dp(14f), 0)
      isClickable = true
      isFocusable = true
      setOnClickListener {
        // 两个一起刷：线路与服务器列表来自不同接口，只刷一个会出现
        // 「顶栏说离线、抽屉里却是新会话」这种自相矛盾的画面。
        shell.refreshStatus()
        shell.refreshSessions()
      }
    }
    Theme.tag(refresh, "刷新")

    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      addView(
        burger,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT),
      )
      addView(center, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      addView(
        refresh,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT),
      )
    }
    addView(row, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(BAR_DP)))

    val divider = View(activity).apply { setBackgroundDrawable(Theme.rounded(p.line)) }
    addView(divider, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f), Gravity.BOTTOM))

    // 状态栏高度直接顶进 padding：竖屏由系统让位时 inset 是 0，
    // 横屏沉浸时状态栏本来就不显示、inset 也是 0，两种情况都不用分支。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      val top = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top
      if (top != insetTop) {
        insetTop = top
        setPadding(paddingLeft, top, paddingRight, paddingBottom)
      }
      insets
    }
    ViewCompat.requestApplyInsets(this)
  }

  /** 同一份数据重复调用只改文字，不增删子 View；一台机器都没有时也不白屏。 */
  fun render(bootstrap: Bootstrap, statuses: List<LineStatus>) {
    val p = Theme.palette(context)
    val current = statuses.firstOrNull { it.online } ?: statuses.firstOrNull()

    if (current == null) {
      // 已经加过机器、只是还没探到线路时，先拿保存的名字占位。
      // 一律写「还没有添加电脑」会让「正在连」看成「机器丢了」。
      name.setTextColor(p.ink)
      name.text = bootstrap.servers.firstOrNull()?.name?.takeIf { it.isNotEmpty() } ?: "还没有添加电脑"
      lines.text = ""
      return
    }

    name.setTextColor(p.ink)
    name.text = current.name.takeIf { it.isNotEmpty() }
      ?: bootstrap.servers.firstOrNull { it.id == current.id }?.name?.takeIf { it.isNotEmpty() }
      ?: current.id
    lines.text = lineText(current, p)
  }

  /**
   * 顶栏自己吃掉空白处的触摸。宿主是盖在 WebView 上的 FrameLayout，
   * 这里不接的话，点顶栏空白会落到下面那一层 WebView 上。
   */
  override fun onTouchEvent(ev: MotionEvent): Boolean = true

  /** 「内 18ms · 公 42ms」。两个读数各自上色，整行底色是 faint，标签跟着淡下去。 */
  private fun lineText(status: LineStatus, p: Theme.Palette): CharSequence {
    val sb = StringBuilder()
    sb.append("内 ")
    val lanStart = sb.length
    sb.append(valueText(status.lanOk, status.lanMs, status.lanNote))
    val lanEnd = sb.length
    sb.append("  · 公 ")
    val wanStart = sb.length
    sb.append(valueText(status.wanOk, status.wanMs, status.wanNote))
    val wanEnd = sb.length

    val out = SpannableString(sb.toString())
    out.setSpan(
      ForegroundColorSpan(if (status.lanOk) p.lan else p.faint),
      lanStart,
      lanEnd,
      Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
    )
    out.setSpan(
      ForegroundColorSpan(if (status.wanOk) p.wan else p.faint),
      wanStart,
      wanEnd,
      Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
    )
    return out
  }

  /** 通就写毫秒。没通优先用后端给的说明（可能是「隧道没起」这类），再退「不通」。 */
  private fun valueText(ok: Boolean, ms: Long, note: String): String =
    if (ok) ms.toString() + "ms" else note.takeIf { it.isNotEmpty() } ?: "不通"

  private fun dp(value: Float): Int = Theme.dp(context, value)

  private companion object {
    const val BAR_DP = 52f
  }
}
