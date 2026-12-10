package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.text.TextUtils
import android.text.method.ScrollingMovementMethod
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 别的会话有动静时的提醒弹窗。
 *
 * 这是「决策卡」，不是状态通知：用户先看到问题原文，再决定是否现在打开会话。
 * 状态词与会话名只负责定位，不占视觉主位。
 *
 * 弹窗按 [NoticeKind] 分流。完成与失败必须分开，早先用 `asking:Boolean` 把
 * 失败压成「跑完了」，用户会误判结果。
 *
 * 同一时刻只弹一个：谁先来谁占屏，剩下的等下一次快照变化再说，免得连着盖三层。
 *
 * 外壳照底栏浮窗的两层背景：外层 inset 描边框，内层 paper 卡片，四边留一圈白。
 * 窗口按屏宽 92% 内缩，左右露出屏幕间距，深色主题下也能看清卡片边界。
 */

/** 提醒类型。ask/plan/approval 都由 waiting 派生，done/error 由终态派生。 */
internal enum class NoticeKind { ASK, PLAN, APPROVAL, DONE, ERROR }

internal class SessionNoticeDialog(
  private val activity: Activity,
  private val shell: ShellActions,
  private val serverId: String,
  private val session: SessionRow,
  private val kind: NoticeKind,
  private val serverLabel: String,
  private val workspaceLabel: String,
  private val onDismissed: () -> Unit,
) : Dialog(activity) {

  init {
    build()
  }

  override fun show() {
    // 窗口内缩到屏宽 92%：两侧露出屏幕间距，外壳描边不贴住屏幕边。
    window?.let { w ->
      w.setBackgroundDrawableResource(android.R.color.transparent)
      w.setLayout(
        (activity.resources.displayMetrics.widthPixels * 0.92f).toInt(),
        ViewGroup.LayoutParams.WRAP_CONTENT,
      )
    }
    super.show()
  }

  private fun build() {
    val p = Theme.palette(activity)
    val box = DialogStyle.card(activity)
    box.setPadding(dp(20f), dp(20f), dp(20f), dp(16f))

    // 状态行：状态词在前，相对时间靠右。12sp，不抢问题的视觉主位。
    val (statusText, statusColor) = when (kind) {
      NoticeKind.ASK -> GeneratedStrings.t("需要你回答") to p.clayText
      NoticeKind.PLAN -> GeneratedStrings.t("计划待确认") to p.clayText
      NoticeKind.APPROVAL -> GeneratedStrings.t("等待审批") to p.clayText
      NoticeKind.DONE -> GeneratedStrings.t("任务已完成") to p.done
      NoticeKind.ERROR -> GeneratedStrings.t("任务失败") to p.blocked
    }
    val head = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    head.addView(Theme.text(activity, 12f, statusColor, bold = true).apply { text = statusText })
    head.addView(Theme.text(activity, 12f, p.muted).apply {
      text = relativeTime(session.updatedAt)
      gravity = Gravity.END
      layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    })
    box.addView(
      head,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )

    // 会话定位：标题两行封顶，机器与工作区一行省略。
    box.addView(
      Theme.text(activity, 14f, p.ink, bold = true).apply {
        text = session.title.ifEmpty { session.id }
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        setPadding(0, dp(16f), 0, 0)
      },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    val context = listOf(serverLabel, workspaceLabel).filter { it.isNotBlank() }.joinToString(" · ")
    if (context.isNotEmpty()) {
      box.addView(
        Theme.text(activity, 12f, p.muted).apply {
          text = context
          maxLines = 1
          ellipsize = TextUtils.TruncateAt.END
          setPadding(0, dp(4f), 0, 0)
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }

    // 问题区：唯一视觉焦点。16sp 粗体，限高后自己滚，按钮永远留在屏内。
    val bodyText = when (kind) {
      NoticeKind.ASK, NoticeKind.PLAN, NoticeKind.APPROVAL ->
        session.waiting.ifBlank { GeneratedStrings.t("它停下来等你的答复。") }
      NoticeKind.DONE -> GeneratedStrings.t("跑完了，结果还没看过。")
      NoticeKind.ERROR -> session.error.ifBlank { GeneratedStrings.t("上一轮任务没有跑完。") }
    }
    // TextView 自带 maxHeight 与 ScrollingMovementMethod，跟 IO 段同一套限高滚动。
    box.addView(
      Theme.text(activity, 16f, p.ink, bold = true).apply {
        text = bodyText
        setLineSpacing(0f, 1.5f)
        maxHeight = dp(240f)
        movementMethod = ScrollingMovementMethod.getInstance()
        setPadding(dp(14f), dp(14f), dp(14f), dp(14f))
        background = Theme.rounded(p.inset, dp(12f).toFloat())
      },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(16f)
      },
    )

    // 动作区：次操作是忽略，主操作说清动作本身。
    val primaryLabel = when (kind) {
      NoticeKind.ASK -> GeneratedStrings.t("去回答")
      NoticeKind.PLAN -> GeneratedStrings.t("去确认")
      NoticeKind.APPROVAL -> GeneratedStrings.t("去处理")
      NoticeKind.DONE -> GeneratedStrings.t("看结果")
      NoticeKind.ERROR -> GeneratedStrings.t("查看详情")
    }
    val bar = DialogStyle.actionBar(activity)
    bar.addView(
      DialogStyle.button(activity, GeneratedStrings.t("忽略"), p.ink2, bold = false) { dismiss() }.apply {
        minimumHeight = dp(48f)
      },
    )
    bar.addView(
      DialogStyle.button(activity, primaryLabel, p.clay, bold = true) {
        dismiss()
        shell.closeDrawer()
        shell.openSessionInMode(serverId, session.id)
      }.apply { minimumHeight = dp(48f) },
      LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { leftMargin = dp(8f) },
    )
    box.addView(bar)

    // 两层背景：外层壳比内层卡片大一圈，深色主题下也能一眼看出卡片边界。
    val outer = FrameLayout(activity).apply {
      setPadding(dp(12f), dp(12f), dp(12f), dp(12f))
      background = Theme.rounded(p.inset, dp(20f).toFloat(), p.lineStrong, 1f)
      addView(
        box,
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }
    setContentView(outer)
  }

  /** 相对时间：0 与未来时刻不写负数，取不到就留空。 */
  private fun relativeTime(ts: Long): String {
    if (ts <= 0L) return ""
    val minutes = (System.currentTimeMillis() - ts) / 60_000L
    if (minutes <= 0L) return GeneratedStrings.t("刚刚")
    if (minutes < 60L) return GeneratedStrings.t("{minutes} 分钟前", mapOf("minutes" to minutes.toString()))
    val hours = minutes / 60L
    if (hours < 24L) return GeneratedStrings.t("{hours} 小时前", mapOf("hours" to hours.toString()))
    return GeneratedStrings.t("{days} 天前", mapOf("days" to (hours / 24L).toString()))
  }

  private fun dp(value: Float): Int = Theme.dp(activity, value)

  override fun dismiss() {
    super.dismiss()
    onDismissed()
  }
}
