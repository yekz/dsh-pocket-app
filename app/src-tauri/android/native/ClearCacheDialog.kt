package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.view.Gravity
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
  private val status: TextView = DialogStyle.subtitle(activity, "清理只删手机本地副本，电脑上的文件与会话不动。")

  private val labels = listOf(
    CacheReport.Kind.PLUGIN to "插件缓存",
    CacheReport.Kind.IMAGE to "图片缓存",
    CacheReport.Kind.FILE to "文件缓存",
    CacheReport.Kind.SESSION to "会话数据",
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
    val p = palette
    val card = DialogStyle.card(activity)
    card.addView(DialogStyle.title(activity, "清除缓存"))
    card.addView(DialogStyle.subtitle(activity, "按电脑分开显示。清理后下次访问会重新下载。"))

    val scroller = ScrollView(activity).apply {
      isVerticalScrollBarEnabled = false
      isHorizontalScrollBarEnabled = false
      overScrollMode = ScrollView.OVER_SCROLL_IF_CONTENT_SCROLLS
      addView(
        rows,
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }
    card.addView(
      scroller,
      LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        (activity.resources.displayMetrics.heightPixels * 0.55f).toInt(),
      ),
    )
    card.addView(status)

    val bar = DialogStyle.actionBar(activity)
    bar.addView(DialogStyle.button(activity, "关闭", p.ink2, bold = false) { dismiss() })
    card.addView(bar)
    setContentView(card)
  }

  private fun render() {
    rows.removeAllViews()
    val groups = CacheReport.groups(shell.servers(), shell.currentServerId)
    if (groups.isEmpty()) {
      rows.addView(Theme.text(activity, 13f, palette.muted).apply {
        text = "还没有添加电脑，暂时没有可统计的缓存"
        setPadding(0, dp(14f), 0, dp(14f))
      })
      return
    }
    for (group in groups) {
      rows.addView(groupCard(group), LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { bottomMargin = dp(10f) })
    }
  }

  private fun groupCard(group: CacheReport.Group): LinearLayout {
    val p = palette
    val card = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(12f), dp(10f), dp(12f), dp(6f))
      background = Theme.rounded(p.surface2, dp(12f).toFloat(), p.line, dp(1f).toFloat())
    }
    card.addView(Theme.text(activity, 14f, p.ink, bold = true).apply { text = group.name })
    for ((kind, label) in labels) {
      card.addView(cacheRow(group, kind, label))
    }
    return card
  }

  private fun cacheRow(group: CacheReport.Group, kind: CacheReport.Kind, label: String): LinearLayout {
    val p = palette
    val value = Theme.text(activity, 12f, p.muted, Theme.Face.MONO).apply {
      text = CacheReport.bytesText(group.of(kind))
    }
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = dp(40f)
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
        text = "清理"
        setPadding(dp(8f), dp(6f), dp(8f), dp(6f))
        setOnClickListener {
          status.text = CacheReport.clear(kind, group, shell.servers(), shell.currentServerId)
          render()
        }
      },
    )
    return row
  }

  private fun dp(value: Float): Int = Theme.dp(activity, value)
}
