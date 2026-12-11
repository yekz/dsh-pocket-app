package com.yekz.dshpocket.native

import android.animation.ValueAnimator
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
        // Windows 缩一点、再往下推一点：见 WIN_SCALE 与 WIN_DY。
        "win" -> draw(winPath, canvas, WIN_SCALE, WIN_DY)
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
    private fun draw(path: Path, canvas: Canvas, shrink: Float = 1f, dy: Float = 0f) {
      val b = RectF()
      path.computeBounds(b, true)
      if (b.isEmpty) return
      // 目标格按 shrink 收一圈，再在整格里居中——缩完的位置仍与原格同心。
      val box = size * shrink
      val k = minOf(box / b.width(), box / b.height())
      val dx = (size - box) / 2f
      val dyPx = (size - box) / 2f + size * dy
      matrix.reset()
      matrix.postScale(k, k)
      matrix.postTranslate(-b.left * k + dx + (box - b.width() * k) / 2f, -b.top * k + dyPx + (box - b.height() * k) / 2f)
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

      /**
       * Windows 图标的额外缩小系数。
       *
       * 两条 path 的包围盒不同：苹果是 `x 4.9..19.1`、`y 0..21.6`（细长），
       * Windows 是 `x 0..24`、`y 0..24`（满格四个方块）。两者都按「等比铺满边长」画时，
       * Windows 四条边全贴格、实心面积也大，看上去比苹果大一圈。缩到 0.86 后
       * 两者视觉重量接近，同一行里不再一高一低。
       */
      const val WIN_SCALE = 0.86f
      /**
       * Windows 图标的额外下移量，按格高的比例给。
       *
       * 苹果那条 path 细长（宽 14.2 / 高 21.6），墨迹重心恰好落在格中线；
       * Windows 是满格四块，缩到 0.86 之后墨迹中线比中文标题的墨迹中线高
       * 约 2.5px（0.7dp）。按格高 5% 往下推，两条中线就重合；写成比例而不是 dp，
       * 图标尺寸再调时偏移跟着走。
       */
      const val WIN_DY = 0.05f
      /** 与 0.3.85 的 `.av.win` mask 逐字一致。 */
      const val WIN_PATH =
        "M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699" +
          "M10.949 12.6H24V24l-12.9-1.801"
    }
  }

  /** 圆箭头：刷新。0.3.85 的抽屉底栏用它。 */
  /**
   * 刷新：一段缺口圆环 + 右上角一个折角箭头。
   *
   * 几何逐字照抄 0.3.85 抽屉底部那颗（`viewBox 0 0 24 24`、`stroke-width 1.8`）：
   * `<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3.2v5.6h-5.6"/>`。
   * 早先自己拼的 arc + 三角箭头，箭头是个歪的三角形，和网页版一比就不对。
   * 与 [Orient] 同一手法：path 先用 Matrix 缩到像素坐标，两段共用一个描边宽度。
   */
  class Refresh(context: Context, color: Int, sizeDp: Float = 19f, weightDp: Float = 1.8f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)

    private val toPx = Matrix().apply {
      val k = size.toFloat() / 24f
      setScale(k, k)
    }
    private val ring = scaledPath("M21 12a9 9 0 1 1-2.64-6.36")
    private val cap = scaledPath("M21 3.2v5.6h-5.6")

    private fun scaledPath(d: String): Path =
      Path().also { PathParser.createPathFromPathData(d)?.transform(toPx, it) }

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      canvas.drawPath(ring, paint)
      canvas.drawPath(cap, paint)
    }
  }

  /**
   * 日夜切换：图标画当前状态。浅色画太阳，深色画月亮。
   *
   * 早先只画了一个圆，深色时把光芒藏掉就成了空心圆，看不出是月亮，
   * 用户只当按钮没画全。现在两套是各自完整的形状，切换时整套换掉。
   * [dark] 由构造方给当前明暗，[setMode] 在切换后同步更新。
   * 24 单位 viewBox，描边宽度按边长换算。
   */
  class ThemeToggle(context: Context, color: Int, private var dark: Boolean, sizeDp: Float = 19f, weightDp: Float = 1.8f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private val toPx = Matrix().apply {
      val k = size.toFloat() / 24f
      setScale(k, k)
    }

    /** 太阳：半径 4 的实心圆轮廓 + 八条短线，短线都在圆外，不压到圆周。 */
    private val sunCore = scaledPath("M12 8a4 4 0 1 0 0 8 4 4 0 1 0 0-8")
    private val sunRays = scaledPath(
      "M12 2v2M12 20v2M2 12h2M20 12h2" +
        "M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"
    )
    /** 月亮：一条大弧挖去一条小弧，得到的月牙是闭合轮廓，不是半个圆。 */
    private val moon = scaledPath("M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z")

    private fun scaledPath(d: String): Path =
      Path().also { PathParser.createPathFromPathData(d)?.transform(toPx, it) }

    fun setMode(isDark: Boolean) {
      dark = isDark
      invalidate()
    }

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      if (dark) {
        canvas.drawPath(moon, paint)
      } else {
        canvas.drawPath(sunCore, paint)
        canvas.drawPath(sunRays, paint)
      }
    }
  }

  /**
   * 视图模式切换：图标画当前状态。原生画手机，网页画浏览器窗口。
   *
   * 与 [ThemeToggle] 同一套画法：两套形状各自完整，切换时整套换掉，
   * 19dp 下也能一眼认出现在在哪一侧。[isNative] 由构造方给当前模式，
   * [setMode] 只换形状；点击走壳的 toggleViewMode，本类不碰模式权威。
   *
   * 早先两态都是「方框 + 小圆点」，只差长宽比：19dp 下听筒横线和圆点糊成墨点，
   * 切来切去看不出含义。现在手机带 HOME 指示条、浏览器带三枚标签点，
   * 两态靠轮廓和内部特征双重区分，缩小到 19dp 仍可辨。
   */
  class ViewMode(
    context: Context,
    color: Int,
    private var isNative: Boolean,
    sizeDp: Float = 19f,
    weightDp: Float = 1.8f,
  ) : View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private val dot = fillPaint(color)
    private val toPx = Matrix().apply {
      val k = size.toFloat() / 24f
      setScale(k, k)
    }
    /** 窗口顶栏分隔线与手机听筒都先缩到像素，再和机身共用一个描边宽度。 */
    private val browserBar = scaledPath("M3 9h18")
    private val earpiece = scaledPath("M10.5 5h3")

    private fun scaledPath(d: String): Path =
      Path().also { PathParser.createPathFromPathData(d)?.transform(toPx, it) }

    fun setMode(nextIsNative: Boolean) {
      if (nextIsNative == isNative) return
      isNative = nextIsNative
      invalidate()
    }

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
      if (isNative) {
        // 手机：竖机身 + 听筒 + 底部 HOME 指示条，机身比例与横竖屏那颗一致。
        canvas.drawRoundRect(RectF(7f * s, 2f * s, 17f * s, 22f * s), 2f * s, 2f * s, paint)
        canvas.drawPath(earpiece, paint)
        // HOME 指示条取代原来的小圆点：一条横线比一个墨点更像手机，也不会在深色主题下糊成脏点。
        canvas.drawLine(10f * s, 19.5f * s, 14f * s, 19.5f * s, paint)
      } else {
        // 浏览器：外框 + 顶栏分隔线 + 左上三枚标签点，和手机轮廓明显不同。
        canvas.drawRoundRect(RectF(3f * s, 4f * s, 21f * s, 20f * s), 2f * s, 2f * s, paint)
        canvas.drawPath(browserBar, paint)
        // 三点横向排开是浏览器的通用记号；19dp 下每点约 1.7dp，看得见又不挤成一坨。
        canvas.drawCircle(6f * s, 6.5f * s, 0.55f * s, dot)
        canvas.drawCircle(8.4f * s, 6.5f * s, 0.55f * s, dot)
        canvas.drawCircle(10.8f * s, 6.5f * s, 0.55f * s, dot)
      }
    }
  }

  /**
   * 横竖屏切换：一台手机 + 一道旋转箭头，手机朝哪个方向躺由 [landscape] 决定。
   *
   * 与 0.3.85 的 `ORIENT_JS` 里那颗按钮同一形状（`<rect rx=2>` + 两段弧箭头），
   * 竖屏画成竖着的手机、横屏画成躺倒的——用户看图标就知道「点下去会变成哪样」，
   * 比一个固定的旋转箭头好认。
   */
  /**
   * 横竖屏切换：手机外框 + 右上角一段旋转箭头。
   *
   * 几何逐字照抄 0.3.85 的 `ORIENT_JS`：机身是 `<rect x=7 y=2 w=10 h=20 rx=2>`
   * （横屏换成 `x=2 y=7 w=20 h=10`），箭头是 `M17 3.5A8 8 0 0 1 20.5 7` 与
   * `M20.5 3.5v3.5H17` 两段 path，坐标系都是 viewBox 24。
   *
   * 之前看着不像原版，不是 path 抄错，是画法错了：那两段 path 是在
   * `canvas.scale(s,s)` 里画的，而描边宽度已经按 dp 算过一遍，缩放又乘了一次 s，
   * 15dp 下实际只剩 0.66px，于是机身粗、箭头细，糊成一团「方块 + 小勾」。
   * 现在把 path 先用 Matrix 缩到像素坐标再和机身一起画，三者共用一个描边宽度。
   */
  class Orient(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private var landscape = false
    private val body = RectF()

    /** 24 单位坐标系 → 像素。只算一次，path 也只变换一次。 */
    private val toPx = Matrix().apply {
      val k = size.toFloat() / 24f
      setScale(k, k)
    }
    private val arc = scaledPath("M17 3.5A8 8 0 0 1 20.5 7")
    private val head = scaledPath("M20.5 3.5v3.5H17")

    private fun scaledPath(d: String): Path =
      Path().also { PathParser.createPathFromPathData(d)?.transform(toPx, it) }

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
      val r = 2f * s
      // 横屏把手机躺倒、竖屏立起来：点之前就能看出结果朝向。
      if (landscape) body.set(2f * s, 7f * s, 22f * s, 17f * s)
      else body.set(7f * s, 2f * s, 17f * s, 22f * s)
      canvas.drawRoundRect(body, r, r, paint)
      canvas.drawPath(arc, paint)
      canvas.drawPath(head, paint)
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
   * 目标靶心：同心圆环 + 右上方向箭。
   *
   * 「有进行中目标」的状态图标。同心圆环表示目标，右上箭表示朝目标推进；
   * 都在 24×24 的 viewBox 里按边长换算，换手机不变形。不用字符——
   * 字符在其他厂商字库里字形各异，同一份 dp 排出来两个样。
   */
  class Target(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private val ring = strokePaint(color, size.toFloat(), weightDp)

    fun setColor(next: Int) {
      ring.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      val s = scaleFor(size.toFloat())
      val cx = 10f * s
      val cy = 14f * s
      // 三层同心圆环 + 圆心点，画成靶心。
      canvas.drawCircle(cx, cy, 7f * s, ring)
      canvas.drawCircle(cx, cy, 4f * s, ring)
      canvas.drawCircle(cx, cy, 1.2f * s, ring)
      // 箭从右上角扎进靶心：箭尖落在靶心，菱形箭羽留在右上。
      // 箭杆：从靶心附近的箭尖指向右上箭羽。
      canvas.drawLine(11f * s, 12.4f * s, 18.6f * s, 5f * s, ring)
      // 箭头两翼在靶心端（朝下、朝左）：尖在 (11, 12.4)，翼展向左下和右上。
      canvas.drawLine(11f * s, 12.4f * s, 11f * s, 8.9f * s, ring)
      canvas.drawLine(11f * s, 12.4f * s, 14.4f * s, 12.4f * s, ring)
      // 右上端菱形箭羽。
      canvas.drawLine(18.6f * s, 2.4f * s, 20.8f * s, 5f * s, ring)
      canvas.drawLine(20.8f * s, 5f * s, 18.6f * s, 7.6f * s, ring)
      canvas.drawLine(18.6f * s, 7.6f * s, 16.4f * s, 5f * s, ring)
      canvas.drawLine(16.4f * s, 5f * s, 18.6f * s, 2.4f * s, ring)
    }
  }

  /**
   * 会话状态点：空闲是空心圈，跑起来是主题色实心点 + 呼吸。
   *
   * 为什么不用 [Dot]：呼吸要改透明度，[Dot] 的 paint 没有对外暴露 alpha；
   * 而且这个动画必须能**停**——抽屉里几十行会话，全部开着 ValueAnimator
   * 会一直占着绘制回调，锁屏后也在跑。所以只在 running 时 start，
   * 变回空闲时 cancel，并且 onDetachedFromWindow 兜底 cancel。
   *
   * 节奏参照「人一眼能看出在动但不烦」：1.2 秒一个来回，alpha 在 0.35↔1.0 之间。
   */
  class Pulse(
    context: Context,
    color: Int,
    sizeDp: Float = 8f,
    private val pulsing: Boolean = false,
  ) : View(context) {

    private val size = dp(context, sizeDp)
    private val paint = fillPaint(color)
    private var animator: ValueAnimator? = null

    init {
      if (pulsing) startPulse()
    }

    private fun startPulse() {
      animator = ValueAnimator.ofFloat(1f, 0.35f).apply {
        duration = 1200L
        repeatMode = ValueAnimator.REVERSE
        repeatCount = ValueAnimator.INFINITE
        interpolator = android.view.animation.AccelerateDecelerateInterpolator()
        addUpdateListener {
          paint.alpha = ((it.animatedValue as Float) * 255f).toInt()
          invalidate()
        }
        start()
      }
    }

    /** 运行状态变了：跑起来就呼吸，停下来就恢复常亮。 */
    fun setRunning(running: Boolean) {
      if (running == (animator != null)) return
      if (running) {
        startPulse()
      } else {
        animator?.cancel()
        animator = null
        paint.alpha = 255
        invalidate()
      }
    }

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

    // 抽屉行会被整体移除重建；不移除动画会一直挂在主线程的绘制回路上。
    override fun onDetachedFromWindow() {
      animator?.cancel()
      animator = null
      super.onDetachedFromWindow()
    }
  }

  /**
   * 一个问号：Agent 卡在等人回答时用它。
   *
   * 为什么不用字符控件：TextView 的字形在 12dp 下会被 font padding 顶歪，
   * 和旁边的 8dp 圆点在一条竖线上对不齐。这里自己量基线、自己摆。
   */
  class Ask(context: Context, color: Int, sizeDp: Float = 12f) : View(context) {

    private val size = dp(context, sizeDp)
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      this.color = color
      style = Paint.Style.FILL
      textSize = size.toFloat()
      typeface = android.graphics.Typeface.DEFAULT_BOLD
      textAlign = Paint.Align.CENTER
    }

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      // 基线取「字形中心对齐视图中心」：ascent 是负数，两者一平均就是视觉中心。
      val base = size / 2f - (paint.ascent() + paint.descent()) / 2f
      canvas.drawText("?", size / 2f, base, paint)
    }
  }

  /**
   * 一个红叉：抽屉「进行中」里的失败标记。
   *
   * 上一轮异常终止还没点开过的会话画它。用 path 画两条对角线而不是「✕」字符：
   * 那个字符在不同字体里居中偏、字号偏，跟旁边的问号摆不齐。线宽随 size 缩放，
   * 问号那边是粗体字形，这里取同样的视觉分量（约 size 的 1/7）。
   */
  class Error(context: Context, color: Int, sizeDp: Float = 10f) : View(context) {

    private val size = dp(context, sizeDp)
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      this.color = color
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
      strokeJoin = Paint.Join.ROUND
    }

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      // 线端各留一点内边距（约 1/5 边长），叉不顶着视图边缘。
      val pad = size / 5f
      paint.strokeWidth = size / 7f
      val a = pad
      val b = size - pad
      canvas.drawLine(a, a, b, b, paint)
      canvas.drawLine(b, a, a, b, paint)
    }
  }

  /**
   * 一个小尖角：工作区折叠行的箭头。
   *
   * [expanded] 为 true 时朝下、false 时朝右。用 path 而不是「›」字符：
   * 那个字符在不同字体里居中和字号都偏，行高会被它带歪。
   */
   class Caret(context: Context, color: Int, sizeDp: Float = 9f, weightDp: Float = 1.8f) : View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private var expanded = false
    // 文字字形在行盒里略偏上，箭头按半个 dp 下移作光学补偿，两态中线才与标题重合。
    init { translationY = context.resources.displayMetrics.density * 0.5f }
    // 路径在 24 网格里居中：墨迹中心与旋转轴都是 (12,12)，收起 / 展开两态共用同一中线。
    private val path = Path().also {
      PathParser.createPathFromPathData(CARET_PATH)?.transform(
        Matrix().apply {
          val k = size.toFloat() / 24f
          postScale(k, k)
        },
        it,
      )
    }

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
      val half = size / 2f
      canvas.save()
      canvas.rotate(if (expanded) 90f else 0f, half, half)
      canvas.drawPath(path, paint)
      canvas.restore()
    }

    private companion object {
      /** 右指尖角：x 9..15、y 6..18，包围盒中心正好落在 24 网格中心。 */
      const val CARET_PATH = "M9 6l6 6-6 6"
    }
  }

  /**
   * 两个人：抽屉「进行中」行尾那颗子代理徽标。
   *
   * 几何是常见的 users 图标（viewBox 24、`stroke-width 1.8`）：一个整人 + 一个
   * 只露半边的跟随者。线条与 [Orient]、[Refresh] 同一套画法——path 先用 Matrix
   * 缩到像素坐标，描边宽度只乘一次，12dp 下不会糊成一块。
   */
  class Team(context: Context, color: Int, sizeDp: Float = 12f, weightDp: Float = 1.8f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private val toPx = Matrix().apply {
      val k = size.toFloat() / 24f
      setScale(k, k)
    }
    private val head = scaledPath("M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2")
    private val face = scaledPath("M9 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z")
    private val follower = scaledPath("M22 21v-2a4 4 0 0 0-3-3.87")
    private val followerHead = scaledPath("M16 3.13a4 4 0 0 1 0 7.75")

    private fun scaledPath(d: String): Path =
      Path().also { PathParser.createPathFromPathData(d)?.transform(toPx, it) }

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      canvas.drawPath(head, paint)
      canvas.drawPath(face, paint)
      canvas.drawPath(follower, paint)
      canvas.drawPath(followerHead, paint)
    }
  }

  /**
   * 清单方块加一道勾：任务计数前那枚图标。
   *
   * 与 [Team] 成对出现（任务在左、子代理在右），所以线宽、viewBox、描边风格一致，
   * 两枚图标在一条水平线上看起来是同一套笔画。
   */
  class TaskList(context: Context, color: Int, sizeDp: Float = 12f, weightDp: Float = 1.8f) :
    View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), weightDp)
    private val toPx = Matrix().apply {
      val k = size.toFloat() / 24f
      setScale(k, k)
    }
    private val box = scaledPath("M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11")
    private val check = scaledPath("M8.5 11.5l3 3L22 4")

    private fun scaledPath(d: String): Path =
      Path().also { PathParser.createPathFromPathData(d)?.transform(toPx, it) }

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      canvas.drawPath(box, paint)
      canvas.drawPath(check, paint)
    }
  }

  /**
   * 加号：工作区抬头右侧「新建会话」。两条正交的线，中心相交。
   * 用 stroke 而非字符「+」，和 [Menu] 同一套笔触，换手机不变形。
   */
  class Plus(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.8f) :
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
      val c = 12f * s
      val r = 5f * s
      canvas.drawLine(c - r, c, c + r, c, paint)
      canvas.drawLine(c, c - r, c, c + r, paint)
    }
  }

  /**
   * 通用单路径图标：把 24 viewBox 的一条 path 按边长缩放后描边或填充。
   *
   * 新增图标只给 path，不再抄 onMeasure / onDraw；线宽与 [Menu] 同一套，
   * 同一条水平线上的图标看起来是同一支笔画的。
   */
  open class Path24(
    context: Context,
    color: Int,
    sizeDp: Float,
    weightDp: Float,
    pathData: String,
    fill: Boolean = false,
  ) : View(context) {

    private val size = dp(context, sizeDp)
    private val paint = if (fill) fillPaint(color) else strokePaint(color, size.toFloat(), weightDp)
    private val path = Path().also {
      PathParser.createPathFromPathData(pathData)?.transform(
        Matrix().apply {
          val k = size.toFloat() / 24f
          setScale(k, k)
        },
        it,
      )
    }

    fun setColor(next: Int) {
      paint.color = next
      invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      canvas.drawPath(path, paint)
    }
  }

  /** 归档盒：原生抽屉非运行会话长按后显示的行尾图标。 */
  class Archive(context: Context, color: Int, sizeDp: Float = 15f) :
    Path24(context, color, sizeDp, 1.7f, "M3 4h18v4H3z M5 8v12h14V8 M9 12h6")

  /** 向上箭头：发送。设计稿 i-send 的 path。 */
  class Send(context: Context, color: Int, sizeDp: Float = 17f, weightDp: Float = 2f) :
    Path24(context, color, sizeDp, weightDp, "M12 19V5M6 11l6-6 6 6")

  /** 向下箭头落盘：产物行的下载动作。path 与设计稿 .rc-arts .act 的下载按钮同形。 */
  class Download(context: Context, color: Int, sizeDp: Float = 12f) :
    Path24(context, color, sizeDp, 1.8f, "M12 3v11m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2")

  /**
   * 生成中图标：缺口圆环，持续旋转。设计稿 .send-btn .spinner 是一圈 2px 描边、右边缺一段。
   * 用 ValueAnimator 而不是 XML anim：本页所有图标都是自绘 View，不引动画资源。
   */
  class Spinner(context: Context, color: Int, sizeDp: Float = 15f) : View(context) {

    private val size = dp(context, sizeDp)
    private val paint = strokePaint(color, size.toFloat(), 2f).apply { strokeCap = Paint.Cap.ROUND }
    private var angle = 0f
    private val spin = ValueAnimator.ofFloat(0f, 360f).apply {
      duration = 700
      repeatCount = ValueAnimator.INFINITE
      addUpdateListener { angle = it.animatedValue as Float; invalidate() }
    }

    override fun onAttachedToWindow() {
      super.onAttachedToWindow()
      spin.start()
    }

    override fun onDetachedFromWindow() {
      spin.cancel()
      super.onDetachedFromWindow()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      val s = scaleFor(size.toFloat())
      val pad = 2f * s
      canvas.drawArc(RectF(pad, pad, size.toFloat() - pad, size.toFloat() - pad), angle, 280f, false, paint)
    }
  }

  /** 盾牌：权限。设计稿 i-shield。 */
  class Shield(context: Context, color: Int, sizeDp: Float = 16f, weightDp: Float = 1.7f) :
    Path24(context, color, sizeDp, weightDp, "M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3z")

  /** 四角星：模型。设计稿 i-model。 */
  class Model(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    Path24(context, color, sizeDp, weightDp, "M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z")

  /** 双叶脑：思考活动行。设计稿 i-brain。 */
  class Brain(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    Path24(
      context, color, sizeDp, weightDp,
      "M9 4a3 3 0 0 0-3 3v1a3 3 0 0 0 0 6v1a3 3 0 0 0 5 2.2M15 4a3 3 0 0 1 3 3v1a3 3 0 0 1 0 6v1a3 3 0 0 1-5 2.2M12 4v16",
    )

  /** 扳手：工具活动行。设计稿 i-tool。 */
  /** 扳手：工具活动行。设计稿 i-tool，替换掉原先像铅笔的旧路径。 */
  class Tool(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    Path24(context, color, sizeDp, weightDp, "M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.5-5.5a4 4 0 0 0 5-5L15 12l-3-3 2.5-2.5z")

  /** 折角文件：读取活动行。设计稿 i-file。 */
  class File(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    Path24(context, color, sizeDp, weightDp, "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5zM14 3v5h5")

  /** 相框加山与太阳：加号面板「图片」。24 网格，与其余自绘图标同一支笔画。 */
  class Photo(context: Context, color: Int, sizeDp: Float = 24f, weightDp: Float = 1.8f) :
    Path24(
      context, color, sizeDp, weightDp,
      "M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 6 M15.5 8.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
    )

  /** 机身加镜头：加号面板「拍照」。 */
  class Camera(context: Context, color: Int, sizeDp: Float = 24f, weightDp: Float = 1.8f) :
    Path24(
      context, color, sizeDp, weightDp,
      "M3 8h4l2-3h6l2 3h4v11H3z M12 10a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z",
    )

  /** 折角文档加两行文本：加号面板「文件」，与活动行的 File 区分尺寸和细节。 */
  class AttachFile(context: Context, color: Int, sizeDp: Float = 24f, weightDp: Float = 1.8f) :
    Path24(
      context, color, sizeDp, weightDp,
      "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5zM14 3v5h5 M9 13h6M9 17h4",
    )

  /** 调色板：左侧栏底部的选色入口。24 网格，与底栏其它图标同一支笔画。 */
  class Palette(context: Context, color: Int, sizeDp: Float = 19f, weightDp: Float = 1.7f) :
    Path24(
      context, color, sizeDp, weightDp,
      "M12 3a9 9 0 0 0 0 18h1.5a2 2 0 0 0 1.3-3.5 1.5 1.5 0 0 1 1-2.6H19a2 2 0 0 0 2-2A9 9 0 0 0 12 3z M7.5 10a1 1 0 1 0 0 2 1 1 0 0 0 0-2z M11 7a1 1 0 1 0 0 2 1 1 0 0 0 0-2z M15.5 8.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2z",
    )

  /** 铅笔：编辑活动行。设计稿 i-pencil。 */
  class Pencil(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    Path24(context, color, sizeDp, weightDp, "M4 20h4L20 8l-4-4L4 16v4z")

  /** 井号：代码活动行（截图样式）。 */
  class Code(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    Path24(context, color, sizeDp, weightDp, "M9 4L7 20M17 4l-2 16M4 9h16M3 15h16")

  /** 方框带斜铅笔：编辑活动行（截图样式）。不是分享箭头。 */
  class EditBox(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    Path24(context, color, sizeDp, weightDp, "M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M16.5 4.5l3 3L11 16l-4 1 1-4 8.5-8.5z")

  /** 终端提示符 >_ ：脚本活动行（截图样式）。 */
  class Terminal(context: Context, color: Int, sizeDp: Float = 15f, weightDp: Float = 1.7f) :
    Path24(context, color, sizeDp, weightDp, "M4 7l5 5-5 5M12 17h8")

  /** 叉号：排队删除等「移除」动作。与铅笔/发送同一尺寸档，三颗按钮视觉一致。 */
  class Close(context: Context, color: Int, sizeDp: Float = 14f, weightDp: Float = 1.7f) :
    Path24(context, color, sizeDp, weightDp, "M6 6L18 18M18 6L6 18")

  /** 向下箭头：统计页眉的展开提示。设计稿 i-chev-down。 */
  class ChevronDown(context: Context, color: Int, sizeDp: Float = 12f, weightDp: Float = 2f) :
    Path24(context, color, sizeDp, weightDp, "M5 9l7 7 7-7")

  private fun dp(context: Context, value: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, context.resources.displayMetrics).toInt()

  /** 给一处常量为透明的地方留个名字，省得到处写 Color.TRANSPARENT。 */
  val NO_COLOR: Int = Color.TRANSPARENT
}
