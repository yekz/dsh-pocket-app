package com.yekz.dshpocket.native

/**
 * 原生壳的唯一状态家（B0）。
 *
 * 身份、业务快照、UI 开合态只在这里有一份。Activity、NativeShell 与各个 View
 * 都不存副本，只读这里的投影。主题重挂只换订阅、不清状态，因为 Activity 本身
 * 不因 uiMode 重建。
 *
 * 写入只有一条路：[dispatch]。门控顺序固定：去重 → 身份 → 代次。
 * 顺序不能换：先去重再判身份，才能让同一帧在所有会话都只处理一次；
 * 先判身份再去重，跨会话的旧帧会占用 gen，把当前会话的新帧挡掉。
 */
data class SessionKey(val serverId: String = "", val sessionId: String = "") {
  val isEmpty: Boolean get() = serverId.isEmpty() && sessionId.isEmpty()
}

/** 业务域的显式状态。失败必须落到 [Failed]，不允许静默沿用旧值。 */
sealed class Domain<out T> {
  object Idle : Domain<Nothing>()
  object Loading : Domain<Nothing>()
  data class Ready<T>(val value: T) : Domain<T>()
  data class Failed<T>(val reason: String) : Domain<T>()
}

/** 跨壳要保住的 UI 开合态。每帧变化的拖拽位移、滚动位置不在这里。 */
data class ChromeState(
  val drawerOpen: Boolean = false,
  val rightOpen: Boolean = false,
  val chatOpen: Boolean = false,
  val livePanelOpen: Boolean = false,
  val composerExpanded: Boolean = false,
  val panelStack: List<String> = emptyList(),
)

data class NativeState(
  val gen: Long = 0L,
  val identity: SessionKey = SessionKey(),
  val viewMode: String = "native",
  val pageKind: String = "localApp",
  val sessions: Domain<Any> = Domain.Idle,
  val status: Domain<Any> = Domain.Idle,
  val live: Domain<Any> = Domain.Idle,
  val credits: Domain<Any> = Domain.Idle,
  val artifacts: Domain<Any> = Domain.Idle,
  val chrome: ChromeState = ChromeState(),
)

/** 一次写入。身份与代次由投递方填写，Store 统一门控。 */
sealed class StateIntent {
  abstract val gen: Long
  abstract val identity: SessionKey

  data class IdentityChanged(
    override val gen: Long,
    override val identity: SessionKey,
    val viewMode: String,
    val pageKind: String,
  ) : StateIntent()

  data class DomainReady(
    override val gen: Long,
    override val identity: SessionKey,
    val domain: String,
    val value: Any,
  ) : StateIntent()

  data class DomainFailed(
    override val gen: Long,
    override val identity: SessionKey,
    val domain: String,
    val reason: String,
  ) : StateIntent()

  data class ChromeChanged(
    override val gen: Long,
    override val identity: SessionKey,
    val chrome: ChromeState,
  ) : StateIntent()
}

class NativeStateStore {
  var current: NativeState = NativeState()
    private set

  /** 已应用的最大代次。桥回包与推事件都按它丢弃旧帧。 */
  var appliedGen: Long = 0L
    private set

  private val seenGens = HashSet<Long>()
  private val listeners = ArrayList<(NativeState, StateIntent) -> Unit>()

  fun observe(listener: (NativeState, StateIntent) -> Unit) {
    listeners.add(listener)
  }

  /**
   * 本地 UI 开合态的写入口。开合不来自 Rust，没有代次，因此不走 [dispatch] 的
   * 身份/代次门控；但写入仍集中在这里，Activity 与 Shell 不再各存一份。
   */
  fun setChrome(transform: (ChromeState) -> ChromeState) {
    val next = transform(current.chrome)
    if (next == current.chrome) return
    current = current.copy(chrome = next)
    listeners.toList().forEach { it(current, StateIntent.ChromeChanged(0L, current.identity, next)) }
  }

  fun clear() {
    current = NativeState()
    appliedGen = 0L
    seenGens.clear()
    listeners.clear()
  }

  /**
   * 唯一写入口。返回 false 表示这一帧被门控丢弃。
   *
   * 身份不符的回包只当「调用完成」，禁止改状态。冷启动早帧两边都没有身份，
   * 允许先落地，等 nav 的权威身份到了再覆盖。
   */
  fun dispatch(intent: StateIntent): Boolean {
    if (!seenGens.add(intent.gen)) return false
    if (!matchesIdentity(intent.identity)) return false
    if (intent.gen > 0L && intent.gen <= appliedGen) return false
    appliedGen = maxOf(appliedGen, intent.gen)
    current = reduce(current, intent)
    listeners.toList().forEach { it(current, intent) }
    return true
  }

  private fun matchesIdentity(incoming: SessionKey): Boolean {
    if (incoming.isEmpty) return true
    val mine = current.identity
    if (mine.isEmpty) return true
    return incoming.serverId == mine.serverId && incoming.sessionId == mine.sessionId
  }

  private fun reduce(state: NativeState, intent: StateIntent): NativeState =
    when (intent) {
      is StateIntent.IdentityChanged -> state.copy(
        gen = intent.gen,
        identity = intent.identity,
        viewMode = intent.viewMode,
        pageKind = intent.pageKind,
      )

      is StateIntent.DomainReady -> state.withDomain(intent.domain, Domain.Ready(intent.value), intent.gen)
      is StateIntent.DomainFailed -> state.withDomain(intent.domain, Domain.Failed(intent.reason), intent.gen)
      is StateIntent.ChromeChanged -> state.copy(gen = intent.gen, chrome = intent.chrome)
    }

  private fun NativeState.withDomain(domain: String, value: Domain<Any>, gen: Long): NativeState =
    when (domain) {
      "sessions" -> copy(sessions = value, gen = gen)
      "status" -> copy(status = value, gen = gen)
      "live" -> copy(live = value, gen = gen)
      "credits" -> copy(credits = value, gen = gen)
      "artifacts" -> copy(artifacts = value, gen = gen)
      else -> this
    }
}
