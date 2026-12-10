package com.yekz.dshpocket.native

import android.content.Context
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.TypefaceSpan
import org.json.JSONObject

/**
 * tools.run_code 代码块的高亮。
 *
 * 设计稿里 run_code 的代码块固定按 typescript 呈现，所以这里只做一组
 * typescript / javascript 规则：关键字、字符串、数字、注释、函数名。
 * 其它语言标签退回「只等宽不着色」，不猜语法：猜错比不上色更干扰阅读。
 *
 * 代码不重排：换行与缩进是作者写的，重排会改变行号，对着报错看代码时会错位。
 * 颜色一律从 Theme.Palette 取，与 JsonHighlight / Markdown 同一套组装方式。
 */
object CodeHighlight {

  /**
   * 上色字符上限。
   *
   * 一次 run_code 可能贴进整份文件，主线程上逐 token setSpan 会卡住聊天页。
   * 超过这个长度只处理前一段，末尾写明截断。
   */
  const val MAX_CODE_CHARS = 20000

  /** 截断标记，中文写明原因。 */
  private val TRUNCATED_MARK get() = GeneratedStrings.t("…（已截断）")

  /** 模板字符串的定界符。写成编码而不是字面量，源码里不出现反引号本身。 */
  private const val BACKTICK = '\u0060'

  /** 各语言的词法关键字。只收关键字，不收全局对象名（Promise/JSON 之类是标识符）。 */
  private val KEYWORDS_SCRIPT = setOf(
    "const", "let", "var", "function", "return", "if", "else", "for", "while",
    "class", "interface", "type", "import", "from", "export", "async", "await",
    "new", "this", "throw", "try", "catch", "finally", "switch", "case", "break",
    "continue", "typeof", "instanceof", "extends", "implements", "public", "private",
    "readonly", "enum", "as",
  )
  private val KEYWORDS_PYTHON = setOf(
    "def", "class", "return", "if", "elif", "else", "for", "while", "import", "from",
    "as", "with", "try", "except", "finally", "raise", "lambda", "yield", "pass",
    "break", "continue", "in", "is", "not", "and", "or", "None", "True", "False",
    "async", "await", "global", "nonlocal", "assert", "del",
  )
  private val KEYWORDS_GO = setOf(
    "func", "package", "import", "return", "if", "else", "for", "range", "var", "const",
    "type", "struct", "interface", "map", "chan", "go", "defer", "switch", "case",
    "default", "break", "continue", "nil", "true", "false", "make", "new",
  )
  private val KEYWORDS_RUST = setOf(
    "fn", "let", "mut", "const", "static", "struct", "enum", "impl", "trait", "use",
    "pub", "mod", "crate", "return", "if", "else", "for", "while", "loop", "match",
    "break", "continue", "move", "ref", "as", "where", "async", "await", "dyn",
    "self", "Self", "true", "false", "Some", "None", "Ok", "Err",
  )
  private val KEYWORDS_JAVA = setOf(
    "public", "private", "protected", "class", "interface", "extends", "implements",
    "new", "return", "if", "else", "for", "while", "switch", "case", "break",
    "continue", "try", "catch", "finally", "throw", "throws", "static", "final",
    "void", "int", "long", "double", "float", "boolean", "char", "byte", "this",
    "super", "import", "package", "null", "true", "false",
  )
  private val KEYWORDS_KOTLIN = setOf(
    "fun", "val", "var", "class", "object", "interface", "data", "sealed", "enum",
    "return", "if", "else", "for", "while", "when", "try", "catch", "finally",
    "throw", "import", "package", "is", "in", "as", "null", "true", "false",
    "private", "public", "override", "suspend", "lateinit", "companion",
  )
  private val KEYWORDS_SQL = setOf(
    "select", "from", "where", "insert", "into", "values", "update", "set", "delete",
    "create", "table", "alter", "drop", "join", "left", "right", "inner", "outer",
    "on", "group", "by", "order", "having", "limit", "as", "and", "or", "not", "null",
  )

