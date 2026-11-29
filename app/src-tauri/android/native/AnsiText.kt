package com.yekz.dshpocket.native

import android.graphics.Color
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.text.style.UnderlineSpan

/**
 * 终端转义序列渲染：把 SGR 序列落成正文颜色，其余控制序列丢掉。
 *
 * 终端工具把 PTY 的原始字节回给聊天页：构建日志带 `ESC[1m ESC[32m` 这类序列，
 * 当普通文字画出来就是满屏 `[1m[32m`。这里按终端的读法走一遍：
 * SGR 改当前画笔，正文只留可见字符，颜色用 span 落到对应字上。
 *
 * 颜色按主题分两套：纸色上用深一档，夜色上用亮一档，都保证在卡片底上能读。
 * 基本色 30-37 / 90-97 走主题表；38;5;n 与 38;2;r;g;b 是宿主自己指定的颜色，按原值画。
 */
internal object AnsiText {

  private const val ESC = '\u001b'

  /** 一段文字的画笔：前景、背景、粗体、斜体、下划线。 */
  private data class Style(
    val fg: Int? = null,
    val bg: Int? = null,
    val bold: Boolean = false,
    val italic: Boolean = false,
    val underline: Boolean = false,
  ) {
    val plain: Boolean get() = fg == null && bg == null && !bold && !italic && !underline
  }

  /** 有没有转义序列：没有就交给 JSON 高亮或原文，不走这条慢路。 */
  fun hasEscape(raw: String): Boolean = raw.indexOf(ESC) >= 0

  /** 原文 → 带颜色的文本。换色只改后续字符，已画好的段不受影响。 */
  fun render(raw: String, dark: Boolean): CharSequence {
    val table = if (dark) DARK else LIGHT
    val text = SpannableStringBuilder()
    var style = Style()
    var runStart = 0
    var i = 0
    val n = raw.length

    fun flush(end: Int) {
      if (end > runStart && !style.plain) {
        style.fg?.let { text.setSpan(ForegroundColorSpan(it), runStart, end, SPAN) }
        style.bg?.let { text.setSpan(BackgroundColorSpan(it), runStart, end, SPAN) }
        if (style.bold || style.italic) {
          val flags = (if (style.bold) Typeface.BOLD else 0) or
            (if (style.italic) Typeface.ITALIC else 0)
          text.setSpan(StyleSpan(flags), runStart, end, SPAN)
        }
        if (style.underline) text.setSpan(UnderlineSpan(), runStart, end, SPAN)
      }
      runStart = end
    }

    while (i < n) {
      val c = raw[i]
      if (c != ESC) {
        text.append(c)
        i += 1
        continue
      }
      // 转义序列：CSI 与 OSC 各自找结尾，其余两字节序列整段吞掉。
      if (i + 1 >= n) break
      when (raw[i + 1]) {
        '[' -> {
          var j = i + 2
          while (j < n && raw[j] in '0'..'?') j += 1
          while (j < n && raw[j] in ' '..'/') j += 1
          if (j >= n) return text.also { flush(it.length) }
          if (raw[j] == 'm') {
            flush(text.length)
            style = applySgr(raw.substring(i + 2, j), style, table)
          }
          i = j + 1
        }
        ']' -> {
          var j = i + 2
          while (j < n) {
            if (raw[j] == '\u0007') { j += 1; break }
            if (raw[j] == ESC && j + 1 < n && raw[j + 1] == '\\') { j += 2; break }
            j += 1
          }
          i = j
        }
        else -> i += 2
      }
    }
    flush(text.length)
    return text
  }

  /** SGR 参数 → 新画笔。空参数等于复位，`ESC[m` 与 `ESC[0m` 同义。 */
  private fun applySgr(params: String, current: Style, table: IntArray): Style {
    val codes = params.split(';').map { it.trim() }
    if (codes.size == 1 && codes[0].isEmpty()) return Style()
    var style = current
    var k = 0
    while (k < codes.size) {
      // 前导零按整数解析：样本里出现过 01;33，那是粗体黄字，不是代码 1 与 33 两个字面量。
      val code = codes[k].toIntOrNull() ?: 0
      when {
        code == 0 -> style = Style()
        code == 1 -> style = style.copy(bold = true)
        // 2 是变暗：纸面上没有更淡又够读的一档，按常规画，不把字压到看不清。
        code == 3 -> style = style.copy(italic = true)
        code == 4 -> style = style.copy(underline = true)
        code == 22 -> style = style.copy(bold = false)
        code == 23 -> style = style.copy(italic = false)
        code == 24 -> style = style.copy(underline = false)
        code == 39 -> style = style.copy(fg = null)
        code == 49 -> style = style.copy(bg = null)
        code in 30..37 -> style = style.copy(fg = table[code - 30])
        code in 90..97 -> style = style.copy(fg = table[8 + code - 90])
        code in 40..47 -> style = style.copy(bg = table[code - 40])
        code in 100..107 -> style = style.copy(bg = table[8 + code - 100])
        code == 38 || code == 48 -> {
          val (color, used) = extended(codes, k + 1, table)
          if (color != null) style = if (code == 38) style.copy(fg = color) else style.copy(bg = color)
          k += used
        }
      }
      k += 1
    }
    return style
  }

