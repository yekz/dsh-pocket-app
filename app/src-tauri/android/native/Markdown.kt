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
 * 聊天正文的最小 Markdown 渲染。
 *
 * 网页版靠 CopilotKit 的 markdown 管线，原生页没有现成依赖，也不许装新依赖，
 * 所以只认模型最常吐的几种：代码围栏、标题、列表、粗体、行内代码、链接、表格。
 * 认不出的语法原样保留，宁可显示得多，也不吃掉内容。
 */
object Markdown {

  fun render(context: Context, palette: Theme.Palette, text: String): CharSequence {
    val out = SpannableStringBuilder()
    val lines = text.replace("\r\n", "\n").split('\n')
    var i = 0
    var first = true
    while (i < lines.size) {
      val line = lines[i]
      if (line.trimStart().startsWith("```")) {
        val body = StringBuilder()
        i += 1
        while (i < lines.size && !lines[i].trimStart().startsWith("```")) {
          body.append(lines[i]).append('\n')
          i += 1
        }
        i += 1
        val start = out.length
        out.append(body.toString().trimEnd('\n'))
        out.setSpan(TypefaceSpan("monospace"), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(0.92f), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(BackgroundColorSpan(palette.current), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        // 正文基色改成 ink 后，代码块要自己定前景色，否则会被 current 底色吃掉。
        out.setSpan(ForegroundColorSpan(palette.ink), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        first = false
        continue
      }
      // 表格分隔行（|---|:--:|）只是排版噪声，丢掉。
      if (line.trim().matches(Regex("^\\|?[\\s:|-]+\\|?$")) && line.contains('-')) {
        i += 1
        continue
      }
      if (line.trimStart().startsWith("|")) {
        val cells = line.trim().trim('|').split('|').map { it.trim() }
        val start = out.length
        out.append(cells.joinToString("   "))
        out.setSpan(ForegroundColorSpan(palette.ink2), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        first = false
        i += 1
        continue
      }
      val heading = Regex("^#{1,4}\\s+(.*)$").find(line.trimStart())
      if (heading != null) {
        if (!first) out.append("\n")
        val start = out.length
        out.append(heading.groupValues[1])
        out.setSpan(StyleSpan(Typeface.BOLD), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(RelativeSizeSpan(1.12f), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append("\n")
        first = false
        i += 1
        continue
      }
      val bullet = Regex("^(\\s*)[-*+]\\s+(.*)$").find(line)
      if (bullet != null) {
        val indent = bullet.groupValues[1]
        inline(context, palette, out, indent + "• " + bullet.groupValues[2])
        out.append("\n")
        first = false
        i += 1
        continue
      }
      if (line.isBlank()) {
        // 段间空行不再额外插入换行：非空行结尾已经有一个 \n，再加就出现两行空白。
        // 只标记下一段开始，让段落间保持一个紧凑的间距。
        first = true
        i += 1
        continue
      }
      inline(context, palette, out, line)
      out.append("\n")
      first = false
      i += 1
    }
    return out.trimEnd()
  }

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
          // 图片不联网加载：留说明文字，用户点开原图另有入口。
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
            override fun onClick(widget: View) {
              // 链接交给浏览器由调用方决定；这里只保留下划线视觉，不吞点击。
            }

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
