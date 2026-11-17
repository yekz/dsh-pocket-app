package com.yekz.dshpocket.native

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.yekz.dshpocket.MainActivity
import com.yekz.dshpocket.R
import java.util.concurrent.atomic.AtomicInteger

/**
 * 壳自己发的任务通知：App 在后台时，任何一台电脑的会话出状态都能响一次。
 *
 * 为什么壳里还要有一份投递入口：注入脚本那条通道（MainActivity.NotifyBridge）
 * 只轮询**当前正在看的那台电脑**的插件，手机看着 A 机时 B 机卡住不会有人来拉。
 * 而壳每 5 秒本来就聚合了全部机器的会话快照（见 NativeShell.onEvent），
 * 判定已经在 [NativeShell] 里做完了，这里只负责「按事件类型发出去」。
 *
 * 两件事不在这里做，交给已有的单一定义处：
 * - 渠道 id 与渠道名：MainActivity 的 companion object（SSOT），这里只引用常量。
 * - 总开关与按类型开关：NotifyPrefs（App 级偏好，和连着哪台电脑无关）。
 */
object NoticePost {

  /**
   * 通知 id 从 1000 起：注入脚本那条通道用的是从 0 起的小整数，
   * 两条通道撞了同一个 id 会互相顶掉（后一条replace 前一条）。
   */
  private val seq = AtomicInteger(1000)

  /** 一条渠道的四个要素；priority 只对 8.0 以下的兜底路径有用。 */
  private class Channel(
    val id: String,
    val name: String,
    val desc: String,
    val importance: Int,
    val priority: Int,
  )

  /**
   * 按事件类型发一条通知。
   *
   * @param kind ask / plan / approval / done / error，决定渠道与用户的逐类开关。
   * @return 是否真投递出去；被权限或开关拦住返回 false（调用方不需要区分原因）。
   */
  fun post(context: Context, kind: String, title: String, body: String): Boolean {
    // 通知是 App 级偏好：总开关或该类关掉就不弹，和连着哪台电脑无关。
    if (!NotifyPrefs.shouldPost(context, kind)) return false
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
    return try {
      val channel = channelOf(kind)
      ensureChannel(context, channel)
      val intent = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pending = PendingIntent.getActivity(
        context, 0, intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val n = NotificationCompat.Builder(context, channel.id)
        .setSmallIcon(R.drawable.ic_pocket_notify)
        .setContentTitle(title.ifBlank { "DSH Pocket" })
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setAutoCancel(true)
        .setPriority(channel.priority)
        .setContentIntent(pending)
        .build()
      NotificationManagerCompat.from(context).notify(seq.incrementAndGet(), n)
      true
    } catch (e: Throwable) {
      // 通知失败不该影响界面：渠道被系统删掉、权限刚被收回都会走到这里。
      false
    }
  }

  private fun channelOf(kind: String): Channel = when (kind) {
    "ask" -> Channel(
      MainActivity.CHANNEL_ASK, MainActivity.CHANNEL_ASK_NAME,
      MainActivity.CHANNEL_ASK_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH,
    )
    "plan" -> Channel(
      MainActivity.CHANNEL_PLAN, MainActivity.CHANNEL_PLAN_NAME,
      MainActivity.CHANNEL_PLAN_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH,
    )
    "approval" -> Channel(
      MainActivity.CHANNEL_APPROVAL, MainActivity.CHANNEL_APPROVAL_NAME,
      MainActivity.CHANNEL_APPROVAL_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH,
    )
    "error" -> Channel(
      MainActivity.CHANNEL_ERROR, MainActivity.CHANNEL_ERROR_NAME,
      MainActivity.CHANNEL_ERROR_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH,
    )
    else -> Channel(
      MainActivity.CHANNEL_DONE, MainActivity.CHANNEL_DONE_NAME,
      MainActivity.CHANNEL_DONE_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH,
    )
  }

  /**
   * 渠道不存在就建一条。
   *
   * 已存在时直接返回：Android 8.0 之后渠道的重要性归用户所有，
   * 建的时候传更高等级不会把用户的选择改回来，只会白改一次描述。
   */
  private fun ensureChannel(context: Context, channel: Channel) {
    val mgr = context.getSystemService(NotificationManager::class.java) ?: return
    if (mgr.getNotificationChannel(channel.id) != null) return
    val c = NotificationChannel(channel.id, channel.name, channel.importance)
    c.description = channel.desc
    mgr.createNotificationChannel(c)
  }
}
