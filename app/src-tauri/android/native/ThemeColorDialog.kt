package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * 选主题色：预设色板点一下，或手填十六进制色值。
 *
 * 为什么是 Dialog：设置页底栏是一行一件事，换色是一次短输入，填完就退。
 * 颜色先落手机本地偏好，再让壳重挂——逐个 View 换色会漏掉已经建好的浮窗和抽屉。
 */
class ThemeColorDialog(
  private val activity: Activity,
  private val shell: ShellActions,
) : Dialog(activity) {

  private companion object {
    /** 两列：标签要写年份 + 英文名 + 中文名，一列放不下。 */
    const val PANTONE_COLUMNS = 2
  }

  private val palette: Theme.Palette get() = Theme.palette(context)
  private lateinit var input: EditText
  private lateinit var error: TextView
  private val dots = ArrayList<View>()
  private val labels = ArrayList<TextView>()
  private var selectedIndex = -1

  init {
    build()
  }

  override fun show() {
    window?.setBackgroundDrawableResource(android.R.color.transparent)
    super.show()
    // 键盘弹出会压矮窗口，表单要能缩、能滚，否则底部按钮被盖住。
    window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
    window?.setLayout(
      (activity.resources.displayMetrics.widthPixels * 0.9f).toInt(),
      ViewGroup.LayoutParams.WRAP_CONTENT,
    )
  }

  private fun build() {
    val p = palette
    val current = ThemeColorPrefs.currentHex(activity)
    ThemeColorPrefs.PRESETS.forEachIndexed { index, swatch ->
      if (swatch.hex.equals(current, ignoreCase = true)) selectedIndex = index
    }

    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(20f), dp(18f), dp(20f), dp(12f))
      background = Theme.rounded(p.paper, dp(16f).toFloat())
    }
    box.addView(Theme.text(activity, 16f, p.ink, bold = true).apply { text = GeneratedStrings.t("主题色") })
    box.addView(buildCommonRow(p))
    box.addView(sectionLabel(GeneratedStrings.t("潘通年度色")))
    box.addView(buildPantoneGrid(p))
    paintSwatches()

    input = EditText(activity).apply {
      hint = "#RRGGBB"
      setText(current)
      isSingleLine = true
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
      setTextColor(p.ink)
      setHintTextColor(p.faint)
      background = Theme.rounded(p.panel, dp(8f).toFloat())
      setPadding(dp(10f), dp(8f), dp(10f), dp(8f))
      addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
        override fun afterTextChanged(s: Editable?) {
          // apply 的接收者是 EditText，它的 error 属性会挡住弹窗自己的提示 TextView。
          this@ThemeColorDialog.error.visibility = View.GONE
          if (selectedIndex >= 0) {
            selectedIndex = -1
            paintSwatches()
          }
        }
      })
    }
    box.addView(input, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
      topMargin = dp(14f)
    })
    error = Theme.text(activity, 11f, p.off).apply {
      text = GeneratedStrings.t("色值无效，请填 #RGB 或 #RRGGBB（如 #3B5BDB）")
      visibility = View.GONE
      setPadding(0, dp(6f), 0, 0)
    }
    box.addView(error)

    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
      setPadding(0, dp(16f), 0, 0)
    }
    bar.addView(button(GeneratedStrings.t("恢复默认"), p.ink2, false) { reset() })
    bar.addView(button(GeneratedStrings.t("取消"), p.ink2, false) { dismiss() },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = dp(12f) })
    bar.addView(button(GeneratedStrings.t("保存"), p.clay, true) { save() },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = dp(12f) })
    box.addView(bar)

    val scroller = ScrollView(activity).apply {
      overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
      addView(box, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    setContentView(scroller)
  }

  private fun sectionLabel(text: String): TextView = Theme.text(activity, 12f, palette.muted, bold = true).apply {
    this.text = text
    setPadding(0, dp(12f), 0, dp(4f))
  }

  private fun selectSwatch(index: Int, hex: String) {
    input.setText(hex)
    selectedIndex = index
    error.visibility = View.GONE
    paintSwatches()
  }

  /** 常用色左对齐，色块与文字并排，不拉伸占满整行。 */
  private fun buildCommonRow(p: Theme.Palette): LinearLayout = LinearLayout(activity).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    ThemeColorPrefs.COMMON_PRESETS.forEachIndexed { index, swatch ->
      val cell = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, dp(8f), 0, dp(8f))
        setOnClickListener { selectSwatch(index, swatch.hex) }
      }
      val dot = View(activity).apply { contentDescription = swatch.label }
      dots.add(dot)
      cell.addView(dot, LinearLayout.LayoutParams(dp(24f), dp(24f)))
      val label = Theme.text(activity, 11f, p.muted).apply { text = swatch.label }
      labels.add(label)
      cell.addView(label, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { leftMargin = dp(6f) })
      addView(cell, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { rightMargin = dp(12f) })
    }
  }

  /** 29 条年度色按两列排，标签拆成「年份 + 英文名」和中文名两行。 */
  private fun buildPantoneGrid(p: Theme.Palette): LinearLayout = LinearLayout(activity).apply {
    orientation = LinearLayout.VERTICAL
    val offset = ThemeColorPrefs.COMMON_PRESETS.size
    ThemeColorPrefs.PANTONE_PRESETS.forEachIndexed { i, swatch ->
      if (i % PANTONE_COLUMNS == 0) {
        addView(LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL },
          LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      }
      val row = getChildAt(childCount - 1) as LinearLayout
      val bits = swatch.label.split(' ')
      val cell = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(4f), dp(6f), dp(4f), dp(6f))
        setOnClickListener { selectSwatch(offset + i, swatch.hex) }
      }
      val dot = View(activity).apply { contentDescription = swatch.label }
      dots.add(dot)
      cell.addView(dot, LinearLayout.LayoutParams(dp(20f), dp(20f)))
      val texts = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(6f), 0, 0, 0)
      }
      val title = Theme.text(activity, 10.5f, p.muted).apply {
        text = bits.take(3).joinToString(" ")
      }
      labels.add(title)
      texts.addView(title)
      texts.addView(Theme.text(activity, 9.5f, p.faint).apply {
        text = bits.drop(3).joinToString(" ")
      })
      cell.addView(texts)
      row.addView(cell, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    }
  }

  private fun paintSwatches() {
    val p = palette
    ThemeColorPrefs.PRESETS.forEachIndexed { index, swatch ->
      val color = ThemeColorPrefs.parse(swatch.hex) ?: return@forEachIndexed
      val on = index == selectedIndex
      dots[index].background = Theme.rounded(color, dp(16f).toFloat(), if (on) p.ink else Color.TRANSPARENT, if (on) dp(2f).toFloat() else 0f)
      labels[index].setTextColor(if (on) p.ink else p.muted)
    }
  }

  private fun save() {
    val raw = input.text.toString()
    if (ThemeColorPrefs.parse(raw) == null) {
      error.visibility = View.VISIBLE
      return
    }
    ThemeColorPrefs.remember(activity, ThemeColorPrefs.normalize(raw))
    dismiss()
    // 与日夜切换同一条路：拆掉旧壳再装一遍，已建的抽屉和浮窗一起换色。
    shell.applyTheme()
  }

  private fun reset() {
    ThemeColorPrefs.remember(activity, null)
    dismiss()
    shell.applyTheme()
  }

  private fun button(label: String, color: Int, bold: Boolean, onClick: () -> Unit): TextView =
    Theme.text(activity, 13f, color, bold = bold).apply {
      text = label
      gravity = Gravity.CENTER
      setPadding(dp(6f), dp(6f), dp(6f), dp(6f))
      setOnClickListener { onClick() }
    }

  private fun dp(value: Float): Int = Theme.dp(activity, value)
}
