package com.yekz.dshpocket.native

import android.content.Context

/**
 * 主题色偏好：手机本地只存一个十六进制色值，空串表示用默认陶土色。
 *
 * 为什么单独开一份 prefs：主题色只属 App 观感，和地址簿、桥调试无关；
 * 独立文件让换色不会被别的配置写入顺手覆盖。key 与预设色板只在这里定义一次，
 * Theme 取色与设置页弹窗都走这里，免得两处色值口径漂移。
 */
internal object ThemeColorPrefs {
  const val PREFS_NAME = "dsh_theme"
  private const val KEY_COLOR = "accent_hex"

  data class Swatch(val label: String, val hex: String)

  /** 第一项是默认陶土色。顺序即弹窗里的展示顺序。 */
  val PRESETS = listOf(
    Swatch("陶土", "#D97757"),
    Swatch("靛蓝", "#3B5BDB"),
    Swatch("松绿", "#1A7F37"),
    Swatch("紫罗兰", "#7048E8"),
    Swatch("玫红", "#C2255C"),
  )

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  /** 坏数据按未设置处理，不让一条脏字符串把整页颜色画崩。 */
  fun custom(context: Context): Int? = parse(prefs(context).getString(KEY_COLOR, "") ?: "")

  /** 传 null 或空串清掉自定义色，回到默认陶土。 */
  fun remember(context: Context, hex: String?) {
    val value = if (hex.isNullOrEmpty()) "" else normalize(hex)
    prefs(context).edit().putString(KEY_COLOR, value).apply()
  }

  /** 只收 `#RGB` / `#RRGGBB`，大小写不敏感；半途的输入不当作色值。 */
  fun parse(input: String): Int? {
    val raw = input.trim().removePrefix("#")
    if (raw.length != 3 && raw.length != 6) return null
    if (raw.any { it !in '0'..'9' && it !in 'a'..'f' && it !in 'A'..'F' }) return null
    val expanded = if (raw.length == 3) raw.map { "$it$it" }.joinToString("") else raw
    return 0xFF000000.toInt() or expanded.toInt(16)
  }

  /** 落成统一的 `#RRGGBB`，输入框预填与设置页读数都用这一份。 */
  fun normalize(hex: String): String {
    val value = parse(hex) ?: return ""
    return "#" + (value and 0xFFFFFF).toString(16).uppercase().padStart(6, '0')
  }

  /** 没自定义时给默认陶土，让用户照着格式改就行；有自定义时回自己那串。 */
  fun currentHex(context: Context): String = custom(context)?.let {
    "#" + (it and 0xFFFFFF).toString(16).uppercase().padStart(6, '0')
  } ?: PRESETS.first().hex
}
