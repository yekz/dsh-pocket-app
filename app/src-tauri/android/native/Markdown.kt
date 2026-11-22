package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.style.BackgroundColorSpan
import android.text.style.ClickableSpan
import android.text.style.ReplacementSpan
import android.text.style.ForegroundColorSpan
import android.text.style.LeadingMarginSpan
import android.text.style.LineHeightSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TableLayout
import android.widget.TableRow
import android.widget.TextView

/**
 * 聊天正文 / 思考正文的 Markdown 渲染（设计基准：design/app-design/archive/native-chat/tokens.css + app.css）。
 *
 * 排版尺度（来自 DESIGN_SPEC §3，与 Theme.kt 同值）：
 * - 正文 16sp / 行高 1.6  · 思考衬线 14sp / 行高 1.7
 * - 段落间距 8dp（LineHeightSpan 精确控制）；标题前后留白；列表悬挂缩进；代码块等宽带底
 * - 表格用原生 TableLayout（不是文本拼字符），列宽自适应、表头加粗带底线——这是 TextView
 *   做不精确的部分，所以单独用结构化 View。
 */
object Markdown {

  /** 表格上下独立留白：它是一整块卡片，不与普通段落共用 4dp 的块间距。 */
  private const val TABLE_GAP_DP = 12f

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

