package com.yekz.dshpocket.native

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView

/**
 * 安卓首屏：原生模式下没有打开的会话时显示的那一页。
 *
 * 纯 Kotlin View，不靠 WebView 本地页；两态共用一套框架控件：
 * - 空态：插画 + 「选择电脑」；地址簿一台电脑都没有时才给「添加电脑」；
 * - 有上次会话：一张会话卡 + 「继续会话」+「选择别的电脑」。
 *
 * 插画自绘，不引图片资源；尺寸按 dp，和 tokens.css 的 412×915 设计稿同一档。
 */
@SuppressLint("ViewConstructor")
class NativeHomeView(private val activity: Activity, private val shell: ShellActions) : FrameLayout(activity) {

  private val emptyBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
  private val recentBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
  private val art = HomeArt(activity)
  private val loadingSpin = ProgressBar(activity).apply { isIndeterminate = true }
  private val emptyTitle = Theme.text(activity, 22f, Theme.palette(activity).ink, true)
  private val recentLabel = Theme.text(activity, 12f, Theme.palette(activity).muted)
  private val cardDot = View(activity)
  private val cardName = Theme.text(activity, 14f, Theme.palette(activity).ink, true)
  private val cardMeta = Theme.text(activity, 13f, Theme.palette(activity).muted)
  private var last: Triple<String, String, SessionRow>? = null
  /** 地址簿有电脑就收起：添加入口归设置页加号，这里只给还没有电脑的人。 */
  private val addButton = button(GeneratedStrings.t("添加电脑"), primary = false) { AddServerDialog(activity, shell).show() }

