package com.yekz.dshpocket.native

import android.content.res.Resources
import android.os.Build

/**
 * Android profile 解析器。
 *
 * 信号来自设备事实（平台、最小宽度、窗口宽度、折叠态），判定规则全部读
 * [ChromeConfig]，Kotlin 不另写一套优先级与 fallback。迟滞窗口由配置给出，
 * 窗口内同结果复用，避免折叠/旋转抖动时 profile 来回跳。
 */
internal object ProfileResolver {
  data class Signals(
    val platform: String,
    val smallestWidthDp: Int,
    val windowWidthDp: Int,
    val foldState: String?,
  )

  @Volatile
  private var lastProfile: String? = null
  @Volatile
  private var lastAtMs = 0L

  /** 按当前设备事实解析 profile。结果为配置里登记的四个 profile 之一。 */
  fun resolve(signals: Signals): String {
    val map = linkedMapOf<String, Boolean>()
    val platform = signals.platform
    map["platform"] = platform.isNotEmpty()
    for (profile in ChromeConfig.PROFILES) {
      map["platform_${profile}"] = platformMatches(signals.platform, profile)
    }
    map["foldState"] = signals.foldState != null
    map["folded"] = signals.foldState == "folded"
    map["unfolded"] = signals.foldState == "unfolded"
    map["windowWidth"] = signals.windowWidthDp > 0
    map["smallestWidthDp"] = signals.smallestWidthDp > 0

    val resolved = ChromeConfig.resolveProfile(map, platform)
    val now = System.currentTimeMillis()
    val previous = lastProfile
    val hold = if (previous == resolved) ChromeConfig.hysteresisMs(previous) else 0L
    if (previous != null && previous != resolved && now - lastAtMs < hold) {
      return previous
    }
    lastProfile = resolved
    lastAtMs = now
    return resolved
  }

  /** 复位迟滞缓存。测试与进程重建后调用。 */
  fun reset() {
    lastProfile = null
    lastAtMs = 0L
  }

  private fun platformMatches(platform: String, profile: String): Boolean = when (profile) {
    "desktop" -> platform == "macos" || platform == "windows" || platform == "linux"
    else -> platform == "android" || platform == "ios" || platform == "harmony"
  }

  companion object {
    /** 从 Android 资源与系统属性取实时信号。 */
    fun fromEnvironment(res: Resources): Signals {
      val dp = res.configuration.smallestScreenWidthDp
      val widthDp = (res.displayMetrics.widthPixels / res.displayMetrics.density).toInt()
      val folded = when {
        Build.VERSION.SDK_INT >= 30 && res.configuration.windowPostLayout -> res.configuration.screenLayout2 and 0x01 != 0
        else -> false
      }
      return Signals(
        platform = "android",
        smallestWidthDp = dp,
        windowWidthDp = widthDp,
        foldState = if (folded) "folded" else null,
      )
    }
  }
}
