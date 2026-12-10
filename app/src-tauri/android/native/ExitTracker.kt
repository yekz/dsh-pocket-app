package com.yekz.dshpocket.native

import android.content.Context
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 异常退出检测：区分「用户主动退出」和「崩掉 / 被系统杀」。
 *
 * 为什么需要：未捕获异常和 Rust panic 会落 crash.txt，但进程被系统直接杀掉、
 * 原生 SIGSEGV 这类没有任何堆栈，用户只看到「刚还开着就没了」。
 * 这里用SharedPreferences 的运行标记补一条线索：启动写「运行中」，
 * 真正退出写「正常」，下次启动若还是「运行中」就说明上次非正常结束。
 *
 * 只记事实，不猜原因：提示写「上次异常退出」，原因要看诊断日志与崩溃记录。
 */
object ExitTracker {
  private const val PREFS = "dsh_pocket_exit"
  private const val KEY_RUN_STATE = "run_state"
  private const val KEY_LAST_EXIT_AT = "last_exit_at"
  private const val KEY_TIMELINE = "timeline"
  private const val STATE_RUNNING = "running"
  private const val STATE_NORMAL = "normal"
  private const val TIMELINE_LIMIT = 20

  private var prefs: android.content.SharedPreferences? = null
  /** 一次进程只判一次：Activity 重建不该反复弹「上次异常退出」。 */
  private var checkedThisProcess = false
  private var abnormalInfo = ""
  private var timelineCache: List<String> = emptyList()

  /** 任何崩溃发生前调用：通常在 MainActivity.onCreate。 */
  fun init(context: Context) {
    // MainActivity 在 createNotifyChannels 之前调到这里：语言先落定，通知渠道名才能用当前语言。
    LocalePrefs.init(context.applicationContext)
    prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val p = prefs ?: return
    if (checkedThisProcess) return
    checkedThisProcess = true

    val previous = p.getString(KEY_RUN_STATE, "")
    val now = stamp()
    if (previous == STATE_RUNNING) {
      val lastAt = p.getString(KEY_LAST_EXIT_AT, "")
      abnormalInfo = if (lastAt.isNullOrBlank()) {
        GeneratedStrings.t("上次异常退出（时间未知）")
      } else {
        GeneratedStrings.t("上次异常退出，最后活跃于 {time}", mapOf("time" to lastAt.toString()))
      }
      appendTimeline("$now  启动 · 检测到上次异常退出")
    } else {
      appendTimeline("$now  启动")
    }
    // 覆盖成运行中：只有下次真正正常退出才会改回 normal。
    p.edit().putString(KEY_RUN_STATE, STATE_RUNNING).apply()
  }

  /** 进入后台 / 页面暂停时记最后活跃时间：被杀时至少知道几点还在用。 */
  fun markBackground() {
    val p = prefs ?: return
    p.edit().putString(KEY_LAST_EXIT_AT, stamp()).apply()
  }

  /** 用户主动退出（onDestroy 且 isFinishing）。 */
  fun markNormalExit() {
    val p = prefs ?: return
    val now = stamp()
    p.edit()
      .putString(KEY_RUN_STATE, STATE_NORMAL)
      .putString(KEY_LAST_EXIT_AT, now)
      .apply()
    appendTimeline("$now  正常退出")
  }

  /** 崩溃页用：非空表示上次是非正常结束。 */
  fun lastAbnormalInfo(): String = abnormalInfo

  /** 退出时间线：最近若干次启动/退出，供崩溃页一起显示。 */
  fun timeline(): String = timelineCache.joinToString("\n")

  private fun appendTimeline(line: String) {
    val p = prefs ?: return
    val next = (timelineCache + p.getString(KEY_TIMELINE, "").orEmpty().lines().filter { it.isNotBlank() } + line)
      .takeLast(TIMELINE_LIMIT)
    timelineCache = next
    p.edit().putString(KEY_TIMELINE, next.joinToString("\n")).apply()
  }

  private fun stamp(): String =
    SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
}
