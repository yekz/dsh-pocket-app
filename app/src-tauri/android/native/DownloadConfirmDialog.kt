package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.text.TextUtils
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 下载前的确认弹窗。
 *
 * 为什么要有它：会话里点一个产物或附件，落盘是往用户手机存储里写文件，
 * 不该点一下就发生。这里先把「下什么、从哪来」摆出来，用户点「下载」才真的入队。
 *
 * 只画两行字与两个按钮，不请求文件大小：取大小要多发一次请求，
 * 而这个弹窗的职责是让用户看清文件名，不是做文件详情页。
 */
class DownloadConfirmDialog(
  private val activity: Activity,
  private val name: String,
  private val path: String,
  private val onConfirm: () -> Unit,
) : Dialog(activity) {

  private val palette: Theme.Palette get() = Theme.palette(context)

  init {
    build()
  }

  override fun show() {
    window?.setBackgroundDrawableResource(android.R.color.transparent)
    super.show()
    DialogStyle.sizeWindow(activity, this)
  }

  private fun build() {
    val card = DialogStyle.card(activity)
    card.addView(DialogStyle.title(activity, GeneratedStrings.t("下载文件")))
    card.addView(DialogStyle.body(activity, name.ifBlank { GeneratedStrings.t("这个文件") }).apply {
      // 文件名可能很长：两行封顶，超出省略，弹窗不被撑宽。
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.MIDDLE
      setTextColor(palette.ink)
    })
    if (path.isNotEmpty() && path != name) {
      // 路径是判断「下的是不是这个文件」的依据，等宽字体、可换行、限三行。
      val where = Theme.text(activity, 11f, palette.muted, Theme.Face.MONO).apply {
        text = path
        maxLines = 3
        ellipsize = TextUtils.TruncateAt.MIDDLE
        gravity = Gravity.START
        includeFontPadding = false
      }
      card.addView(where, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 6f) })
    }
    card.addView(DialogStyle.subtitle(activity, GeneratedStrings.t("文件会存到手机的「下载」目录。")))

    val bar = DialogStyle.actionBar(activity)
    bar.addView(DialogStyle.button(activity, GeneratedStrings.t("取消"), palette.muted, false) { dismiss() })
    bar.addView(DialogStyle.button(activity, GeneratedStrings.t("下载"), palette.clay, true) {
      dismiss()
      onConfirm()
    })
    card.addView(bar)
    setContentView(card)
  }
}
