package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.view.View

/**
 * 分格进度条：一格一件事。
 *
 * 格数就是任务总数，前 `completed` 格填完成色、接着 `inProgress` 格填进行中色、
 * 其余留轨。这样「跑了 3 件、共 7 件、第 4 件在跑」一眼就能读出来，
 * 比一条按比例填充的连续条多一个信息：还剩几件。
 *
 * 格数超过 [MAX_SEGMENTS] 时退回连续条——再细分下去每格不足 3dp，
 * 屏幕上只会糊成一条虚线，反而看不出进度。
 *
 * 抽屉「进行中」一列与底栏上沿共用这一个画法：两处图案必须是同一套语言。
 */
/** 一格一条任务：`state` 决定颜色，`progress` 是这一格自己的填充比例（0..1）。 */
data class BarSegment(
  val state: String = "pending",
  val progress: Float = 0f,
)

class SegmentBar(context: Context) : View(context) {

  private var total = 0
  private var completed = 0
  private var inProgress = 0
  private var segments: List<BarSegment> = emptyList()
  private var doneColor = Color.TRANSPARENT
  private var nowColor = Color.TRANSPARENT
  private var blockedColor = Color.TRANSPARENT
  private var trackColor = Color.TRANSPARENT
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val rect = RectF()

  /**
   * 三档颜色：完成格、进行中格、未到的轨。
   *
   * 由调用方按当前主题传进来，本类不读 Theme——底栏与抽屉的底色不同，
   * 轨色要各自挑一个在这块底色上看得见的。
   */
  fun colors(done: Int, now: Int, track: Int, blocked: Int = now): SegmentBar {
    doneColor = done
    nowColor = now
    blockedColor = blocked
    trackColor = track
    invalidate()
    return this
  }

  /** 更新计数；`total` 小于等于 0 时本视图什么也不画（调用方通常直接 GONE）。 */
  fun setCounts(total: Int, completed: Int, inProgress: Int): SegmentBar {
    val n = total.coerceAtLeast(0)
    if (this.total == n && this.completed == completed && this.inProgress == inProgress && segments.isEmpty()) return this
    segments = emptyList()
    this.total = n
    this.completed = completed.coerceIn(0, n)
    this.inProgress = inProgress.coerceIn(0, n - this.completed)
    invalidate()
    return this
  }

  /**
   * 按实际任务位置设段位：第 i 格对应第 i 条任务，不再把已完成的都堆在前面。
   * 传空数组退回 setCounts 的旧画法（老页面还没带 segments 时）。
   */
  fun setSegments(segments: List<BarSegment>): SegmentBar {
    if (segments.isEmpty()) return setCounts(total, completed, inProgress)
    if (this.segments == segments) return this
    this.segments = segments
    total = segments.size
    invalidate()
    return this
  }

  override fun onDraw(canvas: Canvas) {
    val n = total
    val w = width.toFloat()
    val h = height.toFloat()
    if (n <= 0 || w <= 0f || h <= 0f) return
    val radius = h / 2f
    if (n > MAX_SEGMENTS) {
      drawContinuous(canvas, n, w, h, radius)
      return
    }
    val gap = GAP_DP * resources.displayMetrics.density
    // 段数一多，间距先让步：宁可格窄一点，也不要把最后一格挤到负宽度。
    val useGap = if (w - gap * (n - 1) < n * MIN_SEGMENT_DP * resources.displayMetrics.density) 0f else gap
    val segW = (w - useGap * (n - 1)) / n
    for (i in 0 until n) {
      val left = i * (segW + useGap)
      rect.set(left, 0f, left + segW, h)
      paint.color = trackColor
      canvas.drawRoundRect(rect, radius, radius, paint)
      if (segments.isEmpty()) {
        // 老画法：前 completed 格填绿，接着 inProgress 格填主题色。
        paint.color = when {
          i < completed -> doneColor
          i < completed + inProgress -> nowColor
          else -> trackColor
        }
        if (paint.color != trackColor) canvas.drawRoundRect(rect, radius, radius, paint)
      } else {
        // 新画法：一格对应一条任务，先画它自己的状态色，再按百分比填充。
        val seg = segments[i]
        val color = when (seg.state) {
          "completed", "done" -> doneColor
          "inProgress", "active", "in_progress" -> nowColor
          "blocked" -> blockedColor
          else -> trackColor
        }
        val fill = fillOf(seg)
        if (color != trackColor && fill > 0f) {
          val fillW = segW * fill
          canvas.save()
          canvas.clipRect(left, 0f, left + fillW, h)
          paint.color = color
          canvas.drawRoundRect(rect, radius, radius, paint)
          canvas.restore()
        }
      }
    }
  }

  /** 格太多时的退路：按比例切三段，读的是进度比例而不是第几件。 */
  private fun drawContinuous(canvas: Canvas, n: Int, w: Float, h: Float, radius: Float) {
    rect.set(0f, 0f, w, h)
    paint.color = trackColor
    canvas.drawRoundRect(rect, radius, radius, paint)
    if (segments.isNotEmpty()) {
      val segW = w / n
      for (i in 0 until n) {
        val seg = segments[i]
        val color = when (seg.state) {
          "completed", "done" -> doneColor
          "inProgress", "active", "in_progress", "blocked" -> nowColor
          else -> trackColor
        }
        val fill = fillOf(seg)
        if (color == trackColor || fill <= 0f) continue
        val left = i * segW
        canvas.save()
        canvas.clipRect(left, 0f, left + segW * fill, h)
        paint.color = color
        canvas.drawRoundRect(rect, radius, radius, paint)
        canvas.restore()
      }
      return
    }
    val doneEnd = w * completed / n
    val nowEnd = w * (completed + inProgress) / n
    // 用裁剪而不是三段圆角矩形：相邻两段各自带圆角会在接缝处啃掉一小块，
    // 3dp 高的条上那点缺口非常显眼。
    if (doneEnd > 0f) {
      canvas.save()
      canvas.clipRect(0f, 0f, doneEnd, h)
      paint.color = doneColor
      canvas.drawRoundRect(rect, radius, radius, paint)
      canvas.restore()
    }
    if (nowEnd > doneEnd) {
      canvas.save()
      canvas.clipRect(doneEnd, 0f, nowEnd, h)
      paint.color = nowColor
      canvas.drawRoundRect(rect, radius, radius, paint)
      canvas.restore()
    }
  }

  /**
   * 进行中/受阻的格子至少露出一截主题色。
   *
   * 刚开跑的叶子 `done=[0,N]`，百分比是 0；若按 0 填充，这一格和没开始的格子
   * 都是灰轨，浮窗里「现在在做哪件」就看不见了。留一小截主题色，比例仍按 done 涨。
   */
  private fun fillOf(seg: BarSegment): Float {
    val base = seg.progress.coerceIn(0f, 1f)
    val active = seg.state == "inProgress" || seg.state == "active" || seg.state == "in_progress" || seg.state == "blocked"
    return if (active) maxOf(base, MIN_ACTIVE_FILL) else base
  }

  companion object {
    /** 分格上限：再多的格子每格不足 3dp，屏幕上会糊成虚线。 */
    const val MAX_SEGMENTS = 14
    /** 进行中/受阻格子的最小填充：0% 也要看得见主题色。 */
    const val MIN_ACTIVE_FILL = 0.16f
    /** 相邻两格的间距。 */
    const val GAP_DP = 2f
    /** 每格至少要有的宽度，低于它就先砍间距。 */
    const val MIN_SEGMENT_DP = 3f
  }
}
