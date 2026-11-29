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
 * 终端转义序列渲染：把 PTY 原始字节按终端的读法画成带颜色的正文。
 *
 * 聊天卡拿到的是一段字节流：颜色靠 SGR，进度条靠 `\r` 回行首后重写，清行靠 `ESC[K`。
 * 只剥序列不重放这些动作，用户看到的是每一版进度叠在一起、外加满屏 `[1m[32m`。
 * 这里先落一块字符网格（行、列、光标），把回行首、清行、上移这类动作在网格上走一遍，
 * 再把结果按颜色切成 span —— 和终端屏幕上剩下的东西一致。
 *
 * 颜色按主题分两套：纸色一档深，夜色一档亮。基本色走主题表；
 * 38;5;n 与 38;2;r;g;b 是宿主指定的颜色，按原值画。变暗（SGR 2）往块底色混，不另设灰阶。
 */
internal object AnsiText {

  private const val ESC = '\u001b'
  /** 网格行数上限：循环刷屏的输出不会把整段历史撑进内存，超出丢最上面的行。 */
  private const val MAX_ROWS = 2000
  /** 单行字符上限：正常输出远低于此，超出只丢尾部，不换行重排。 */
  private const val MAX_COLS = 4000

  private val SPAN = Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
  private val CUBE = intArrayOf(0, 95, 135, 175, 215, 255)

  /** 一段文字的画笔：前景、背景、粗体、斜体、下划线、变暗。 */
  private data class Style(
    val fg: Int? = null,
    val bg: Int? = null,
    val bold: Boolean = false,
    val italic: Boolean = false,
    val underline: Boolean = false,
    val dim: Boolean = false,
  ) {
    val plain: Boolean get() = fg == null && bg == null && !bold && !italic && !underline && !dim
  }

  /** 网格里的一格：字符加画法。被覆盖的格子直接换掉，不叠两层。 */
  private data class Cell(val ch: Char, val style: Style)

  /** 有没有转义序列：没有就走 JSON 高亮或原文，不绕网格。 */
  fun hasEscape(raw: String): Boolean = raw.indexOf(ESC) >= 0

