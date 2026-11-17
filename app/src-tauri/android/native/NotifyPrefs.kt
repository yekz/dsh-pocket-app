package com.yekz.dshpocket.native

import android.content.Context

/**
 * 任务通知的 App 级偏好。
 *
 * 为什么存在 App 本地、不写进电脑插件：通知由 App 自己按事件场景弹（见
 * MainActivity.NotifyBridge.post），和当前连着哪台电脑无关。旧版把开关写到
 * 「第一台在线电脑」的插件里，切机器后开关就跟着跳，断网时点开关直接报
 * 「内网线路回了 401」——那是一道 App 的 token 过不去的远端栅栏。
 *
 * 用独立的 prefs 文件，不碰 dsh_pocket（那份存横屏、桥调试等状态）。
 * MainActivity 通过 [shouldPost] 读同一份偏好；key 只在这里定义一次，
 * patch-android-gradle.mjs 生成的通知桥只引用本类的静态方法。
 */
object NotifyPrefs {
  const val PREFS_NAME = "dsh_notify"
  private const val KEY_ENABLED = "notify_enabled"
  private const val KEY_KIND_PREFIX = "notify_kind_"

  /** 五类事件，顺序即设置页展示顺序。与 lib/notify.mjs 的 NOTIFY_KINDS 同源。 */
  val KINDS = listOf("ask", "plan", "approval", "done", "error")

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  /** 总开关，默认开：装上来就能收到通知，别让人第一次用还要先找开关。 */
  fun enabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, true)

  fun setEnabled(context: Context, on: Boolean) {
    prefs(context).edit().putBoolean(KEY_ENABLED, on).apply()
  }

  fun kindKey(kind: String): String = KEY_KIND_PREFIX + kind

  /** 单类开关，默认开：与插件 notifyKinds() 的全键缺省一致。 */
  fun kindEnabled(context: Context, kind: String): Boolean =
    prefs(context).getBoolean(kindKey(kind), true)

  fun setKindEnabled(context: Context, kind: String, on: Boolean) {
    prefs(context).edit().putBoolean(kindKey(kind), on).apply()
  }

  /**
   * 真正弹通知前的唯一判据：总开关与该类开关都要开。
   * kind 为空时按 done 处理（旧脚本只传两个参数时的缺省）。
   */
  fun shouldPost(context: Context, kind: String?): Boolean {
    if (!enabled(context)) return false
    return kindEnabled(context, if (kind.isNullOrEmpty()) "done" else kind)
  }
}
