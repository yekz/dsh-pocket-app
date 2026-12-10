package com.yekz.dshpocket.native

import android.content.Context
import java.util.Locale

/**
 * 语言偏好：手机本地只存一个 GeneratedStrings 认得的语言码。
 *
 * 为什么单独开一份 prefs：语言只属 App 观感，和地址簿、桥调试无关。
 * 首次启动没有偏好时读系统 locale，经 GeneratedStrings.fromSystemLang 匹配；
 * 匹配不到就回 zh，与 Rust / Web 的回退口径一致。
 * 不调用 Rust 的 shell.language：Rust 桥当前没有这条命令，本地偏好先独立落地。
 */
internal object LocalePrefs {
  const val PREFS_NAME = "dsh_locale"
  private const val KEY_LANG = "lang"

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  /** 当前语言码。没有偏好时读系统；不写回 prefs，让系统语言变化仍能生效。 */
  fun current(context: Context): String {
    val saved = prefs(context).getString(KEY_LANG, "").orEmpty()
    if (saved.isNotEmpty()) return GeneratedStrings.fromSystemLang(saved) ?: "zh"
    return systemLang(context)
  }

  /** 用户选了语言：写偏好并立刻切 GeneratedStrings 的当前语言。 */
  fun remember(context: Context, tag: String?) {
    val lang = GeneratedStrings.fromSystemLang(tag) ?: "zh"
    prefs(context).edit().putString(KEY_LANG, lang).apply()
    GeneratedStrings.setLang(lang)
  }

  /** 首次启动或进程冷启动时调用；系统语言未匹配时回 zh。 */
  fun init(context: Context) {
    GeneratedStrings.setLang(current(context))
  }

  /** Android 13+ 走 Configuration.locales[0]，旧版本走 Locale.getDefault()。 */
  private fun systemLang(context: Context): String {
    val tag = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.N) {
      val locales = context.resources.configuration.locales
      if (locales.isEmpty) null else locales[0].toLanguageTag()
    } else {
      @Suppress("DEPRECATION")
      context.resources.configuration.locale?.toLanguageTag() ?: Locale.getDefault().toLanguageTag()
    }
    return GeneratedStrings.fromSystemLang(tag) ?: "zh"
  }
}
