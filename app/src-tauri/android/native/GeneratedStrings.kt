// 生成物，禁手改。事实源：app/shell/i18n/{zh,en,ja,ko,ru}.json
// 生成命令：node tools/generate-i18n.mjs
// 新鲜度守卫：test/guards/i18n-generated.test.js
// 同 GeneratedContracts.kt 纪律：只改 JSON 再重新生成，不手改生成物。
package com.yekz.dshpocket.native

import com.yekz.dshpocket.native.i18ncatalog.*

object GeneratedStrings {
  @JvmField val LANGS = arrayOf("zh", "en", "ja", "ko", "ru", "hi", "es", "fr", "ar", "bn", "pt", "ur", "id", "de", "tr")
  @JvmField val LANG_LABELS = mapOf("zh" to "简体中文", "en" to "English", "ja" to "日本語", "ko" to "한국어", "ru" to "Русский", "hi" to "हिन्दी", "es" to "Español", "fr" to "Français", "ar" to "العربية", "bn" to "বাংলা", "pt" to "Português", "ur" to "اردو", "id" to "Bahasa Indonesia", "de" to "Deutsch", "tr" to "Türkçe")
  @Volatile private var lang = "zh"
  fun currentLang(): String = lang
  fun setLang(value: String) { lang = if (LANGS.contains(value)) value else "zh" }
  fun fromSystemLang(tag: String?): String? {
    if (tag == null) return null
    val s = tag.lowercase().replace('_', '-')
    return LANGS.firstOrNull { s.startsWith(it) }
  }
  @JvmStatic fun t(key: String, params: Map<String, String> = emptyMap()): String {
    val catalog = when (lang) {
      "en" -> CatalogEn.DATA
      "ja" -> CatalogJa.DATA
      "ko" -> CatalogKo.DATA
      "ru" -> CatalogRu.DATA
      "hi" -> CatalogHi.DATA
      "es" -> CatalogEs.DATA
      "fr" -> CatalogFr.DATA
      "ar" -> CatalogAr.DATA
      "bn" -> CatalogBn.DATA
      "pt" -> CatalogPt.DATA
      "ur" -> CatalogUr.DATA
      "id" -> CatalogId.DATA
      "de" -> CatalogDe.DATA
      "tr" -> CatalogTr.DATA
      else -> CatalogZh.DATA
    }
    var s: String = catalog[key] ?: key
    for ((k, v) in params) s = s.replace("{" + k + "}", v)
    return s
  }
}
