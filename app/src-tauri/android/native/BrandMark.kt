package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.view.View
import androidx.core.graphics.PathParser

/**
 * 抽屉会话行上的模型品牌图标，12dp。
 *
 * 数据来自 [BrandMarks]（由 `tools/android-brand-marks.mjs` 从 `app/src/brand-marks.json`
 * 生成，与网页端 0.3.85 用的是同一份）。这里负责把「path + 外层 transform + viewBox」
 * 落到 12dp 的画布上：
 *
 *  1. 数据自带的外层 `translate(tx ty) scale(s)` 先作用在 path 上；
 *  2. 再用 viewBox 把图形等比缩放、居中放进目标尺寸。
 *
 * 两条都是纯矩阵运算，形状与网页端一致。`currentColor` 的那几层（openai、tencent）
 * 跟随构造时传进来的墨色，深浅主题自动成立。
 */
class BrandMark(context: Context, brand: String, color: Int, sizeDp: Float = 12f) : View(context) {

  private val size = Theme.dp(context, sizeDp)
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val matrix = Matrix()

  /** null 表示这个品牌没有 mark，调用方该退回首字母方块。[BrandMarks.get] 已经做过归一化。 */
  private val mark: BrandMarks.Mark? = BrandMarks.get(brand)

  /** path 只解析一次：抽屉每次展开都会重建几十行，逐行解析 13 条 path 会卡。 */
  private val paths: List<Path> =
    mark?.layers?.map { PathParser.createPathFromPathData(it.path) } ?: emptyList()

  private var tint = color

  /** 有没有画得出东西的 mark。没有就让调用方换成首字母，别留个空位。 */
  fun hasMark(): Boolean = mark != null && paths.isNotEmpty()

  fun setTint(next: Int) {
    if (next == tint) return
    tint = next
    invalidate()
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(size, size)
  }

  override fun onDraw(canvas: Canvas) {
    val m = mark ?: return
    val vb = m.viewBox
    if (vb.size < 4 || vb[2] <= 0f || vb[3] <= 0f) return
    val side = size.toFloat()
    // 等比：取两轴里更紧的那条，图形永不超出 12dp；另一轴居中对齐。
    val fit = minOf(side / vb[2], side / vb[3])
    val offsetX = (side - vb[2] * fit) / 2f
    val offsetY = (side - vb[3] * fit) / 2f
    val scale = m.scale * fit
    matrix.setScale(scale, scale)
    matrix.postTranslate(
      (m.tx - vb[0]) * fit + offsetX,
      (m.ty - vb[1]) * fit + offsetY,
    )
    for ((i, path) in paths.withIndex()) {
      val layer = m.layers[i]
      // 拷贝一份再变换：解析好的 path 是跨帧复用的，逐帧就地变换会越缩越小。
      val source = Path(path)
      source.transform(matrix)
      paint.color = when {
        layer.color == "currentColor" -> tint
        else -> parseColor(layer.color)
      }
      paint.alpha = (layer.alpha.coerceIn(0f, 1f) * 255).toInt()
      canvas.drawPath(source, paint)
    }
  }

  private fun parseColor(raw: String): Int = try {
    Color.parseColor(raw)
  } catch (_: IllegalArgumentException) {
    tint
  }
}
