package com.yekz.dshpocket.native

import android.app.Activity
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 打开会话时的全屏进度层：把「点了之后这几秒在干什么」逐条写出来。
 *
 * 为什么必须做在原生层：这条链路的进度原本走 `pocket://progress`，消费者是本地列表页的
 * JS（`app/src/main.js`）。跨机器切会话要导航到目标电脑的页面，导航一走，那个 JS 就不
 * 存在了——后半程（页面启动、点开会话）没有任何宿主能画。原生层在导航期间一直在，能一路
 * 显示到页面自己接上。
 *
 * 步骤由 Rust 推（`open-progress` 事件），Kotlin 只负责画。每一行在收到时才追加，不预告
 * 后面还有几步：「页面已在中继上」这类路径会跳过导航与启动两段，预告了会停在没发生的那行。
 */
class OpenProgressOverlay(private val activity: Activity) : FrameLayout(activity) {

  private val p = Theme.palette(activity)
  private val main = Handler(Looper.getMainLooper())

  private val card = LinearLayout(activity)
  private val head = Theme.text(activity, 11f, p.muted, Theme.Face.MONO)
  private val title = Theme.text(activity, 17f, p.ink, Theme.Face.SERIF_BOLD)
  // 这一行写「打开的是哪个会话」，一辈子只写一次。别拿它显进度：进度在步骤行里，
  // 两处写同一句话，用户会以为是两条不同的信息。
  private val subtitle = Theme.text(activity, 13.5f, p.ink2)
  private val steps = LinearLayout(activity)
  // 右对齐：总用时是读数，跟在句尾容易看成一行的最后几个字。
  private val foot = Theme.text(activity, 11f, p.faint, Theme.Face.MONO).apply {
    gravity = Gravity.END
  }

  /** 步骤行，按到达顺序追加；最后一行是「正在做」。 */
  private val rows = ArrayList<Row>()

  /** 当前这次的总起点；0 表示没在显示。 */
  private var startedAt = 0L

  /** 硬兜底：无论如何 15 秒后收掉，别让一层遮罩把页面永久盖死。 */
  private val hardStop = Runnable { finish() }

  private val tick = object : Runnable {
    override fun run() {
      if (startedAt <= 0L) return
      paintElapsed()
      main.postDelayed(this, 200L)
    }
  }

  private class Row(val stage: String, val label: TextView, val elapsed: TextView, val dot: TextView) {
    var at: Long = 0L

    /** 这一步的原始文案。实时尾巴（已传多少字节）只追加在它后面，不动原文。 */
    var base: String = ""
  }

  init {
    visibility = View.GONE
    isClickable = true
    // 遮罩本身半透明：用户看得见底下页面正在加载，又不至于把注意力全引到正文上。
    setBackgroundColor(withAlpha(p.paper, 0.93f))
    setOnClickListener { finish() } // 点一下就撤：进度只是告知，不拦人。
    build()
  }

