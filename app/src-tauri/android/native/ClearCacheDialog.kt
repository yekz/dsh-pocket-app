package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * 设置页的清除缓存弹窗。
 *
 * 按电脑分组，每台电脑列出插件缓存、图片缓存、文件缓存、会话数据四项占用。
 * 每行各有一枚清理键，只清这一项、这一台电脑；清完原地重读数。
 * 读数与清理由 [CacheReport] 统一给出，弹窗只负责画，不自己拼路径。
 */
class ClearCacheDialog(
  private val activity: Activity,
  private val shell: ShellActions,
) : Dialog(activity) {

  private val palette: Theme.Palette get() = Theme.palette(context)
  private val rows = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
  private val scroller = ScrollView(activity).apply {
    isVerticalScrollBarEnabled = false
    isHorizontalScrollBarEnabled = false
    overScrollMode = ScrollView.OVER_SCROLL_IF_CONTENT_SCROLLS
    addView(
      rows,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
  }

  private val labels = listOf(
    CacheReport.Kind.PLUGIN to GeneratedStrings.t("插件缓存"),
    CacheReport.Kind.IMAGE to GeneratedStrings.t("图片缓存"),
    CacheReport.Kind.FILE to GeneratedStrings.t("文件缓存"),
    CacheReport.Kind.SESSION to GeneratedStrings.t("会话数据"),
  )

  init {
    build()
    render()
  }

  override fun show() {
    window?.setBackgroundDrawableResource(android.R.color.transparent)
    super.show()
    window?.setLayout(
      (activity.resources.displayMetrics.widthPixels * 0.9f).toInt(),
      ViewGroup.LayoutParams.WRAP_CONTENT,
    )
  }

  private fun build() {
    val card = DialogStyle.card(activity)
    card.addView(DialogStyle.title(activity, GeneratedStrings.t("清除缓存")))

    card.addView(
      scroller,
      LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
      ),
    )

    val p = palette
    val close = Theme.text(activity, 14f, p.clayText, bold = true).apply {
      text = GeneratedStrings.t("关闭")
      gravity = Gravity.CENTER
      minimumHeight = dp(44f)
      setPadding(dp(18f), dp(8f), dp(18f), dp(8f))
      background = Theme.rounded(p.clayWash, dp(999f).toFloat())
      setOnClickListener { dismiss() }
    }
    val bar = DialogStyle.actionBar(activity)
    bar.addView(close)
    card.addView(bar)
    setContentView(card)
  }

  private fun render() {
    rows.removeAllViews()
    val groups = CacheReport.groups(shell.servers(), shell.currentServerId)
    if (groups.isEmpty()) {
      rows.addView(Theme.text(activity, 13f, palette.muted).apply {
        text = GeneratedStrings.t("还没有添加电脑，暂时没有可统计的缓存")
        setPadding(0, dp(14f), 0, dp(14f))
      })
      fitScrollerHeight()
      return
    }
    for (group in groups) {
      rows.addView(groupCard(group), LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { bottomMargin = dp(10f) })
    }
    fitScrollerHeight()
  }

  /** 弹窗高度跟着内容走。内容超过七成屏高才封顶，避免出现一大片空白。 */
  private fun fitScrollerHeight() {
    scroller.post {
      val desired = rows.height
      val cap = (activity.resources.displayMetrics.heightPixels * 0.70f).toInt()
      val target = minOf(desired, cap)
      if (scroller.layoutParams.height != target) {
        scroller.layoutParams.height = target
        scroller.requestLayout()
      }
    }
  }

  private fun groupCard(group: CacheReport.Group): LinearLayout {
    val p = palette
    val card = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(12f), dp(10f), dp(12f), dp(6f))
      background = Theme.rounded(p.inset, dp(12f).toFloat(), p.line, dp(1f).toFloat())
    }
    val head = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    head.addView(
      Glyphs.Dot(activity, p.clayText, 6f),
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        rightMargin = dp(8f)
      },
    )
    head.addView(Theme.text(activity, 14f, p.ink, bold = true).apply { text = group.name })
    card.addView(head, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    labels.forEachIndexed { index, (kind, label) ->
      if (index > 0) card.addView(divider())
      card.addView(cacheRow(group, kind, label))
    }
    return card
  }

  /** 行间细线：与设置页同一套线色，不靠空白分隔四类缓存。 */
  private fun divider(): View = View(activity).apply {
    setBackgroundColor(palette.line)
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f))
  }

  private fun cacheRow(group: CacheReport.Group, kind: CacheReport.Kind, label: String): LinearLayout {
    val p = palette
    val value = Theme.text(activity, 12f, p.muted, Theme.Face.MONO).apply {
      text = CacheReport.bytesText(group.of(kind))
    }
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = dp(36f)
      setPadding(0, dp(2f), 0, dp(2f))
    }
    row.addView(
      Theme.text(activity, 13f, p.ink2).apply { text = label },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    row.addView(value, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { rightMargin = dp(10f) })
    row.addView(
      Theme.text(activity, 12f, p.clayText, bold = true).apply {
        text = GeneratedStrings.t("清理")
        gravity = Gravity.CENTER
        minimumHeight = dp(36f)
        setPadding(dp(12f), dp(6f), dp(12f), dp(6f))
        setOnClickListener {
          shell.flash(CacheReport.clear(kind, group, shell.servers(), shell.currentServerId))
          render()
        }
      },
    )
    return row
  }

  private fun dp(value: Float): Int = Theme.dp(activity, value)
}
