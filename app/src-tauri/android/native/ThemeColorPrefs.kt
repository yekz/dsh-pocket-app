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

  /** 第一项是默认陶土色。顺序即弹窗「常用」一行的展示顺序。 */
  val COMMON_PRESETS = listOf(
    Swatch(GeneratedStrings.t("陶土"), "#D97757"),
    Swatch(GeneratedStrings.t("靛蓝"), "#3B5BDB"),
    Swatch(GeneratedStrings.t("松绿"), "#1A7F37"),
    Swatch(GeneratedStrings.t("紫罗兰"), "#7048E8"),
    Swatch(GeneratedStrings.t("玫红"), "#C2255C"),
  )

  /**
   * 2000–2026 年潘通年度代表色。2016 与 2021 各两款，共 29 条。
   * 标签写「年份 + 英文名 + 中文名」。HEX 是屏幕近似值，实物以 PANTONE TCX 码为准。
   * 色值与中文名取自同一份中文参考，避免两家来源的 HEX 互相打架。
   */
  val PANTONE_PRESETS = listOf(
    Swatch(GeneratedStrings.t("2026 Cloud Dancer 云上舞白"), "#F0EEE9"),
    Swatch(GeneratedStrings.t("2025 Mocha Mousse 摩卡慕斯"), "#A47864"),
    Swatch(GeneratedStrings.t("2024 Peach Fuzz 柔和桃"), "#FFBE98"),
    Swatch(GeneratedStrings.t("2023 Viva Magenta 非凡洋红"), "#BE3455"),
    Swatch(GeneratedStrings.t("2022 Very Peri 长春花蓝"), "#6667AB"),
    Swatch(GeneratedStrings.t("2021 Illuminating 明亮黄"), "#F5DF4D"),
    Swatch(GeneratedStrings.t("2021 Ultimate Gray 极致灰"), "#939597"),
    Swatch(GeneratedStrings.t("2020 Classic Blue 经典蓝"), "#0F4C81"),
    Swatch(GeneratedStrings.t("2019 Living Coral 活珊瑚橘"), "#FF6F61"),
    Swatch(GeneratedStrings.t("2018 Ultra Violet 紫外光"), "#5F4B8B"),
    Swatch(GeneratedStrings.t("2017 Greenery 草木绿"), "#88B04B"),
    Swatch(GeneratedStrings.t("2016 Rose Quartz 水晶粉"), "#F7CAC9"),
    Swatch(GeneratedStrings.t("2016 Serenity 宁静蓝"), "#92A8D1"),
    Swatch(GeneratedStrings.t("2015 Marsala 玛萨拉酒红"), "#955251"),
    Swatch(GeneratedStrings.t("2014 Radiant Orchid 璀璨紫兰花"), "#B565A7"),
    Swatch(GeneratedStrings.t("2013 Emerald 翡翠绿"), "#009B77"),
    Swatch(GeneratedStrings.t("2012 Tangerine Tango 探戈橘"), "#DD4124"),
    Swatch(GeneratedStrings.t("2011 Honeysuckle 忍冬红"), "#D94F70"),
    Swatch(GeneratedStrings.t("2010 Turquoise 绿松石"), "#45B5AA"),
    Swatch(GeneratedStrings.t("2009 Mimosa 含羞草黄"), "#F0C05A"),
    Swatch(GeneratedStrings.t("2008 Blue Iris 蓝鸢尾"), "#5A5B9F"),
    Swatch(GeneratedStrings.t("2007 Chili Pepper 辣椒红"), "#9B1B30"),
    Swatch(GeneratedStrings.t("2006 Sand Dollar 沙色"), "#DECDBE"),
    Swatch(GeneratedStrings.t("2005 Blue Turquoise 蓝绿松石"), "#53B0AE"),
    Swatch(GeneratedStrings.t("2004 Tigerlily 虎皮百合"), "#E2583E"),
    Swatch(GeneratedStrings.t("2003 Aqua Sky 水色天空"), "#7BC4C4"),
    Swatch(GeneratedStrings.t("2002 True Red 真红"), "#BF1932"),
    Swatch(GeneratedStrings.t("2001 Fuchsia Rose 紫红玫瑰"), "#C74375"),
    Swatch(GeneratedStrings.t("2000 Cerulean 千禧蓝"), "#9BB7D4"),
  )

  /** 选中态与输入框读数只认这一份顺序：常用在前，潘通在后。 */
  val PRESETS = COMMON_PRESETS + PANTONE_PRESETS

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
