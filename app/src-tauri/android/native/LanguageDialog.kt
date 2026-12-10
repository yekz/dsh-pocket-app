package com.yekz.dshpocket.native

import android.app.Activity
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView

/**
 * 选语言：从 GeneratedStrings.LANG_LABELS 读五个语言码，写本地偏好后重挂壳。
 *
 * 为什么重挂：已经画好的 View 持有旧文案，逐个改文本会漏掉抽屉与浮窗；
 * 走 shell.applyTheme() 的 unmount / installNativeShell 路径，和换主题色一致。
 */
class LanguageDialog(
  private val activity: Activity,
  private val shell: ShellActions,
) : android.app.Dialog(activity) {

  init {
    build()
  }

  override fun show() {
    window?.setBackgroundDrawableResource(android.R.color.transparent)
    super.show()
    window?.setLayout(
      (activity.resources.displayMetrics.widthPixels * 0.86f).toInt(),
      ViewGroup.LayoutParams.WRAP_CONTENT,
    )
  }

  private fun build() {
    val p = Theme.palette(context)
    val selected = LocalePrefs.current(activity)
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(20f), dp(18f), dp(20f), dp(12f))
      background = Theme.rounded(p.paper, dp(16f).toFloat())
    }
    box.addView(Theme.text(activity, 16f, p.ink, bold = true).apply {
      text = GeneratedStrings.t("语言")
    })

    val list = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    for (lang in GeneratedStrings.LANGS) {
      val label = GeneratedStrings.LANG_LABELS[lang] ?: lang
      val row = Theme.text(activity, 14f, if (lang == selected) p.clayText else p.ink).apply {
        text = if (lang == selected) label + "  ✓" else label
        setPadding(dp(6f), dp(12f), dp(6f), dp(12f))
        setOnClickListener {
          LocalePrefs.remember(activity, lang)
          shell.setLanguage(lang)
          dismiss()
          shell.applyTheme()
        }
      }
      list.addView(row, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
    }
    val scroller = ScrollView(activity).apply {
      overScrollMode = android.view.View.OVER_SCROLL_IF_CONTENT_SCROLLS
      addView(list, FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
    }
    box.addView(scroller)

    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
      setPadding(0, dp(12f), 0, 0)
    }
    bar.addView(Theme.text(activity, 13f, p.ink2).apply {
      text = GeneratedStrings.t("取消")
      gravity = Gravity.CENTER
      setPadding(dp(8f), dp(8f), dp(8f), dp(8f))
      setOnClickListener { dismiss() }
    })
    box.addView(bar)
    setContentView(box)
  }

  private fun dp(value: Float): Int = Theme.dp(activity, value)
}