  /** 38/48 的扩展段：`5;n` 是 256 色，`2;r;g;b` 是真彩。返回颜色与吃掉的参数个数。 */
  private fun extended(codes: List<String>, start: Int, table: IntArray): Pair<Int?, Int> {
    val kind = codes.getOrNull(start)?.toIntOrNull() ?: return null to 0
    return when (kind) {
      5 -> {
        val index = codes.getOrNull(start + 1)?.toIntOrNull() ?: return null to 1
        xterm(index, table) to 2
      }
      2 -> {
        val r = codes.getOrNull(start + 1)?.toIntOrNull()
        val g = codes.getOrNull(start + 2)?.toIntOrNull()
        val b = codes.getOrNull(start + 3)?.toIntOrNull()
        if (r == null || g == null || b == null) return null to 4
        Color.rgb(r.coerceIn(0, 255), g.coerceIn(0, 255), b.coerceIn(0, 255)) to 4
      }
      else -> null to 1
    }
  }

  /** xterm 256 色：前 16 个用主题表，6×6×6 立方与 24 级灰阶按标准公式算。 */
  private fun xterm(value: Int, table: IntArray): Int {
    val index = value.coerceIn(0, 255)
    if (index < 16) return table[index]
    if (index < 232) {
      val i = index - 16
      return Color.rgb(CUBE[i / 36], CUBE[(i % 36) / 6], CUBE[i % 6])
    }
    val level = 8 + (index - 232) * 10
    return Color.rgb(level, level, level)
  }

  private val SPAN = Spanned.SPAN_EXCLUSIVE_EXCLUSIVE

  /** 256 色立方每通道的六档取值。 */
  private val CUBE = intArrayOf(0, 95, 135, 175, 215, 255)

  /** 纸色主题：终端基本色压深一档，卡片底上够读。 */
  private val LIGHT = intArrayOf(
    Color.rgb(0x1C, 0x1C, 0x1B), // 黑
    Color.rgb(0xC0, 0x39, 0x2B), // 红
    Color.rgb(0x2E, 0x7D, 0x32), // 绿
    Color.rgb(0x8A, 0x6D, 0x00), // 黄
    Color.rgb(0x1F, 0x5F, 0xAF), // 蓝
    Color.rgb(0x8E, 0x44, 0xAD), // 品红
    Color.rgb(0x0E, 0x74, 0x90), // 青
    Color.rgb(0x6B, 0x6B, 0x6B), // 白
    Color.rgb(0x55, 0x55, 0x55), // 亮黑
    Color.rgb(0xD9, 0x3D, 0x2B), // 亮红
    Color.rgb(0x39, 0xA8, 0x45), // 亮绿
    Color.rgb(0xA8, 0x7F, 0x00), // 亮黄
    Color.rgb(0x3B, 0x82, 0xF6), // 亮蓝
    Color.rgb(0x9B, 0x59, 0xD0), // 亮品红
    Color.rgb(0x0E, 0xA5, 0xE9), // 亮青
    Color.rgb(0x9A, 0x9A, 0x9A), // 亮白
  )

  /** 夜色主题：同一组色号提亮，深底上不糊成一片。 */
  private val DARK = intArrayOf(
    Color.rgb(0xD6, 0xD6, 0xD6),
    Color.rgb(0xEF, 0x6C, 0x60),
    Color.rgb(0x6B, 0xC7, 0x73),
    Color.rgb(0xE0, 0xC0, 0x60),
    Color.rgb(0x74, 0xA9, 0xF2),
    Color.rgb(0xC5, 0x92, 0xE8),
    Color.rgb(0x56, 0xC8, 0xE0),
    Color.rgb(0xC7, 0xC7, 0xC7),
    Color.rgb(0x9A, 0x9A, 0x9A),
    Color.rgb(0xFF, 0x8A, 0x7D),
    Color.rgb(0x8A, 0xD9, 0x8F),
    Color.rgb(0xF2, 0xD6, 0x7A),
    Color.rgb(0x93, 0xBE, 0xFF),
    Color.rgb(0xDC, 0xAE, 0xFF),
    Color.rgb(0x7A, 0xDD, 0xF0),
    Color.rgb(0xE6, 0xE6, 0xE6),
  )
}
