package com.yekz.dshpocket.native

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.yekz.dshpocket.MainActivity

/**
 * 通知相关系统状态的只读视图。
 *
 * 设置页只负责「显示状态 + 给一条能跳过去的路」：安卓不允许 App 直接替用户
 * 改通知总开关、渠道重要度、省电策略——这些必须用户在系统页里点。所以这里
 * 老老实实读真值，跳过去，回来再读一次；不缓存、不假装改成功。
 *
 * 渠道 id 引用 MainActivity 的常量，不在本文件再抄一份（SSOT）。
 */
object NotifyStatus {

  /** 一条渠道在系统里的真实状态。kind 是事件类型，channelId 是系统渠道 id，两者不能混。 */
  data class Channel(
    val kind: String,
    val channelId: String,
    val importance: Int,
    val created: Boolean,
    val onLockScreen: Boolean,
  ) {
    /** 给用户看的一句话：重要度 + 锁屏跟随。 */
    val label: String
      get() = if (!created) {
        GeneratedStrings.t("未设置（首次通知时创建）")
      } else when {
        importance == NotificationManager.IMPORTANCE_NONE -> GeneratedStrings.t("已关闭")
        importance == NotificationManager.IMPORTANCE_MIN -> GeneratedStrings.t("低，不打扰")
        importance == NotificationManager.IMPORTANCE_LOW -> GeneratedStrings.t("低，不打扰")
        importance == NotificationManager.IMPORTANCE_DEFAULT -> GeneratedStrings.t("默认，进通知栏")
        else -> GeneratedStrings.t("重要，可弹横幅") + (if (onLockScreen) GeneratedStrings.t("·锁屏跟随系统") else "")
      }
  }

  /** 总开关：运行时权限（13+）和系统里没整体关掉，两者都要满足。 */
  fun notificationsEnabled(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= 33) {
      val granted = androidx.core.content.ContextCompat.checkSelfPermission(
        context, android.Manifest.permission.POST_NOTIFICATIONS,
      ) == android.content.pm.PackageManager.PERMISSION_GRANTED
      if (!granted) return false
    }
    return NotificationManagerCompat.from(context).areNotificationsEnabled()
  }

  /** 五类事件对应的渠道状态，顺序与 NotifyPrefs.KINDS 一致。 */
  fun channels(context: Context): List<Channel> {
    val pairs = listOf(
      "ask" to MainActivity.CHANNEL_ASK,
      "plan" to MainActivity.CHANNEL_PLAN,
      "approval" to MainActivity.CHANNEL_APPROVAL,
      "done" to MainActivity.CHANNEL_DONE,
      "error" to MainActivity.CHANNEL_ERROR,
    )
    if (Build.VERSION.SDK_INT < 26) return pairs.map { Channel(it.first, it.second, 0, false, false) }
    val mgr = context.getSystemService(NotificationManager::class.java) ?:
      return pairs.map { Channel(it.first, it.second, 0, false, false) }
    return pairs.map { channelOf(mgr, it.second, it.first) }
  }

  private fun channelOf(mgr: NotificationManager, channelId: String, kind: String): Channel {
    val c: NotificationChannel? = mgr.getNotificationChannel(channelId)
    if (c == null) return Channel(kind, channelId, 0, false, false)
    return Channel(kind, channelId, c.importance, true, c.lockscreenVisibility != Notification.VISIBILITY_SECRET)
  }

  /** 省电策略是否「无限制」：被优化就可能在锁屏后被冻住，通知送不出来。 */
  fun batteryUnrestricted(context: Context): Boolean {
    val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
    return pm.isIgnoringBatteryOptimizations(context.packageName)
  }

  /** 系统后台限制：Android 9+ 有，MIUI/EMUI 也会自己加一层。 */
  fun backgroundRestricted(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < 28) return false
    val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
    return am.isBackgroundRestricted
  }

  // ---- 跳转：全部加 NEW_TASK，因为设置页在 Activity 之上，从非 Activity 上下文起算 ----

  /** 系统的「本应用通知」页：总开关在这里。 */
  fun openAppNotifications(context: Context) {
    val intent = if (Build.VERSION.SDK_INT >= 26) {
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    } else {
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
        .setData(Uri.parse("package:" + context.packageName))
    }
    safeStart(context, intent) { openAppDetails(context) }
  }

  /** 跳到某一类渠道的系统设置页：改重要度、锁屏、 vibrate 都在这里。 */
  fun openChannel(context: Context, id: String) {
    if (Build.VERSION.SDK_INT >= 26) {
      safeStart(
        context,
        Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          .putExtra(Settings.EXTRA_CHANNEL_ID, id),
      ) { openAppNotifications(context) }
    } else {
      openAppNotifications(context)
    }
  }

  /** 省电策略页：让用户选「无限制」。需要 REQUEST_IGNORE_BATTERY_OPTIMIZATIONS 权限。 */
  fun openBatteryOptimization(context: Context) {
    if (Build.VERSION.SDK_INT >= 23) {
      safeStart(
        context,
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
          .setData(Uri.parse("package:" + context.packageName)),
      ) { openAppDetails(context) }
    } else {
      openAppDetails(context)
    }
  }

  /** 应用详情页：后台限制、自启动、悬浮窗等 ROM 自己的开关都从这里进。 */
  fun openAppDetails(context: Context) {
    safeStart(
      context,
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
        .setData(Uri.parse("package:" + context.packageName)),
    ) {}
  }

  private fun safeStart(context: Context, intent: Intent, fallback: () -> Unit) {
    try {
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    } catch (t: Throwable) {
      try {
        fallback()
      } catch (ignored: Throwable) {
        // 跳转与兜底都失败：原本是空 catch，用户点了没反应且没有任何日志可查。
        LineRelay.noteWarn("跳转系统页失败，兜底也失败: ${t.message} / ${ignored.message}")
      }
    }
  }
}
