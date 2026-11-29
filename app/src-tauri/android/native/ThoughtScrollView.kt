package com.yekz.dshpocket.native

import android.content.Context
import android.view.MotionEvent
import android.widget.ScrollView

/**
 * 思考明细的限高滚动容器。
 *
 * 会话消息区本身是外层 ScrollView。思考正文直接挂在消息区里时，逐字增长会把上面的
 * 轮次整体顶出视口；这里把正文收进区内滚动，高度上限取消息区可见高度的一半。
 * [viewportHeight] 每次测量都现取，横竖屏切换后下一次测量自动跟上，不必重建 View。
 */
internal class ThoughtScrollView(
  context: Context,
  private val viewportHeight: () -> Int,
) : ScrollView(context) {
  /** 区内还在底部才跟随流式新增；用户上翻后停住，不把他的视线拽回底部。 */
  var follow: Boolean = true
    private set

  private var downY = 0f
  private val bottomSlop = (8f * context.resources.displayMetrics.density).toInt()
  /** 跟底自己发起的滚动事件；它不等于用户上翻，不能关掉跟随。 */
  private var programmaticScroll = false

  init {
    isVerticalScrollBarEnabled = false
    setOnScrollChangeListener { v, _, scrollY, _, oldScrollY ->
      if (programmaticScroll || scrollY == oldScrollY) return@setOnScrollChangeListener
      val child = (v as? ScrollView)?.getChildAt(0) ?: return@setOnScrollChangeListener
      // 内容变高但 scrollY 没变时不触发这里，跟随状态不会被自己发起的追加打断。
      follow = scrollY + v.height >= child.measuredHeight - bottomSlop
    }
    // 外层 ScrollView 默认抢走竖向手势。区内还有内容可滚时拦住父级；
    // 滑到边界就交还，外层消息流照常上下滑。返回 false 让容器自己完成滚动。
    setOnTouchListener { v, ev ->
      val scroller = v as ThoughtScrollView
      when (ev.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downY = ev.y
          if (scroller.canScrollVertically(1) || scroller.canScrollVertically(-1)) {
            scroller.parent?.requestDisallowInterceptTouchEvent(true)
          }
        }
        MotionEvent.ACTION_MOVE -> {
          val goingDown = ev.y < downY
          val canScroll = if (goingDown) scroller.canScrollVertically(1) else scroller.canScrollVertically(-1)
          if (!canScroll) scroller.parent?.requestDisallowInterceptTouchEvent(false)
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          scroller.parent?.requestDisallowInterceptTouchEvent(false)
        }
      }
      false
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val limit = viewportHeight() / 2
    val mode = MeasureSpec.getMode(heightMeasureSpec)
    val size = MeasureSpec.getSize(heightMeasureSpec)
    // 外层 ScrollView 用 UNSPECIFIED 测 WRAP_CONTENT 子孙；不接住这一种，
    // 半屏上限永远不生效。EXACTLY 由父级定死，不能抢。
    // 父级还没测量完时 limit 为 0：此时不限制，别把正文压成 0 高。
    // 挂上后补一次 requestLayout，拿到真实视口高度再收口。
    val capped = when {
      limit <= 0 -> heightMeasureSpec
      mode == MeasureSpec.UNSPECIFIED -> MeasureSpec.makeMeasureSpec(limit, MeasureSpec.AT_MOST)
      mode == MeasureSpec.AT_MOST && size > limit -> MeasureSpec.makeMeasureSpec(limit, MeasureSpec.AT_MOST)
      else -> heightMeasureSpec
    }
    super.onMeasure(widthMeasureSpec, capped)
  }

  /** 思考新增文本落盘后调用：只有仍停在区内底部的才继续跟到底。 */
  fun followBottom() {
    if (!follow) return
    // 正文重建会先清空容器再回填，滚动范围中间会缩一下。等两帧再滚，
    // 否则落在重建前的旧底部；逐字帧看着就停在开头。
    post {
      post {
        if (!follow) return@post
        programmaticScroll = true
        fullScroll(ScrollView.FOCUS_DOWN)
        // fullScroll 的滚动事件在调用内同步发出，下一帧才解除屏蔽。
        post { programmaticScroll = false }
      }
    }
  }
}
