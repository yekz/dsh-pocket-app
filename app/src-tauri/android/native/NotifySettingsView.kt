package com.yekz.dshpocket.native

import android.app.Activity
import android.text.TextUtils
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
 * 「通知与权限」二级页。
 *
 * 为什么单独一页：通知是 App 级的事，和连着哪台电脑无关。设置页里原来那组
 * 「按事件类型通知」写的是电脑插件，切机器就跳、断网就报错；这里全部改成
 * App 本地偏好（[NotifyPrefs]）+ 系统状态（[NotifyStatus]），点一行能跳到
 * 系统对应开关，返回后 [render] 重读真值。
 *
 * 系统权限（总开关 / 渠道重要度 / 省电 / 后台）App 改不了，只能显示 + 跳转；
 * 事件类别开关是 App 自己的偏好，可以在这里直接切。
 */
class NotifySettingsView(
  private val activity: Activity,
  private val shell: ShellActions,
) : FrameLayout(activity) {

  private val palette: Theme.Palette get() = Theme.palette(context)

  /** 顶栏吃掉状态栏高度，滚动内容贴底。 */
  private val header = FrameLayout(activity)
  private val body = LinearLayout(activity)

  /** 每次进页面 / 从系统页返回都重画：系统状态可能已被用户改过。 */
  fun render() {
    body.removeAllViews()
    val p = palette

    body.addView(groupLabel(GeneratedStrings.t("通知")))
    val enabled = NotifyStatus.notificationsEnabled(activity)
    body.addView(
      statusRow(
        GeneratedStrings.t("允许通知"),
        if (enabled) GeneratedStrings.t("已允许") else GeneratedStrings.t("未允许 · 去设置"),
        if (enabled) p.lan else p.off,
      ) { NotifyStatus.openAppNotifications(activity) },
    )
    body.addView(divider())

    val channels = NotifyStatus.channels(activity)
    val askChannel = channels.firstOrNull()
    body.addView(
      statusRow(
        GeneratedStrings.t("实时活动"),
        askChannel?.label ?: GeneratedStrings.t("未设置"),
        if (askChannel?.importance == android.app.NotificationManager.IMPORTANCE_NONE) p.off else p.muted,
      ) {
        if (askChannel != null) NotifyStatus.openChannel(activity, askChannel.channelId)
        else NotifyStatus.openAppNotifications(activity)
      },
    )
    body.addView(divider())

    body.addView(groupLabel(GeneratedStrings.t("通知类别")))
    // App 本地偏好：点一下就地切换，和电脑无关。下面再给一行跳系统渠道设置。
    for (kind in NotifyPrefs.KINDS) {
      val label = kindLabel(kind)
      val on = NotifyPrefs.kindEnabled(activity, kind)
      val ch = channels.firstOrNull { it.kind == kind }
      val desc = ch?.label ?: kindDesc(kind)
      body.addView(
        toggleRow(label, desc, on) {
          val next = !NotifyPrefs.kindEnabled(activity, kind)
          NotifyPrefs.setKindEnabled(activity, kind, next)
          shell.flash(GeneratedStrings.t("{label} 已{state}", mapOf("label" to label, "state" to (if (next) "打开" else "关闭"))))
          render()
        },
      )
      body.addView(divider())
    }

    val systemRow = statusRow(GeneratedStrings.t("系统通知类别"), GeneratedStrings.t("逐类静音 · 去设置"), p.muted) {
      NotifyStatus.openAppNotifications(activity)
    }
    body.addView(systemRow)
    body.addView(divider())

    body.addView(groupLabel(GeneratedStrings.t("后台运行")))
    val unrestricted = NotifyStatus.batteryUnrestricted(activity)
    body.addView(
      statusRow(
        GeneratedStrings.t("省电策略"),
        if (unrestricted) GeneratedStrings.t("无限制") else GeneratedStrings.t("未设为无限制 · 去设置"),
        if (unrestricted) p.lan else p.off,
      ) { NotifyStatus.openBatteryOptimization(activity) },
    )
    body.addView(divider())

    val restricted = NotifyStatus.backgroundRestricted(activity)
    body.addView(
      statusRow(
        GeneratedStrings.t("系统后台限制"),
        if (restricted) GeneratedStrings.t("已限制 · 去设置") else GeneratedStrings.t("正常"),
        if (restricted) p.off else p.lan,
      ) { NotifyStatus.openAppDetails(activity) },
    )
    body.addView(divider())

    body.addView(
      Theme.text(activity, 11f, p.faint).apply {
        text = GeneratedStrings.t("在打开的系统页里选「省电策略 / 电池」改成「无限制」。\n") +
          GeneratedStrings.t("小米、OPPO 等系统安装后默认关掉「悬浮通知」和「锁屏显示」，这是系统对新应用的默认值，不是 App 的设置。")
        setPadding(dp(2f), dp(10f), dp(2f), dp(4f))
      },
    )
  }

  init {
    setBackgroundColor(palette.paper)

    val back = Theme.text(activity, 20f, palette.ink).apply {
      text = "←"
      gravity = Gravity.CENTER
    }
    Theme.tag(back, GeneratedStrings.t("返回"))
    back.setOnClickListener { shell.closeNotifySettings() }
    header.addView(
      back,
      FrameLayout.LayoutParams(dp(44f), dp(56f), Gravity.START).apply { leftMargin = dp(2f) },
    )
    header.addView(
      Theme.text(activity, 16f, palette.ink, bold = true).apply {
        text = GeneratedStrings.t("通知与权限")
        gravity = Gravity.CENTER
      },
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(56f), Gravity.CENTER),
    )

    body.orientation = LinearLayout.VERTICAL
    body.setPadding(dp(14f), dp(10f), dp(14f), dp(24f))
    val scroller = ScrollView(activity).apply {
      isFillViewport = true
      overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
    }
    scroller.addView(
      body,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )

    val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    column.addView(header, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    column.addView(scroller, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    addView(column, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      header.setPadding(dp(6f), bars.top, dp(6f), 0)
      body.setPadding(dp(14f), dp(10f), dp(14f), dp(24f) + bars.bottom)
      insets
    }
  }

  /** 只读状态行：点一下跳系统设置，右侧值用颜色区分好不好。 */
  private fun statusRow(label: String, value: String, valueColor: Int, onClick: () -> Unit): LinearLayout {
    val row = baseRow(label) {
      addView(
        Theme.text(activity, 12f, valueColor).apply {
          text = value
          maxLines = 1
          ellipsize = TextUtils.TruncateAt.END
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }
    row.setOnClickListener { onClick() }
    return row
  }

  /** App 本地开关行：右边显示「开/关」，点击就地切换。 */
  private fun toggleRow(label: String, desc: String, on: Boolean, onClick: () -> Unit): LinearLayout {
    val p = palette
    val left = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    left.addView(Theme.text(activity, 14f, p.ink).apply { text = label })
    left.addView(Theme.text(activity, 11f, p.faint).apply { text = desc })
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = dp(54f)
      setPadding(dp(16f), dp(6f), dp(16f), dp(6f))
      isClickable = true
    }
    row.addView(left, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    row.addView(
      Theme.text(activity, 12f, if (on) p.lan else p.off).apply {
        text = if (on) GeneratedStrings.t("开") else GeneratedStrings.t("关")
        gravity = Gravity.END
      },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    row.setOnClickListener { onClick() }
    return row
  }

  private fun baseRow(label: String, addValue: LinearLayout.() -> Unit): LinearLayout {
    val p = palette
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = dp(48f)
      setPadding(dp(16f), 0, dp(16f), 0)
      isClickable = true
    }
    row.addView(
      Theme.text(activity, 14f, p.ink).apply { text = label },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    row.addValue()
    return row
  }

  private fun groupLabel(text: String): TextView =
    Theme.text(activity, 11f, palette.faint, bold = true).apply {
      this.text = text
      letterSpacing = 0.08f
      setPadding(dp(2f), dp(12f), dp(2f), dp(8f))
    }

  private fun divider(): View = View(activity).apply {
    setBackgroundColor(palette.line)
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f))
  }

  private fun kindLabel(kind: String): String = when (kind) {
    "ask" -> GeneratedStrings.t("等你回答")
    "plan" -> GeneratedStrings.t("计划评审")
    "approval" -> GeneratedStrings.t("待审批")
    "done" -> GeneratedStrings.t("任务完成")
    "error" -> GeneratedStrings.t("任务失败")
    else -> kind
  }

  private fun kindDesc(kind: String): String = when (kind) {
    "ask", "plan", "approval", "error" -> GeneratedStrings.t("重要，可弹横幅·锁屏跟随系统")
    else -> GeneratedStrings.t("低，不打扰")
  }

  private fun dp(value: Float): Int = Theme.dp(activity, value)
}