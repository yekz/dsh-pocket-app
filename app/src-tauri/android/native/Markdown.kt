package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.style.BackgroundColorSpan
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.LeadingMarginSpan
import android.text.style.LineBackgroundSpan
import android.text.style.LineHeightSpan
import android.text.style.RelativeSizeSpan
import android.text.style.ReplacementSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.util.TypedValue
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.HorizontalScrollView
import android.widget.TableLayout
import android.widget.TableRow
import android.widget.TextView

/**
 * 聊天正文 / 思考正文的 Markdown 渲染（设计基准：design/app-design/DESIGN_SPEC.md §6.2）。
 *
 * 两条路径共享同一套块语法与行内样式：
 * - renderInto 把表格、代码卡片、水平线做成真 View，其余块是 TextView；
 * - render 返回 CharSequence，供思考流式增量追加，卡片与横线用 span 画。
 *
 * 排版尺度来自 DESIGN_SPEC §3，与 Theme.kt 同值。
 */
object Markdown {

  /** 表格上下独立留白：它是一整块卡片，不与普通段落共用 4dp 的块间距。 */
  private const val TABLE_GAP_DP = 12f
  /** 代码卡片与水平线的上下留白。 */
  private const val CODE_GAP_DP = 8f
  private const val CODE_RADIUS_DP = 8f
  /** 表格是一整块卡：圆角比代码卡大一档，和消息区里的其它卡片同族。 */
  private const val TABLE_RADIUS_DP = 10f
  private const val CODE_PAD_DP = 10f
  private const val RULE_GAP_DP = 8f
  private const val STROKE_PX = 1f
  /** 列表标记槽：基础宽度容纳两位数序号与任务框，每层再递增 16dp。 */
  private const val LIST_MARKER_BASE_DP = 20f
  private const val LIST_INDENT_DP = 16f
  private const val BULLET_RADIUS_DP = 2f

  private val HR_RE = Regex("^\\s*(-{3,}|\\*{3,}|_{3,})\\s*$")
  private val QUOTE_RE = Regex("^\\s*>\\s?(.*)$")
  private val TASK_RE = Regex("^(\\s*)[-*+]\\s+\\[([ xX])\\]\\s+(.*)$")
  private val HEADING_RE = Regex("^#{1,6}\\s+(.*)$")

  /** 惰性续行：引用块里没有 > 的下一行，只要不是新块起点，就仍属于这段引用。 */
  private fun isBlockStart(line: String): Boolean {
    val t = line.trimStart()
    return t.startsWith("```") || HR_RE.matches(line) || QUOTE_RE.matches(line)
      || HEADING_RE.matches(t) || t.startsWith("|")
      || TASK_RE.matches(line) || BULLET_RE.matches(line) || ORDERED_RE.matches(line)
  }
  private val BULLET_RE = Regex("^(\\s*)[-*+]\\s+(.*)$")
  private val ORDERED_RE = Regex("^(\\s*)(\\d+)\\.\\s+(.*)$")
  /** 顺序即优先级：粗体 / 删除线 / 行内码 / 图片 / 链接 / 斜体。
   * 行内码用反引用配对等长反引号串，``a `b` c`` 里的单反引号对是内容而不是结束符。 */
  private val INLINE_PATTERN = Regex(
    "\\*\\*(.+?)\\*\\*|~~(.+?)~~|(`+)(.+?)\\3|!\\[([^\\]]*)]\\(([^)]*)\\)" +
      "|\\[([^\\]]+)]\\(([^)]*)\\)|\\*(.+?)\\*|_(.+?)_",
  )

  /** 段落间隔：把空行高度压到 8dp，模拟 CSS margin-bottom:8px。 */
  private class ParagraphGap(private val gapPx: Int) : LineHeightSpan.WithDensity {
    private fun apply(fm: android.graphics.Paint.FontMetricsInt) {
      fm.ascent = -gapPx; fm.top = -gapPx; fm.descent = 0; fm.bottom = 0
    }
    override fun chooseHeight(t: CharSequence, s: Int, e: Int, sv: Int, lh: Int, fm: android.graphics.Paint.FontMetricsInt) {
      if (e > s && t[e - 1] == '\n') apply(fm)
    }
    override fun chooseHeight(t: CharSequence, s: Int, e: Int, sv: Int, lh: Int, fm: android.graphics.Paint.FontMetricsInt, p: TextPaint) {
      if (e > s && t[e - 1] == '\n') apply(fm)
    }
  }

  /**
   * 固定像素行高：强制每行基线间距等于 [heightPx]，与字体自然行高无关。
   * CJK 字体的 ascent/descent 比 Latin 大，用倍数行距会导致中英文行高不一致；
   * 这里直接覆盖 FontMetrics，让中英文行都占同样的高度。
   */
  private class FixedLineHeight(private val heightPx: Int) : LineHeightSpan.WithDensity {
    private fun apply(fm: android.graphics.Paint.FontMetricsInt) {
      val ascent = fm.ascent
      val descent = fm.descent
      val glyph = descent - ascent
      val extra = heightPx - glyph
      val top = if (extra > 0) extra / 2 else 0
      fm.ascent = ascent - top
      fm.descent = fm.ascent + heightPx
      fm.top = fm.ascent
      fm.bottom = fm.descent
    }
    override fun chooseHeight(t: CharSequence, s: Int, e: Int, sv: Int, lh: Int, fm: android.graphics.Paint.FontMetricsInt) = apply(fm)
    override fun chooseHeight(t: CharSequence, s: Int, e: Int, sv: Int, lh: Int, fm: android.graphics.Paint.FontMetricsInt, p: TextPaint) = apply(fm)
  }

