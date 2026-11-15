package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.os.Bundle
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

/**
 * 添加 / 编辑一台电脑。existing 为 null 表示新增。
 *
 * 为什么用代码建布局：这一页的颜色全部来自 [Theme]，XML 里写死颜色在深色模式下
 * 就对不上；五个输入框也不值得单开一份布局文件。
 *
 * 为什么是 Dialog 而不是新页面：加一台机器是一次短输入，填完就退。
 * 做成页面还要管返回键、还要在设置页记一个「从哪来」。
 */
class AddServerDialog(
  private val activity: Activity,
  private val shell: NativeShell,
  private val existing: ServerInfo? = null,
) : Dialog(activity) {

  private val palette: Theme.Palette get() = Theme.palette(context)

  private lateinit var nameInput: EditText
  private lateinit var lanUrlInput: EditText
  private lateinit var lanPinInput: EditText
  private lateinit var wanUrlInput: EditText
  private lateinit var wanPinInput: EditText

  /** 保存是异步的：不挡一下，连点两下会加出两台一样的电脑。 */
  private var saving = false

  init {
    build()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // 小屏上键盘弹出会把窗口压矮。RESIZE 让表单跟着缩、内部滚动，
    // 否则最下面那个密码框会被键盘整个盖住，用户以为「没这一项」。
    window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
  }

  override fun show() {
    val w = window
    // 先去掉主题自带的窗口背景再显示：后设会闪一帧默认的方角白底。
    w?.setBackgroundDrawableResource(android.R.color.transparent)
    super.show()
    w?.setLayout(
      (activity.resources.displayMetrics.widthPixels * 0.92f).toInt(),
      ViewGroup.LayoutParams.WRAP_CONTENT,
    )
  }

  private fun build() {
    val p = palette
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(20f), dp(18f), dp(20f), dp(12f))
      background = Theme.rounded(p.surface, dp(16f).toFloat())
    }

    box.addView(Theme.text(activity, 16f, p.ink, bold = true).apply {
      text = if (existing == null) "添加电脑" else "编辑电脑"
    })
    box.addView(Theme.text(activity, 12f, p.muted).apply {
      text = "地址和密码在电脑上的 dsh-pocket 设置页里都有。"
      setPadding(0, dp(4f), 0, 0)
    })

    nameInput = addField(box, "名称", existing?.name ?: "", "例如 家里的 Mac", password = false)
    lanUrlInput = addField(box, "内网地址", existing?.lanUrl ?: "", "http://192.168.1.10:3081", password = false)
    lanPinInput = addField(box, "内网密码", "", "没有就留空", password = true)
    wanUrlInput = addField(box, "公网地址", existing?.wanUrl ?: "", "https://xxx.dsh-pocket.vip:8443", password = false)
    wanPinInput = addField(box, "公网密码", "", "没有就留空", password = true)

    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
      setPadding(0, dp(16f), 0, 0)
    }
    bar.addView(button("取消", p.ink2, bold = false) { dismiss() })
    bar.addView(
      button("保存", p.clay, bold = true) { save() },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = dp(8f)
      },
    )
    box.addView(bar)

    // 包一层 ScrollView：键盘把窗口压矮时，这里才滚得动。
    val scroller = ScrollView(activity).apply {
      overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
      addView(
        box,
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }
    setContentView(scroller)
  }

  private fun addField(
    box: LinearLayout,
    label: String,
    value: String,
    hint: String,
    password: Boolean,
  ): EditText {
    val p = palette
    box.addView(Theme.text(activity, 12f, p.muted).apply {
      text = label
      setPadding(0, dp(10f), 0, dp(4f))
    })
    val input = EditText(activity).apply {
      setText(value)
      this.hint = hint
      setSingleLine()
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      setTextColor(p.ink)
      setHintTextColor(p.faint)
      inputType = if (password) {
        InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
      } else {
        InputType.TYPE_CLASS_TEXT
      }
      background = Theme.rounded(p.paper, dp(8f).toFloat(), p.line, dp(1f).toFloat())
      setPadding(dp(10f), dp(8f), dp(10f), dp(8f))
    }
    box.addView(
      input,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    return input
  }

  private fun button(label: String, color: Int, bold: Boolean, onClick: () -> Unit): TextView =
    Theme.text(activity, 14f, color, bold).apply {
      text = label
      gravity = Gravity.CENTER
      setPadding(dp(12f), dp(8f), dp(12f), dp(8f))
      setOnClickListener { onClick() }
    }

  private fun save() {
    if (saving) return

    val name = nameInput.text.toString().trim()
    val lanUrl = lanUrlInput.text.toString().trim()
    val wanUrl = wanUrlInput.text.toString().trim()
    if (name.isEmpty()) {
      shell.flash("请填写名称")
      nameInput.requestFocus()
      return
    }
    if (lanUrl.isEmpty() && wanUrl.isEmpty()) {
      shell.flash("内网、公网至少要填一条地址")
      lanUrlInput.requestFocus()
      return
    }

    // 密码不 trim：前后空格可能就是密码的一部分，剪掉就连不上了。
    val json = JSONObject().apply {
      put("id", existing?.id ?: "")
      put("name", name)
      put("lanUrl", lanUrl)
      put("lanPin", lanPinInput.text.toString())
      put("wanUrl", wanUrl)
      put("wanPin", wanPinInput.text.toString())
      put("platform", existing?.platform ?: "")
    }

    saving = true
    shell.saveServer(json.toString()) { result ->
      saving = false
      val error = serverErrorOf(result)
      if (error.isNotEmpty()) {
        // 留在对话框里：地址写错了要就地改，关掉再重新填一遍太重。
        shell.flash(error)
      } else {
        // 列表不用自己刷：NativeShell 保存成功后会 refreshBootstrap，设置页跟着 render。
        dismiss()
      }
    }
  }

  private fun dp(value: Float): Int = Theme.dp(activity, value)
}

/**
 * `shell.saveServer` / `shell.deleteServer` 的返回载荷。
 *
 * Rust 侧任何失败都退化成 `{"error": "..."}`（见 native_bridge.rs），成功时是最小对象
 * 或空串。这里只判断有没有 error，不猜成功载荷的字段——那条契约还没定下来。
 */
internal fun serverErrorOf(result: String): String {
  val text = result.trim()
  // 非 JSON 的返回值当成功处理：Rust 的 dispatch 只会回 JSON，出现别的说明是桥的问题，
  // 这时报「保存失败」会误导人。
  if (text.isEmpty() || !text.startsWith("{")) return ""
  return try {
    val obj = JSONObject(text)
    if (obj.has("error")) obj.optString("error").ifEmpty { "保存失败" } else ""
  } catch (e: Throwable) {
    ""
  }
}
