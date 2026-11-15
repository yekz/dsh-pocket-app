package com.yekz.dshpocket.native

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.View
import android.widget.TextView

/**
 * 原生壳的设计变量：与 app/src/style.css 的 :root 一一对应。
 *
 * 一处改色改这里。远程页的立面 CSS 仍在自己那份里，两边不共享——
 * 那是页内注入，跨不过进程边界，属于已知重复，见方案文档 §4.4。
 */
object Theme {

  data class Palette(
    val paper: Int,
    val surface: Int,
    val surface2: Int,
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
    val wan: Int,
    val off: Int,
  )

  private val light = Palette(
    paper = 0xFFF0EEE6.toInt(),
    surface = 0xFFFAF9F5.toInt(),
    surface2 = 0xFFFFFFFF.toInt(),
    ink = 0xFF141413.toInt(),
    ink2 = 0xFF3D3B36.toInt(),
    muted = 0xFF6F6B62.toInt(),
    faint = 0xFF96908A.toInt(),
    line = 0xFFE2DDD0.toInt(),
    lineStrong = 0xFFD3CCBA.toInt(),
    clay = 0xFFD97757.toInt(),
    clayDeep = 0xFFC2603F.toInt(),
    clayWash = 0xFFF7E7DF.toInt(),
    lan = 0xFF3F7A5A.toInt(),
    wan = 0xFFA06F2C.toInt(),
    off = 0xFFA8493A.toInt(),
  )

  private val dark = Palette(
    paper = 0xFF1F1E1C.toInt(),
    surface = 0xFF262624.toInt(),
    surface2 = 0xFF2C2B28.toInt(),
    ink = 0xFFF5F4EF.toInt(),
    ink2 = 0xFFDED9CD.toInt(),
    muted = 0xFFA9A69B.toInt(),
    faint = 0xFF857F75.toInt(),
    line = 0xFF3A3A36.toInt(),
    lineStrong = 0xFF4A4943.toInt(),
    clay = 0xFFE08A67.toInt(),
    clayDeep = 0xFFEF9A76.toInt(),
    clayWash = 0xFF3A2A24.toInt(),
    lan = 0xFF7FB894.toInt(),
    wan = 0xFFD9AC6D.toInt(),
    off = 0xFFD98A7C.toInt(),
  )

  fun palette(context: Context): Palette =
    if (isDark(context)) dark else light

  fun isDark(context: Context): Boolean {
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

  fun text(context: Context, sizeSp: Float, color: Int, bold: Boolean = false): TextView {
    val tv = TextView(context)
    tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
    tv.setTextColor(color)
    tv.typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
    tv.setLineSpacing(0f, 1.25f)
    return tv
  }

  fun rounded(fill: Int, radiusDp: Float = 0f, stroke: Int = Color.TRANSPARENT, strokeDp: Float = 0f): GradientDrawable {
    val d = GradientDrawable()
    d.shape = GradientDrawable.RECTANGLE
    d.setColor(fill)
    d.cornerRadius = radiusDp
    if (stroke != Color.TRANSPARENT && strokeDp > 0f) d.setStroke(strokeDp.toInt(), stroke)
    return d
  }

  /** 屏幕阅读器与自动化测试都靠这个找节点，别省。 */
  fun tag(view: View, name: String): View {
    view.contentDescription = name
    return view
  }
}