  /**
   * 列表标记：每个列表项只挂这 LeadingMarginSpan 一个。
   *
   * 之前 BulletDot + ListIndent 两个 margin span 叠加，Android 会把两者相加，
   * 文字缩进翻倍、圆点却画在半个槽处。这里一个 span 既占槽又画标记：
   * [label] 为空画圆点，否则画有序数字 / 任务框；只在首行画，续行对齐到文字起点。
   */
  private class ListMarkerSpan(
    private val label: String, private val color: Int,
    private val gutterPx: Int, private val dotRadiusPx: Float,
  ) : LeadingMarginSpan {
    override fun getLeadingMargin(first: Boolean): Int = gutterPx
    override fun drawLeadingMargin(
      canvas: Canvas, paint: Paint, x: Int, dir: Int, top: Int, baseline: Int, bottom: Int,
      text: CharSequence, start: Int, end: Int, first: Boolean, layout: Layout,
    ) {
      if (!first) return
      val old = paint.color
      val oldAlign = paint.textAlign
      paint.color = color
      val cx = if (dir > 0) x + gutterPx / 2f else x - gutterPx / 2f
      if (dotRadiusPx > 0f) {
        canvas.drawCircle(cx, (top + baseline) / 2f, dotRadiusPx, paint)
      } else {
        paint.textAlign = if (dir > 0) Paint.Align.CENTER else Paint.Align.CENTER
        canvas.drawText(label, cx, baseline.toFloat(), paint)
      }
      paint.color = old
      paint.textAlign = oldAlign
    }
  }

  /** 引用块左侧竖线：画在 leading margin 里，文字用 inline 渲染。 */
  private class QuoteBar(
    private val color: Int, private val indentPx: Int, private val barPx: Int,
  ) : LeadingMarginSpan {
    override fun getLeadingMargin(first: Boolean): Int = indentPx
    override fun drawLeadingMargin(
      canvas: Canvas, paint: Paint, x: Int, dir: Int, top: Int, baseline: Int, bottom: Int,
      text: CharSequence, start: Int, end: Int, first: Boolean, layout: Layout,
    ) {
      val old = paint.color
      paint.color = color
      val l = if (dir > 0) x else x - barPx
      canvas.drawRect(l.toFloat(), top.toFloat(), (l + barPx).toFloat(), bottom.toFloat(), paint)
      paint.color = old
    }
  }

  /** 水平线：在占位的那一行上画满宽的 1px 细线。 */
  private class RuleSpan(private val color: Int, private val padPx: Int) : LineBackgroundSpan {
    override fun drawBackground(
      canvas: Canvas, paint: Paint, left: Int, right: Int, top: Int, baseline: Int, bottom: Int,
      text: CharSequence, start: Int, end: Int, lineNum: Int,
    ) {
      val oldColor = paint.color
      val oldStyle = paint.style
      paint.color = color
      paint.style = Paint.Style.FILL
      val y = (top + bottom) / 2f
      canvas.drawRect((left + padPx).toFloat(), y - STROKE_PX / 2f,
        (right - padPx).toFloat(), y + STROKE_PX / 2f, paint)
      paint.color = oldColor
      paint.style = oldStyle
    }
  }

  /**
   * 代码卡片（render 路径）：逐行画背景，首行圆上角、末行圆下角，四边描边。
   * renderInto 路径改用真 View，这里只为思考流式增量提供同样的视觉。
   */
  private class CodeCardSpan(
    private val fill: Int, private val border: Int, private val padPx: Int,
    private val radiusPx: Float, private val start: Int, private val end: Int,
  ) : LineBackgroundSpan {
    override fun drawBackground(
      canvas: Canvas, paint: Paint, left: Int, right: Int, top: Int, baseline: Int, bottom: Int,
      text: CharSequence, start: Int, end: Int, lineNum: Int,
    ) {
      val first = start <= this.start
      val last = end >= this.end
      val l = (left + padPx / 2f).toFloat()
      val r = (right - padPx / 2f).toFloat()
      val t = (top - if (first) padPx / 2f else 0f).toFloat()
      val b = (bottom + if (last) padPx / 2f else 0f).toFloat()
      val tl = if (first) radiusPx else 0f
      val tr = if (first) radiusPx else 0f
      val br = if (last) radiusPx else 0f
      val bl = if (last) radiusPx else 0f
      val path = Path().apply {
        addRoundRect(RectF(l, t, r, b),
          floatArrayOf(tl, tl, tr, tr, br, br, bl, bl), Path.Direction.CW)
      }
      val oldColor = paint.color
      val oldStyle = paint.style
      val oldWidth = paint.strokeWidth
      paint.style = Paint.Style.FILL
      paint.color = fill
      canvas.drawPath(path, paint)
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = STROKE_PX
      paint.color = border
      canvas.drawPath(path, paint)
      paint.color = oldColor
      paint.style = oldStyle
      paint.strokeWidth = oldWidth
    }
  }