  private fun build() {
    card.orientation = LinearLayout.VERTICAL
    card.setPadding(dp(20f), dp(18f), dp(20f), dp(16f))
    card.background = Theme.rounded(p.paper, radiusPx = dp(14f).toFloat(), stroke = p.line, strokeDp = 1f)
    card.isClickable = true // 吃掉点击，避免点卡片空白也把遮罩撤掉

    head.text = GeneratedStrings.t("正在打开")
    card.addView(head, lp())
    card.addView(title, lp(top = 4f))
    card.addView(subtitle, lp(top = 4f))

    steps.orientation = LinearLayout.VERTICAL
    card.addView(steps, lp(top = 14f))

    card.addView(
      View(activity).apply { setBackgroundColor(p.line) },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f)).apply { topMargin = dp(14f) },
    )
    card.addView(foot, lp(top = 10f))

    addView(
      card,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.CENTER,
      ).apply {
        leftMargin = dp(24f)
        rightMargin = dp(24f)
      },
    )
  }

  // ---- 对外 ----

  /**
   * 开始一次显示。`server` 是目标电脑名，`session` 是会话标题（拿不到就空）。
   */
  fun begin(server: String, session: String) {
    main.removeCallbacks(hardStop)
    main.removeCallbacks(tick)
    for (r in rows) steps.removeView(r.label.parent as View)
    rows.clear()
    startedAt = System.currentTimeMillis()
    title.text = if (server.isBlank()) GeneratedStrings.t("另一台电脑") else server
    subtitle.text = if (session.isBlank()) "" else session
    foot.text = GeneratedStrings.t("已用 0 ms")
    visibility = View.VISIBLE
    alpha = 1f
    main.post(tick)
    main.postDelayed(hardStop, HARD_STOP_MS)
  }

  /**
   * 收到一步。重复的 stage 只更新文案与计时（探测会连着报「内网不通，改试公网」这类
   * 中间态），不重复插行。
   */
  fun stage(stage: String, text: String) {
    if (startedAt <= 0L) return
    val now = System.currentTimeMillis()
    val last = rows.lastOrNull()
    when {
      last != null && last.stage == stage -> {
        last.base = text
        last.label.text = text
      }
      else -> {
        // 上一步收尾：把「正在做」的行改成已完成的样子，耗时定格。
        last?.let {
          it.dot.text = "✓"
          it.dot.setTextColor(p.lan)
          it.label.setTextColor(p.ink2)
          it.elapsed.text = millis(now - it.at)
        }
        val row = addRow(stage, text, now)
        rows.add(row)
      }
    }
    paintElapsed()
    if (stage == STAGE_OPEN) main.postDelayed({ finish() }, OPEN_GRACE_MS)
    if (stage == STAGE_DONE || stage == STAGE_FAIL) {
      main.postDelayed({ finish() }, if (stage == STAGE_FAIL) FAIL_GRACE_MS else 160L)
    }
  }

  /**
   * 给最后一行挂一条实时尾巴（比如「3 次请求 · 0.4 MB」）。
   *
   * 用户要分辨的是「这几秒在下载」还是「这几秒在解析」：字节在涨就是下载，字节不动就是
   * 页面自己在算。这只能边等边看，事后报一个总数反而让人怀疑是不是漏计。
   */
  fun tail(suffix: String) {
    if (startedAt <= 0L) return
    val row = rows.lastOrNull() ?: return
    row.label.text = if (suffix.isEmpty()) row.base else "${row.base} · $suffix"
  }

  /** 收掉遮罩。幂等：重复调用只做一次淡出。 */
  fun finish() {
    if (startedAt <= 0L) return
    startedAt = 0L
    main.removeCallbacks(tick)
    main.removeCallbacks(hardStop)
    animate().alpha(0f).setDuration(180L).withEndAction {
      visibility = View.GONE
      alpha = 1f
    }.start()
  }

  /**
   * 一步都没收到就失败了（比如连电脑都没找到）：直接把结论写出来，停两秒半再收。
   *
   * 不能让失败也走 [finish] 的沉默淡出——那样用户只看到「一闪而过的进度层」，
   * 反而比没有这层更让人困惑。
   */
  fun fail(text: String) {
    if (startedAt <= 0L) begin("", "")
    stage(STAGE_FAIL, text)
  }

  // ---- 版面 ----

  private fun addRow(stage: String, label: String, now: Long): Row {
    val line = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, dp(5f), 0, dp(5f))
    }
    val dot = Theme.text(activity, 11f, p.clay, Theme.Face.MONO).apply { text = "•" }
    val line1 = Theme.text(activity, 12.5f, p.ink).apply { text = label }
    val elapsed = Theme.text(activity, 11f, p.faint, Theme.Face.MONO).apply { text = "" }
    line.addView(dot, LinearLayout.LayoutParams(dp(14f), ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(6f) })
    line.addView(line1, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    line.addView(elapsed, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    steps.addView(line, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    return Row(stage, line1, elapsed, dot).also {
      it.at = now
      it.base = label
    }
  }

  /** 当前行显示「已经等了多久」，底部显示总耗时。 */
  private fun paintElapsed() {
    if (startedAt <= 0L) return
    val now = System.currentTimeMillis()
    rows.lastOrNull()?.elapsed?.text = millis(now - rows.last().at)
    foot.text = GeneratedStrings.t("已用 {elapsed}", mapOf("elapsed" to millis(now - startedAt)))
  }

  /**
   * 一律写毫秒。秒的小数位会把「0.4 秒」和「4 秒」写成同一量级的两个数，
   * 而这几步真正要分辨的正是几百毫秒的差别。
   */
  private fun millis(ms: Long): String = "${ms} ms"

  private fun lp(top: Float = 0f) = LinearLayout.LayoutParams(
    ViewGroup.LayoutParams.MATCH_PARENT,
    ViewGroup.LayoutParams.WRAP_CONTENT,
  ).apply { topMargin = dp(top) }

  private fun dp(v: Float): Int = Theme.dp(activity, v)

  private fun withAlpha(color: Int, alpha: Float): Int = Color.argb(
    (alpha * 255).toInt(),
    Color.red(color),
    Color.green(color),
    Color.blue(color),
  )

  private companion object {
    const val STAGE_OPEN = "open"
    const val STAGE_DONE = "done"
    const val STAGE_FAIL = "fail"

    /** 会话点开后留一点时间给首帧，太早撤会看到「白一下」。 */
    const val OPEN_GRACE_MS = 1_200L

    /** 失败文案要能读完，比成功多停一会儿。 */
    const val FAIL_GRACE_MS = 2_600L

    const val HARD_STOP_MS = 15_000L
  }
}
