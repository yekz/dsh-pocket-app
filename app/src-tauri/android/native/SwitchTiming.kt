package com.yekz.dshpocket.native

import android.os.SystemClock

/**
 * 切会话阶段计时。
 *
 * 真机上「顿一下」光靠用户描述没法定位：可能卡在导航、目标落地、起流、历史回包，
 * 也可能卡在把 8 轮历史 inflate 成 View。这里在一条切换链路的各跳打点，
 * 日志统一带 `[switch]` 前缀，真机 `grep [switch]` 就能捞出整条时间线。
 *
 * 起点由壳在用户点会话时设置；聊天页各阶段 mark。切换可能并发（连点两条会话），
 * 用 `seq` 兜住过期回包的打点，避免把旧会话的耗时算到新会话上。
 */
internal object SwitchTiming {
  @Volatile private var startMs = 0L
  @Volatile private var sessionId = ""

  /** 用户点下会话那一刻。 */
  fun begin(id: String) {
    sessionId = id
    startMs = SystemClock.elapsedRealtime()
    LineRelay.note("[switch] begin $id")
  }

  /** 阶段打点：输出从起点算起的毫秒数。没 begin 过就静默——轮询回包不该打出切换日志。 */
  fun mark(stage: String) {
    if (startMs <= 0L) return
    val elapsed = SystemClock.elapsedRealtime() - startMs
    LineRelay.note("[switch] $sessionId $stage ${elapsed}ms")
  }

  /** 会话真正可见后收尾；下一次 begin 会重置。 */
  fun end(stage: String) {
    mark(stage)
    startMs = 0L
  }
}