  /**
   * 原文 → 带颜色的文本。
   * [ink] 是正文默认色，[base] 是这一段所在的底色：只给变暗用，两个都透明时变暗按原色画。
   */
  fun render(
    raw: String,
    dark: Boolean,
    ink: Int = Color.TRANSPARENT,
    base: Int = Color.TRANSPARENT,
  ): CharSequence {
    val table = if (dark) DARK else LIGHT
    val screen = Screen()
    var style = Style()
    var i = 0
    val n = raw.length

    /** CSI 序列：参数与结尾字节都在这里分派，返回下一个待读位置。 */
    fun csi(from: Int): Int {
      var j = from
      while (j < n && raw[j] in '0'..'?') j += 1
      val params = raw.substring(from, j)
      while (j < n && raw[j] in ' '..'/') j += 1
      if (j >= n) return n
      val final = raw[j]
      // 私有模式（`?25h` 这类）带问号前缀，取参数时去掉它。
      val body = params.removePrefix("?")
      when (final) {
        'm' -> style = applySgr(body, style, table)
        // 清行 / 清屏：进度条靠它把上一版擦掉，擦完只留最后写的一版。
        // 清行 / 清屏的参数是模式号（0/1/2），不是步数，不能套 countOf。
        'K' -> screen.eraseLine(argsOf(body).firstOrNull() ?: 0)
        'J' -> screen.eraseScreen(argsOf(body).firstOrNull() ?: 0)
        'A' -> screen.moveUp(countOf(body))
        'B' -> screen.moveDown(countOf(body))
        'C' -> screen.moveRight(countOf(body))
        'D' -> screen.moveLeft(countOf(body))
        'E' -> { screen.moveDown(countOf(body)); screen.col = 0 }
        'F' -> { screen.moveUp(countOf(body)); screen.col = 0 }
        'G' -> screen.col = (countOf(body) - 1).coerceAtLeast(0)
        'd' -> screen.moveTo(countOf(body) - 1, screen.col)
        'H', 'f' -> {
          // 行列都是 1 起算，缺省或 0 当 1。
          val args = argsOf(body)
          val rowArg = args.getOrNull(0) ?: 0
          val colArg = args.getOrNull(1) ?: 0
          screen.moveTo((if (rowArg > 0) rowArg else 1) - 1, (if (colArg > 0) colArg else 1) - 1)
        }
      }
      return j + 1
    }

    /** OSC 序列（窗口标题一类）：到 BEL 或 ST 为止，整段不进正文。 */
    fun osc(from: Int): Int {
      var j = from
      while (j < n) {
        if (raw[j] == '\u0007') return j + 1
        if (raw[j] == ESC && j + 1 < n && raw[j + 1] == '\\') return j + 2
        j += 1
      }
      return n
    }

    while (i < n) {
      val c = raw[i]
      when {
        c == ESC -> {
          if (i + 1 >= n) break
          i = when (raw[i + 1]) {
            '[' -> csi(i + 2)
            ']' -> osc(i + 2)
            else -> i + 2
          }
        }
        // 回车把光标送回行首：后面的字覆盖这一行，这就是进度条只剩最后一版的原因。
        c == '\r' -> { screen.col = 0; i += 1 }
        c == '\n' -> { screen.newline(); i += 1 }
        c == '\b' -> { if (screen.col > 0) screen.col -= 1; i += 1 }
        c == '\t' -> { screen.col = ((screen.col / 8) + 1) * 8; i += 1 }
        c < ' ' -> i += 1
        else -> { screen.put(c, style); i += 1 }
      }
    }
    return screen.toText(ink, base)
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
        code == 2 -> style = style.copy(dim = true)
        code == 3 -> style = style.copy(italic = true)
        code == 4 -> style = style.copy(underline = true)
        code == 22 -> style = style.copy(bold = false, dim = false)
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

  /** CSI 的数字参数；缺省与 0 都当 0，交调用点按各自语义兜底。 */
  private fun argsOf(params: String): List<Int> =
    if (params.isEmpty()) emptyList() else params.split(';').map { it.toIntOrNull() ?: 0 }

  /** 带方向的参数：缺省与 0 都按 1 步算。 */
  private fun countOf(params: String): Int {
    val first = argsOf(params).firstOrNull() ?: 0
    return if (first <= 0) 1 else first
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

  /** 变暗：往块底色混，保持在同一色相上，不换一种灰。底色不明时按原色画。 */
  private fun blend(color: Int, base: Int, amount: Float): Int {
    if (Color.alpha(base) == 0) return color
    val a = amount.coerceIn(0f, 1f)
    fun mix(c: Int, b: Int): Int = (c + (b - c) * a).toInt().coerceIn(0, 255)
    return Color.rgb(
      mix(Color.red(color), Color.red(base)),
      mix(Color.green(color), Color.green(base)),
      mix(Color.blue(color), Color.blue(base)),
    )
  }

  /**
   * 字符网格：行、列、光标按终端语义走一遍，最后转成带 span 的文本。
   * 只保留屏幕上最终看到的字符——被 `\r` 与清行盖掉的内容不会出现在结果里。
   */
  private class Screen {
    private val rows = ArrayList<ArrayList<Cell>>()
    var col = 0
      set(value) { field = value.coerceIn(0, MAX_COLS) }
    private var row = 0

    init { rows.add(ArrayList()) }

    /** 取当前行；光标下移越过末尾时补空行。 */
    private fun line(): ArrayList<Cell> {
      while (rows.size <= row) rows.add(ArrayList())
      return rows[row]
    }

    fun put(ch: Char, style: Style) {
      if (col >= MAX_COLS) return
      val line = line()
      while (line.size < col) line.add(Cell(' ', Style()))
      if (col < line.size) line[col] = Cell(ch, style) else line.add(Cell(ch, style))
      col += 1
    }

    fun newline() {
      row += 1
      col = 0
      line()
      scroll()
    }

    fun moveUp(count: Int) { row = (row - count).coerceAtLeast(0) }

    fun moveDown(count: Int) {
      row += count
      line()
      scroll()
    }

    fun moveRight(count: Int) { col += count }

    fun moveLeft(count: Int) { col = (col - count).coerceAtLeast(0) }

    fun moveTo(targetRow: Int, targetCol: Int) {
      row = targetRow.coerceAtLeast(0)
      line()
      scroll()
      col = targetCol
    }

    /** 清行：0 光标到行尾、1 行首到光标、2 整行。 */
    fun eraseLine(mode: Int) {
      val line = line()
      when (mode) {
        0 -> if (col < line.size) {
          while (line.size > col) line.removeAt(line.size - 1)
        }
        1 -> for (k in 0..minOf(col, line.size - 1)) line[k] = Cell(' ', Style())
        2 -> line.clear()
      }
    }

    /** 清屏：0 光标到屏尾、1 屏首到光标、2 整屏。 */
    fun eraseScreen(mode: Int) {
      when (mode) {
        0 -> {
          eraseLine(0)
          while (rows.size > row + 1) rows.removeAt(rows.size - 1)
        }
        1 -> {
          eraseLine(1)
          for (k in 0 until row.coerceAtMost(rows.size)) rows[k].clear()
        }
        2 -> {
          rows.clear()
          rows.add(ArrayList())
          row = 0
          col = 0
        }
      }
    }

    /** 行数超上限时丢最上面的行，光标跟着上移，保持指向同一行内容。 */
    private fun scroll() {
      while (rows.size > MAX_ROWS) {
        rows.removeAt(0)
        row = (row - 1).coerceAtLeast(0)
      }
    }

    /**
     * 网格 → 文本：行尾空格只在没有底色时剪掉，避免右侧拖出一片空块；
     * 连续同画法的字合并成一段，span 数量按颜色段算，不按字符算。
     */
    fun toText(ink: Int, base: Int): CharSequence {
      while (rows.size > 1 && rows.last().all { it.ch == ' ' && it.style.bg == null }) {
        rows.removeAt(rows.size - 1)
      }
      val out = SpannableStringBuilder()
      rows.forEachIndexed { index, line ->
        if (index > 0) out.append('\n')
        var end = line.size
        while (end > 0) {
          val cell = line[end - 1]
          if (cell.ch != ' ' || cell.style.bg != null) break
          end -= 1
        }
        var runStart = out.length
        var runStyle: Style? = null
        for (k in 0 until end) {
          val cell = line[k]
          if (cell.style != runStyle) {
            if (runStyle != null) paint(out, runStart, out.length, runStyle, ink, base)
            runStart = out.length
            runStyle = cell.style
          }
          out.append(cell.ch)
        }
        if (runStyle != null) paint(out, runStart, out.length, runStyle, ink, base)
      }
      return out
    }

    /** 一段同画法的字 → span。变暗在这一步混合，不然要另开一套灰阶。 */
    private fun paint(
      out: SpannableStringBuilder,
      start: Int,
      end: Int,
      style: Style,
      ink: Int,
      base: Int,
    ) {
      if (end <= start) return
      val raw = style.fg ?: if (style.dim) ink else null
      if (raw != null && raw != Color.TRANSPARENT) {
        out.setSpan(ForegroundColorSpan(if (style.dim) blend(raw, base, 0.55f) else raw),
          start, end, SPAN)
      }
      style.bg?.let { out.setSpan(BackgroundColorSpan(it), start, end, SPAN) }
      if (style.bold || style.italic) {
        val flags = (if (style.bold) Typeface.BOLD else 0) or
          (if (style.italic) Typeface.ITALIC else 0)
        out.setSpan(StyleSpan(flags), start, end, SPAN)
      }
      if (style.underline) out.setSpan(UnderlineSpan(), start, end, SPAN)
    }
  }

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
