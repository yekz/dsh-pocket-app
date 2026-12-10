package com.yekz.dshpocket.native

import android.content.Context
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.TypefaceSpan
import org.json.JSONArray
import org.json.JSONObject

/**
 * 工具调用「输入 / 输出」区块的 JSON 语法高亮。
 *
 * 网页版靠 CSS 类名上色，原生页没有 DOM，只能把文本切段后挂 ForegroundColorSpan，
 * 与 Markdown.kt 同一套组装方式。颜色一律从 Theme.Palette 取，不写死色值：
 * 浅色 / 深色切换时这里不用改。
 *
 * 两个入口分工：
 * - [render]：调用方已经确认这是 JSON（工具参数原文），无条件尝试解析 + 重排。
 * - [renderAuto]：调用方不知道内容是什么（工具结果可能是 Markdown、日志、纯代码），
 *   先用 [looksLikeJson] 判定，不像 JSON 就原样返回，避免把 Markdown 当 JSON 重排。
 *
 * 解析失败（流式半截、被截断、根本不是 JSON）不抛错：只按 token 上色，不缩进重排。
 * context 与 Markdown.render 同形，接线方可以统一调用；当前渲染不取尺寸也不取资源。
 */
object JsonHighlight {

  /**
   * 上色与重排的字符上限。
   *
   * 超长工具参数（整份文件内容、大段日志）在主线程上切段会上千次 setSpan，
   * 真机上表现为聊天页卡住。超过这个长度只处理前一段，末尾写明截断。
   */
  const val MAX_HIGHLIGHT_CHARS = 20000

  /** 重排缩进宽度：2 空格，与网页版 <pre> 里的缩进一致。 */
  const val INDENT_SPACES = 2

  /** 超长截断的尾部标记，中文写明原因，不让用户以为是原文结尾。 */
  private val TRUNCATED_MARK get() = GeneratedStrings.t("…（已截断）")

  /**
   * 把文本渲染成带语法高亮的 JSON。
   *
   * 能解析成合法 JSON 时按 [INDENT_SPACES] 缩进重排；解析不了就原样上色。
   *
   * @param raw 原始参数文本（可能是不完整 JSON、空串、或流式过程中的半截）
   */
  fun render(context: Context, palette: Theme.Palette, raw: String): CharSequence =
    renderJson(palette, raw)

  /**
   * 先判定再决定：像 JSON 才上 JSON 高亮，否则原样返回纯文本。
   *
   * 工具结果什么格式都有：JSON 对象、Markdown、shell 输出、一段代码。
   * 判定只看首字符（[looksLikeJson]），解析成功才重排；解析失败仍按 token 上色，
   * 因为流式过程中半截 JSON 每一帧都在变，等它变完整再上色等于整段闪烁。
   */
  fun renderAuto(context: Context, palette: Theme.Palette, raw: String): CharSequence {
    if (!looksLikeJson(raw)) return plain(palette, raw)
    return renderJson(palette, raw)
  }

  /**
   * 这段文本像不像 JSON：去掉首尾空白后以 { 或 [ 开头。
   *
   * 只看开头字符，不看能否解析：半截 JSON 也是 JSON，只是还没写完。
   * 纯文本、Markdown、日志、shell 命令都不以这两个字符开头，因此不会被误判。
   */
  fun looksLikeJson(raw: String): Boolean {
    val s = raw.trim()
    if (s.isEmpty()) return false
    val head = s[0]
    return head == '{' || head == '['
  }

  /**
   * 把 JSON 压成一行，去掉字符串外的全部空白，超长截断加省略号。
   *
   * 字符串里的空格是内容，不能动，所以按字符扫而不是用正则整体替换空白。
   * 返回长度不超过 [maxChars]（含省略号）。
   */
  fun oneLine(raw: String, maxChars: Int = 120): String {
    val flat = flatten(raw)
    if (flat.length <= maxChars) return flat
    if (maxChars <= 1) return "…"
    return flat.substring(0, maxChars - 1).trimEnd() + "…"
  }

