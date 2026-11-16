package com.yekz.dshpocket.native

import android.app.Activity
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * 吸底的底栏：抽屉 / 侧边栏 ｜ 任务与子代理计数 ｜ 右侧栏。
 *
 * 版式与 0.3.85 的 `#__pocket_bar` 对齐：条高 40dp（安全区整段吃进高度），左右 8dp，
 * 工具键 38×38 圆角 10dp、图标 19dp；中间那串计数**绝对居中**、不占布局位置——
 * 它是读出来的状态，不是按钮，用占位布局会挤压两侧键位。
 */
class FootBarView(activity: Activity, private val shell: NativeShell) : FrameLayout(activity) {

  private val left: LinearLayout
  private val right: LinearLayout
  private val capsule: LinearLayout
  private val todoLabel: TextView
  private val agentLabel: TextView
  private val divider: View

  /** 底栏那颗横竖屏键的图标。要按当前方向换形状，所以要留住引用。 */
  private val orientGlyph: Glyphs.Orient

  private var insetBottom = -1

  init {
    val p = Theme.palette(activity)
    setBackgroundDrawable(Theme.rounded(p.surface))

    left = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    right = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }

    left.addView(
      Gear(activity, Glyphs.Menu(activity, p.muted, 15f), "工作区") {
        // 开关同一颗键：抽屉开着时再点是收起。早先只有 openDrawer，
        // 抽屉打开后想收起来只能点面板外那一条，很容易点空。
        if (shell.isDrawerOpen()) shell.closeDrawer() else shell.openDrawer()
      },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)),
    )
    left.addView(
      Gear(activity, Glyphs.Panel(activity, p.muted, right = false, sizeDp = 15f), "侧边栏") {
        shell.toggleSidebar()
      },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)).apply { leftMargin = dp(GAP_LEFT_DP) },
    )

    right.addView(
      Gear(activity, Glyphs.Panel(activity, p.muted, right = true, sizeDp = 15f), "右侧栏") {
        shell.toggleRightbar()
      },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)),
    )
    // 横竖屏切换：0.3.85 的 ORIENT_JS 把这颗插在右侧栏键右边，这里就是那个位置。
    // 它换的是 Activity 的方向 + 桌面 UA + ?dsh-layout=，三样都由 MainActivity 负责。
    orientGlyph = Glyphs.Orient(activity, p.muted, 15f).apply { setLandscape(shell.isLandscape()) }
    right.addView(
      Gear(activity, orientGlyph, "切换横竖屏") { shell.setLandscape(!shell.isLandscape()) },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)),
    )

    todoLabel = Theme.text(activity, 11f, p.faint, Theme.Face.MONO)
    agentLabel = Theme.text(activity, 11f, p.faint, Theme.Face.MONO)
    capsule = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      // 计数是只读状态：不接事件，点它不该被当成按钮。
      isClickable = false
      isFocusable = false
      visibility = GONE
      addView(todoLabel, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      addView(
        agentLabel,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          leftMargin = dp(CAPSULE_GAP_DP)
        },
      )
    }

    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(PAD_H_DP), 0, dp(PAD_H_DP), 0)
      // 两个子组的 LayoutParams 在下面显式建：本类继承 FrameLayout，裸写
      // LayoutParams 会被解析成 FrameLayout 的那一份，addView 重载就对不上。
    }
    val leftLp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    val rightLp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
    row.addView(left, leftLp)
    row.addView(right, rightLp)
    addView(row, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(BAR_DP)))

    addView(
      capsule,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        gravity = Gravity.CENTER
      },
    )

    divider = View(activity).apply { setBackgroundDrawable(Theme.rounded(p.line)) }
    addView(divider, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f), Gravity.TOP))

    // 底栏高度 = 40dp + 手势条高度。安全区在这里是「整段吃进去」而不是像顶栏那样
    // 减掉一截：手势条压着的地方不能放可点的键。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      val bottom = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
      if (bottom != insetBottom) {
        insetBottom = bottom
        row.layoutParams = (row.layoutParams as FrameLayout.LayoutParams).apply {
          height = dp(BAR_DP) + bottom
        }
        setPadding(0, 0, 0, bottom)
        requestLayout()
      }
      insets
    }
    ViewCompat.requestApplyInsets(this)
  }

  /** 主题切换或重绘时重上一次颜色。子 View 复用，不重建。 */
  fun render() {
    val p = Theme.palette(context)
    setBackgroundDrawable(Theme.rounded(p.surface))
    divider.setBackgroundDrawable(Theme.rounded(p.line))
    applyColors(left, p)
    applyColors(right, p)
    todoLabel.setTextColor(p.faint)
    agentLabel.setTextColor(p.faint)
    // 方向可能在别处被改（设置页的「屏幕方向」），每次重绘都对一次形状。
    orientGlyph.setLandscape(shell.isLandscape())
  }

  /**
   * 底栏计数胶囊。
   *
   * 文案与 0.3.85 一致：「任务 完成/总数」，未完成时只写总数；「子代理 运行中/总数」。
   * 两者都空就整颗隐藏——没有会话时留一颗「任务 0」是噪音。
   */
  fun renderLive(todo: LiveCount?, agent: LiveCount?) {
    val p = Theme.palette(context)
    val todoText = todo?.let { count ->
      if (count.total <= 0) "" else if (count.completed > 0) "任务 ${count.completed}/${count.total}" else "任务 ${count.total}"
    } ?: ""
    val agentText = agent?.let { count ->
      if (count.total <= 0) "" else if (count.running > 0) "子代理 ${count.running}/${count.total}" else "子代理 ${count.total}"
    } ?: ""

    todoLabel.text = todoText
    agentLabel.text = agentText
    todoLabel.visibility = if (todoText.isEmpty()) GONE else VISIBLE
    agentLabel.visibility = if (agentText.isEmpty()) GONE else VISIBLE
    // 有在跑的才上色：颜色是「正在动」的信号，静态数字不该抢眼。
    todoLabel.setTextColor(if ((todo?.inProgress ?: 0) > 0) p.lan else p.faint)
    agentLabel.setTextColor(if ((agent?.running ?: 0) > 0) p.lan else p.faint)
    capsule.visibility = if (todoText.isEmpty() && agentText.isEmpty()) GONE else VISIBLE
  }

  private fun applyColors(group: LinearLayout, p: Theme.Palette) {
    for (i in 0 until group.childCount) {
      val gear = group.getChildAt(i) as? Gear ?: continue
      gear.tint(p.muted, p.clay, p.clayWash)
    }
  }

  private fun dp(value: Float): Int = Theme.dp(context, value)

  /**
   * 一颗工具键：38×38 的透明方块，按下去垫一层 wash、图标转 clay。
   *
   * 尺寸写死 38dp 是因为 0.3.85 的 `--bar-hit` 就是它；用 wrap_content 会让
   * 图标自己的视觉边界变成点击区，手指按不准。
   */
  private class Gear(
    context: android.content.Context,
    private val glyph: View,
    label: String,
    private val onClick: () -> Unit,
  ) : FrameLayout(context) {

    init {
      isClickable = true
      isFocusable = true
      addView(glyph, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { gravity = Gravity.CENTER })
      contentDescription = label
      setOnClickListener { onClick() }
    }

    /**
     * 重上颜色。只换图标的画笔与按下态的底，**不要重设点击监听**——
     * 重设会把构造时绑的处理函数冲掉，键位看着正常但点不动。
     */
    fun tint(normal: Int, active: Int, wash: Int) {
      when (glyph) {
        is Glyphs.Menu -> glyph.setColor(normal)
        is Glyphs.Panel -> glyph.setColor(normal)
        is Glyphs.Orient -> glyph.setColor(normal)
        else -> Unit
      }
      // 按下态用 selector 会多一个 drawable 文件；这里用状态列表的最小等价物：
      // 触摸时临时换底，抬手还原，重启进程不需要额外资源。
      setOnTouchListener { _, event ->
        when (event.actionMasked) {
          android.view.MotionEvent.ACTION_DOWN -> {
            background = Theme.rounded(wash, Theme.dp(context, 10f).toFloat())
            tintGlyph(active)
            true
          }
          android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> {
            background = null
            tintGlyph(normal)
            if (event.actionMasked == android.view.MotionEvent.ACTION_UP) performClick()
            true
          }
          else -> false
        }
      }
      background = null
      tintGlyph(normal)
    }

    private fun tintGlyph(color: Int) {
      when (glyph) {
        is Glyphs.Menu -> glyph.setColor(color)
        is Glyphs.Panel -> glyph.setColor(color)
        is Glyphs.Orient -> glyph.setColor(color)
        else -> Unit
      }
    }
  }

  companion object {
    const val BAR_DP = 40f
    const val HIT_DP = 38f
    private const val PAD_H_DP = 8f
    private const val GAP_LEFT_DP = 6f
    private const val CAPSULE_GAP_DP = 9f
  }
}

/** 底栏计数：`total` 为 0 表示这一类根本没有。 */
data class LiveCount(
  val total: Int = 0,
  val completed: Int = 0,
  val inProgress: Int = 0,
  val running: Int = 0,
)
