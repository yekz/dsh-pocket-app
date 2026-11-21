package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.style.BackgroundColorSpan
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.view.View

/**
 * 聊天正文与思考正文共用的最小 Markdown 渲染。
 *
 * 网页版靠 CopilotKit 的 markdown 管线，原生页没有现成依赖，也不许装新依赖，
 * 所以用 SpannableStringBuilder + span 自己画。支持：
 * - 代码围栏（```）：等宽 + 底色
 * - 标题（#）：加粗放大，前后留白
 * - 表格（| a | b |）：等宽列对齐，表头加粗
 * - 列表（- / * / + 与 1. 2.）：项目符号 + 缩进
 * - 行内：粗体、行内代码、链接、图片（只留说明文字）
 *
 * 间距策略：普通段落间保持紧凑（一个换行）；标题 / 表格 / 代码块这类结构块前后
 * 额外空一行，避免标题贴着正文、表格糊成一片。认不出的语法原样保留。
 */
object Markdown {

  fun render(context: Context, palette: Theme.Palette, text: String): CharSequence {
    val out = SpannableStringBuilder()
    val lines = text.replace("\r\n", "\n").split('\n')
    var i = 0
    var needGap = false // 遇到空行后置位：下一个块前留一个空行

    while (i < lines.size) {
      val line = lines[i]

      // 代码围栏
      if (line.trimStart().startsWith("```")) {
        val body = StringBuilder()
        i += 1
        while (i < lines.size && !lines[i].trimStart().startsWith("```")) {
          body.append(lines[i]).append('\n')
          i += 1
        }
        i += 1
        gap(out, strong = true)
        val start = out.length
        out.append(body.toString().trimEnd('\n'))
        out.setSpan(TypefaceSpan("monospace"), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(0.92f), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(BackgroundColorSpan(palette.current), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(ForegroundColorSpan(palette.ink), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        needGap = true
        continue
      }

      // 表格：连续以 | 开头的行，第二行若是分隔行则丢弃，按列宽等宽对齐
      if (line.trimStart().startsWith("|") && i + 1 < lines.size &&
        lines[i + 1].trimStart().startsWith("|")
      ) {
        val table = ArrayList<List<String>>()
        while (i < lines.size && lines[i].trimStart().startsWith("|")) {
          val raw = lines[i].trim().trim('|')
          if (!raw.matches(Regex("^[\\s:|-]+$"))) { // 跳过 |---|:--:| 分隔行
            table.add(raw.split('|').map { it.trim() })
          }
          i += 1
        }
        if (table.isNotEmpty()) {
          gap(out, strong = true)
          val cols = table.maxOf { it.size }
          val widths = IntArray(cols)
          for (row in table) for (k in row.indices) widths[k] = maxOf(widths[k], displayWidth(row[k]))
          for ((r, row) in table.withIndex()) {
            val start = out.length
            val cells = row.mapIndexed { k, c -> padCell(c, widths[k]) }
            out.append(cells.joinToString(" | "))
            out.setSpan(TypefaceSpan("monospace"), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            out.setSpan(RelativeSizeSpan(0.92f), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            if (r == 0) out.setSpan(StyleSpan(Typeface.BOLD), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            out.append("\n")
          }
          needGap = true
        }
        continue
      }

      // 标题
      val heading = Regex("^#{1,4}\\s+(.*)$").find(line.trimStart())
      if (heading != null) {
        gap(out, strong = true)
        val level = line.trimStart().takeWhile { it == '#' }.length
        val start = out.length
        out.append(heading.groupValues[1])
        out.setSpan(StyleSpan(Typeface.BOLD), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(when (level) { 1 -> 1.28f; 2 -> 1.18f; 3 -> 1.1f; else -> 1.05f }),
          start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        needGap = false // 标题后紧跟正文
        i += 1
        continue
      }

      // 无序列表：- / * / +（含缩进）
      val bullet = Regex("^(\\s*)[-*+]\\s+(.*)$").find(line)
      if (bullet != null) {
        gap(out, strong = needGap)
        val indent = bullet.groupValues[1]
        inline(context, palette, out, indent + "• " + bullet.groupValues[2])
        out.append("\n")
        needGap = false
        i += 1
        continue
      }

      // 有序列表：1. / 2.（含缩进）
      val ordered = Regex("^(\\s*)(\\d+)\\.\\s+(.*)$").find(line)
      if (ordered != null) {
        gap(out, strong = needGap)
        inline(context, palette, out, ordered.groupValues[1] + ordered.groupValues[2] + ". " + ordered.groupValues[3])
        out.append("\n")
        needGap = false
        i += 1
        continue
      }

      if (line.isBlank()) {
        needGap = true
        i += 1
        continue
      }

      // 普通段落：段间紧凑（一个换行），不额外空行
      gap(out, strong = false)
      inline(context, palette, out, line)
      out.append("\n")
      needGap = false
      i += 1
    }
    return out.trimEnd()
  }

  /** 块间分隔：strong=true 留一个空行（\n\n），false 只保证换到下一行（\n）。 */
  private fun gap(out: SpannableStringBuilder, strong: Boolean) {
    if (out.isEmpty()) return
    val s = out.toString()
    if (strong) {
      if (!s.endsWith("\n\n")) {
        if (s.endsWith("\n")) out.append('\n') else out.append("\n\n")
      }
    } else {
      if (!s.endsWith('\n')) out.append('\n')
    }
  }

  /** 显示宽度：中日韩全角字符算 2，其余算 1，用于表格等宽对齐。 */
  private fun displayWidth(s: String): Int =
    s.sumOf { if (it.code in 0x2E80..0xFFFF || it.code in 0x1F300..0x1FAFF) 2 else 1 }

  private fun padCell(s: String, width: Int): String =
    s + " ".repeat((width - displayWidth(s)).coerceAtLeast(0))

  /** 行内语法：粗体、行内代码、链接、图片（只留说明文字）。 */
  private fun inline(context: Context, palette: Theme.Palette, out: SpannableStringBuilder, line: String) {
    val pattern = Regex("\\*\\*(.+?)\\*\\*|`([^`]+)`|!\\[([^\\]]*)]\\(([^)]*)\\)|\\[([^\\]]+)]\\(([^)]*)\\)")
    var last = 0
    for (m in pattern.findAll(line)) {
      if (m.range.first > last) out.append(line.substring(last, m.range.first))
      when {
        m.groupValues[1].isNotEmpty() -> {
          val start = out.length
          out.append(m.groupValues[1])
          out.setSpan(StyleSpan(Typeface.BOLD), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        m.groupValues[2].isNotEmpty() -> {
          val start = out.length
          out.append(m.groupValues[2])
          out.setSpan(TypefaceSpan("monospace"), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(BackgroundColorSpan(palette.current), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(ForegroundColorSpan(palette.clayText), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        m.groupValues[3].isNotEmpty() || m.groupValues[4].isNotEmpty() -> {
          val alt = m.groupValues[3].ifEmpty { "图片" }
          val start = out.length
          out.append("[" + alt + "]")
          out.setSpan(ForegroundColorSpan(palette.muted), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        else -> {
          val label = m.groupValues[5]
          val url = m.groupValues[6]
          val start = out.length
          out.append(label)
          out.setSpan(ForegroundColorSpan(palette.clayText), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(object : ClickableSpan() {
            override fun onClick(widget: View) { /* 链接视觉保留，跳转由调用方处理 */ }
            override fun updateDrawState(ds: TextPaint) {
              ds.color = palette.clayText
              ds.isUnderlineText = true
            }
          }, start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          if (url.isNotEmpty()) Unit
        }
      }
      last = m.range.last + 1
    }
    if (last < line.length) out.append(line.substring(last))
  }
}