  /**
   * 上色主体：按 token 扫一遍，每段落一个 ForegroundColorSpan，最后整体套 monospace。
   *
   * 键名与字符串值的区分靠「字符串后面第一个非空白字符是不是冒号」，
   * 这样不用真的解析也能给半截 JSON 上色。
   */
  private fun renderJson(palette: Theme.Palette, raw: String): CharSequence {
    val body = capped(raw)
    val formatted = pretty(body)
    val out = highlight(palette, formatted ?: body)
    if (raw.length > MAX_HIGHLIGHT_CHARS) {
      val start = out.length
      out.append("\n" + TRUNCATED_MARK)
      out.setSpan(ForegroundColorSpan(palette.muted), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    // 整体等宽：JSON 靠缩进对齐，比例字体会把层级看乱。
    out.setSpan(FaceSpan(Theme.Face.MONO), 0, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return out
  }

  /**
   * 用 org.json 重排成 2 空格缩进。
   *
   * org.json 的 toString(n) 保持插入顺序（底层是 LinkedHashMap），所以键序与原文一致。
   * 解析不了返回 null，由调用方退回不重排：流式半截在这里抛 JSONException 是常态。
   */
  private fun pretty(raw: String): String? {
    val s = raw.trim()
    if (s.isEmpty()) return null
    return try {
      when (s[0]) {
        '{' -> JSONObject(s).toString(INDENT_SPACES)
        '[' -> JSONArray(s).toString(INDENT_SPACES)
        else -> null
      }
    } catch (e: Throwable) {
      null
    }
  }

  /**
   * token 到调色板字段的映射。
   *
   * 键名用 clayText：与 Markdown 的行内代码、链接同色，读起来是「标签」。
   * 字符串值用 lan（绿），数字用 blue（蓝），true / false / null 用 clayDeep。
   * 三色分开，扫一眼就能分出值的类型。标点退到 muted，让括号不抢视线。
   * 空白与兜底字符不挂 span，颜色交给调用方设置的正文色。
   */
  private fun highlight(palette: Theme.Palette, text: String): SpannableStringBuilder {
    val out = SpannableStringBuilder()
    var i = 0
    while (i < text.length) {
      val c = text[i]
      when {
        c == '"' -> {
          val end = stringEnd(text, i)
          // 字符串后面第一个非空白是冒号，说明它是键名。
          val color = if (nextSignificant(text, end) == ':') palette.clayText else palette.lan
          val start = out.length
          out.append(text, i, end)
          out.setSpan(ForegroundColorSpan(color), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          i = end
        }
        isNumberStart(text, i) -> {
          var j = i + 1
          while (j < text.length && isNumberPart(text[j])) j += 1
          val start = out.length
          out.append(text, i, j)
          out.setSpan(ForegroundColorSpan(palette.blue), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          i = j
        }
        c.isLetter() -> {
          var j = i + 1
          while (j < text.length && (text[j].isLetterOrDigit() || text[j] == '_')) j += 1
          val word = text.substring(i, j)
          val color = if (word == "true" || word == "false" || word == "null") palette.clayDeep else palette.ink2
          val start = out.length
          out.append(word)
          out.setSpan(ForegroundColorSpan(color), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          i = j
        }
        c == '{' || c == '}' || c == '[' || c == ']' || c == ',' || c == ':' -> {
          val start = out.length
          out.append(c)
          out.setSpan(ForegroundColorSpan(palette.muted), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          i += 1
        }
        else -> {
          out.append(c)
          i += 1
        }
      }
    }
    return out
  }

  /** 从开引号扫到闭引号之后；遇到未闭合（流式半截）就吃到文本末尾。 */
  private fun stringEnd(text: String, from: Int): Int {
    var i = from + 1
    while (i < text.length) {
      val c = text[i]
      if (c == '\\') {
        i += 2
        continue
      }
      if (c == '"') return i + 1
      i += 1
    }
    return text.length
  }

  /** 跳过空白看下一个字符；到末尾返回空格，避免调用方额外判空。 */
  private fun nextSignificant(text: String, from: Int): Char {
    var i = from
    while (i < text.length) {
      if (!text[i].isWhitespace()) return text[i]
      i += 1
    }
    return ' '
  }

  /** 数字开头：数字本身，或负号紧跟数字（单独的减号不是数字）。 */
  private fun isNumberStart(text: String, i: Int): Boolean {
    val c = text[i]
    if (c.isDigit()) return true
    return c == '-' && i + 1 < text.length && text[i + 1].isDigit()
  }

  /** 数字内部的字符：指数与小数点都算进去，读到逗号 / 括号自然停。 */
  private fun isNumberPart(c: Char): Boolean =
    c.isDigit() || c == '.' || c == 'e' || c == 'E' || c == '+' || c == '-'

  /** 压成一行：字符串外的空白全部丢掉，字符串内部原样保留。 */
  private fun flatten(raw: String): String {
    val out = StringBuilder(raw.length)
    var i = 0
    while (i < raw.length) {
      val c = raw[i]
      if (c == '"') {
        val end = stringEnd(raw, i)
        out.append(raw, i, end)
        i = end
      } else if (c.isWhitespace()) {
        i += 1
      } else {
        out.append(c)
        i += 1
      }
    }
    return out.toString()
  }

  /**
   * 非 JSON 的原样输出：不重排、不切 token、不换字体，只做截断。
   *
   * 这条路径上的内容可能是 Markdown、日志或一段说明文字，
   * 套等宽会把正文排版打散，所以只保留截断提示这一处样式。
   */
  private fun plain(palette: Theme.Palette, raw: String): CharSequence {
    val out = SpannableStringBuilder(capped(raw))
    if (raw.length > MAX_HIGHLIGHT_CHARS) {
      val start = out.length
      out.append("\n" + TRUNCATED_MARK)
      out.setSpan(ForegroundColorSpan(palette.muted), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    return out
  }

  /** 超过 [MAX_HIGHLIGHT_CHARS] 只留前一段。 */
  private fun capped(raw: String): String =
    if (raw.length > MAX_HIGHLIGHT_CHARS) raw.substring(0, MAX_HIGHLIGHT_CHARS) else raw
}
