package com.yekz.dshpocket.native

import android.graphics.Bitmap
import org.json.JSONObject

/**
 * 一张待发图片：文件名 + MIME + 裸 base64，外加读图时顺带解好的缩略图。
 * 从 View 挪到这里：本地已发快照跟着会话走，控制器要能持有它。
 */
internal data class ChatAttachment(
  val name: String,
  val mimeType: String,
  val base64: String,
  val thumb: Bitmap,
)

/**
 * 一条本地已发但未落盘的消息：requestId + 文本 + 原图。只属于当前会话。
 * id 由 Kotlin 分配，经 send 端点写成宿主 user/message 的 source.rpcId，用于精确认领。
 */
internal data class PendingLocal(
  val id: String,
  val text: String,
  val images: List<ChatAttachment>,
  /** true=已在会话窗口画过气泡。排队中的消息为 false，历史重画不能把它补进会话。 */
  var drawn: Boolean = false,
)

/**
 * 一帧该如何渲染：控制器只做协议解析与会话过滤，产出的动作交给 View 执行。
 * 每个分支携带 View 渲染所需的数据，View 不重复做 type 判定。
 */
internal sealed class FrameEvent {
  data class Assistant(val data: JSONObject?) : FrameEvent()
  data class User(val data: JSONObject?) : FrameEvent()
  data class ToolResult(val data: JSONObject?) : FrameEvent()
  data class SubCall(val data: JSONObject?, val done: Boolean) : FrameEvent()
  data class Chunk(val data: JSONObject?) : FrameEvent()
  /** 轮末数据必须随帧带到 View：失败的归轮显示取 data.reason，不能只读会话级快照。 */
  data class TurnEnd(val data: JSONObject?) : FrameEvent()
  object StepStart : FrameEvent()
  data class Step(val event: JSONObject) : FrameEvent()
  /** 别的会话的帧或无法解析的帧，丢弃不画。 */
  object Dropped : FrameEvent()
}

/**
 * 轮末失败摘要。宿主把原因放在 data.reason；message 优先，code 兜底，两者都缺给默认文案。
 * 这里只做协议取值，不猜轮次：轮号由宿主 data.turn 在回放层决定。
 */
