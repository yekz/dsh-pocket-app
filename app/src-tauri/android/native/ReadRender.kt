package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.ReplacementSpan
import android.text.style.TypefaceSpan
import android.view.View
import com.yekz.dshpocket.native.Theme.Palette
import java.util.Locale

/**
 * 读取工具的专用代码卡：只画读到的那一段内容，不画原始入参与结果信封。
 *
 * 输入是 dsh-tool-fs 的 <path>/<type>/<content> 信封，正文每行以「行号: 」开头。
 * 结果太长时只留头尾各 4 行，中间用一行中文说明省了多少行，和网页版 ReadBlock 一致。
 * 上色复用 JsonHighlight / CodeHighlight，不另起一套配色。
 */
object ReadRender {

  /** 行号列：右对齐的数字 + 一条竖线，宽度固定，不靠空格凑列。 */
  private class LineNumberSpan(
    private val label: String, private val color: Int, private val lineColor: Int,
    private val widthPx: Float, private val padPx: Float,
  ) : ReplacementSpan() {
    override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int =
      widthPx.toInt()

    override fun draw(
      canvas: Canvas, text: CharSequence, start: Int, end: Int,
      x: Float, top: Int, y: Int, bottom: Int, paint: Paint,
    ) {
      val old = paint.color
      paint.color = color
      canvas.drawText(label, x + widthPx - padPx - paint.measureText(label), y.toFloat(), paint)
      paint.color = lineColor
      val ruleX = x + widthPx - padPx / 2f
      canvas.drawLine(ruleX, top.toFloat(), ruleX, bottom.toFloat(), paint)
      paint.color = old
    }
  }

  data class Line(val number: Int, val text: String)
  data class Parsed(val path: String, val lang: String, val lines: List<Line>)

  private const val SHOW_LINES = 8
  private const val HEAD_LINES = 4
  private const val TAIL_LINES = 4
  private const val MAX_LINES = 2000

  private val PATH_RE = Regex("<path>([\\s\\S]*?)</path>")
  private val CONTENT_RE = Regex("<content>([\\s\\S]*?)</content>")
  private val LINE_RE = Regex("^(\\d+): ?(.*)$")

  /** 认出读取结果，并抽出路径与带行号的内容；非读取信封返回 null 走通用 IO。 */
  fun parse(output: String): Parsed? {
    val path = PATH_RE.find(output)?.groupValues?.get(1)?.trim().takeUnless { it.isNullOrEmpty() } ?: return null
    if (!output.contains("<type>file</type>")) return null
    val body = CONTENT_RE.find(output)?.groupValues?.get(1) ?: return null
    val lines = ArrayList<Line>()
    for (raw in body.lineSequence()) {
      val m = LINE_RE.matchEntire(raw) ?: continue
      val number = m.groupValues[1].toIntOrNull() ?: continue
      lines.add(Line(number, m.groupValues[2]))
      if (lines.size >= MAX_LINES) break
    }
    if (lines.isEmpty()) return null
    return Parsed(path, langFromPath(path), lines)
  }

  /** 只按扩展名取已知语言标签；认不出就按纯文本，不猜语法。 */
  private fun langFromPath(path: String): String {
    val name = path.substringAfterLast('/').substringAfterLast('\\')
    val ext = name.substringAfterLast('.').lowercase(Locale.ROOT)
    return when (ext) {
      "json" -> "json"
      "ts", "tsx", "js", "jsx", "mjs", "cjs" -> "typescript"
      "py" -> "python"
      "go" -> "go"
      "rs" -> "rust"
      "sh", "bash", "zsh" -> "bash"
      else -> "text"
    }
  }

  /**
   * 头部一行「语言  路径」，下面按行号渲染，中间折叠段只留一行说明。
   * [onPath] 非空时给头部路径挂可点击 span，点了交给聊天页打开预览页；
   * 路径是唯一入口，正文行号仍保持纯文本，避免误触。
   */
  fun render(context: Context, palette: Palette, parsed: Parsed, onPath: ((String) -> Unit)? = null): CharSequence {
    val out = SpannableStringBuilder()
    muted(out, palette, parsed.lang + "  ")
    if (onPath != null) {
      val start = out.length
      out.append(parsed.path)
      out.setSpan(object : ClickableSpan() {
        override fun onClick(widget: View) { onPath(parsed.path) }
      }, start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    } else {
      out.append(parsed.path)
    }
    out.append('\n')
    val total = parsed.lines.size
    val collapsed = total > SHOW_LINES
    for (index in parsed.lines.indices) {
      if (collapsed && index == HEAD_LINES) {
        muted(out, palette, GeneratedStrings.t("… 其余 ") + (total - HEAD_LINES - TAIL_LINES) + GeneratedStrings.t(" 行\n"))
        continue
      }
      if (collapsed && index >= HEAD_LINES && index < total - TAIL_LINES) continue
      val line = parsed.lines[index]
      val numStart = out.length
      out.append(' ')
      out.setSpan(
        LineNumberSpan(line.number.toString(), palette.muted, palette.lineStrong,
          Theme.dp(context, 34f).toFloat(), Theme.dp(context, 4f).toFloat()),
        numStart, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
      )
      val body: CharSequence = when (parsed.lang) {
        "json" -> JsonHighlight.render(context, palette, line.text)
        "text" -> line.text
        else -> CodeHighlight.render(context, palette, line.text, parsed.lang)
      }
      out.append(body)
      out.append('\n')
    }
    out.setSpan(FaceSpan(Theme.Face.MONO), 0, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return out
  }

  private fun muted(out: SpannableStringBuilder, palette: Palette, text: String) {
    val start = out.length
    out.append(text)
    out.setSpan(ForegroundColorSpan(palette.muted), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
  }
}