  /** 悬挂缩进：首行贴列表左边界，续行对齐到标记后的内容起点。 */
  private class ListIndent(first: Int, rest: Int) : LeadingMarginSpan.Standard(first, rest)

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
    }
  }

  /**
   * 渲染到容器：[text] 里的表格会成为真正的 TableLayout View，其它块是 TextView。
   * [thinking]=true 时用衬线 + 思考行高，否则用正文 sans + 正文行高。
   */
  fun renderInto(
    context: Context, palette: Theme.Palette, container: LinearLayout, text: String, thinking: Boolean = false,
  ) {
    val lines = text.replace("\r\n", "\n").split('\n')
    val gapPx = dp(context, 4f)
    val indentPx = dp(context, 12f)
    val sp = if (thinking) Theme.THINK_TEXT_SP else Theme.BODY_TEXT_SP
    val lh = if (thinking) Theme.THINK_LINE_SPACING else Theme.BODY_LINE_SPACING
    val face = Theme.Face.SANS
    var i = 0
    var out = SpannableStringBuilder()
    var pendingPara = false

    fun flushOut() {
      if (out.isEmpty()) return
      val tv = Theme.text(context, sp, palette.ink, face)
      tv.setTextColor(if (thinking) palette.ink2 else palette.ink)
      // 固定行高是唯一权威：中和 Theme.text 设的 1.15 倍，否则两者叠加行距变大。
      tv.setLineSpacing(0f, 1f)
      // 固定像素行高：字号(sp) × 倍数 → px，中英文行高一致。
      val heightPx = (sp * lh * context.resources.displayMetrics.scaledDensity).toInt()
      if (out.isNotEmpty() && heightPx > 0) {
        out.setSpan(FixedLineHeight(heightPx), 0, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      tv.text = out.trimEnd()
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

    while (i < lines.size) {
      val line = lines[i]
      // 表格：连续 | 行 → TableLayout
      if (line.trimStart().startsWith("|") && i + 1 < lines.size && lines[i + 1].trimStart().startsWith("|")) {
        val rows = ArrayList<List<String>>()
        while (i < lines.size && lines[i].trimStart().startsWith("|")) {
          val raw = lines[i].trim().trim('|')
          if (!raw.matches(Regex("^[\\s:|-]+$"))) rows.add(raw.split('|').map { it.trim() })
          i++
        }
        if (rows.isNotEmpty()) {
          flushOut()
          container.addView(buildTable(context, palette, rows), LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
          ).apply {
            topMargin = dp(context, TABLE_GAP_DP)
            bottomMargin = dp(context, TABLE_GAP_DP)
          })
          pendingPara = false
        }
        continue
      }
      // 代码围栏
      if (line.trimStart().startsWith("```")) {
        val body = StringBuilder()
        i++
        while (i < lines.size && !lines[i].trimStart().startsWith("```")) { body.append(lines[i]).append('\n'); i++ }
        i++
        paraGap()
        val s = out.length
        out.append(body.toString().trimEnd('\n'))
        out.setSpan(TypefaceSpan("monospace"), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(BackgroundColorSpan(palette.current), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(ForegroundColorSpan(palette.ink), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        pendingPara = true
        continue
      }
      // 标题
      val heading = Regex("^#{1,4}\\s+(.*)$").find(line.trimStart())
      if (heading != null) {
        paraGap()
        val level = line.trimStart().takeWhile { it == '#' }.length
        val s = out.length
        out.append(heading.groupValues[1])
        out.setSpan(StyleSpan(Typeface.BOLD), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(when (level) { 1 -> 1.24f; 2 -> 1.16f; 3 -> 1.08f; else -> 1.04f }), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        pendingPara = false
        i++
        continue
      }
      // 列表
      val bullet = Regex("^(\\s*)[-*+]\\s+(.*)$").find(line)
      val ordered = Regex("^(\\s*)(\\d+)\\.\\s+(.*)$").find(line)
      if (bullet != null || ordered != null) {
        paraGap()
        val s = out.length
        if (bullet != null) inline(context, palette, out, "• " + bullet.groupValues[2])
        else inline(context, palette, out, ordered!!.groupValues[2] + ". " + ordered.groupValues[3])
        // 标记列（"1. " / "• "）宽度约 18dp；续行缩进到内容起点，形成悬挂缩进。
        out.setSpan(ListIndent(indentPx, indentPx + dp(context, 18f)), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        i++
        continue
      }
      if (line.isBlank()) { pendingPara = true; i++; continue }
      paraGap()
      inline(context, palette, out, line)
      out.append("\n")
      i++
    }
    flushOut()
  }

  /** 原生 TableLayout：等宽列、表头加粗 + 底色 + 底线，单元格可长按选择。 */
  private fun buildTable(context: Context, palette: Theme.Palette, rows: List<List<String>>): TableLayout {
    val cols = rows.maxOf { it.size }
    val table = TableLayout(context).apply {
      isStretchAllColumns = true
      setBackgroundColor(palette.surface2)
    }
    for ((r, row) in rows.withIndex()) {
      val tr = TableRow(context)
      for (c in 0 until cols) {
        val cellText = row.getOrNull(c) ?: ""
        val cell = TextView(context).apply {
          text = cellText
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
          setTextColor(if (r == 0) palette.ink else palette.ink2)
          if (r == 0) setTypeface(null, Typeface.BOLD)
          setPadding(dp(context, 6f), dp(context, 5f), dp(context, 6f), dp(context, 5f))
          gravity = Gravity.START or Gravity.CENTER_VERTICAL
          // 表头下方画一条分隔线（用 bottom border 的替代：背景 + padding 已经够清晰）
        }
        tr.addView(cell, TableRow.LayoutParams(0, TableRow.LayoutParams.WRAP_CONTENT, 1f).apply {
          setMargins(0, 0, dp(context, 1f), 0)
        })
      }
      table.addView(tr, TableLayout.LayoutParams(
        TableLayout.LayoutParams.MATCH_PARENT, TableLayout.LayoutParams.WRAP_CONTENT,
      ))
      if (r == 0) {
        // 表头下的分隔线 View
        val rule = View(context).apply { setBackgroundColor(palette.lineStrong) }
        table.addView(rule, TableLayout.LayoutParams(
          TableLayout.LayoutParams.MATCH_PARENT, dp(context, 1f),
        ))
      }
    }
    return table
  }

  /** 兼容旧调用：返回带 span 的 CharSequence（表格降级成等宽文本），新代码用 renderInto。 */
  fun render(context: Context, palette: Theme.Palette, text: String): CharSequence {
    val out = SpannableStringBuilder()
    val lines = text.replace("\r\n", "\n").split('\n')
    var pending = false
    var i = 0
    val gapPx = dp(context, 4f)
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
        val body = StringBuilder(); i++
        while (i < lines.size && !lines[i].trimStart().startsWith("```")) { body.append(lines[i]).append('\n'); i++ }
        i++
        gap(true)
        val s = out.length; out.append(body.toString().trimEnd('\n'))
        out.setSpan(TypefaceSpan("monospace"), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(BackgroundColorSpan(palette.current), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(ForegroundColorSpan(palette.ink), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n"); pending = true
        continue
      }
      val h = Regex("^#{1,4}\\s+(.*)$").find(line.trimStart())
      if (h != null) {
        gap(true); val s = out.length; out.append(h.groupValues[1])
        out.setSpan(StyleSpan(Typeface.BOLD), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(1.16f), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n"); pending = false; i++; continue
      }
      val b = Regex("^(\\s*)[-*+]\\s+(.*)$").find(line)
      val o = Regex("^(\\s*)(\\d+)\\.\\s+(.*)$").find(line)
      if (b != null || o != null) {
        gap(false); val s = out.length
        if (b != null) inline(context, palette, out, "• " + b.groupValues[2])
        else inline(context, palette, out, o!!.groupValues[2] + ". " + o.groupValues[3])
        out.setSpan(ListIndent(dp(context, 12f), dp(context, 12f) + dp(context, 18f)), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n"); i++; continue
      }
      if (line.isBlank()) { pending = true; i++; continue }
      gap(pending)
      inline(context, palette, out, line)
      out.append("\n"); i++
    }
    return out.trimEnd()
  }

  private fun dp(context: Context, v: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, context.resources.displayMetrics).toInt()

  private fun inline(context: Context, palette: Theme.Palette, out: SpannableStringBuilder, line: String) {
    val pattern = Regex("\\*\\*(.+?)\\*\\*|`([^`]+)`|!\\[([^\\]]*)]\\(([^)]*)\\)|\\[([^\\]]+)]\\(([^)]*)\\)")
    var last = 0
    for (m in pattern.findAll(line)) {
      if (m.range.first > last) out.append(line.substring(last, m.range.first))
      when {
        m.groupValues[1].isNotEmpty() -> {
          val s = out.length; out.append(m.groupValues[1])
          out.setSpan(StyleSpan(Typeface.BOLD), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        m.groupValues[2].isNotEmpty() -> {
          val s = out.length; out.append(m.groupValues[2])
          val mono = TypefaceSpan("monospace")
          out.setSpan(mono, s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          val pad = (context.resources.displayMetrics.density * 1f).toInt().coerceAtLeast(1)
          out.setSpan(InlineCodeSpan(palette.inlineCodeBg, palette.inlineCodeBorder, palette.inlineCodeFg, pad),
            s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        m.groupValues[3].isNotEmpty() || m.groupValues[4].isNotEmpty() -> {
          val alt = m.groupValues[3].ifEmpty { "图片" }
          val s = out.length; out.append("[$alt]")
          out.setSpan(ForegroundColorSpan(palette.muted), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        else -> {
          val s = out.length; out.append(m.groupValues[5])
          out.setSpan(ForegroundColorSpan(palette.clayText), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(object : ClickableSpan() {
            override fun onClick(widget: View) {}
            override fun updateDrawState(ds: TextPaint) { ds.color = palette.clayText; ds.isUnderlineText = true }
          }, s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
      }
      last = m.range.last + 1
    }
    if (last < line.length) out.append(line.substring(last))
  }
}
