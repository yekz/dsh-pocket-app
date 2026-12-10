package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import java.util.Calendar

/**
 * 点机器行的心跳条弹出来的诊断面板：先给结论，诊断按需展开。
 *
 * 版面照参考稿：机器名 + 当前线路读数 → 5 分钟折线 → 最快/平均/最慢 → 最近连接
 * → 「诊断」可折叠。默认展开诊断：内容本就不多，首屏直接给全，不用再点一次。
 *
 * 所有诊断项都读真实数据（心跳窗口、线路结果、App 版本、宿主平台）。
 * 没有采集到的项宁可不画，也不编一个「正常」——诊断面板写假读数，比没有面板更糟。
 */
class HeartbeatPanel(
  private val activity: Activity,
  private val shell: ShellActions,
  private val serverId: String,
  private val machineName: String,
  private val platform: String,
) : Dialog(activity) {

  private val p = Theme.palette(activity)

  private val head = Theme.text(activity, 16f, p.ink, Theme.Face.SERIF_BOLD)
  private val stateDot = Glyphs.Dot(activity, p.pulse, 5f)
  private val state = Theme.text(activity, 10.5f, p.muted, Theme.Face.MONO)
  private val chart = BeatChart(activity)
  private val stats = ArrayList<TextView>(3)
  private val lastLine = Theme.text(activity, 11f, p.faint, Theme.Face.MONO)
  private val detail = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
  private val chevron = Theme.text(activity, 12.5f, p.faint)

  private var expanded = true
  private var current: LineStatus? = null

  init {
    head.text = machineName
    build()
  }

  override fun show() {
    DialogStyle.sizeWindow(activity, this)
    super.show()
  }

  /** 每隔几秒探一次，面板开着就别让读数停在打开那一刻。 */
  fun refresh(status: LineStatus) {
    current = status
    // ms=0 是探测没拿到延迟，不是「极快」。reachable 为真但 ms=0 时也算没通，
    // 不点亮、不写「· 0 ms」，免得把一次探测失败读成瞬时最快。
    val known = status.reachable && status.ms > 0
    val tone = if (known) Beat.tone(p) else p.off
    stateDot.setColor(tone)

    // 用户可见称呼固定三种：内网 / 中转 / Tailcat（m01912）。
    val channel = when (status.channel) {
      "lan" -> GeneratedStrings.t("内网")
      "tailcat" -> "Tailcat"
      "relay", "wan" -> GeneratedStrings.t("中转")
      else -> GeneratedStrings.t("不通")
    }
    state.text = if (known) "$channel · ${status.ms} ms" else channel
    state.setTextColor(if (known) p.muted else p.off)

    val now = System.currentTimeMillis()
    // 窗口最多 60 格、退避后能跨五个多小时。先取最近一段，再按真实时间戳裁到 5 分钟，
    // 面板与折线只画这段时间里的采样，不把整段历史全铺上来。
    val window = status.beat
      .takeLast(Beat.PANEL_CELLS)
      .filter { it.at >= now - Beat.PANEL_WINDOW_MS }
    chart.bind(window, now, status.channel)
    bindStats(window)
    bindLast(status, now)
    bindDetail(status, window)
  }

  // ---- 版面 ----

  private fun build() {
    val card = DialogStyle.card(activity)

    val top = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      addView(head, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      addView(stateDot, LinearLayout.LayoutParams(dp(5f), dp(5f)).apply { rightMargin = dp(4f) })
      addView(state, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    card.addView(top, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    card.addView(
      chart,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56f)).apply { topMargin = dp(10f) },
    )

    val axis = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      addView(Theme.text(activity, 10.5f, p.faint).apply { text = GeneratedStrings.t("5 分钟前") },
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      addView(Theme.text(activity, 10.5f, p.faint).apply { text = GeneratedStrings.t("现在") },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    card.addView(axis, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4f) })

    val statRow = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
    for (label in listOf(GeneratedStrings.t("最快"), GeneratedStrings.t("平均"), GeneratedStrings.t("最慢"))) {
      val cell = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        addView(Theme.text(activity, 10.5f, p.faint).apply { text = label })
        val value = Theme.text(activity, 15f, p.ink, Theme.Face.MONO).apply { text = "—" }
        stats.add(value)
        addView(value, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      }
      statRow.addView(cell, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    }
    card.addView(statRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12f) })

    card.addView(lastLine, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12f) })

    card.addView(
      View(activity).apply { setBackgroundDrawable(Theme.rounded(p.line)) },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f)).apply { topMargin = dp(14f) },
    )

    val toggle = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, dp(12f), 0, dp(10f))
      addView(Theme.text(activity, 12.5f, p.ink2).apply { text = GeneratedStrings.t("诊断") },
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      chevron.text = "⌃"
      addView(chevron, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      isClickable = true
      setOnClickListener {
        expanded = !expanded
        detail.visibility = if (expanded) View.VISIBLE else View.GONE
        chevron.text = if (expanded) "⌃" else "⌄"
        current?.let(::refresh)
      }
    }
    card.addView(toggle, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    detail.visibility = View.VISIBLE
    card.addView(detail, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    val bar = DialogStyle.actionBar(activity)
    bar.addView(DialogStyle.button(activity, GeneratedStrings.t("关闭"), p.ink2, bold = false) { dismiss() })
    card.addView(bar)

    setContentView(card)
  }

  // ---- 内容 ----

  private fun bindStats(window: List<BeatSample>) {
    val known = window.mapNotNull { it.ms }
    if (known.isEmpty()) {
      for (v in stats) v.text = "—"
      return
    }
    stats[0].text = "${known.min()} ms"
    stats[1].text = "${known.sum() / known.size} ms"
    stats[2].text = "${known.max()} ms"
  }

  private fun bindLast(status: LineStatus, now: Long) {
    val last = status.beat.lastOrNull { it.ms != null }
    if (last == null) {
      lastLine.text = GeneratedStrings.t("最近连接 —")
      return
    }
    val channel = when (last.ch) {
      "lan" -> GeneratedStrings.t("内网")
      "tailcat" -> "Tailcat"
      "relay", "wan" -> GeneratedStrings.t("中转")
      else -> GeneratedStrings.t("不通")
    }
    lastLine.text = GeneratedStrings.t("最近连接 {time} · {channel}", mapOf("time" to hhmm(last.at), "channel" to channel))
  }

  /**
   * 诊断项。仓库里能读到的才写，读不到的整行不出现：
   * 参考稿里的「列表推送」「Tailcat 隧道」这些本壳没有采集，不画。
   */
  private fun bindDetail(status: LineStatus, window: List<BeatSample>) {
    detail.removeAllViews()

    val first = status.beat.firstOrNull()
    if (first != null) row(GeneratedStrings.t("检测开始于"), hhmm(first.at))
    val ok = window.count { it.ms != null }
    if (window.isNotEmpty()) row(GeneratedStrings.t("近五分钟采样"), GeneratedStrings.t("成功 {ok}/{total} 次", mapOf("ok" to ok.toString(), "total" to window.size.toString())))
    row(GeneratedStrings.t("设备连接"), if (status.reachable) GeneratedStrings.t("可用") else GeneratedStrings.t("不可用"))

    // 纯链路延时是默认读数（标题、折线、统计都用它）；完整请求耗时往后排，
    // 它含 TLS 与宿主处理，比链路大一截，两个数并排才看得出慢在哪一段。
    // 三条线路按「内网 / 中转 / Tailcat」固定顺序，选中哪条就用它的纯链路数。
    val conn = when (status.channel) {
      "lan" -> status.lanConnMs
      "tailcat" -> status.tailcatConnMs
      else -> status.wanConnMs
    }
    // 换网中：这一栏的读数是上一张网的，写清楚在换网，别让它冒充当前值。
    if (status.switching) {
      row(GeneratedStrings.t("当前线路"), GeneratedStrings.t("切换中"))
    } else {
      row(GeneratedStrings.t("纯链路"), conn?.let { "$it ms" } ?: "—")
    }
    // 中继口是页面到底开在哪里的判据：未启动就说明整页开在真实线路上，
    // 插件缓存不命中、换网会重载——这一行让那类问题不用再猜。
    val port = shell.relayPort
    row(
      GeneratedStrings.t("页面地址"),
      if (port > 0) "127.0.0.1:$port"
      else GeneratedStrings.t("未走中继（真实线路）") + shell.relayNote.takeIf { it.isNotEmpty() }?.let { " · $it" }.orEmpty(),
    )
    // 插件包哈希：手机按它决定清不清这台机器的缓存。显示出来才能判断
    // 「缓存该不该失效」是插件没上报，还是哈希真的变了。
    row(
      GeneratedStrings.t("插件包哈希"),
      status.pluginRev.ifEmpty { GeneratedStrings.t("未上报（那台电脑的插件需更新）") },
    )
    row(GeneratedStrings.t("完整请求 · 内网"), lineValue(status.lanOk, status.lanMs, status.lanNote))
    row(GeneratedStrings.t("完整请求 · 中转"), lineValue(status.wanOk, status.wanMs, status.wanNote))
    // 第三条线是 Tailcat（m01912 定的称呼）：现在真的采集了它的 ok/ms/note，
    // 所以画成正常行，不再是「没数据不许画」的旧约束。
    // 完整请求看 tailcatMs。以前这里取 `tailcatConnMs ?: tailcatMs`，把纯链路
    // 当成完整请求写，和上两行的口径不一致，同一栏里出现两个量。
    row(GeneratedStrings.t("完整请求 · Tailcat"), lineValue(status.tailcatOk, status.tailcatMs, status.tailcatNote))

    val version = shell.bootstrap.version
    if (version.isNotEmpty()) row(GeneratedStrings.t("App 版本"), version)
    if (platform.isNotEmpty()) row(GeneratedStrings.t("电脑系统"), platform)
    rowAction(GeneratedStrings.t("插件缓存"), { GeneratedStrings.t("{detail} · 清空重下", mapOf("detail" to PluginCache.describe())) }) {
      shell.flash(PluginCache.clear() + GeneratedStrings.t("，下次打开重新下载"))
    }
  }

  private fun lineValue(ok: Boolean, ms: Long, note: String): String = when {
    ok && ms > 0 -> "$ms ms"
    note.isNotEmpty() -> note
    else -> GeneratedStrings.t("未配置")
  }

  /**
   * 一行「左边标签、右边读数」，读数可点，点完按 [fresh] 重算读数。
   *
   * 插件缓存是唯一需要用户动手的诊断项：`rev` 只看文件元数据，插件重装后内容可能变了而
   * rev 没变，这时只能靠人点一下清空，让下一次打开重新下载。
   */
  private fun rowAction(label: String, fresh: () -> String, onClick: () -> Unit) {
    val line = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, dp(4f), 0, dp(4f))
      addView(
        Theme.text(activity, 11.5f, p.muted).apply { text = label },
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
      )
    }
    val action = Theme.text(activity, 11.5f, p.clay).apply { text = fresh() }
    val tap = View.OnClickListener {
      onClick()
      action.text = fresh()
    }
    line.addView(
      action,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = dp(12f)
      },
    )
    line.setOnClickListener(tap)
    action.setOnClickListener(tap)
    detail.addView(line, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
  }

  /** 一行「左边标签、右边读数」。标签淡一档，读数能对上位数就靠右缘。 */
  private fun row(label: String, value: String) {
    val line = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, dp(4f), 0, dp(4f))
      addView(
        Theme.text(activity, 11.5f, p.muted).apply { text = label },
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
      )
      addView(
        Theme.text(activity, 11.5f, p.ink2).apply {
          text = value
          maxLines = 2
          // 延迟、错误、地址这些值正是要贴出去问人的，允许长按选中一段。
          setTextIsSelectable(true)
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          leftMargin = dp(12f)
        },
      )
    }
    detail.addView(line, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
  }

  private fun hhmm(at: Long): String {
    if (at <= 0) return "—"
    val c = Calendar.getInstance().apply { timeInMillis = at }
    return "%02d:%02d".format(c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE))
  }

  private fun dp(value: Float): Int = Theme.dp(activity, value)
}