  /**
   * 行内代码样式：圆角底色 + 1px 边框 + 1px padding，自己绘制背景与文字。
   * 颜色来自 palette.inlineCode{Bg,Border,Fg}，深浅两套。
   */
  private class InlineCodeSpan(
    private val bg: Int, private val border: Int, private val fg: Int, private val padPx: Int,
  ) : ReplacementSpan() {
    override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
      val w = paint.measureText(text, start, end)
      return (w + padPx * 2).toInt()
    }
    override fun draw(
      canvas: Canvas, text: CharSequence, start: Int, end: Int,
      x: Float, top: Int, y: Int, bottom: Int, paint: Paint,
    ) {
      val w = paint.measureText(text, start, end)
      val rect = RectF(x, top.toFloat(), x + w + padPx * 2, bottom.toFloat())
      val r = (bottom - top).toFloat() / 2f
      val oldColor = paint.color
      val oldStyle = paint.style
      val oldWidth = paint.strokeWidth
      paint.style = Paint.Style.FILL
      paint.color = bg
      canvas.drawRoundRect(rect, r, r, paint)
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = 1f
      paint.color = border
      canvas.drawRoundRect(rect, r, r, paint)
      paint.style = Paint.Style.FILL
      paint.color = fg
      canvas.drawText(text, start, end, x + padPx, y.toFloat(), paint)
      paint.color = oldColor
      paint.style = oldStyle
      paint.strokeWidth = oldWidth
    }
  }

  /** 链接：把 URL 交给外部回调，样式用强调色 + 下划线。 */
  private class LinkSpan(
    private val url: String, private val color: Int, private val onLink: (String) -> Unit,
  ) : ClickableSpan() {
    override fun onClick(widget: View) { onLink(url) }
    override fun updateDrawState(ds: TextPaint) { ds.color = color; ds.isUnderlineText = true }
  }

  /** 图片占位：圆角框 + 极简山形图标 + alt，不加载网络图。 */
  private class ImagePlaceholderSpan(
    private val alt: String, private val bg: Int, private val border: Int,
    private val fg: Int, private val padPx: Int,
  ) : ReplacementSpan() {
    override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
      return (paint.measureText(alt) + padPx * 4).toInt()
    }
    override fun draw(
      canvas: Canvas, text: CharSequence, start: Int, end: Int,
      x: Float, top: Int, y: Int, bottom: Int, paint: Paint,
    ) {
      val h = (bottom - top).toFloat()
      val w = paint.measureText(alt) + padPx * 4
      val rect = RectF(x, top.toFloat(), x + w, bottom.toFloat())
      val oldColor = paint.color
      val oldStyle = paint.style
      val oldWidth = paint.strokeWidth
      paint.style = Paint.Style.FILL
      paint.color = bg
      canvas.drawRoundRect(rect, h / 4f, h / 4f, paint)
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = STROKE_PX
      paint.color = border
      canvas.drawRoundRect(rect, h / 4f, h / 4f, paint)
      // 山形图标：小圆点 + 两条斜边，比字母「图」更通用。
      val cx = x + padPx * 1.5f
      val cy = (top + bottom) / 2f
      paint.color = fg
      paint.style = Paint.Style.FILL
      canvas.drawCircle(cx, cy - h / 8f, h / 12f, paint)
      canvas.drawLine(cx - h / 5f, cy + h / 6f, cx, cy - h / 12f, paint)
      canvas.drawLine(cx, cy - h / 12f, cx + h / 5f, cy + h / 6f, paint)
      paint.color = oldColor
      paint.style = oldStyle
      paint.strokeWidth = oldWidth
      canvas.drawText(alt, x + padPx * 2.5f, y.toFloat(), paint)
    }
  }

  /** 代码围栏的语言标签：圆角 chip，和工具输入卡的语言标签同一套视觉。 */
  private class CodeLabelSpan(
    private val label: String, private val bg: Int, private val border: Int,
    private val fg: Int, private val padPx: Int,
  ) : ReplacementSpan() {
    override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int =
      (paint.measureText(label) + padPx * 2).toInt()

    override fun draw(
      canvas: Canvas, text: CharSequence, start: Int, end: Int,
      x: Float, top: Int, y: Int, bottom: Int, paint: Paint,
    ) {
      val w = paint.measureText(label) + padPx * 2
      val rect = RectF(x, top.toFloat(), x + w, bottom.toFloat())
      val r = (bottom - top).toFloat() / 2f
      val oldColor = paint.color
      val oldStyle = paint.style
      val oldWidth = paint.strokeWidth
      val oldTypeface = paint.typeface
      paint.style = Paint.Style.FILL
      paint.color = bg
      canvas.drawRoundRect(rect, r, r, paint)
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = STROKE_PX
      paint.color = border
      canvas.drawRoundRect(rect, r, r, paint)
      paint.style = Paint.Style.FILL
      paint.color = fg
      paint.typeface = Typeface.DEFAULT_BOLD
      canvas.drawText(label, x + padPx, y.toFloat(), paint)
      paint.color = oldColor
      paint.style = oldStyle
      paint.strokeWidth = oldWidth
      paint.typeface = oldTypeface
    }
  }

  /**
   * 给正文里的 ClickableSpan 补点击：只用 OnTouchListener 认准一次点击，
   * 不挂 LinkMovementMethod——那会抢走 TextView 的长按选择，助手正文就复制不了。
   * 长按时我们直接放行，让系统选择菜单接管。
   */
  fun enableLinks(tv: TextView) {
    val cs = tv.text
    if (cs !is Spanned || cs.getSpans(0, cs.length, ClickableSpan::class.java).isEmpty()) return
    var downX = 0f
    var downY = 0f
    var downSpan: ClickableSpan? = null
    var selectionActive = false
    val touchSlop = dp(tv.context, 8f)
    tv.setOnTouchListener { v, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = event.x
          downY = event.y
          // v 是 View，没有 selectionStart；listener 挂在 tv 上，tv 就是被按下的那块正文。
          selectionActive = tv.selectionStart != tv.selectionEnd
          downSpan = if (selectionActive) null else spanAt(tv, event.x, event.y)
          // 不消费 DOWN：长按要交给 TextView 自己弹选择菜单。
          false
        }
        MotionEvent.ACTION_MOVE -> {
          // 手指出手误触到链接又移动时，放弃点击，让滚动照常进行。
          if (
            downSpan != null &&
            (kotlin.math.abs(event.x - downX) > touchSlop ||
              kotlin.math.abs(event.y - downY) > touchSlop)
          ) downSpan = null
          false
        }
        MotionEvent.ACTION_UP -> {
          val span = downSpan
          downSpan = null
          if (span == null || selectionActive) false
          else if (
            kotlin.math.abs(event.x - downX) > touchSlop ||
            kotlin.math.abs(event.y - downY) > touchSlop
          ) false
          else if (spanAt(v as TextView, event.x, event.y) !== span) false
          else {
            span.onClick(v)
            true
          }
        }
        MotionEvent.ACTION_CANCEL -> {
          downSpan = null
          false
        }
        else -> false
      }
    }
  }

  /** 落点换算到文本坐标后找 ClickableSpan；落在行间或空白返回 null。 */
  private fun spanAt(tv: TextView, x: Float, y: Float): ClickableSpan? {
    val layout = tv.layout ?: return null
    val scrollX = tv.scrollX
    val scrollY = tv.scrollY
    val lx = x + scrollX - tv.totalPaddingLeft
    val ly = y + scrollY - tv.totalPaddingTop
    if (lx < 0 || ly < 0 || lx > layout.width || ly > layout.height) return null
    val line = layout.getLineForVertical(ly.toInt())
    val off = layout.getOffsetForHorizontal(line, lx)
    val spanned = layout.text as? Spanned ?: return null
    val spans = spanned.getSpans(off, off, ClickableSpan::class.java)
    return spans.lastOrNull()
  }


  /**
   * 增量追加的文字也要套同一套固定行高，否则尾部行距与前面不一致。
   * 供 ChatTurnRenderer 在 Thinking 纯文本追加时调用。
   */
  fun applyLineHeight(context: Context, out: SpannableStringBuilder, start: Int, thinking: Boolean) {
    if (start >= out.length) return
    val sp = if (thinking) Theme.THINK_TEXT_SP else Theme.BODY_TEXT_SP
    val lh = if (thinking) Theme.THINK_LINE_SPACING else Theme.BODY_LINE_SPACING
    val heightPx = (sp * lh * context.resources.displayMetrics.scaledDensity).toInt()
    if (heightPx > 0) {
      out.setSpan(FixedLineHeight(heightPx), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
  }

  /** 思考增量：一段文本里出现块语法时，需要整段重渲染才能把卡片画全。 */
  fun hasBlock(text: String): Boolean {
    for (line in text.replace("\r\n", "\n").split('\n')) {
      if (line.trimStart().startsWith("```") || HR_RE.matches(line)
        || QUOTE_RE.matches(line) || TASK_RE.matches(line)) return true
    }
    return false
  }

  /** 列表项的惰性续行：非空且不是新块起点，就并入当前项，缩进才会对齐。 */
  private fun appendListContinuations(
    context: Context, palette: Theme.Palette, out: SpannableStringBuilder,
    lines: List<String>, next: Int, onLink: (String) -> Unit,
  ): Int {
    var j = next
    while (j < lines.size && lines[j].isNotBlank() && !isBlockStart(lines[j])) {
      out.append('\n')
      inline(context, palette, out, lines[j].trimStart(), onLink)
      j++
    }
    return j
  }

  /**
   * 引用块内部：标题、列表、任务项、普通段落都在这里解析。
   * `> ##### 🔴 …` 与 `> - 问题描述：…` 必须成为真正的块，不能留下字面符号。
   */
  private fun appendQuoteLines(
    context: Context, palette: Theme.Palette, out: SpannableStringBuilder,
    lines: List<String>, onLink: (String) -> Unit,
  ) {
    var pending = false
    for (line in lines) {
      if (line.isBlank()) { pending = true; continue }
      if (pending && out.isNotEmpty() && !out.toString().endsWith("\n")) out.append('\n')
      pending = false
      val h = HEADING_RE.find(line.trimStart())
      if (h != null) {
        val level = line.trimStart().takeWhile { it == '#' }.length
        val s = out.length
        out.append(h.groupValues[1])
        out.setSpan(StyleSpan(Typeface.BOLD), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(when (level) { 1 -> 1.24f; 2 -> 1.16f; 3 -> 1.08f; 4 -> 1.04f; 5 -> 1.02f; else -> 1f }),
          s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(FaceSpan(Theme.Face.SERIF), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append('\n')
        continue
      }
      val task = TASK_RE.find(line)
      if (task != null) {
        val s = out.length
        val checked = task.groupValues[2] == "x" || task.groupValues[2] == "X"
        inline(context, palette, out, task.groupValues[3], onLink)
        val depth = (task.groupValues[1].length / 2).coerceAtMost(3)
        val gutter = dp(context, LIST_MARKER_BASE_DP + LIST_INDENT_DP * depth)
        out.setSpan(ListMarkerSpan(if (checked) "☑" else "☐",
          if (checked) palette.pulse else palette.muted, gutter, 0f),
          s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append('\n')
        continue
      }
      val bullet = BULLET_RE.find(line)
      val ordered = ORDERED_RE.find(line)
      if (bullet != null || ordered != null) {
        val s = out.length
        val spaces = if (bullet != null) bullet.groupValues[1].length else ordered!!.groupValues[1].length
        val depth = (spaces / 2).coerceAtMost(3)
        val gutter = dp(context, LIST_MARKER_BASE_DP + LIST_INDENT_DP * depth)
        if (bullet != null) {
          inline(context, palette, out, bullet.groupValues[2], onLink)
          out.setSpan(ListMarkerSpan("", palette.ink2, gutter, dp(context, BULLET_RADIUS_DP).toFloat()),
            s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        } else {
          inline(context, palette, out, ordered!!.groupValues[3], onLink)
          out.setSpan(ListMarkerSpan(ordered.groupValues[2] + ".", palette.ink2, gutter, 0f),
            s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        out.append('\n')
        continue
      }
      inline(context, palette, out, line, onLink)
      out.append('\n')
    }
  }

  /**
   * 渲染到容器：[text] 里的表格、代码卡片、水平线是真 View，其它块是 TextView。
   * [thinking]=true 时用衬线 + 思考行高，否则用正文 sans + 正文行高。
   * [compact]=true 用工具行的 11sp 等宽小字，给上下文注入这类辅助正文。
   */
  fun renderInto(
    context: Context, palette: Theme.Palette, container: LinearLayout, text: String,
    thinking: Boolean = false, onLink: (String) -> Unit = {}, compact: Boolean = false,
    onFullscreen: ((List<List<String>>) -> Unit)? = null,
    onLockSwipe: ((Boolean) -> Unit)? = null,
  ) {
    val lines = text.replace("\r\n", "\n").split('\n')
    val gapPx = dp(context, 4f)
    val indentPx = dp(context, 12f)
    val sp = if (compact) 11f else if (thinking) Theme.THINK_TEXT_SP else Theme.BODY_TEXT_SP
    val lh = if (compact || thinking) Theme.THINK_LINE_SPACING else Theme.BODY_LINE_SPACING
    val face = if (compact) Theme.Face.MONO else if (thinking) Theme.Face.SERIF else Theme.Face.SANS
    var i = 0
    var out = SpannableStringBuilder()
    var pendingPara = false

    fun flushOut() {
      if (out.isEmpty()) return
      val tv = Theme.selectableText(context, sp, palette.ink, face)
      tv.setTextColor(if (compact || thinking) palette.ink2 else palette.ink)
      // 固定行高是唯一权威：中和 Theme.text 设的 1.15 倍，否则两者叠加行距变大。
      tv.setLineSpacing(0f, 1f)
      val heightPx = (sp * lh * context.resources.displayMetrics.scaledDensity).toInt()
      if (out.isNotEmpty() && heightPx > 0) {
        out.setSpan(FixedLineHeight(heightPx), 0, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      tv.text = out.trimEnd()
      enableLinks(tv)
      container.addView(tv, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
      ))
      out = SpannableStringBuilder()
    }
    fun paraGap() {
      if (!pendingPara || out.isEmpty()) return
      if (!out.toString().endsWith("\n")) out.append('\n')
      val s = out.length
      out.append('\n')
      out.setSpan(ParagraphGap(gapPx), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      pendingPara = false
    }

    // 表格行先累积成一块。空行只是块内分隔，不算收束；遇到其它块才建表。
    val tableRows = ArrayList<List<String>>()
    fun flushTable() {
      if (tableRows.isEmpty()) return
      flushOut()
      container.addView(buildTable(context, palette, tableRows, onLink, onFullscreen, onLockSwipe), LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply {
        topMargin = dp(context, TABLE_GAP_DP)
        bottomMargin = dp(context, TABLE_GAP_DP)
      })
      tableRows.clear()
      pendingPara = false
    }

    while (i < lines.size) {
      val line = lines[i]
      // 表格：以竖线开头的行累积成一块，中间空行不收束。
      if (line.trimStart().startsWith("|")) {
        val raw = line.trim().trim('|')
        if (!raw.matches(Regex("^[\\s:|-]+$"))) tableRows.add(raw.split('|').map { it.trim() })
        i++
        continue
      }
      if (tableRows.isNotEmpty()) {
        if (line.isBlank()) { i++; continue }
        flushTable()
      }
      // 代码围栏 → 圆角卡片 View
      if (line.trimStart().startsWith("```")) {
        val language = line.trimStart().removePrefix("```").trim().ifEmpty { "code" }
        val body = StringBuilder()
        i++
        while (i < lines.size && !lines[i].trimStart().startsWith("```")) { body.append(lines[i]).append('\n'); i++ }
        i++
        paraGap()
        flushOut()
        container.addView(buildCodeCard(context, palette, body.toString(), thinking, language), LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply {
          topMargin = dp(context, CODE_GAP_DP)
          bottomMargin = dp(context, CODE_GAP_DP)
        })
        pendingPara = false
        continue
      }
      // 水平线 → 1dp 真 View
      if (HR_RE.matches(line)) {
        paraGap(); flushOut()
        container.addView(View(context).apply { setBackgroundColor(palette.line) }, LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT, dp(context, 1f),
        ).apply {
          topMargin = dp(context, RULE_GAP_DP)
          bottomMargin = dp(context, RULE_GAP_DP)
        })
        pendingPara = false
        i++
        continue
      }
      // 引用块 → > 行与惰性续行合成一段，内部块语法再解析，左侧竖线
      if (QUOTE_RE.matches(line)) {
        paraGap()
        val quote = ArrayList<String>()
        var j = i
        while (j < lines.size) {
          val q = QUOTE_RE.find(lines[j])
          if (q != null) { quote.add(q.groupValues[1]); j++; continue }
          if (lines[j].isBlank() || isBlockStart(lines[j])) break
          quote.add(lines[j].trimStart())
          j++
        }
        val s = out.length
        appendQuoteLines(context, palette, out, quote, onLink)
        if (s < out.length) {
          out.setSpan(QuoteBar(palette.lineStrong, dp(context, 14f), dp(context, 2f)),
            s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        out.append('\n')
        pendingPara = false
        i = j
        continue
      }
      // 标题
      val heading = HEADING_RE.find(line.trimStart())
      if (heading != null) {
        paraGap()
        val level = line.trimStart().takeWhile { it == '#' }.length
        val s = out.length
        out.append(heading.groupValues[1])
        out.setSpan(StyleSpan(Typeface.BOLD), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(when (level) { 1 -> 1.24f; 2 -> 1.16f; 3 -> 1.08f; 4 -> 1.04f; 5 -> 1.02f; else -> 1f }), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(FaceSpan(Theme.Face.SERIF), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        pendingPara = false
        i++
        continue
      }
      // 任务列表
      val task = TASK_RE.find(line)
      if (task != null) {
        paraGap()
        val s = out.length
        val checked = task.groupValues[2] == "x" || task.groupValues[2] == "X"
        inline(context, palette, out, task.groupValues[3], onLink)
        val depth = (task.groupValues[1].length / 2).coerceAtMost(3)
        val gutter = dp(context, LIST_MARKER_BASE_DP + LIST_INDENT_DP * depth)
        i = appendListContinuations(context, palette, out, lines, i + 1, onLink)
        out.append("\n")
        out.setSpan(ListMarkerSpan(if (checked) "☑" else "☐",
          if (checked) palette.pulse else palette.muted, gutter, 0f),
          s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        continue
      }
      // 列表
      val bullet = BULLET_RE.find(line)
      val ordered = ORDERED_RE.find(line)
      if (bullet != null || ordered != null) {
        paraGap()
        val s = out.length
        val spaces = if (bullet != null) bullet.groupValues[1].length else ordered!!.groupValues[1].length
        val depth = (spaces / 2).coerceAtMost(3)
        val gutter = dp(context, LIST_MARKER_BASE_DP + LIST_INDENT_DP * depth)
        if (bullet != null) {
          inline(context, palette, out, bullet.groupValues[2], onLink)
        } else {
          inline(context, palette, out, ordered!!.groupValues[3], onLink)
        }
        i = appendListContinuations(context, palette, out, lines, i + 1, onLink)
        out.append("\n")
        val marker = if (bullet != null) "" else ordered!!.groupValues[2] + "."
        val radius = if (bullet != null) dp(context, BULLET_RADIUS_DP).toFloat() else 0f
        out.setSpan(ListMarkerSpan(marker, palette.ink2, gutter, radius),
          s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        continue
      }
      if (line.isBlank()) { pendingPara = true; i++; continue }
      paraGap()
      inline(context, palette, out, line, onLink)
      out.append("\n")
      i++
    }
    flushTable()
    flushOut()
  }

  /** renderInto 用的代码卡片：圆角 + 描边 + 内边距，整块是一张卡。 */
  private fun buildCodeCard(
    context: Context, palette: Theme.Palette, code: String, thinking: Boolean, language: String,
  ): LinearLayout {
    val card = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      background = Theme.card(context, palette.inset, dp(context, CODE_RADIUS_DP).toFloat(), palette.line)
      setPadding(dp(context, CODE_PAD_DP), dp(context, CODE_PAD_DP),
        dp(context, CODE_PAD_DP), dp(context, CODE_PAD_DP))
    }
    val label = Theme.text(context, 10f, palette.ink2, true).apply {
      text = language
      background = Theme.rounded(palette.line, dp(context, 4f).toFloat())
      setPadding(dp(context, 6f), dp(context, 2f), dp(context, 6f), dp(context, 2f))
    }
    card.addView(label, LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT,
    ))
    val tv = Theme.text(context, if (thinking) 11f else 11.5f, palette.ink, Theme.Face.MONO).apply {
      text = code.trimEnd('\n')
    }
    card.addView(tv, LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = dp(context, 6f) })
    return card
  }

  /** 原生 TableLayout：默认按 weight 折行平分列宽，不裁切；表头加粗 + 底色 + 底线。 */
  private fun buildTable(
    context: Context, palette: Theme.Palette, rows: List<List<String>>, onLink: (String) -> Unit,
    onFullscreen: ((List<List<String>>) -> Unit)? = null,
    onLockSwipe: ((Boolean) -> Unit)? = null,
  ): LinearLayout {
    val cols = rows.maxOf { it.size }
    val body = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    var wrapped = true
    // 折行态按每列最长单元格的字符数分配宽度：短列窄、长列宽，仍铺满卡片。
    // 表头也计入，避免「方案」这种短表头配长内容时估窄。中文按 2 个英文宽估。
    val columnWeight = (0 until cols).map { c ->
      rows.maxOf { row -> (row.getOrNull(c).orEmpty()).sumOf { ch -> if (ch.code > 0x7f) 2 else 1 } }
        .coerceIn(4, 48).toFloat()
    }
    // 权重按字符宽等比缩放。上限 6 让长列拉开差距，下限 0.5 保住短列可读。
    // 不能再压到 3.5：两列都被截顶时会退化成均分。
    fun weightOf(c: Int): Float = (columnWeight[c] / 8f).coerceIn(0.5f, 6f)
    // 表格只建一次。切换只改列宽参数并 requestLayout：
    // 重建视图在实时正文流式中会因容器被清空而 indexOfChild=-1，表格直接消失。
    val table = TableLayout(context).apply {
      isStretchAllColumns = true
      background = Theme.card(context, palette.inset, dp(context, TABLE_RADIUS_DP).toFloat(), palette.line)
    }
    for ((r, row) in rows.withIndex()) {
      val tr = TableRow(context)
      for (c in 0 until cols) {
        val cellText = row.getOrNull(c) ?: ""
        val cellBody = SpannableStringBuilder()
        inline(context, palette, cellBody, cellText, onLink)
        val cell = Theme.selectableText(
          context, 11.5f, if (r == 0) palette.ink else palette.ink2,
          if (r == 0) Theme.Face.SANS_BOLD else Theme.Face.SANS,
        ).apply {
          text = cellBody
          enableLinks(this)
          setPadding(dp(context, 6f), dp(context, 5f), dp(context, 6f), dp(context, 5f))
          gravity = android.view.Gravity.START or android.view.Gravity.CENTER_VERTICAL
          tag = c
        }
        val params = TableRow.LayoutParams(
          0, TableRow.LayoutParams.WRAP_CONTENT, weightOf(c),
        )
        tr.addView(cell, params.apply { setMargins(0, 0, dp(context, 1f), 0) })
      }
      table.addView(tr, TableLayout.LayoutParams(
        TableLayout.LayoutParams.MATCH_PARENT, TableLayout.LayoutParams.WRAP_CONTENT,
      ))
      if (r == 0) {
        val rule = View(context).apply { setBackgroundColor(palette.lineStrong) }
        table.addView(rule, TableLayout.LayoutParams(
          TableLayout.LayoutParams.MATCH_PARENT, dp(context, 1f),
        ))
      }
    }
    // 横滑容器常驻。折叠态把表格宽度撑满容器，折行态列宽由权重分配。
    // 子表格显式 WRAP_CONTENT 高：WRAP_CONTENT 父容器下 MATCH_PARENT 会量成 0。
    val tableHost = HorizontalScrollView(context).apply {
      addView(table, FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
      ))
      // 横滑态要把这一手留给 HorizontalScrollView：Activity 的画布手势在 ACTION_MOVE
      // 判成横向后直接接管并 cancelWebViewTouch，表格收不到 MOVE 就滚不动。
      // 与图片条同一姿势：ACTION_DOWN 同步报锁（MOVE 再报就晚了）。
      // 只在横滑态锁；折行态放行，让纵向滚动照常工作。
      setOnTouchListener { _, event ->
        if (!wrapped && event.actionMasked == MotionEvent.ACTION_DOWN) {
          onLockSwipe?.invoke(true)
        }
        false
      }
    }
    if (onFullscreen != null) {
      val bar = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = android.view.Gravity.END or android.view.Gravity.CENTER_VERTICAL
      }
      bar.addView(Theme.text(context, 11f, palette.clayText, Theme.Face.SANS).apply {
        text = GeneratedStrings.t("全屏查看")
        setPadding(dp(context, 8f), dp(context, 4f), dp(context, 8f), dp(context, 4f))
        setOnClickListener { onFullscreen(rows) }
      })
      val wrapBtn = Theme.text(context, 11f, palette.clayText, Theme.Face.SANS).apply {
        text = GeneratedStrings.t("自动折行")
        setPadding(dp(context, 8f), dp(context, 4f), dp(context, 8f), dp(context, 4f))
      }
      wrapBtn.setOnClickListener {
        wrapped = !wrapped
        wrapBtn.text = if (wrapped) GeneratedStrings.t("自动折行") else GeneratedStrings.t("横向滚动")
        // 折行态拉伸列铺满卡片；横滑态不拉伸，让每列按内容宽度铺开。
        table.isStretchAllColumns = wrapped
        for (i in 0 until table.childCount) {
          val row = table.getChildAt(i) as? TableRow ?: continue
          for (j in 0 until row.childCount) {
            val cell = row.getChildAt(j)
            val col = cell.tag as? Int ?: continue
            val params = cell.layoutParams as? TableRow.LayoutParams ?: continue
            if (wrapped) {
              params.width = 0
              params.weight = weightOf(col)
            } else {
              // 横向滚动态按内容宽度铺开，不能 width=0 + weight=0（会塌成竖线）。
              params.width = TableRow.LayoutParams.WRAP_CONTENT
              params.weight = 0f
            }
            cell.layoutParams = params
          }
        }
        table.requestLayout()
        tableHost.requestLayout()
      }
      bar.addView(wrapBtn)
      body.addView(bar, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
      ))
    }
    body.addView(tableHost, LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
    ))
    return body
  }

  /** 兼容旧调用：返回带 span 的 CharSequence（思考增量），新代码用 renderInto。 */
  fun render(
    context: Context, palette: Theme.Palette, text: String, onLink: (String) -> Unit = {},
  ): CharSequence {
    val out = SpannableStringBuilder()
    val lines = text.replace("\r\n", "\n").split('\n')
    var pending = false
    var i = 0
    val gapPx = dp(context, 4f)
    val padPx = dp(context, CODE_PAD_DP)
    fun gap(strong: Boolean) {
      if (!pending || out.isEmpty()) return
      if (!out.toString().endsWith("\n")) out.append('\n')
      val s = out.length
      out.append('\n')
      out.setSpan(ParagraphGap(gapPx), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      pending = false
    }
    while (i < lines.size) {
      val line = lines[i]
      if (line.trimStart().startsWith("```")) {
        val language = line.trimStart().removePrefix("```").trim().ifEmpty { "code" }
        val body = StringBuilder(); i++
        while (i < lines.size && !lines[i].trimStart().startsWith("```")) { body.append(lines[i]).append('\n'); i++ }
        i++
        gap(true)
        val labelStart = out.length
        out.append(' ')
        out.setSpan(CodeLabelSpan(language, palette.hover, Color.TRANSPARENT, palette.ink2,
          dp(context, 4f)), labelStart, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append('\n')
        val code = body.toString().trimEnd('\n').lines().joinToString("\n") { "  " + it }
        val s = out.length
        out.append(code)
        out.setSpan(FaceSpan(Theme.Face.MONO), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(ForegroundColorSpan(palette.ink), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(CodeCardSpan(palette.inset, palette.line, padPx,
          dp(context, CODE_RADIUS_DP).toFloat(), s, out.length),
          s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n"); pending = true
        continue
      }
      if (HR_RE.matches(line)) {
        gap(true)
        val s = out.length
        out.append(' ')
        out.setSpan(RuleSpan(palette.line, dp(context, 12f)), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append('\n'); pending = true; i++
        continue
      }
      if (QUOTE_RE.matches(line)) {
        gap(true)
        val quote = ArrayList<String>()
        var j = i
        while (j < lines.size) {
          val q = QUOTE_RE.find(lines[j])
          if (q != null) { quote.add(q.groupValues[1]); j++; continue }
          if (lines[j].isBlank() || isBlockStart(lines[j])) break
          quote.add(lines[j].trimStart())
          j++
        }
        val s = out.length
        appendQuoteLines(context, palette, out, quote, onLink)
        if (s < out.length) {
          out.setSpan(QuoteBar(palette.lineStrong, dp(context, 14f), dp(context, 2f)),
            s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        out.append('\n'); pending = false; i = j
        continue
      }
      val h = HEADING_RE.find(line.trimStart())
      if (h != null) {
        gap(true)
        val level = line.trimStart().takeWhile { it == '#' }.length
        val s = out.length
        out.append(h.groupValues[1])
        out.setSpan(StyleSpan(Typeface.BOLD), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(when (level) { 1 -> 1.24f; 2 -> 1.16f; 3 -> 1.08f; 4 -> 1.04f; 5 -> 1.02f; else -> 1f }), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(FaceSpan(Theme.Face.SERIF), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n"); pending = false; i++; continue
      }
      val task = TASK_RE.find(line)
      if (task != null) {
        gap(false)
        val s = out.length
        val checked = task.groupValues[2] == "x" || task.groupValues[2] == "X"
        inline(context, palette, out, task.groupValues[3], onLink)
        val depth = (task.groupValues[1].length / 2).coerceAtMost(3)
        val gutter = dp(context, LIST_MARKER_BASE_DP + LIST_INDENT_DP * depth)
        i = appendListContinuations(context, palette, out, lines, i + 1, onLink)
        out.append("\n")
        out.setSpan(ListMarkerSpan(if (checked) "☑" else "☐",
          if (checked) palette.pulse else palette.muted, gutter, 0f),
          s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        continue
      }
      val b = BULLET_RE.find(line)
      val o = ORDERED_RE.find(line)
      if (b != null || o != null) {
        gap(false)
        val s = out.length
        val spaces = if (b != null) b.groupValues[1].length else o!!.groupValues[1].length
        val depth = (spaces / 2).coerceAtMost(3)
        val gutter = dp(context, LIST_MARKER_BASE_DP + LIST_INDENT_DP * depth)
        if (b != null) {
          inline(context, palette, out, b.groupValues[2], onLink)
        } else {
          inline(context, palette, out, o!!.groupValues[3], onLink)
        }
        i = appendListContinuations(context, palette, out, lines, i + 1, onLink)
        out.append("\n")
        val marker = if (b != null) "" else o!!.groupValues[2] + "."
        val radius = if (b != null) dp(context, BULLET_RADIUS_DP).toFloat() else 0f
        out.setSpan(ListMarkerSpan(marker, palette.ink2, gutter, radius),
          s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        continue
      }
      if (line.isBlank()) { pending = true; i++; continue }
      gap(pending)
      inline(context, palette, out, line, onLink)
      out.append("\n"); i++
    }
    return out.trimEnd()
  }

  private fun dp(context: Context, v: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, context.resources.displayMetrics).toInt()

  private fun inline(
    context: Context, palette: Theme.Palette, out: SpannableStringBuilder,
    line: String, onLink: (String) -> Unit,
  ) {
    var last = 0
    for (m in INLINE_PATTERN.findAll(line)) {
      if (m.range.first > last) out.append(line.substring(last, m.range.first))
      when {
        m.groupValues[1].isNotEmpty() -> {
          val s = out.length; out.append(m.groupValues[1])
          out.setSpan(StyleSpan(Typeface.BOLD), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        m.groupValues[2].isNotEmpty() -> {
          val s = out.length; out.append(m.groupValues[2])
          out.setSpan(StrikethroughSpan(), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(ForegroundColorSpan(palette.ink2), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        m.groupValues[3].isNotEmpty() -> {
          // 反引号串成对才算代码段，其中的短反引号串（如 `→`）按字面留在内容里。
          val s = out.length; out.append(m.groupValues[4])
          out.setSpan(FaceSpan(Theme.Face.MONO), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          val pad = (context.resources.displayMetrics.density * 1f).toInt().coerceAtLeast(1)
          out.setSpan(InlineCodeSpan(palette.inset, palette.line, palette.ink, pad),
            s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        m.groupValues[5].isNotEmpty() || m.groupValues[6].isNotEmpty() -> {
          val alt = m.groupValues[5].ifEmpty { GeneratedStrings.t("图片") }
          val s = out.length
          out.append(' ')
          val pad = dp(context, 3f)
          out.setSpan(ImagePlaceholderSpan(alt, palette.inset, palette.lineStrong, palette.muted, pad),
            s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        m.groupValues[7].isNotEmpty() -> {
          val s = out.length; out.append(m.groupValues[7])
          out.setSpan(LinkSpan(m.groupValues[8], palette.clayText, onLink),
            s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        m.groupValues[9].isNotEmpty() || m.groupValues[10].isNotEmpty() -> {
          val text = m.groupValues[9].ifEmpty { m.groupValues[10] }
          val s = out.length; out.append(text)
          out.setSpan(StyleSpan(Typeface.ITALIC), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
      }
      last = m.range.last + 1
    }
    if (last < line.length) out.append(line.substring(last))
  }
}