  init {
    val p = Theme.palette(activity)
    setBackgroundColor(p.paper)
    Theme.tag(this, "native-home")

    emptyBox.gravity = Gravity.CENTER_HORIZONTAL
    emptyBox.addView(art, LinearLayout.LayoutParams(Theme.dp(activity, 168f), Theme.dp(activity, 132f)).apply {
      bottomMargin = Theme.dp(activity, 24f)
    })
    // 冷启动恢复期间用转圈顶替插画；按钮留在原位，抽屉与顶底栏都不受影响。
    loadingSpin.visibility = View.GONE
    emptyBox.addView(loadingSpin, LinearLayout.LayoutParams(
      Theme.dp(activity, 30f), Theme.dp(activity, 30f),
    ).apply { bottomMargin = Theme.dp(activity, 24f) })
    emptyTitle.text = GeneratedStrings.t("还没有打开的会话")
    emptyTitle.gravity = Gravity.CENTER
    emptyBox.addView(emptyTitle, wrap().apply { bottomMargin = Theme.dp(activity, 32f) })
    emptyBox.addView(button(GeneratedStrings.t("选择电脑"), primary = true) { shell.openDrawer() })
    emptyBox.addView(addButton)

    recentBox.gravity = Gravity.CENTER_HORIZONTAL
    recentLabel.text = GeneratedStrings.t("继续上次")
    recentLabel.addRuleLessPadding()
    recentBox.addView(recentLabel, wrap().apply { bottomMargin = Theme.dp(activity, 12f) })
    recentBox.addView(sessionCard())
    val continueButton = button(GeneratedStrings.t("继续会话"), primary = true) {
      val picked = last ?: return@button
      shell.openSessionInMode(picked.first, picked.second)
    }
    (continueButton.layoutParams as LinearLayout.LayoutParams).topMargin = Theme.dp(activity, 32f)
    recentBox.addView(continueButton)
    recentBox.addView(button(GeneratedStrings.t("选择别的电脑"), primary = false) { shell.openDrawer() })

    val scroller = ScrollView(activity)
    scroller.isVerticalScrollBarEnabled = false
    // 先填满视口再让内部容器按重心排版：内容少时上下居中，内容超过一屏仍由 ScrollView 滚。
    scroller.isFillViewport = true
    val inner = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
      )
      setPadding(Theme.dp(activity, 24f), Theme.dp(activity, 24f), Theme.dp(activity, 24f), Theme.dp(activity, 32f))
    }
    inner.addView(emptyBox, wrap())
    // 有上次会话态要撑满可用宽度：删掉长说明后 recentBox 只由「继续上次」撑宽，
    // 会话卡和按钮的 MATCH_PARENT 会退化成内容宽，按钮文字折行。
    inner.addView(recentBox, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ))
    // 不再用 WRAP_CONTENT 覆盖 inner 的布局参数，否则填满视口与居中都会被抹掉。
    scroller.addView(inner)
    addView(scroller, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  /** 快照到齐后重画两态。server 是机器名，卡上不显示裸 id。 */
  fun render(last: Triple<String, String, SessionRow>?, server: String) {
    this.last = last
    addButton.visibility = if (shell.servers().isEmpty()) View.VISIBLE else View.GONE
    emptyBox.visibility = if (last == null) View.VISIBLE else View.GONE
    recentBox.visibility = if (last == null) View.GONE else View.VISIBLE
    if (last == null) return
    cardName.text = last.third.title.ifBlank { GeneratedStrings.t("未命名会话") }
    cardMeta.text = listOf(server.ifBlank { GeneratedStrings.t("电脑") }, "dsh-pocket").joinToString(" · ")
  }

  /**
   * 冷启动恢复期间的加载态。只换掉插画与标题，按钮仍在原位可点。
   * 不往宿主加遮罩，用户随时能开抽屉或改用别的电脑。
   */
  fun setLoading(loading: Boolean) {
    art.visibility = if (loading) View.GONE else View.VISIBLE
    loadingSpin.visibility = if (loading) View.VISIBLE else View.GONE
    emptyTitle.text = if (loading) GeneratedStrings.t("正在打开上次的会话…") else GeneratedStrings.t("还没有打开的会话")
  }

  private fun wrap() = LinearLayout.LayoutParams(
    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
  )

  /** TextView 默认按字高排版，多行说明要留出中文行高。 */
  private fun TextView.addRuleLessPadding() {
    setLineSpacing(0f, 1.6f)
  }

  private fun sessionCard(): View {
    val p = Theme.palette(activity)
    val card = LinearLayout(activity)
    card.orientation = LinearLayout.HORIZONTAL
    card.gravity = Gravity.CENTER_VERTICAL
    card.setPadding(Theme.dp(activity, 16f), Theme.dp(activity, 16f), Theme.dp(activity, 16f), Theme.dp(activity, 16f))
    card.background = Theme.rounded(p.paper, Theme.dp(activity, 12f).toFloat(), p.line, 1f)
    card.layoutParams = LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    )
    cardDot.layoutParams = LinearLayout.LayoutParams(Theme.dp(activity, 6f), Theme.dp(activity, 6f)).apply {
      rightMargin = Theme.dp(activity, 12f)
    }
    cardDot.background = Theme.ring(activity, p.pulse)
    card.addView(cardDot)
    val txt = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    txt.addView(cardName, wrap())
    txt.addView(cardMeta, wrap().apply { topMargin = Theme.dp(activity, 2f) })
    card.addView(txt, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    val chevron = TextView(activity)
    chevron.text = "›"
    chevron.textSize = 22f
    chevron.setTextColor(p.muted)
    card.addView(chevron)
    card.setOnClickListener {
      val picked = last ?: return@setOnClickListener
      shell.openSessionInMode(picked.first, picked.second)
    }
    return card
  }

  private fun button(label: String, primary: Boolean, click: () -> Unit): TextView {
    val p = Theme.palette(activity)
    return Theme.text(activity, 14f, if (primary) p.paper else p.clayText, true).apply {
      text = label
      gravity = Gravity.CENTER
      minimumHeight = Theme.dp(activity, 52f)
      isAllCaps = false
      background = Theme.rounded(
        if (primary) p.clayText else android.graphics.Color.TRANSPARENT,
        Theme.dp(activity, 12f).toFloat(),
      )
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { bottomMargin = Theme.dp(activity, 8f) }
      setOnClickListener { click() }
    }
  }

  /** 空态插画：终端窗口。自绘省一张资源，也不跟着主题翻色出错。 */
  private class HomeArt(context: Context) : View(context) {
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = Theme.dp(context, 2f).toFloat()
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }

    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      val p = Theme.palette(context)
      val w = width.toFloat()
      val h = height.toFloat()
      val s = Theme.dp(context, 1f).toFloat()

      // 所有 x 坐标以 0.5w 为中心左右对称：终端框与内屏都居中，插画不偏左。
      stroke.color = p.clay
      canvas.drawRoundRect(RectF(w * 0.14f, h * 0.18f, w * 0.86f, h * 0.70f), 8 * s, 8 * s, stroke)
      canvas.drawLine(w * 0.14f, h * 0.30f, w * 0.86f, h * 0.30f, stroke)
      fill.color = p.clay
      canvas.drawCircle(w * 0.18f, h * 0.24f, 2 * s, fill)
      canvas.drawCircle(w * 0.23f, h * 0.24f, 2 * s, fill)
      stroke.color = p.clayText
      canvas.drawLine(w * 0.38f, h * 0.42f, w * 0.44f, h * 0.49f, stroke)
      canvas.drawLine(w * 0.44f, h * 0.49f, w * 0.38f, h * 0.56f, stroke)
      canvas.drawLine(w * 0.48f, h * 0.56f, w * 0.61f, h * 0.56f, stroke)
      stroke.color = p.clay
      canvas.drawLine(w * 0.50f, h * 0.70f, w * 0.50f, h * 0.80f, stroke)
      canvas.drawLine(w * 0.42f, h * 0.80f, w * 0.58f, h * 0.80f, stroke)
    }
  }
}
