package com.yekz.dshpocket.native

import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import com.yekz.dshpocket.native.Theme.Palette

/**
 * unified diff 的原生渲染：hunk 头、整行底色、+/- 标记、行内词级高亮。
 *
 * 数据来自 lib/native/diff.mjs 的 LCS 行对齐。相邻 -/+ 行配成一对，只把
 * 公共前后缀之外的中段加深，改一个词时不必在一整行绿底里找差异。
 * 颜色全从 Palette 取，与产物预览页的 diff 配色一致。
 */
object DiffRender {

  /** 单次渲染的字符上限。逐行 setSpan 在主线程跑，超长 diff 会卡住聊天页。 */
  private const val MAX_DIFF_CHARS = 20000
  private val TRUNCATED_MARK get() = GeneratedStrings.t("…（已截断）")

  /** 行内需要加深的区间，相对整行（含前缀字符）的偏移。 */
  private data class WordRange(val start: Int, val end: Int)

  private fun isDel(line: String): Boolean = line.startsWith("-") && !line.startsWith("---")
  private fun isAdd(line: String): Boolean = line.startsWith("+") && !line.startsWith("+++")

  private fun commonPrefix(a: String, b: String): Int {
    val max = minOf(a.length, b.length)
    var i = 0
    while (i < max && a[i] == b[i]) i += 1
    return i
  }

  private fun commonSuffix(a: String, b: String, prefix: Int): Int {
    var i = 0
    while (i < a.length - prefix && i < b.length - prefix
      && a[a.length - 1 - i] == b[b.length - 1 - i]) i += 1
    return i
  }

  fun render(palette: Palette, diff: String): CharSequence {
    val source = if (diff.length > MAX_DIFF_CHARS) {
      diff.substring(0, MAX_DIFF_CHARS) + "\n" + TRUNCATED_MARK
    } else {
      diff
    }
    val lines = source.lineSequence().toList()
    val words = HashMap<Int, WordRange>()
    val dels = ArrayList<Int>()
    val adds = ArrayList<Int>()

    // 连续 -/+ 行按出现顺序配对。遇到上下文或 hunk 头就收束，不跨块乱配。
    fun flushPairs() {
      val pairs = minOf(dels.size, adds.size)
      for (k in 0 until pairs) {
        val delIndex = dels[k]
        val addIndex = adds[k]
        val oldText = lines[delIndex].substring(1)
        val newText = lines[addIndex].substring(1)
        val prefix = commonPrefix(oldText, newText)
        val suffix = commonSuffix(oldText, newText, prefix)
        // +1 跳过行首的 -/+ 标记；区间只盖真正变化的字词。
        if (prefix < oldText.length - suffix) {
          words[delIndex] = WordRange(prefix + 1, oldText.length - suffix + 1)
        }
        if (prefix < newText.length - suffix) {
          words[addIndex] = WordRange(prefix + 1, newText.length - suffix + 1)
        }
      }
      dels.clear()
      adds.clear()
    }

    for (i in lines.indices) {
      val line = lines[i]
      when {
        isDel(line) -> {
          if (adds.isNotEmpty()) flushPairs()
          dels.add(i)
        }
        isAdd(line) -> adds.add(i)
        else -> flushPairs()
      }
    }
    flushPairs()

    val out = SpannableStringBuilder()
    for ((index, line) in lines.withIndex()) {
      val start = out.length
      out.append(line).append('\n')
      val end = out.length
      val textEnd = end - 1

      when {
        line.startsWith("@@") -> {
          out.setSpan(BackgroundColorSpan(palette.inset), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(ForegroundColorSpan(palette.muted), start, textEnd, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(StyleSpan(Typeface.BOLD), start, textEnd, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          continue
        }
        line.startsWith("+++") || line.startsWith("---") || line.startsWith(TRUNCATED_MARK) -> {
          out.setSpan(ForegroundColorSpan(palette.muted), start, textEnd, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          continue
        }
        isDel(line) -> {
          out.setSpan(BackgroundColorSpan(palette.diffDelBg), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(ForegroundColorSpan(palette.diffDelStrong), start + 1, textEnd, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        isAdd(line) -> {
          out.setSpan(BackgroundColorSpan(palette.diffAddBg), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(ForegroundColorSpan(palette.diffAddStrong), start + 1, textEnd, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        else -> {
          out.setSpan(ForegroundColorSpan(palette.ink2), start, textEnd, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
      }

      if (line.isNotEmpty()) {
        val markerColor = when {
          isDel(line) -> palette.diffDel
          isAdd(line) -> palette.diffAdd
          else -> palette.faint
        }
        out.setSpan(ForegroundColorSpan(markerColor), start, start + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(StyleSpan(Typeface.BOLD), start, start + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }

      words[index]?.let { range ->
        val wordStart = start + range.start
        val wordEnd = minOf(start + range.end, textEnd)
        if (wordStart < wordEnd) {
          val wordBg = if (isAdd(line)) palette.diffWordAddBg else palette.diffWordDelBg
          val wordFg = if (isAdd(line)) palette.diffAddStrong else palette.diffDelStrong
          out.setSpan(BackgroundColorSpan(wordBg), wordStart, wordEnd, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(ForegroundColorSpan(wordFg), wordStart, wordEnd, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          out.setSpan(StyleSpan(Typeface.BOLD), wordStart, wordEnd, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
      }
    }
    out.setSpan(FaceSpan(Theme.Face.MONO), 0, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return out
  }
}
