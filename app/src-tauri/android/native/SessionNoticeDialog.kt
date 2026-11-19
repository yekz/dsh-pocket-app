package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.view.ViewGroup
import android.widget.LinearLayout

/**
 * 别的会话有动静时的提醒弹窗。
 *
 * 和升级提示用同一副壳（[DialogStyle]），因为用户对「右下角两个动作」这件事
 * 只需要学一次。这里只摆信息与两个出口：
 *   - 查看：跳到那条会话（抽屉里它仍然留着状态点，只是这一条提醒被消费掉了）；
 *   - 忽略：只关掉这次提醒。**那条会话在抽屉「进行中」里仍然会是蓝点或红问号**，
 *     因为「有待处理」是会话自己的状态，不会因为我打了个招呼就消失。
 *
 * 同一时刻只弹一个：谁先来谁占屏，剩下的等下一次快照变化再说，免得连着盖三层。
 */
class SessionNoticeDialog(
  private val activity: Activity,
  private val shell: ShellActions,
  private val serverId: String,
  private val session: SessionRow,
  private val asking: Boolean,
  private val onDismissed: () -> Unit,
) : Dialog(activity) {

  init {
    build()
  }

  override fun show() {
    DialogStyle.sizeWindow(activity, this)
    super.show()
  }

  private fun build() {
    val p = Theme.palette(activity)
    val box = DialogStyle.card(activity)
    box.addView(DialogStyle.title(activity, if (asking) "有条会话在等你回答" else "有条会话跑完了"))

    val label = session.title.takeIf { it.isNotEmpty() } ?: session.id
    box.addView(DialogStyle.subtitle(activity, label))

    // 待答就把问题原文摆出来：只写「在等你回答」还得点进去才知道问什么，
    // 弹出这一层的目的正是「不点进去也能判断要不要现在处理」。
    if (asking) {
      box.addView(DialogStyle.body(activity, session.waiting.ifBlank { "它停下来等你的答复。" }))
    } else {
      box.addView(DialogStyle.body(activity, "跑完了，结果还没看过。"))
    }

    val bar = DialogStyle.actionBar(activity)
    bar.addView(DialogStyle.button(activity, "忽略", p.ink2, bold = false) { dismiss() })
    bar.addView(
      DialogStyle.button(activity, "查看", p.clay, bold = true) {
        dismiss()
        shell.closeDrawer()
        shell.openSessionInMode(serverId, session.id)
      },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = DialogStyle.dp(activity, 8f)
      },
    )
    box.addView(bar)

    setContentView(box)
  }

  override fun dismiss() {
    super.dismiss()
    onDismissed()
  }
}