package com.yekz.dshpocket.native

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.text.TextPaint
import android.text.style.TypefaceSpan
import android.util.TypedValue
import android.view.View
import android.widget.TextView
import kotlin.math.pow

/**
 * 原生壳的设计变量：与 app/src/style.css 的 :root 一一对应。
 *
 * 一处改色改这里。远程页的立面 CSS 仍在自己那份里，两边不共享——
 * 那是页内注入，跨不过进程边界，属于已知重复，见方案文档 §4.4。
 */
object Theme {

  /**
   * 全局 snack / Toast 底色：两套主题共用同一个深色。
   * 不能接 palette.ink —— 深色主题里它翻成近白（#FDFDFD），配上写死的白字就是白底白字。
   * 深底压在浅色纸面和深色纸面上都读得清白字，不随主题翻转。
   */
  val snackBg = 0xFF2A2A2A.toInt()

  /**
   * 表面只有三档，外加纸面：paper → panel → inset → hover。
   *
   * 判据是离纸面多远，不是色值大小：浅色向纸面下叠灰，深色向纸面上提亮。
   * 同一个 role 在两套主题里保持同一层级——输入框永远比卡片更贴纸面。
   * 档位之间按 sRGB 每档 8–10 点拉开，低于 6 点两档在屏幕上分不出，就是「灰糊一片」。
   * 对应 design/app-design/tokens.css 的 --bg / --panel / --inset / --hover，值由守卫比对。
   */
  data class Palette(
    val paper: Int,
    /** 一档：输入框、浮层里的容器底。 */
    val panel: Int,
    /** 两档：卡片、用户气泡、表格、代码块、选中行、缩略图底。 */
    val inset: Int,
    /** 三档：表头、按下与悬停、输入框圆钮。再远纸面一档，用来在卡片上再压一层。 */
    val hover: Int,
    val ink: Int,
    val ink2: Int,
    val muted: Int,
    val faint: Int,
    val line: Int,
    val lineStrong: Int,
    val clay: Int,
    val clayDeep: Int,
    val clayWash: Int,
    val lan: Int,
    /**
     * 心跳格、折线与线路读数的统一绿。
     *
     * 改前按线路分色（内网绿、公网琥珀），结果 21 ms 这种很好的读数旁边挂着琥珀点，
     * 被读成「延时告警」。线路由「内 / 公」两个字说明，颜色只表示好事：
     * 通着是这抹绿，不通是 off。浅色主题用深一档，纸色上才够看清。
     */
    val pulse: Int,
    val off: Int,
    /** 已完成、但还没被打开看过：蓝色。和「进行中」的陶土色分得开，不和错误红撞。 */
    val blue: Int,
    /** 进度条完成格的绿。原是 SegmentBar 常量，两套主题共用，收进调色板统一出处。 */
    val done: Int,
    /** 受阻状态的红。与进行中的陶土、完成的绿三色分开，扫一眼就能分出卡在哪。 */
    val blocked: Int,
    /** 产物改动数的正绿 / 正红：新增用绿、删除用红。用户要正色，不复用带灰度的 done / off。 */
    val diffAdd: Int,
    val diffDel: Int,
    /** diff 行的浅色底与深一档字色：行底色铺满整行，字色保证在底色上能读。 */
    val diffAddBg: Int,
    val diffDelBg: Int,
    val diffAddStrong: Int,
    val diffDelStrong: Int,
    /** 词级差异高亮底色。比整行底色深一档，不用半透明叠加去猜最终颜色。 */
    val diffWordAddBg: Int,
    val diffWordDelBg: Int,
    /** 横屏抽屉盖住正文时压暗的遮罩。40% 黑：看得清被盖住的正文，又不挡读。 */
    val scrim: Int,
    /**
     * 当前会话标题用的深一档陶土色。
     *
     * clay 直接压纸色只有 2.69:1，标题放大到 13.5sp 也读不清；这一档在浅色下 4.66:1，
     * 深色下 5.6:1，两种主题都过 AA 正文档。
     */
    val clayText: Int,
  )

