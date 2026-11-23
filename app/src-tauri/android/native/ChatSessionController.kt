package com.yekz.dshpocket.native

/**
 * 聊天页的会话运行时状态（不含 View）。
 *
 * 原属 NativeChatView 的一组标量：当前会话身份、历史拉取标记、生成态、帧计时。
 * 它们没有任何 View 引用，调度与渲染都通过窄回调交给 View。这样切会话判定、
 * busy 计时、帧计时可以独立测试，也不再散落在 View 的方法里。
 *
 * 时序约定（迁移时逐条保留，见 design 文档 §5）：
 * - [syncFromShell] 命中后由 View 执行 resetForSession + connect，顺序不能反。
 * - [markBusy] 开启时记 runStartedAt，关闭时清零；updateSendButton 由 View 收。
 * - [noteTime] 首帧只记一次，末帧取最大值。
 */
/** 定时器通道：View 的 Handler。控制器不持有 View，只通过这些函数排/撤任务。 */
internal interface ChatScheduler {
  fun postDelayed(task: Runnable, delayMs: Long)
  fun removeCallbacks(task: Runnable)
}

internal class ChatSessionController(
  private val sessionIdOf: () -> String,
  private val onSessionSwitched: () -> Unit,
  private val scheduler: ChatScheduler,
  private val onStatsTick: () -> Unit,
  private val onQueueTick: () -> Unit,
  private val onCardTick: () -> Unit,
  private val onCardsCleared: () -> Unit,
) {
  // ---- 轮询句柄：调度归控制器，tick 的具体取数与渲染交给 View ----
  private var cardPoll: Runnable? = null
  private var statsPoll: Runnable? = null
  private var queuePoll: Runnable? = null

  companion object {
    const val STATS_POLL_MS = 2500L
    const val QUEUE_POLL_MS = 2000L
    const val CARD_POLL_MS = 2500L
    const val CARD_FIRST_DELAY_MS = 800L
  }

  /** 提问卡轮询：首次 800ms 后起，之后按间隔。 */
  fun startCardPoll() {
    stopCardPoll()
    val task = object : Runnable {
      override fun run() {
        onCardTick()
        scheduler.postDelayed(this, CARD_POLL_MS)
      }
    }
    cardPoll = task
    scheduler.postDelayed(task, CARD_FIRST_DELAY_MS)
  }

  fun stopCardPoll() {
    cardPoll?.let { scheduler.removeCallbacks(it) }
    cardPoll = null
    onCardsCleared()
  }

  /** 统计轮询：每拍先对齐会话，已切换则本次不补排（connect 会重排）。 */
  fun startStatsPoll() {
    stopStatsPoll()
    val task = object : Runnable {
      override fun run() {
        if (syncFromShell()) return
        onStatsTick()
        scheduler.postDelayed(this, STATS_POLL_MS)
      }
    }
    statsPoll = task
    scheduler.postDelayed(task, STATS_POLL_MS)
  }

  fun stopStatsPoll() {
    statsPoll?.let { scheduler.removeCallbacks(it) }
    statsPoll = null
  }

  /** 排队消息轮询：每拍先对齐会话。 */
  fun startQueuePoll() {
    stopQueuePoll()
    val task = object : Runnable {
      override fun run() {
        if (syncFromShell()) return
        onQueueTick()
        scheduler.postDelayed(this, QUEUE_POLL_MS)
      }
    }
    queuePoll = task
    scheduler.postDelayed(task, QUEUE_POLL_MS)
  }

  fun stopQueuePoll() {
    queuePoll?.let { scheduler.removeCallbacks(it) }
    queuePoll = null
  }

  /** 当前画面属于哪条会话：换会话要整块重画，实时帧也只认这条。 */
  var renderedSessionId: String = ""
    private set

  /** 历史只拉一次；首连失败时回滚，让下一次 try 能补拉。 */
  var historyLoaded: Boolean = false

  /** 首帧与末帧时间，用于进行中文案的实时耗时。 */
  var firstFrameMs: Long = 0L
    private set
  var lastFrameMs: Long = 0L
    private set

  /** 本轮是否正在生成；开启时记运行起点。 */
  var busy: Boolean = false
    private set
  var runStartedAt: Long = 0L
    private set

  /**
   * 壳换了目标会话就跟上。命中返回 true，表示 View 已收到切换回调。
   * 判定与写身份在这里，副作用（清屏、重连）交给 [onSessionSwitched]。
   */
  fun syncFromShell(): Boolean {
    val target = sessionIdOf()
    if (target.isEmpty() || target == renderedSessionId) return false
    renderedSessionId = target
    onSessionSwitched()
    return true
  }

  /** 记录当前会话身份，来自 View 的 show() 入口。 */
  fun setSessionId(id: String) {
    renderedSessionId = id
  }

  /** 生成态切换：开时记起点，关时清零。UI 更新交给调用方。 */
  fun setBusy(next: Boolean) {
    if (next && !busy) runStartedAt = System.currentTimeMillis()
    if (!next) runStartedAt = 0L
    busy = next
  }

  /** 帧计时：首帧只记一次，末帧取最大。 */
  fun noteTime(t: Long) {
    if (t <= 0L) return
    if (firstFrameMs == 0L) firstFrameMs = t
    lastFrameMs = maxOf(lastFrameMs, t)
  }

  /** 换会话或关页时清掉计时与历史标记，逻辑集中在这里。 */
  fun resetTiming() {
    historyLoaded = false
    firstFrameMs = 0L
    lastFrameMs = 0L
    busy = false
    runStartedAt = 0L
  }
}
