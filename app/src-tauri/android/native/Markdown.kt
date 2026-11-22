package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Editable
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.style.BackgroundColorSpan
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.LeadingMarginSpan
import android.text.style.LineHeightSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.util.TypedValue
import android.view.View

/**
 * 聊天正文 / 思考正文的 Markdown 渲染（设计基准：design/native-chat/tokens.css + app.css）。
 *
 * 排版尺度（一个含义一个家，数值来自设计稿）：
 * - 正文 15sp / 行高 1.55（.bot-text）  · 思考衬线 14sp / 行高 1.6（.stream.thinking）
 * - 段落间距 8dp（.bot-text p margin-bottom）—— 用 [ParagraphGap] 精确控制，不用整行空行
 * - 标题放大加粗、前后留白；列表项紧凑；代码块等宽带底；表格等宽列对齐
 * - 行内：粗体 / 行内码（底色）/ 链接 / 图片（留说明文字）
 *
 * 关键：段距用 LineHeightSpan 固定为 8dp，与正文行高彻底解耦。
 * 之前靠空行 \n\n 表达段距，空行高度=一整行，和行距同质、看不出分段。
 */
object Markdown {

  /** 段落间隔：把紧跟其后的那一行高度压到 8dp，模拟 CSS margin-bottom:8px。 */
  private class ParagraphGap(private val gapPx: Int) : LineHeightSpan.WithDensity {
    private fun apply(fm: Paint.FontMetricsInt) {
      val h = gapPx
      fm.ascent = -h; fm.top = -h; fm.descent = 0; fm.bottom = 0
    }
    override fun chooseHeight(
      text: CharSequence, start: Int, end: Int, spanstartv: Int, lineHeight: Int,
      fm: Paint.FontMetricsInt,
    ) {
      if (end > start && text[end - 1] == '\n') apply(fm)
    }
    override fun chooseHeight(
      text: CharSequence, start: Int, end: Int, spanstartv: Int, lineHeight: Int,
      fm: Paint.FontMetricsInt, paint: TextPaint,
    ) {
      if (end > start && text[end - 1] == '\n') apply(fm)
    }
  }

  /** 列表缩进：左 18px（app.css padding-left:18px），悬挂缩进让项目符号对齐。 */
  private class ListIndent(private val px: Int) : LeadingMarginSpan.Standard(px, px)

  fun render(context: Context, palette: Theme.Palette, text: String): CharSequence {
    val out = SpannableStringBuilder()
    val lines = text.replace("\r\n", "\n").split('\n')
    val gapPx = dp(context, 8f)          // 段落间距 8dp（--sp-2）
    val indentPx = dp(context, 18f)      // 列表缩进 18px
    var i = 0
    var pendingPara = false // 前面有空行 → 下一段前插一个 8dp 间隔

    fun paraGap() {
      if (!pendingPara || out.isEmpty()) return
      // 若上一段以 \n 结尾，追加一个空行并对它挂 ParagraphGap 压到 8dp。
      val s = out.toString()
      if (!s.endsWith("\n")) out.append('\n')
      val gapStart = out.length
      out.append('\n')
      out.setSpan(ParagraphGap(gapPx), gapStart, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      pendingPara = false
    }
    fun forceGap() { pendingPara = true; paraGap() }

    while (i < lines.size) {
      val line = lines[i]

      // 代码围栏 ```
      if (line.trimStart().startsWith("```")) {
        val body = StringBuilder()
        i += 1
        while (i < lines.size && !lines[i].trimStart().startsWith("```")) {
          body.append(lines[i]).append('\n'); i += 1
        }
        i += 1
        forceGap()
        val start = out.length
        out.append(body.toString().trimEnd('\n'))
        out.setSpan(TypefaceSpan("monospace"), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(0.92f), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(BackgroundColorSpan(palette.current), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(ForegroundColorSpan(palette.ink), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        pendingPara = true
        continue
      }

      // 表格：连续 | 开头的行
      if (line.trimStart().startsWith("|") && i + 1 < lines.size && lines[i + 1].trimStart().startsWith("|")) {
        val table = ArrayList<List<String>>()
        while (i < lines.size && lines[i].trimStart().startsWith("|")) {
          val raw = lines[i].trim().trim('|')
          if (!raw.matches(Regex("^[\\s:|-]+$"))) table.add(raw.split('|').map { it.trim() })
          i += 1
        }
        if (table.isNotEmpty()) {
          forceGap()
          val cols = table.maxOf { it.size }
          val widths = IntArray(cols)
          for (row in table) for (k in row.indices) widths[k] = maxOf(widths[k], displayWidth(row[k]))
          for ((r, row) in table.withIndex()) {
            val start = out.length
            out.append(row.mapIndexed { k, c -> padCell(c, widths[k]) }.joinToString(" | "))
            out.setSpan(TypefaceSpan("monospace"), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            out.setSpan(RelativeSizeSpan(0.92f), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            if (r == 0) out.setSpan(StyleSpan(Typeface.BOLD), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            out.append("\n")
          }
          pendingPara = true
        }
        continue
      }

      // 标题 #（--fs-xl，bold，前 12px 后 6px）
      val heading = Regex("^#{1,4}\\s+(.*)$").find(line.trimStart())
      if (heading != null) {
        forceGap()
        val level = line.trimStart().takeWhile { it == '#' }.length
        val start = out.length
        out.append(heading.groupValues[1])
        out.setSpan(StyleSpan(Typeface.BOLD), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(when (level) { 1 -> 1.24f; 2 -> 1.16f; 3 -> 1.08f; else -> 1.04f }),
          start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        pendingPara = false // 标题后紧跟正文（app.css h2 margin-bottom:6px 由 paraGap 后续控制）
        i += 1
        continue
      }

      // 无序列表
      val bullet = Regex("^(\\s*)[-*+]\\s+(.*)$").find(line)
      if (bullet != null) {
        paraGap()
        val lineStart = out.length
        inline(context, palette, out, "• " + bullet.groupValues[2])
        out.setSpan(ListIndent(indentPx), lineStart, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        i += 1
        continue
      }

      // 有序列表
      val ordered = Regex("^(\\s*)(\\d+)\\.\\s+(.*)$").find(line)
      if (ordered != null) {
        paraGap()
        val lineStart = out.length
        inline(context, palette, out, ordered.groupValues[2] + ". " + ordered.groupValues[3])
        out.setSpan(ListIndent(indentPx), lineStart, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        i += 1
        continue
      }

      if (line.isBlank()) { pendingPara = true; i += 1; continue }

      // 普通正文行：段间用 8dp gap，段内单 \n
      paraGap()
      inline(context, palette, out, line)
      out.append("\n")
      i += 1
    }
    return out.trimEnd()
  }

  private fun dp(context: Context, v: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, context.resources.displayMetrics).toInt()

  /** 显示宽度：全角算 2，用于表格等宽对齐。 */
  private fun displayWidth(s: String): Int =
    s.sumOf { if (it.code in 0x2E80..0xFFFF || it.code in 0x1F300..0x1FAFF) 2 else 1 }

  private fun padCell(s: String, width: Int): String = s + " ".repeat((width - displayWidth(s)).coerceAtLeast(0))

  /** 行内语法：粗体、行内码、链接、图片。 */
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
          out.setSpan(TypefaceSpan("monospace"), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(BackgroundColorSpan(palette.current), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(ForegroundColorSpan(palette.clayText), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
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