  private val light = Palette(
    paper = 0xFFFFFFFF.toInt(),
    panel = 0xFFF8F8F8.toInt(),
    inset = 0xFFF2F2F2.toInt(),
    hover = 0xFFEAEAEA.toInt(),
    ink = 0xFF161616.toInt(),
    ink2 = 0xFF70696B.toInt(),
    muted = 0xFF686264.toInt(),
    faint = 0xFF6E686A.toInt(),
    // 描边比卡片底深一档：卡片边缘要能看见，但不能画成网页表格那种硬线。
    line = 0xFFE6E6E6.toInt(),
    lineStrong = 0xFFD8D8D8.toInt(),
    clay = 0xFFD97757.toInt(),
    clayDeep = 0xFFC2603F.toInt(),
    // 0.3.85 的 --bar-wash 是半透明叠色，不是实色：压在纸色上要能透出纸色，
    // 写死成 #F7E7DF 在深色和分栏底色上就是一块脏斑。
    clayWash = 0x24D97757,
    lan = 0xFF17702F.toInt(),
    pulse = 0xFF1A7F37.toInt(),
    off = 0xFFB31D28.toInt(),
    blue = 0xFF184F95.toInt(),
    clayText = 0xFFA8502B.toInt(),
    done = 0xFF1A7F37.toInt(),
    blocked = 0xFFE03131.toInt(),
    diffAdd = 0xFF1A7F37.toInt(),
    diffDel = 0xFFB31D28.toInt(),
    diffAddBg = 0xFFE6FFED.toInt(),
    diffDelBg = 0xFFFFEEF0.toInt(),
    diffAddStrong = 0xFF1A7F37.toInt(),
    diffDelStrong = 0xFFB31D28.toInt(),
    diffWordAddBg = 0xFFC6E9D2.toInt(),
    diffWordDelBg = 0xFFFFD2D8.toInt(),
    scrim = 0x66000000,
  )

  private val dark = Palette(
    paper = 0xFF191919.toInt(),
    panel = 0xFF262626.toInt(),
    inset = 0xFF212121.toInt(),
    hover = 0xFF282828.toInt(),
    ink = 0xFFFDFDFD.toInt(),
    ink2 = 0xFFBEB6B8.toInt(),
    muted = 0xFF9A9395.toInt(),
    faint = 0xFF9A9395.toInt(),
    line = 0x14FFFFFF,
    lineStrong = 0x2EFFFFFF,
    clay = 0xFFD97757.toInt(),
    clayDeep = 0xFFEDA07F.toInt(),
    clayWash = 0x29D97757,
    lan = 0xFF7EE787.toInt(),
    // 暗色主题用参考稿实测的亮绿（1380 px 截图上取到的 #3AC56A 一带）。
    pulse = 0xFF7EE787.toInt(),
    off = 0xFFFF9492.toInt(),
    blue = 0xFF8AB4F8.toInt(),
    clayText = 0xFFE08A67.toInt(),
    done = 0xFF7EE787.toInt(),
    blocked = 0xFFFF6B6B.toInt(),
    diffAdd = 0xFF7EE787.toInt(),
    diffDel = 0xFFFF9492.toInt(),
    diffAddBg = 0xFF183D24.toInt(),
    diffDelBg = 0xFF4A1D24.toInt(),
    diffAddStrong = 0xFF7EE787.toInt(),
    diffDelStrong = 0xFFFF9492.toInt(),
    diffWordAddBg = 0xFF2F6B45.toInt(),
    diffWordDelBg = 0xFF6E3340.toInt(),
    scrim = 0x66000000,
  )

  /**
   * 三套字面：衬线标题、无衬线正文、等宽数字。
   *
   * 字体在 assets/fonts/（设计稿 woff2 的静态 TTF 实例），由 [ensureFonts] 首次加载。
   * 加载失败才退回系统字面——系统 serif / monospace 中英文各回退一套，正是质感丢失的来源。
   */
  @Volatile private var fontsReady = false
  private var sansRegular: Typeface = Typeface.DEFAULT
  private var sansSemibold: Typeface = Typeface.DEFAULT_BOLD
  private var serifRegular: Typeface = Typeface.create("serif", Typeface.NORMAL)
  private var serifSemibold: Typeface = Typeface.create("serif", Typeface.BOLD)
  private var monoRegular: Typeface = Typeface.MONOSPACE

