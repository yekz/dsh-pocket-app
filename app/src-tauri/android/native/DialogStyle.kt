package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 两个提示弹窗共用的外壳（升级提示、会话提醒）。
 *
 * 单独抽出来是因为它们本来就该长得一样：都是「标题 + 两句说明 + 右下角两个动作」。
 * 各写一份的话，改动时总有一个被漏掉——之前这类卡片就在深色主题下露过白底。
 */
object DialogStyle {

  /** 卡片主体：圆角、内边距，不带阴影（系统默认窗口背景会先被清掉）。 */
  fun card(activity: Activity): LinearLayout {
    val p = Theme.palette(activity)
    return LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(activity, 20f), dp(activity, 18f), dp(activity, 20f), dp(activity, 10f))
      background = Theme.rounded(p.surface, dp(activity, 16f).toFloat())
    }
  }

  fun title(activity: Activity, text: String): TextView {
    val p = Theme.palette(activity)
    return Theme.text(activity, 16f, p.ink, bold = true).apply { this.text = text }
  }

  /** 副标题：版本号、会话名这类补充信息，比正文淡一档。 */
  fun subtitle(activity: Activity, text: String): TextView {
    val p = Theme.palette(activity)
    return Theme.text(activity, 13f, p.muted).apply {
      this.text = text
      setPadding(0, dp(activity, 6f), 0, 0)
    }
  }

  /** 正文：条目、问题原文。行距放宽，中文长句才不挤成一团。 */
  fun body(activity: Activity, text: String): TextView {
    val p = Theme.palette(activity)
    return Theme.text(activity, 13f, p.ink2).apply {
      this.text = text
      setPadding(0, dp(activity, 12f), 0, 0)
      setLineSpacing(dp(activity, 4f).toFloat(), 1.2f)
    }
  }

  /** 右下角的动作行。 */
  fun actionBar(activity: Activity): LinearLayout = LinearLayout(activity).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.END
    setPadding(0, dp(activity, 14f), 0, 0)
  }

  fun button(activity: Activity, label: String, color: Int, bold: Boolean, onClick: () -> Unit): TextView {
    return Theme.text(activity, 14f, color, bold).apply {
      text = label
      gravity = Gravity.CENTER
      setPadding(dp(activity, 12f), dp(activity, 8f), dp(activity, 12f), dp(activity, 8f))
      setOnClickListener { onClick() }
    }
  }

  /** 宽度取屏幕九成：太宽在平板上像一张纸，太窄长文案会被挤成很多行。 */
  fun sizeWindow(activity: Activity, dialog: Dialog) {
    val w = dialog.window ?: return
    w.setBackgroundDrawableResource(android.R.color.transparent)
    w.setLayout(
      (activity.resources.displayMetrics.widthPixels * 0.9f).toInt(),
      ViewGroup.LayoutParams.WRAP_CONTENT,
    )
  }

  fun dp(activity: Activity, value: Float): Int = Theme.dp(activity, value)
}
