package com.yekz.dshpocket.native

import org.json.JSONObject

/**
 * 模型名关键词高亮：规则来自 dsh-connect-credits 的 keywords.json，经 models.list 下发。
 *
 * 独立成模块是为了解耦：规则有没有、命不命中都不影响模型列表本身。
 * NativeCapabilities 收到 models.list 结果时 [adopt] 一次；NativeChatView 组装模型行时 [groupOf] 一次。
 * 四组颜色与 dsh-connect-credits 一致，组号即优先级，命中多组时取最小组号。
 */
internal object ModelDecorations {
  @Volatile private var keywords: JSONObject? = null

  fun adopt(result: JSONObject) {
    keywords = result.optJSONObject("keywords")
  }

  /** 命中组号 1..4，0=没规则或没命中（走默认无色）。 */
  fun groupOf(name: String): Int {
    val kw = keywords ?: return 0
    val groups = kw.optJSONArray("groups") ?: return 0
    val text = name.lowercase(java.util.Locale.ROOT)
    var best = 0
    for (i in 0 until groups.length()) {
      val g = groups.optJSONObject(i) ?: continue
      val words = g.optJSONArray("words") ?: continue
      for (j in 0 until words.length()) {
        val w = words.optString(j, "").lowercase(java.util.Locale.ROOT)
        if (w.isNotEmpty() && text.contains(w) && (best == 0 || i + 1 < best)) best = i + 1
      }
    }
    return best
  }
}