  /**
   * 字体只加载一次。任何拿得到 Context 的入口都先走这里，[typeface] 只读缓存。
   *
   * 用 applicationContext 而不是 Activity：字体缓存活到进程结束，不跟着某个页面重建。
   * createFromAsset 读的是 APK 内资源，不需要外部存储权限。
   */
  fun ensureFonts(context: Context) {
    if (fontsReady) return
    synchronized(this) {
      if (fontsReady) return
      val assets = context.applicationContext.assets
      fun load(path: String, fallback: Typeface): Typeface =
        try { Typeface.createFromAsset(assets, path) } catch (_: Exception) { fallback }
      sansRegular = load("fonts/inter-regular.ttf", Typeface.DEFAULT)
      sansSemibold = load("fonts/inter-semibold.ttf", Typeface.DEFAULT_BOLD)
      serifRegular = load("fonts/noto-serif-regular.ttf", Typeface.create("serif", Typeface.NORMAL))
      serifSemibold = load("fonts/noto-serif-semibold.ttf", Typeface.create("serif", Typeface.BOLD))
      monoRegular = load("fonts/jetbrains-mono-regular.ttf", Typeface.MONOSPACE)
      fontsReady = true
    }
  }

  /** 字面只有一处给出。span 与 TextView 共用同一份，中文回退口径才一致。 */
  fun typeface(face: Face): Typeface = when (face) {
    Face.SANS -> sansRegular
    Face.SANS_BOLD -> sansSemibold
    Face.SERIF -> serifRegular
    Face.SERIF_BOLD -> serifSemibold
    Face.MONO -> monoRegular
  }

  /**
   * 手动主题覆盖，只活在当前进程。
   *
   * 点日夜按钮时写入；系统 uiMode 一变，MainActivity 立刻清掉它，重新跟随系统。
   * 不落 SharedPreferences：用户要的是「手动只管本次，下次跟着系统自动换」。
   */
  @Volatile private var themeOverride: Boolean? = null

  fun setOverride(dark: Boolean) {
    themeOverride = dark
  }

  fun clearOverride() {
    themeOverride = null
  }

  /**
   * 全壳取色的唯一出口。
   *
   * 自定义色只覆盖强调四档，其余语义色（绿/红/蓝、纸面、线条）仍按日夜取各自的
   * 默认值。这样选了蓝色也不会把「完成绿」「受阻红」一起带偏。
   */
  fun palette(context: Context): Palette {
    ensureFonts(context)
    val night = isDark(context)
    val base = if (night) dark else light
    val custom = ThemeColorPrefs.custom(context) ?: return base
    return accentPalette(base, custom, night)
  }

  /**
   * 从用户色派生 clay / clayDeep / clayWash / clayText 四档。
   *
   * clay 用原色；wash 沿用默认调色板的 alpha，深/浅两份不一样；
   * deep 是深一档图形色；text 要压在纸面上读得清，按对比度循环调光而不是写死档数。
   */
  private fun accentPalette(base: Palette, accent: Int, dark: Boolean): Palette {
    val rgb = accent and 0x00FFFFFF
    val washAlpha = if (dark) 0x29 else 0x24
    return base.copy(
      clay = 0xFF000000.toInt() or rgb,
      clayWash = (washAlpha shl 24) or rgb,
      clayDeep = shade(accent, if (dark) 0.14f else -0.14f, -0.04f),
      clayText = readableAccent(accent, base.paper, dark),
    )
  }

  /** 按 HSV 调明度与饱和度：深浅主题走相反方向，不会算出负数或越过 1。 */
  private fun shade(color: Int, valueDelta: Float, satDelta: Float): Int {
    val hsv = FloatArray(3)
    Color.colorToHSV(color, hsv)
    hsv[1] = (hsv[1] + satDelta).coerceIn(0f, 1f)
    hsv[2] = (hsv[2] + valueDelta).coerceIn(0.05f, 1f)
    return Color.HSVToColor(Color.alpha(color), hsv)
  }

  /** 标题用的文字色：至少 4.5:1 才停，深色主题往亮处调，浅色主题往暗处调。 */
  private fun readableAccent(accent: Int, paper: Int, dark: Boolean): Int {
    var candidate = accent
    repeat(24) {
      if (contrast(candidate, paper) >= 4.5f) return candidate
      candidate = shade(candidate, if (dark) 0.06f else -0.06f, 0f)
    }
    return candidate
  }

