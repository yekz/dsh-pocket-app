package com.yekz.dshpocket.native

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.text.style.ReplacementSpan

/**
 * 统计行里的上下文占比圆环：画一段随占比变化的圆弧，替代「48%」的百分号。
 *
 * 用 ReplacementSpan 而不是独立 View：统计行本来就是一个 TextView，
 * 圆环跟在数字后面随文字一起居中，不需要额外的布局与测量。
 */
internal class ContextRingSpan(
  private val percent: Int,
  private val fg: Int,
  private val track: Int,
  private val sizePx: Int,
) : ReplacementSpan() {

  override fun getSize(
    paint: Paint,
    text: CharSequence?,
    start: Int,
    end: Int,
    fm: Paint.FontMetricsInt?,
  ): Int {
    // 按字体度量把圆环中线对到文字中线：span 自身按 top/bottom 画会偏高。
    if (fm != null) {
      val mid = (fm.ascent + fm.descent) / 2
      val half = sizePx / 2
      fm.ascent = minOf(fm.ascent, mid - half)
      fm.descent = maxOf(fm.descent, mid + half)
    }
    return sizePx
  }

  override fun draw(
    canvas: Canvas,
    text: CharSequence?,
    start: Int,
    end: Int,
    x: Float,
    top: Int,
    y: Int,
    bottom: Int,
    paint: Paint,
  ) {
    val radius = sizePx / 2f - STROKE_PX
    val cx = x + sizePx / 2f
    val cy = (top + bottom) / 2f
    val box = RectF(cx - radius, cy - radius, cx + radius, cy + radius)
    val saved = paint.style
    val savedColor = paint.color
    val savedWidth = paint.strokeWidth
    val savedAnti = paint.isAntiAlias
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = STROKE_PX
    paint.isAntiAlias = true

    paint.color = track
    canvas.drawArc(box, 0f, 360f, false, paint)

    val sweep = SWEEP_MAX * (percent.coerceIn(0, 100) / 100f)
    if (sweep > 0f) {
      paint.color = fg
      canvas.drawArc(box, START_ANGLE, sweep, false, paint)
    }

    paint.style = saved
    paint.color = savedColor
    paint.strokeWidth = savedWidth
    paint.isAntiAlias = savedAnti
  }

  private companion object {
    const val START_ANGLE = -90f
    const val SWEEP_MAX = 360f
    const val STROKE_PX = 2f
  }
}