  /** 语言标签 → 关键字集。反引号是 Kotlin 关键字，用尽小写法比较。 */
  private fun keywordsFor(language: String): Set<String> = when (language.trim().lowercase()) {
    "python", "py" -> KEYWORDS_PYTHON
    "go", "golang" -> KEYWORDS_GO
    "rust", "rs" -> KEYWORDS_RUST
    "java" -> KEYWORDS_JAVA
    "kotlin", "kt" -> KEYWORDS_KOTLIN
    "sql" -> KEYWORDS_SQL
    else -> KEYWORDS_SCRIPT
  }

  /**
   * 代码块高亮。
   *
   * @param language 语言标签，目前只实现 typescript / javascript 一组规则，
   *                 其它值退回「只等宽不着色」。
   */
  fun render(
    context: Context,
    palette: Theme.Palette,
    code: String,
    language: String = "typescript",
  ): CharSequence {
    val body = if (code.length > MAX_CODE_CHARS) code.substring(0, MAX_CODE_CHARS) else code
    val lang = language.trim().lowercase()
    val out = if (lang in setOf("bash", "sh", "shell", "zsh", "console", "cmd")) highlightBash(palette, body)
      else highlight(palette, body, keywordsFor(language))
    if (code.length > MAX_CODE_CHARS) {
      val start = out.length
      out.append("\n" + TRUNCATED_MARK)
      out.setSpan(ForegroundColorSpan(palette.muted), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    // 整体等宽：缩进宽度靠等宽字体才对齐。
    out.setSpan(FaceSpan(Theme.Face.MONO), 0, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return out
  }

  /**
   * 从 run_code 的参数 JSON 里取出 code 字段；取不到返回 null。
   *
   * 用 opt 而不是 optString：JSON null 经 optString 会变成字符串 "null"，
   * 那会被当成一段真代码画出来。这里只认真正的字符串。
   */
  fun extractCode(rawArgs: String): String? {
    if (rawArgs.isBlank()) return null
    return try {
      val v = JSONObject(rawArgs).opt("code")
      if (v is String && v.isNotEmpty()) v else null
    } catch (e: Throwable) {
      null
    }
  }

  /** bash 命令高亮：首命令与管道后的命令陶土色，选项蓝色，字符串绿色，注释灰色。 */
  private fun highlightBash(palette: Theme.Palette, code: String): SpannableStringBuilder {
    val out = SpannableStringBuilder()
    var commandStart = true
    var i = 0
    while (i < code.length) {
      val c = code[i]
      when {
        c == '#' -> {
          val end = code.indexOf('\n', i).let { if (it < 0) code.length else it }
          val s = out.length; out.append(code, i, end)
          out.setSpan(ForegroundColorSpan(palette.muted), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          i = end
        }
        c == '"' || c == '\'' -> {
          val quote = c; var j = i + 1
          while (j < code.length && code[j] != quote) {
            if (code[j] == '\\') j += 1
            j += 1
          }
          j = minOf(j + 1, code.length)
          val s = out.length; out.append(code, i, j)
          out.setSpan(ForegroundColorSpan(palette.lan), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          i = j
        }
        c == '|' || c == '&' || c == ';' || c == '\n' -> {
          out.append(c); commandStart = true; i += 1
        }
        c == '-' && (i + 1 < code.length && (code[i + 1] == '-' || !code[i + 1].isWhitespace())) -> {
          var j = i + 1
          while (j < code.length && (code[j].isLetterOrDigit() || code[j] == '-')) j += 1
          val s = out.length; out.append(code, i, j)
          out.setSpan(ForegroundColorSpan(palette.blue), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          i = j
        }
        c.isLetterOrDigit() || c == '_' || c == '/' || c == '.' -> {
          var j = i + 1
          while (j < code.length && (code[j].isLetterOrDigit() || code[j] in "_/.-")) j += 1
          val s = out.length; out.append(code, i, j)
          if (commandStart) {
            out.setSpan(ForegroundColorSpan(palette.clayText), s, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            commandStart = false
          }
          i = j
        }
        else -> { out.append(c); i += 1 }
      }
    }
    return out
  }

  /**
   * token 到调色板字段的映射。
   *
   * 关键字 clayText：与 JSON 键名、Markdown 链接同色，读起来是「标签」。
   * 字符串 lan（绿）、数字 blue（蓝）、注释 muted（灰，退到背景）。
   * 函数名 clayDeep：与关键字同族但深一档，扫结构时能分出「定义」和「语句」。
   * 其余标识符与标点 ink2，保持正文可读又不抢前四种的颜色。
   */
  private fun highlight(palette: Theme.Palette, code: String, keywords: Set<String> = KEYWORDS_SCRIPT): SpannableStringBuilder {
    val out = SpannableStringBuilder()
    var i = 0
    while (i < code.length) {
      val c = code[i]
      when {
        // 块注释要抢在行注释前面判：/* 的两个字符里第二个也是 /。
        c == '/' && i + 1 < code.length && code[i + 1] == '*' -> {
          val end = blockCommentEnd(code, i)
          span(out, palette.muted, code, i, end)
          i = end
        }
        c == '/' && i + 1 < code.length && code[i + 1] == '/' -> {
          val end = lineCommentEnd(code, i)
          span(out, palette.muted, code, i, end)
          i = end
        }
        c == '"' || c == '\'' || c == BACKTICK -> {
          val end = stringEnd(code, i)
          span(out, palette.lan, code, i, end)
          i = end
        }
        // 只认数字开头：a-1 里的减号是运算符，把 -1 涂成数字会误导。
        c.isDigit() -> {
          var j = i + 1
          while (j < code.length && isNumberPart(code[j])) j += 1
          span(out, palette.blue, code, i, j)
          i = j
        }
        c.isLetter() || c == '_' || c == '$' -> {
          var j = i + 1
          while (j < code.length && (code[j].isLetterOrDigit() || code[j] == '_' || code[j] == '$')) j += 1
          val word = code.substring(i, j)
          val color = when {
            word in keywords -> palette.clayText
            // 标识符紧跟左括号：函数定义或调用。
            nextSignificant(code, j) == '(' -> palette.clayDeep
            else -> palette.ink2
          }
          span(out, color, code, i, j)
          i = j
        }
        else -> {
          val start = out.length
          out.append(c)
          out.setSpan(ForegroundColorSpan(palette.ink2), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          i += 1
        }
      }
    }
    return out
  }

  /** 追加一段并挂色；区间半开。 */
  private fun span(out: SpannableStringBuilder, color: Int, text: String, from: Int, to: Int) {
    val start = out.length
    out.append(text, from, to)
    out.setSpan(ForegroundColorSpan(color), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
  }

  /** 字符串结束位置（含收尾引号）；未闭合（流式半截）吃到文本末尾。 */
  private fun stringEnd(text: String, from: Int): Int {
    val quote = text[from]
    var i = from + 1
    while (i < text.length) {
      val c = text[i]
      if (c == '\\') {
        i += 2
        continue
      }
      if (c == quote) return i + 1
      i += 1
    }
    return text.length
  }

  /** 行注释结束位置：停在换行符之前，换行本身不进注释区间。 */
  private fun lineCommentEnd(text: String, from: Int): Int {
    var i = from
    while (i < text.length && text[i] != '\n') i += 1
    return i
  }

  /** 块注释结束位置；没写收尾的（流式半截）就吃到文本末尾。 */
  private fun blockCommentEnd(text: String, from: Int): Int {
    var i = from + 2
    while (i + 1 < text.length) {
      if (text[i] == '*' && text[i + 1] == '/') return i + 2
      i += 1
    }
    return text.length
  }

  /** 跳过空白看下一个字符；到末尾返回空格。 */
  private fun nextSignificant(text: String, from: Int): Char {
    var i = from
    while (i < text.length) {
      if (!text[i].isWhitespace()) return text[i]
      i += 1
    }
    return ' '
  }

  /** 数字内部字符：小数点与指数符号算进去，读到运算符自然停。 */
  private fun isNumberPart(c: Char): Boolean =
    c.isDigit() || c == '.' || c == 'e' || c == 'E' || c == '_'
}
