package com.yekz.dshpocket.native

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * 诊断日志页：把 Rust 侧记的桥调用、会话聚合过程、失败原因原样显示出来。
 *
 * 真机上拿不到 logcat，用户也只能拍照。所以这一页要满足三件事：
 * 1. 一进来就显示最近一批，不用等第二次刷新；
 * 2. 能复制，粘到聊天里比截图清楚；
 * 3. 等宽字体、可滚动、长行不折成一片，免得看不出是在哪一步断的。
 */
@SuppressLint("ViewConstructor")
class LogView(private val activity: android.app.Activity, private val shell: NativeShell) : FrameLayout(activity) {

  private val body = TextView(activity)
  private val scroller = ScrollView(activity)
  private val title = TextView(activity)
  private var text = ""

  init {
    setBackgroundColor(Theme.palette(activity).surface)
    addView(header(), FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, 52f), Gravity.TOP,
    ))
    body.setTextColor(Theme.palette(activity).ink)
    body.textSize = 11f
    body.typeface = android.graphics.Typeface.MONOSPACE
    body.setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 8f), Theme.dp(activity, 12f), Theme.dp(activity, 24f))
    scroller.addView(body, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    val lp = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    lp.topMargin = Theme.dp(activity, 52f)
    addView(scroller, lp)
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
        text = next
        body.text = next
        title.text = "日志 · ${next.lines().size} 行"
        scroller.post { scroller.fullScroll(View.FOCUS_DOWN) }
      }
    }
  }

  private fun copy() {
    if (text.isEmpty()) return
    val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    cm.setPrimaryClip(ClipData.newPlainText("dsh-pocket 日志", text))
    shell.flash("日志已复制")
  }
}
