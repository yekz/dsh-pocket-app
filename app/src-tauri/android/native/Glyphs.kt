package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.util.TypedValue
import android.view.View
import androidx.core.graphics.PathParser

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
   * 形状直接用 0.3.85 那两条 mask path（`REMOTE_FACADE_CSS` 里 `.av.mac` / `.av.win`
   * 的 `mask-image`，24×24 viewBox），一个字不改地交给 [PathParser] 解析——手抄成
   * 贝塞尔曲线时肩宽和四格的缝宽对不齐，20dp 上看就是两套图标。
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
    private val macPath = PathParser.createPathFromPathData(MAC_PATH)
    private val winPath = PathParser.createPathFromPathData(WIN_PATH)
    private val matrix = Matrix()
    private val box = RectF()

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
        "mac" -> draw(macPath, canvas)
        "win" -> draw(winPath, canvas)
        else -> drawBox(canvas, s)
      }
    }

    /**
     * 把 24×24 的 path 等比铺满边长。
     *
     * 苹果那条 path 的实际范围是 `y 0..21.6`、`x 4.9..19.1`，Windows 是 `x 0..24`、
     * `y 0..24`。统一按 24 的框缩放会让苹果偏小偏上，所以按 path 的 bounds 求一个
     * 等比缩放 + 居中偏移——和网页端 `mask-size:contain` 的观感一致。
     */
    private fun draw(path: Path, canvas: Canvas) {
      val b = RectF()
      path.computeBounds(b, true)
      if (b.isEmpty) return
      val k = minOf(size / b.width(), size / b.height())
      matrix.reset()
      matrix.postScale(k, k)
      matrix.postTranslate(-b.left * k + (size - b.width() * k) / 2f, -b.top * k + (size - b.height() * k) / 2f)
      val scaled = Path()
      path.transform(matrix, scaled)
      canvas.drawPath(scaled, fill)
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

    private companion object {
      /** 与 0.3.85 的 `.av.mac` mask 逐字一致。 */
      const val MAC_PATH =
        "M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014" +
          "-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039" +
          "1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 " +
          "3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857" +
          "-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 " +
          "1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805" +
          "-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"

      /** 与 0.3.85 的 `.av.win` mask 逐字一致。 */
      const val WIN_PATH =
        "M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699" +
          "M10.949 12.6H24V24l-12.9-1.801"
    }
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

  /**
   * 横竖屏切换：一台手机 + 一道旋转箭头，手机朝哪个方向躺由 [landscape] 决定。
   *
   * 与 0.3.85 的 `ORIENT_JS` 里那颗按钮同一形状（`<rect rx=2>` + 两段弧箭头），
   * 竖屏画成竖着的手机、横屏画成躺倒的——用户看图标就知道「点下去会变成哪样」，
   * 比一个固定的旋转箭头好认。
   */
  class Orient(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private var landscape = false

    // 弧 + 箭头两条 path 直接照抄 0.3.85 的 ORIENT_JS，坐标是 24 的 viewBox。
    private val arc = PathParser.createPathFromPathData("M17 3.5A8 8 0 0 1 20.5 7")
    private val head = PathParser.createPathFromPathData("M20.5 3.5v3.5H17")

    /** 当前是不是横屏。只为换形状重画，不参与点击。 */
    fun setLandscape(next: Boolean) {
      if (next == landscape) return
      landscape = next
      invalidate()
    }

    fun isLandscape(): Boolean = landscape

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      val s = scaleFor(size.toFloat())
      val body = RectF()
      // 横屏把手机躺倒、竖屏立起来：点之前就能看出结果朝向。
      if (landscape) body.set(2f * s, 7f * s, 22f * s, 17f * s)
      else body.set(7f * s, 2f * s, 17f * s, 22f * s)
      canvas.drawRoundRect(body, 2f * s, 2f * s, paint)

      canvas.save()
      canvas.scale(s, s)
      canvas.drawPath(arc, paint)
      canvas.drawPath(head, paint)
      canvas.restore()
    }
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