  /** WCAG 相对亮度算对比。文字色压在纸面上要过 AA 正文档。 */
  private fun contrast(a: Int, b: Int): Float {
    val la = luminance(a)
    val lb = luminance(b)
    return (maxOf(la, lb) + 0.05f) / (minOf(la, lb) + 0.05f)
  }

  private fun luminance(color: Int): Float {
    fun channel(value: Int): Float {
      val c = value / 255f
      return if (c <= 0.03928f) c / 12.92f else ((c + 0.055f) / 1.055f).pow(2.4f)
    }
    return 0.2126f * channel(Color.red(color)) +
      0.7152f * channel(Color.green(color)) +
      0.0722f * channel(Color.blue(color))
  }

  fun isDark(context: Context): Boolean {
    val overridden = themeOverride
    if (overridden != null) return overridden
    val mode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    return mode == Configuration.UI_MODE_NIGHT_YES
  }

  fun dp(context: Context, value: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, context.resources.displayMetrics).toInt()

  /** 抽屉宽：与 CSS 的 min(80vw, 320px) 等价。 */
  fun drawerWidth(context: Context): Int {
    val screen = context.resources.displayMetrics.widthPixels
    return minOf((screen * 0.8f).toInt(), dp(context, 320f))
  }

  fun text(context: Context, sizeSp: Float, color: Int, bold: Boolean = false): TextView =
    text(context, sizeSp, color, if (bold) Face.SANS_BOLD else Face.SANS)

  /** 带字面选择的正文：标题走衬线、内/公两行走等宽，视觉层次靠它而不是靠粗细。 */
  fun text(context: Context, sizeSp: Float, color: Int, face: Face): TextView {
    // FaceSpan 只持有 Face，没有 Context；建 TextView 时确保字体已经进缓存。
    ensureFonts(context)
    val tv = TextView(context)
    tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
    tv.setTextColor(color)
    tv.typeface = typeface(face)
    tv.setLineSpacing(0f, 1.15f)
    tv.includeFontPadding = false
    return tv
  }

  // ---- 排版尺度：对齐 design/app-design/DESIGN_SPEC.md §3 与三份 tokens.css，一个含义一个家 ----
  /** 正文行高倍数（DESIGN_SPEC §3 正文 1.6，app.css .bot-text var(--lh-body)）。 */
  const val BODY_LINE_SPACING = 1.6f
  /** 思考正文行高（DESIGN_SPEC §3 思考 1.4，tokens.css --lh-think）。 */
  const val THINK_LINE_SPACING = 1.4f
  /** 正文字号（DESIGN_SPEC §3 级别 3 = 16sp）。 */
  const val BODY_TEXT_SP = 16f
  /** 思考正文字号（衬线，DESIGN_SPEC §3 级别 2 = 14sp）。 */
  const val THINK_TEXT_SP = 14f

  /** 正文 TextView：16sp + 1.6 行高，与网页版 .bot-text 一致。 */
  fun bodyText(context: Context, color: Int, face: Face = Face.SANS): TextView =
    text(context, BODY_TEXT_SP, color, face).apply { setLineSpacing(0f, BODY_LINE_SPACING) }

  /** 可选中复制的正文 TextView：长按弹出系统的选择/复制菜单。 */
  fun selectableText(context: Context, sizeSp: Float, color: Int, face: Face = Face.SANS): TextView =
    text(context, sizeSp, color, face).apply {
      // setTextIsSelectable 自带长按选择/复制。不要再 setOnTouchListener 去
      // requestDisallowInterceptTouchEvent(true)——那会让父 ScrollView 永远收不到
      // 手势，整页上下滑不动（真机踩过）。滚动优先，文本选择交给 TextView 自己。
      setTextIsSelectable(true)
      isFocusable = false
    }

  /** 三套字面，调用方只说「这是标题 / 这是数字」。 */
  enum class Face { SANS, SANS_BOLD, SERIF, SERIF_BOLD, MONO }