internal fun turnEndErrorOf(data: JSONObject?): String {
  val reason = data?.optJSONObject("reason") ?: return ""
  if (reason.optString("kind") != "error") return ""
  val error = reason.optJSONObject("error")
  val detail = error?.optString("message", "").orEmpty().ifEmpty { error?.optString("code", "").orEmpty() }
  return detail.ifEmpty { GeneratedStrings.t("任务异常终止") }
}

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
/** 冷启动取数的四个阶段：就绪门 → 必需首波 → 流连上后的可选数据 → 稳态。 */
internal enum class StartupPhase { WAIT_READY, WAVE1, WAVE2, STEADY }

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
  // ---- 轮询：三个 tick 共用一个 Handler Runnable ----
  // 原来 stats/queue/card 各起一条 postDelayed，每拍各自 onFrame 对齐一次会话、各自排一次。
  // 合成一条 tick：每拍只对齐一次会话，按计数分派到各自的间隔，三个回调的频次不变。
  /** 统一 tick 的句柄。 */
  private var statsPoll: Runnable? = null
  /** tick 计数：THz 间隔换算成拍数，保住 stats 2500 / queue 2000 / card 2500 的原有频次。 */
  private var pollTickCount = 0L
  /** 三条轮询各自的在途标记：上一轮没回来就跳过，慢链路上不再堆叠请求。 */
  private val pollInFlight = BooleanArray(3)
  /** 在途兜底定时器：回包丢了也要按时放行，不能让这一路永久停摆。 */
  private val pollTimers = arrayOfNulls<Runnable>(3)
  /** 轮询代次：换会话/重启轮询时自增，旧回包与旧兜底定时器不能再放行新会话的门。 */
  private var pollGeneration = 0
  /** 每路请求发起时的代次，pollDone 据此拒绝过期回包。 */
  private val pollFireGeneration = IntArray(3)
  /** 每路请求发起时的会话，旧会话回包不能放行新会话的门。 */
  private val pollFireSession = arrayOfNulls<String>(3)

  companion object {
    const val STATS_POLL_MS = 2500L
    const val QUEUE_POLL_MS = 2000L
    const val CARD_POLL_MS = 2500L
    const val CARD_FIRST_DELAY_MS = 800L
    /** 统一 tick 周期：取三个间隔的最大公约数，分派时用计数还原各自间隔。 */
    const val POLL_TICK_MS = 500L
    /** 轮询通道编号：stats / queue / card 各占一个，互不阻塞。 */
    const val POLL_STATS = 0
    const val POLL_QUEUE = 1
    const val POLL_CARD = 2
    /** 回包丢失时的兜底：15 秒后无论如何放开在途门，避免慢链路永久停摆。 */
    const val POLL_TIMEOUT_MS = 15_000L
    /** 首波历史最多试三次：三次都失败说明目标确实没就绪，再试只是刷日志。 */
    const val MAX_WAVE1_TRIES = 3
  }

  // ---- 冷启动阶段门禁 ----
  /** 当前阶段。换会话/关页回到 WAIT_READY，由 connect 重新推进。 */
  var startupPhase: StartupPhase = StartupPhase.WAIT_READY
    private set
  private var wave1Tries = 0

  /** 回到等待门。resetForSession 调它，避免上一会话的阶段残留。 */
  fun resetStartup() {
    startupPhase = StartupPhase.WAIT_READY
    wave1Tries = 0
  }

  /** 首波：只在 WAIT_READY 时放行一次。返回 false 表示这一轮已经发过。 */
  fun enterWave1(): Boolean {
    if (startupPhase != StartupPhase.WAIT_READY) return false
    startupPhase = StartupPhase.WAVE1
    wave1Tries++
    return true
  }

  /** 第二波：流连上才推进，WAVE1 之前不允许跳过。 */
  fun enterWave2(): Boolean {
    if (startupPhase != StartupPhase.WAVE1) return false
    startupPhase = StartupPhase.WAVE2
    return true
  }

  /** 历史首波失败是否还要重试。超上限或已进 WAVE2 就不再重试。 */
  fun retryHistory(): Boolean {
    if (startupPhase != StartupPhase.WAVE1) return false
    if (wave1Tries >= MAX_WAVE1_TRIES) return false
    wave1Tries++
    return true
  }

  /**
   * 统一轮询 tick：一条 Runnable 驱动 stats / queue / card 三个回调。
   *
   * 每拍只做一次 [syncFromShell]。换会话时本次不补排——connect 会重排，避免旧会话
   * 的 tick 继续取数。三个回调按各自间隔的拍数触发，频次与合并前三定时器完全一致。
   */
  private val pollTick = object : Runnable {
    override fun run() {
      if (syncFromShell()) return
      pollTickCount += 1
      // 单调计数取模：三个周期互不干扰。stats 每 5 拍、queue 每 4 拍、card 每 5 拍（首次错开）。
      if (pollTickCount % (STATS_POLL_MS / POLL_TICK_MS) == 0L) firePoll(POLL_STATS) { onStatsTick() }
      if (pollTickCount % (QUEUE_POLL_MS / POLL_TICK_MS) == 0L) firePoll(POLL_QUEUE) { onQueueTick() }
      if (pollTickCount >= CARD_FIRST_DELAY_MS / POLL_TICK_MS &&
        (pollTickCount - CARD_FIRST_DELAY_MS / POLL_TICK_MS) % (CARD_POLL_MS / POLL_TICK_MS) == 0L
      ) firePoll(POLL_CARD) { onCardTick() }
      scheduler.postDelayed(this, POLL_TICK_MS)
    }
  }

  /**
   * 有在途门的轮询触发。上一轮没回来就跳过这一拍——慢链路上 2.5 秒一发，
   * 回包 30 秒才到时，没有这道门就会堆出十条并发请求，把隧道占满。
   */
  fun firePoll(kind: Int, action: () -> Unit) {
    if (pollInFlight[kind]) return
    pollInFlight[kind] = true
    val gen = pollGeneration
    val session = sessionIdOf()
    pollFireGeneration[kind] = gen
    pollFireSession[kind] = session
    val timer = Runnable {
      // 旧代次的兜底定时器不能放开新会话已经 armed 的门。
      if (gen != pollGeneration) return@Runnable
      pollInFlight[kind] = false
      pollTimers[kind] = null
    }
    pollTimers[kind] = timer
    scheduler.postDelayed(timer, POLL_TIMEOUT_MS)
    action()
  }

  /**
   * 回包到达后提前放行，不必等 15 秒兜底。
   *
   * 只认发起时的会话与代次：切会话后旧回包到达时，新会话可能已经 armed 同一通道，
   * 无条件放开会让两条并发请求的回包互相放行，慢链路上就会继续堆请求。
   */
  fun pollDone(kind: Int, sessionId: String) {
    if (sessionId != pollFireSession[kind]) return
    if (pollFireGeneration[kind] != pollGeneration) return
    pollInFlight[kind] = false
    pollTimers[kind]?.let { scheduler.removeCallbacks(it) }
    pollTimers[kind] = null
  }

  /** 一次起齐三条轮询。首次延后一拍，让首屏历史与流先站稳。 */
  fun startAllPolls() {
    stopAllPolls()
    pollTickCount = 0
    statsPoll = pollTick
    scheduler.postDelayed(pollTick, CARD_FIRST_DELAY_MS)
  }

  fun stopAllPolls() {
    pollGeneration++
    statsPoll?.let { scheduler.removeCallbacks(it) }
    statsPoll = null
    for (kind in 0..2) {
      pollTimers[kind]?.let { scheduler.removeCallbacks(it) }
      pollTimers[kind] = null
      pollFireSession[kind] = null
      pollInFlight[kind] = false
    }
    onCardsCleared()
  }

  // 兼容原调用点：三个 start 都归一到同一条 tick，重复调用被 startAllPolls 的 stop 吞掉。
  fun startStatsPoll() = startAllPolls()
  fun startQueuePoll() = startAllPolls()
  fun startCardPoll() = startAllPolls()
  fun stopStatsPoll() = stopAllPolls()
  fun stopQueuePoll() = stopAllPolls()
  fun stopCardPoll() = stopAllPolls()

  /** 当前画面属于哪条会话：换会话要整块重画，实时帧也只认这条。 */
  var renderedSessionId: String = ""
    private set

  /**
   * 本地已发但未落盘的消息快照。历史两段式注入会在首连时整体重画消息区，
   * 若用户消息还没进历史，重画会抹掉刚发的气泡。这里留快照补回。
   * 它是会话状态：换会话必须清掉，否则上一会话的消息与图片会被画进新会话。
   */
  private val pendingLocal = ArrayList<PendingLocal>()

  fun addPending(id: String, text: String, images: List<ChatAttachment>) {
    pendingLocal.add(PendingLocal(id, text, images))
  }

  /**
   * 按 requestId 找本机快照。id 非空时只认 id——连发两条相同文本时，
   * 文本兜底会把第二条认成第一条，第二帧的气泡和图片就丢了。
   * 只有旧插件不回显 id 才退文本，且只认还没被认领的那一条。
   */
  fun pendingFor(id: String, text: String): PendingLocal? {
    if (id.isNotEmpty()) return pendingLocal.firstOrNull { it.id == id }
    return pendingLocal.firstOrNull { it.text == text && !it.drawn }
  }

  /** 这一条是否已经画进会话窗口。画过的帧（含重连回放）不能再画第二遍。 */
  fun isDrawn(id: String, text: String): Boolean {
    if (id.isNotEmpty()) return pendingLocal.any { it.id == id && it.drawn }
    return pendingLocal.any { it.text == text && it.drawn }
  }

  /** 画完就标记。标记留在快照里，直到落盘或失败才撤掉。 */
  fun markDrawn(id: String, text: String) {
    pendingFor(id, text)?.drawn = true
  }

  /** 发送失败、或历史已落盘时按 id 撤掉一条快照。 */
  fun dropPending(id: String) {
    val pending = pendingLocal.firstOrNull { it.id == id } ?: return
    pendingLocal.remove(pending)
  }

  /** 历史重画只读快照：补回气泡后仍要留着认领服务端帧。 */
  fun peekPending(): List<PendingLocal> = pendingLocal.toList()

  fun clearPending() {
    pendingLocal.clear()
  }

  /**
   * 一次取数的会话判据：回调拿着发起时的 sessionId，确认画面还是那条才允许画。
   * 取数时会话非空才认；空 id 的请求本来就不会发出。
   */
  fun belongsTo(sessionId: String): Boolean {
    return sessionId.isNotEmpty() && sessionId == renderedSessionId
  }

  /** 历史只拉一次；首连失败时回滚，让下一次 try 能补拉。 */
  var historyLoaded: Boolean = false

  // ---- 历史向上分页：游标跟着会话走，换会话必须清零，否则把上一条会话的页接进新会话 ----
  /** 下一页起点：后端只回 seq < before 的轮。首屏回包的 nextBefore 写这里。 */
  var historyBefore: Int = 0
  /** 宿主序号游标：尾部窗口只派生 limit 轮时，轮序号会归零，翻页改用这个 seq。 */
  var historyBeforeSeq: Int = 0
  /** 还有没有更早的轮；首屏 nextBefore=0 表示已经到最早。 */
  var historyHasMore: Boolean = false
  /** 一次只发一个分页请求：到顶监听会被补偿滚动反复触发，没有锁会连拉同一页。 */
  var historyLoading: Boolean = false

  /** 清掉分页游标与加载锁。换会话、关页时随 resetTiming 一起调。 */
  fun resetHistoryPaging() {
    historyBefore = 0
    historyBeforeSeq = 0
    historyHasMore = false
    historyLoading = false
  }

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
    pollGeneration++
    onSessionSwitched()
    return true
  }

  /** 记录当前会话身份，来自 View 的 show() 入口。换身份即换代次，旧回包不再匹配。 */
  fun setSessionId(id: String) {
    if (id != renderedSessionId) pollGeneration++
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
    resetHistoryPaging()
    pendingLocal.clear()
    firstFrameMs = 0L
    lastFrameMs = 0L
    busy = false
    runStartedAt = 0L
  }

  /**
   * 解析一帧成渲染动作：JSON 解析、跨会话过滤、双层 type 分派都在这里。
   * View 只按返回的 [FrameEvent] 调对应 handler，不再自己做协议判定。
   */
  fun parseFrame(data: String): FrameEvent {
    val frame = runCatching { JSONObject(data) }.getOrNull() ?: return FrameEvent.Dropped
    // 流是全宿主共享的：别的会话的帧不能画进这一屏。
    val frameSession = frame.optString("sessionId", "")
    if (frameSession.isNotEmpty() && renderedSessionId.isNotEmpty() && frameSession != renderedSessionId) {
      return FrameEvent.Dropped
    }
    noteTime(frame.optLong("time", 0L))
    return when (frame.optString("type")) {
      "session/event" -> {
        val ev = frame.optJSONObject("event") ?: return FrameEvent.Dropped
        noteTime(ev.optLong("time", 0L))
        when (ev.optString("type")) {
          "assistant/message" -> FrameEvent.Assistant(ev.optJSONObject("data"))
          "user/message" -> FrameEvent.User(ev.optJSONObject("data"))
          "tool/result" -> FrameEvent.ToolResult(ev.optJSONObject("data"))
          "tool/ptc-dispatch-start" -> FrameEvent.SubCall(ev.optJSONObject("data"), false)
          "tool/ptc-dispatch" -> FrameEvent.SubCall(ev.optJSONObject("data"), true)
          "agent/assistant-stream" -> FrameEvent.Chunk(ev.optJSONObject("data"))
          "turn/end" -> FrameEvent.TurnEnd(ev.optJSONObject("data"))
          "step/start" -> FrameEvent.StepStart
          else -> FrameEvent.Step(ev)
        }
      }
      "agent/assistant-stream" -> FrameEvent.Chunk(frame.optJSONObject("data"))
      else -> FrameEvent.Dropped
    }
  }
}
