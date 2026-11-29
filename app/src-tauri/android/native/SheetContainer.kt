package com.yekz.dshpocket.native

import android.app.Activity
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.animation.AccelerateInterpolator
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView

/**
 * 共用浮层容器：底栏浮窗与输入区三个面板（命令 / 权限 / 模型）统一用这一套外壳。
 *
 * 外壳照底栏浮窗画：inset 底 + lineStrong 1dp 描边，抓手居中，遮罩统一 scrim。
 * 调用方只给定位与浮起起点 [Origin]，浮入 / 收起动画也只在这里写一份。
 *
 * 不把 scrim / sheet 挂到容器自己身上：调用方各自 addView 到宿主，否则二次挂载会抛
 * 「child already has a parent」。这里只造 View、配色与动画。
 */
internal class SheetContainer(private val activity: Activity) {

  /** 浮起起点。底栏整块藏在栏后抽出；输入区面板只从输入框上方挪一小段。 */
  enum class Origin { FOOT, ABOVE_INPUT }

  /**
   * 外壳要在子 View 之前看到触摸：普通 OnTouchListener 只有子 View 不消费时才被调用，
   * 而浮窗内容几乎总是可点的，那样就永远收不到下滑手势。
   */
  private inner class SwipeSheet : LinearLayout(activity) {
    var swipe: ((MotionEvent) -> Boolean)? = null
    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
      if (swipe?.invoke(ev) == true) return true
      return super.dispatchTouchEvent(ev)
    }
  }

  val scrim: View = View(activity)
  val sheet: LinearLayout = SwipeSheet()
  /** 滚动容器直接挂 sheet：滚动条永久隐藏，内容超出仍可滚。 */
  val scroller: ScrollView = ScrollView(activity)
  val grab: LinearLayout = LinearLayout(activity)
  private val grabLine: View = View(activity)

  /** 上一帧算出的外壳高度：底栏起点靠它把卡片整块藏到栏后。 */
  private var sheetHeight = 0
  /** 当前起点，收起动画按原路回落。 */
  private var origin = Origin.FOOT
  /** 重开时 +1，让上一轮收起的结束回调作废。 */
  private var seq = 0

  init {
    scrim.setBackgroundColor(Theme.palette(activity).scrim)
    sheet.orientation = LinearLayout.VERTICAL
    // 卡片之间的空白属于外壳，点它不该穿透到遮罩上把浮窗关掉。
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

    // 浮窗不画滚动条：卡片右缘的一根细条很显眼，内容多时靠越界回弹提示还能滚。
    scroller.isVerticalScrollBarEnabled = false
    scroller.isHorizontalScrollBarEnabled = false
    scroller.overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
    sheet.addView(scroller, LinearLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, 0, 1f,
    ))
  }

  /** 主题切换后重铺配色。日夜切换不重建 Activity，这几处不重画就停在旧主题上。 */
  fun paint() {
    val p = Theme.palette(activity)
    scrim.setBackgroundColor(p.scrim)
    sheet.background = Theme.rounded(p.inset, Theme.dp(activity, 14f).toFloat(), p.lineStrong, 1f)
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

  /** 调用方量出内容后回填外壳高度，底栏起点要用它算藏到栏后的位移。 */
  fun setSheetHeight(height: Int) {
    sheetHeight = height
  }

  /**
   * 可选的下滑收起：内容没滚到顶时把手势交回 ScrollView，到顶后外壳跟手下移，
   * 松手拉过阈值就调 [onClose] 收起，否则弹回原位。只有任务浮窗这类长内容面板才开，
   * 输入区那几个短面板仍只走遮罩点击。
   */
  fun enableSwipeClose(onClose: () -> Unit) {
    val slop = ViewConfiguration.get(activity).scaledTouchSlop
    val threshold = Theme.dp(activity, 72f)
    var downY = 0f
    var dragging = false
    (sheet as SwipeSheet).swipe = { ev ->
      when (ev.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          // 用屏幕坐标：sheet 一旦跟手位移，view 内的 ev.y 会跟着变小，downY 会失真。
          downY = ev.rawY
          dragging = false
          false
        }
        MotionEvent.ACTION_MOVE -> {
          // 内容还能往上滚就先让它滚，浮窗不抢手势。
          if (!dragging && scroller.canScrollVertically(-1)) false
          else if (!dragging && ev.rawY - downY < slop) false
          else {
            dragging = true
            sheet.translationY = maxOf(0f, ev.rawY - downY)
            true
          }
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          if (!dragging) false
          else {
            dragging = false
            if (ev.rawY - downY >= threshold) {
              android.util.Log.d("DshPocket", "[sheet] 下滑收起 " + (ev.rawY - downY).toInt() + "px")
              onClose()
            } else {
              sheet.animate().translationY(0f).setDuration(160).start()
            }
            true
          }
        }
        else -> false
      }
    }
  }

  /** 调用方把外壳 addView 完、定好位置后调用：按起点播放同一套浮入动画。 */
  fun playOpen(from: Origin, animate: Boolean = true) {
    seq += 1
    origin = from
    cancelAnimations()
    if (!animate) {
      scrim.alpha = 1f
      sheet.alpha = 1f
      sheet.translationY = 0f
      return
    }
    scrim.alpha = 0f
    scrim.animate().alpha(1f).setDuration(180).start()
    sheet.translationY = entryOffset(from)
    sheet.alpha = 0.7f
    sheet.animate().translationY(0f).alpha(1f).setDuration(260)
      .setInterpolator(DecelerateInterpolator()).start()
  }

  /** 原路回落；调用方在回调里移除 View。重开会作废旧回调，不会把新面板藏掉。 */
  fun playClose(onEnd: () -> Unit) {
    val mine = ++seq
    sheet.animate()
      .translationY(entryOffset(origin)).alpha(0.7f)
      .setDuration(200)
      .setInterpolator(AccelerateInterpolator())
      .withEndAction { if (mine == seq) onEnd() }
      .start()
    scrim.animate().alpha(0f).setDuration(180).start()
  }

  /** 立即取消在飞动画，不动 View 树。切换面板时走这里，不等旧动画落位。 */
  fun cancelAnimations() {
    seq += 1
    sheet.animate().cancel()
    scrim.animate().cancel()
  }

  /** 浮入起点位移：底栏藏在栏后（高度 + 上沿那道 8dp 缝 + 8dp 留白），输入区只挪 16dp。 */
  fun entryOffset(from: Origin): Float = when (from) {
    Origin.FOOT -> (sheetHeight + Theme.dp(activity, 16f)).toFloat()
    Origin.ABOVE_INPUT -> Theme.dp(activity, 16f).toFloat()
  }
}