  /**
   * 圆角底。
   *
   * 颜色带 alpha 时不能直接用 GradientDrawable.setColor——那会把半透明色和纸色混在
   * 一起看不出来；这里保持原样，由父视图的底色透上来。
   */
  fun rounded(fill: Int, radiusPx: Float = 0f, stroke: Int = Color.TRANSPARENT, strokeDp: Float = 0f): GradientDrawable {
    val d = GradientDrawable()
    d.shape = GradientDrawable.RECTANGLE
    d.setColor(fill)
    // radiusPx 是像素：调用方自己 dp()，这里不再换算。旧名字叫 radiusDp，容易误传 dp 值。
    d.cornerRadius = radiusPx
    if (stroke != Color.TRANSPARENT && strokeDp > 0f) d.setStroke(strokeDp.toInt(), stroke)
    return d
  }

  /**
   * 卡片底：填充 + 发丝描边 + 顶部一线内高光。
   *
   * 原生观感靠这三样，不靠 elevation 阴影——浅色纸面上 elevation 会投出一圈灰晕，
   * 看起来比现在更脏。内高光只铺顶部 26%，模拟纸片抬起时上沿先受光：
   * 铺满整块会让灰底泛白，两级反而更平。
   */
  fun card(context: Context, fill: Int, radiusPx: Float, stroke: Int, strokeDp: Float = 1f): Drawable {
    val strokePx = dp(context, strokeDp).toFloat().coerceAtLeast(1f)
    val base = rounded(fill, radiusPx, stroke, strokePx)
    val sheenTop = if (isDark(context)) 0x12FFFFFF else 0x2EFFFFFF
    val sheen = GradientDrawable().apply {
      shape = GradientDrawable.RECTANGLE
      cornerRadius = radiusPx
      setColors(intArrayOf(sheenTop, 0x00FFFFFF, 0x00FFFFFF), floatArrayOf(0f, 0.26f, 1f))
      gradientType = GradientDrawable.LINEAR_GRADIENT
      orientation = GradientDrawable.Orientation.TOP_BOTTOM
    }
    return LayerDrawable(arrayOf(base, sheen)).apply {
      setLayerInset(1, strokePx.toInt(), strokePx.toInt(), strokePx.toInt(), strokePx.toInt())
    }
  }

  /**
   * 改一张底图的圆角（四角各一份 radii）。
   *
   * [card] 返回的是 LayerDrawable，直接 (background as? GradientDrawable) 会拿到 null：
   * 输入卡收起时要拉直上沿，那一处会静默失效、圆角一直不跟着变。这里逐层下发。
   */
  fun setRadii(drawable: Drawable?, radii: FloatArray) {
    when (drawable) {
      is GradientDrawable -> drawable.cornerRadii = radii
      is LayerDrawable -> for (i in 0 until drawable.numberOfLayers) setRadii(drawable.getDrawable(i), radii)
      else -> Unit
    }
  }

  /** 空心圆：空闲会话的状态点。0.3.85 用 border 画，不是实心点。 */
  fun ring(context: Context, stroke: Int, strokeDp: Float = 1.5f): GradientDrawable = GradientDrawable().apply {
    // 用 OVAL，不用「圆角 = 半边长」的矩形：矩形那套一旦视图尺寸变了
    // （12dp 槽 → 10dp 图标），半径就跟不上，圈会画成圆角方块。
    shape = GradientDrawable.OVAL
    setColor(Color.TRANSPARENT)
    setStroke(dp(context, strokeDp).toInt(), stroke)
  }

  /** 屏幕阅读器与自动化测试都靠这个找节点，别省。 */
  fun tag(view: View, name: String): View {
    view.contentDescription = name
    return view
  }
}

/**
 * 字面 span：拿 Theme 的真实 Typeface，不写字符串家族名。
 *
 * 字符串家族名在中文上会各自回退，标题和行内代码于是看着像没换字体。
 * 这里按 paint 当前字重派生 Typeface，StyleSpan 先到后到都不会丢粗体。
 */
internal class FaceSpan(private val face: Theme.Face) : TypefaceSpan("") {
  override fun updateDrawState(paint: TextPaint) = apply(paint)
  override fun updateMeasureState(paint: TextPaint) = apply(paint)

  private fun apply(paint: Paint) {
    val base = Theme.typeface(face)
    val style = paint.typeface?.style ?: Typeface.NORMAL
    paint.typeface = if (style == Typeface.NORMAL) base else Typeface.create(base, style)
  }
}