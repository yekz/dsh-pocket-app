package com.yekz.dshpocket.native

import android.app.Activity
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView

/**
 * 共用浮层容器：底栏浮窗与输入区三个面板（加号 / 权限 / 模型）统一用这一套外壳。
 *
 * 大窗包小窗：
 * - 外层遮罩 scrim，统一用 [Theme.Palette.scrim]（40% 黑），点它关闭；
 * - 大窗 sheet 与小窗卡片同用 [Theme.Palette.paper]，两层都有圆角，靠细描边和阴影勾边；
 * - 小窗四边留白由调用方给同一个常量，留白区和大窗同色，不出现上灰下白的色带。
 *
 * 配色只改这里；三个面板不再各画各的底与遮罩。
 */
internal class SheetContainer(private val activity: Activity) {

  val scrim: View = View(activity)
  val sheet: LinearLayout = LinearLayout(activity)
  /** 滚动容器直接挂 sheet：滚动条永久隐藏，内容超出仍可滚。 */
  val scroller: ScrollView = ScrollView(activity)
  val grab: LinearLayout = LinearLayout(activity)
  private val grabLine: View = View(activity)

  init {
    scrim.setBackgroundColor(Theme.palette(activity).scrim)
    // 不把 scrim / sheet 挂到自己身上：调用方各自 addView 到宿主容器。
    // 这里只负责造 View 与统一配色，否则二次挂载会抛「child already has a parent」闪退。
    sheet.orientation = LinearLayout.VERTICAL
    sheet.isClickable = true
    paint()

    // 抓手：32×3 的一条线，提示这块能收起。
    grab.orientation = LinearLayout.HORIZONTAL
    grab.gravity = Gravity.CENTER
    grab.setPadding(0, Theme.dp(activity, 7f), 0, Theme.dp(activity, 3f))
    grabLine.setBackgroundDrawable(
      Theme.rounded(Theme.palette(activity).lineStrong, Theme.dp(activity, 1.5f).toFloat()),
    )
    grab.addView(grabLine, LinearLayout.LayoutParams(Theme.dp(activity, 32f), Theme.dp(activity, 3f)))
    sheet.addView(grab, LinearLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
    ))

    // 浮窗不画滚动条：卡片右缘的一根细条很显眼，内容多时靠视口封顶与越界回弹提示还能滚。
    scroller.isVerticalScrollBarEnabled = false
    scroller.isHorizontalScrollBarEnabled = false
    // 保留越过边界的回弹提示：内容超出一屏时用户要能看出「还能滚」，关掉 overscroll 就没了这个信号。
    scroller.overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
    sheet.addView(scroller, LinearLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, 0, 1f,
    ))
  }

  /** 主题切换后重铺两层配色。 */
  fun paint() {
    val p = Theme.palette(activity)
    scrim.setBackgroundColor(p.scrim)
    // 大窗与小窗同色：1dp 细描边只勾边界，四边留白因此不会变成一条灰带。
    sheet.background = Theme.rounded(p.paper, Theme.dp(activity, 14f).toFloat(), p.line, 1f)
    sheet.elevation = Theme.dp(activity, 8f).toFloat()
    grabLine.setBackgroundDrawable(Theme.rounded(p.lineStrong, Theme.dp(activity, 1.5f).toFloat()))
  }

  /** 面板内容挂进 sheet，位置由调用方给 LayoutParams。 */
  fun addContent(view: View, params: LinearLayout.LayoutParams) {
    sheet.addView(view, params)
  }

  /** 抓手占的高度：调用方算面板总高时要加进去，否则内容被压矮触发滚动。 */
  fun grabHeight(): Int {
    grab.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED)
    return grab.measuredHeight
  }
}
