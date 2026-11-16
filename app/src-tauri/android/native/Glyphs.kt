package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.util.TypedValue
import android.view.View

/**
 * 自绘图标。
 *
 * 为什么不用字符：「≡」「›」「⚙」在不同厂商的字库里字形与基线都不同，
 * 同一份 dp 在小米和 MuMu 上排出来两个样；SVG 又不能直接塞进 View。
 * 这里按 0.3.85 注入版里的那几条 path 重画，尺寸与线宽都是绝对 dp，换手机不变形。
 *
 * 统一用 24 的 viewBox 映射到实际边长，调用方只管给边长与颜色。
 */
object Glyphs {

  /** 把 24×24 的路径坐标换算到边长 [size]。 */
  private fun scaleFor(size: Float): Float = size / 24f

  private fun strokePaint(color: Int, size: Float, weight: Float): Paint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      this.color = color
      strokeWidth = weight * scaleFor(size)
      strokeCap = Paint.Cap.ROUND
      strokeJoin = Paint.Join.ROUND
    }

  private fun fillPaint(color: Int): Paint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.FILL
      this.color = color
    }

  /** 三条等长横线：抽屉（工作区）。对应 0.3.85 的 `M4 6h16M4 12h16M4 18h16`。 */
  class Menu(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      val s = scaleFor(size.toFloat())
      val y1 = 6f * s
      val y2 = 12f * s
      val y3 = 18f * s
      canvas.drawLine(4f * s, y1, 20f * s, y1, paint)
      canvas.drawLine(4f * s, y2, 20f * s, y2, paint)
      canvas.drawLine(4f * s, y3, 20f * s, y3, paint)
    }
  }

  /**
   * 方框加一条竖线：侧栏。
   *
   * [right] 为 false 时竖线在左（打开左侧栏），true 时在右（右侧栏）。
   * 对应 `rect(3,4,18,16,r2)` + `M9 4v16` / `M15 4v16`。
   */
  class Panel(
    context: Context,
    color: Int,
    private val right: Boolean,
    sizeDp: Float = 15f,
    weightDp: Float = 1.7f,
  ) : View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private val box = RectF()

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      val s = scaleFor(size.toFloat())
      box.set(3f * s, 4f * s, 21f * s, 20f * s)
      val radius = 2f * s
      canvas.drawRoundRect(box, radius, radius, paint)
      val x = (if (right) 15f else 9f) * s
      canvas.drawLine(x, 4f * s, x, 20f * s, paint)
    }
  }

  /**
   * 平台标记：苹果剪影 / Windows 四格 / 其余一个描边方框。
   *
   * [kind] 是 `mac`、`win`、`linux`、`unknown`。切机器时要能换形，所以画笔是 var：
   * 构造时按 unknown 建的是描边笔，切到 win 必须换成填充笔，否则 20dp 下糊成一块。
   */
  class Platform(context: Context, color: Int, kind: String = "unknown", sizeDp: Float = 20f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private var kind: String = kind
    private var stroke = strokePaint(color, size.toFloat(), 1.5f)
    private var fill = fillPaint(color)
    private val path = Path()

    fun setKind(next: String) {
      if (next == kind) return
      kind = next
      invalidate()
    }

    fun setColor(next: Int) {
      stroke.color = next
      fill.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      val s = scaleFor(size.toFloat())
      when (kind) {
        "mac" -> drawApple(canvas, s)
        "win" -> drawWindows(canvas, s)
        else -> drawBox(canvas, s)
      }
    }

    /** 苹果：一个圆润的果身 + 一片斜叶。用两段 close 的 path 比硬拼贝塞尔稳。 */
    private fun drawApple(canvas: Canvas, s: Float) {
      path.reset()
      // 果身：上沿中间收一点，左右各一个肩，底部收圆。
      path.moveTo(12f * s, 7.4f * s)
      path.cubicTo(10.2f * s, 5.6f * s, 6.4f * s, 6.2f * s, 5.6f * s, 10.2f * s)
      path.cubicTo(4.9f * s, 13.9f * s, 7.4f * s, 18.6f * s, 9.6f * s, 18.6f * s)
      path.cubicTo(10.8f * s, 18.6f * s, 11.2f * s, 18f * s, 12f * s, 18f * s)
      path.cubicTo(12.8f * s, 18f * s, 13.2f * s, 18.6f * s, 14.4f * s, 18.6f * s)
      path.cubicTo(16.6f * s, 18.6f * s, 19.1f * s, 13.9f * s, 18.4f * s, 10.2f * s)
      path.cubicTo(17.6f * s, 6.2f * s, 13.8f * s, 5.6f * s, 12f * s, 7.4f * s)
      path.close()
      canvas.drawPath(path, fill)
      // 叶子
      path.reset()
      path.moveTo(12.2f * s, 6.6f * s)
      path.cubicTo(12.6f * s, 4.4f * s, 14.4f * s, 3.4f * s, 16f * s, 3.2f * s)
      path.cubicTo(16f * s, 5.2f * s, 14.4f * s, 6.6f * s, 12.2f * s, 6.6f * s)
      path.close()
      canvas.drawPath(path, fill)
    }

    /** Windows：四格，中间留一条缝。0.3.85 用同一条 mask path。 */
    private fun drawWindows(canvas: Canvas, s: Float) {
      val gap = 1.1f * s
      val left = 4f * s
      val right = 20f * s
      val top = 4.6f * s
      val bottom = 19.4f * s
      val midX = (left + right) / 2f
      val midY = (top + bottom) / 2f
      val w = midX - left - gap
      val h = midY - top - gap
      canvas.drawRect(left, top, left + w, top + h, fill)
      canvas.drawRect(midX + gap, top, right, top + h, fill)
      canvas.drawRect(left, midY + gap, left + w, bottom, fill)
      canvas.drawRect(midX + gap, midY + gap, right, bottom, fill)
    }

    /** linux / unknown：一个描边方框。方框比果身矮一截、视觉重量才对得上。 */
    private fun drawBox(canvas: Canvas, s: Float) {
      val inset = 4.5f * s
      val top = 6f * s
      val bottom = 18f * s
      val radius = 3f * s
      box.set(inset, top, size - inset, bottom)
      canvas.drawRoundRect(box, radius, radius, stroke)
    }

    private val box = RectF()
  }

  /** 圆箭头：刷新。0.3.85 的抽屉底栏用它。 */
  class Refresh(context: Context, color: Int, sizeDp: Float = 19f, weightDp: Float = 1.8f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private val arc = RectF()

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      val s = scaleFor(size.toFloat())
      arc.set(4.4f * s, 4.4f * s, 19.6f * s, 19.6f * s)
      // 缺口留在右上，箭头从缺口顺势画出去。
      canvas.drawArc(arc, -60f, 300f, false, paint)
      path.reset()
      path.moveTo(15.2f * s, 3.4f * s)
      path.lineTo(19.8f * s, 5.4f * s)
      path.lineTo(15.6f * s, 8.2f * s)
      canvas.drawPath(path, paint)
    }

    private val path = Path()
  }

  /** 两根滑杆：设置。比齿轮更像 0.3.85 那颗，也比齿轮少一半路径。 */
  class Sliders(context: Context, color: Int, sizeDp: Float = 19f, weightDp: Float = 1.8f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private val dot = fillPaint(color)

    fun setColor(next: Int) {
      paint.color = next
      dot.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      val s = scaleFor(size.toFloat())
      canvas.drawLine(3.5f * s, 9f * s, 20.5f * s, 9f * s, paint)
      canvas.drawLine(3.5f * s, 15f * s, 20.5f * s, 15f * s, paint)
      canvas.drawCircle(9f * s, 9f * s, 2.4f * s, dot)
      canvas.drawCircle(15.5f * s, 15f * s, 2.4f * s, dot)
    }
  }

  /** 一个实心点：线条状态、会话状态都用它。 */
  class Dot(context: Context, color: Int, sizeDp: Float = 5f) : View(context) {

    private val size = dp(context, sizeDp)
    private val paint = fillPaint(color)

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint)
    }
  }

  /**
   * 一个小尖角：工作区折叠行的箭头。
   *
   * [expanded] 为 true 时朝下、false 时朝右。用 path 而不是「›」字符：
   * 那个字符在不同字体里居中和字号都偏，行高会被它带歪。
   */
  class Caret(context: Context, color: Int, sizeDp: Float = 9f, weightDp: Float = 1.6f) : View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private var expanded = false

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    fun setExpanded(next: Boolean) {
      if (next == expanded) return
      expanded = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      val s = size.toFloat()
      val half = s / 2f
      canvas.save()
      canvas.rotate(if (expanded) 90f else 0f, half, half)
      val path = Path()
      path.moveTo(half * 0.42f, half * 0.25f)
      path.lineTo(half * 0.72f, half)
      path.lineTo(half * 0.42f, half * 1.75f)
      canvas.drawPath(path, paint)
      canvas.restore()
    }
  }

  private fun dp(context: Context, value: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, context.resources.displayMetrics).toInt()

  /** 给一处常量为透明的地方留个名字，省得到处写 Color.TRANSPARENT。 */
  val NO_COLOR: Int = Color.TRANSPARENT
}
