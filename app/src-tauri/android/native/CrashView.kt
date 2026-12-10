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
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * 崩溃记录页：只显示崩溃，不掺运行日志。
 *
 * 和诊断日志分开的理由：出问题时这两件事要分开看。诊断日志回答「崩之前它在干什么」，
 * 这一页回答「怎么崩的」。混在一起时，几百行桥调用会把那一段堆栈淹掉。
 */
@SuppressLint("ViewConstructor")
class CrashView(private val activity: android.app.Activity, private val shell: ShellActions) : FrameLayout(activity) {

  private val body = TextView(activity)
  private val scroller = ScrollView(activity)
  private val title = TextView(activity)
  private var shownText = ""
  /** 状态栏高度：顶栏从它下面开始画，否则标题和按钮压到时钟与信号上。 */
  private var insetTop = 0

  init {
    setBackgroundColor(Theme.palette(activity).paper)
    addView(
      header(),
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(activity, 52f), Gravity.TOP),
    )

    body.textSize = 11.5f
    body.typeface = android.graphics.Typeface.MONOSPACE
    body.setTextColor(Theme.palette(activity).ink2)
    body.setTextIsSelectable(true)
    body.setPadding(
      Theme.dp(activity, 14f),
      Theme.dp(activity, 12f),
      Theme.dp(activity, 14f),
      Theme.dp(activity, 24f),
    )
    scroller.addView(body, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    addView(scroller, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    // 边到边布局下系统栏透明覆盖。这一页没有别的顶栏兜底，不自己让出状态栏，
    // 标题与「刷新 / 复制 / 清空」就会钻到时钟和信号下面。口径与日志页一致：
    // 读 statusBars inset，横屏隐藏时它归零，同一个式子仍然成立。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      applyInsets(insets.getInsets(WindowInsetsCompat.Type.statusBars()).top)
      insets
    }
    ViewCompat.requestApplyInsets(this)
  }

  /** 顶栏与正文一起下移状态栏高度；写回布局参数才会触发重排。 */
  fun applyInsets(top: Int) {
    if (top == insetTop) return
    insetTop = top
    val headerBar = getChildAt(0)
    (headerBar?.layoutParams as? FrameLayout.LayoutParams)?.let {
      it.topMargin = top
      headerBar.layoutParams = it
    }
    val scroll = getChildAt(1)
    (scroll?.layoutParams as? FrameLayout.LayoutParams)?.let {
      it.topMargin = top + Theme.dp(activity, 52f)
      scroll.layoutParams = it
    }
  }

  private fun header(): View {
    val p = Theme.palette(activity)
    val bar = LinearLayout(activity)
    bar.orientation = LinearLayout.HORIZONTAL
    bar.gravity = Gravity.CENTER_VERTICAL
    bar.setPadding(Theme.dp(activity, 12f), 0, Theme.dp(activity, 12f), 0)
    Theme.tag(bar, "crash-head")

    val back = TextView(activity)
    back.text = "←"
    back.textSize = 20f
    back.setTextColor(p.ink)
    back.setPadding(Theme.dp(activity, 8f), Theme.dp(activity, 8f), Theme.dp(activity, 12f), Theme.dp(activity, 8f))
    back.setOnClickListener { shell.closeCrashes() }
    bar.addView(back)

    title.text = GeneratedStrings.t("崩溃记录")
    title.textSize = 16f
    title.typeface = android.graphics.Typeface.DEFAULT_BOLD
    title.setTextColor(p.ink)
    bar.addView(title, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

    bar.addView(action(GeneratedStrings.t("刷新")) { reload() })
    bar.addView(action(GeneratedStrings.t("复制")) { copy() })
    bar.addView(action(GeneratedStrings.t("清空")) {
      shell.flash(CrashLog.clear())
      reload()
    })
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

  fun reload() {
    val parts = mutableListOf<String>()
    // 异常退出提示放最前面：系统杀进程 / SIGSEGV 没有堆栈，这条线索最容易被漏掉。
    val abnormal = ExitTracker.lastAbnormalInfo()
    if (abnormal.isNotBlank()) {
      parts += GeneratedStrings.t("上次异常退出\\n{detail}\\n原因看下面的崩溃记录与诊断日志。系统杀进程或原生崩溃可能没有堆栈。", mapOf("detail" to abnormal.toString()))
    }
    val timeline = ExitTracker.timeline()
    if (timeline.isNotBlank()) {
      parts += GeneratedStrings.t("退出时间线\\n{timeline}", mapOf("timeline" to timeline))
    }
    val crash = CrashLog.read()
    parts += if (crash.isBlank()) {
      GeneratedStrings.t("没有崩溃记录。\n\n这里只收未捕获异常与 Rust panic；进程被系统直接杀掉不会留下记录。")
    } else {
      crash
    }
    shownText = parts.joinToString("\n\n")
    body.text = shownText
  }

  private fun copy() {
    val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val text = shownText.ifBlank { CrashLog.read() }
    if (text.isBlank()) {
      shell.flash(GeneratedStrings.t("没有可复制的内容"))
      return
    }
    cm.setPrimaryClip(ClipData.newPlainText(GeneratedStrings.t("崩溃记录"), text))
    shell.flash(GeneratedStrings.t("已复制"))
  }
}