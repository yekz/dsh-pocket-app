package com.yekz.dshpocket.native

import android.app.Activity

/**
 * 会话账本与提醒判定。
 *
 * 原属 NativeShell：会话「进行中 / 待查看 / 点过没」的账本，以及哪条会话值得提醒、
 * 该走哪个渠道。它们只依赖会话快照、当前会话、视图模式与几个回调，和桥、WebView、
 * 隧道都无关，单独放这里，壳只做委托与转发。
 *
 * [LedgerHost] 是新类的窄依赖：读快照与当前会话、给出提醒弹窗要用的壳动作。
 * 这样本类不持有整个 NativeShell，也不碰 JNI。
 */
internal interface LedgerHost {
  val snapshot: SessionSnapshot
  val bootstrap: Bootstrap
  val currentSessionId: String
  val currentServerId: String
  val shell: ShellActions
}

internal class SessionLedger(
  private val activity: Activity,
  private val host: LedgerHost,
) {
  private val announced = HashMap<SessionKey, String>()

  /** 账本一律按机器加会话索引：两台机器同 id 会话不能互相串已读、已点、提醒。 */
  private fun keyOf(sessionId: String): SessionKey = SessionKey(host.currentServerId, sessionId)
  private fun SessionKey.storageKey(): String = "$serverId|$sessionId"
  private val announcedPrefs by lazy {
    activity.getSharedPreferences("dsh_pocket_notice", android.content.Context.MODE_PRIVATE)
  }

  /** 落盘的去重表读回来一次。第一份快照之前调用即可：init 里这些属性还没初始化。 */
  private var announcedLoaded = false
  private fun ensureAnnouncedLoaded() {
    if (announcedLoaded) return
    announcedLoaded = true
    announcedPrefs.all.forEach { (raw, sig) ->
      if (sig !is String) return@forEach
      val parts = raw.split('|', limit = 2)
      val key = if (parts.size == 2) SessionKey(parts[0], parts[1]) else SessionKey("", raw)
      announced[key] = sig
    }
  }

  /** 记下「这个签名已经叫过」，同时落到磁盘，重启不再重放。 */
  private fun rememberAnnounced(serverId: String, sessionId: String, sig: String) {
    val key = SessionKey(serverId, sessionId)
    announced[key] = sig
    if (announcedPrefs.all.size > 400) announcedPrefs.edit().clear().apply()
    announcedPrefs.edit().putString(key.storageKey(), sig).apply()
  }

  /**
   * 已经跑完、但用户还没点开看过的会话（抽屉「进行中」区里的蓝色那类）。
   *
   * 判据只用一件事：这条会话的 `updatedAt` 比上次点开它时更晚。
   * 不去读宿主的「已读」状态——那条信息不在会话快照里，硬猜会把没看过的
   * 显示成看过了。看过就把它记进 seenAt，updatedAt 再变才会重新变蓝。
   */
  private val seenAt = HashMap<SessionKey, Long>()

  /** 一条会话是不是「已完成待查看」。serverId 必须是这条会话所属的机器。 */
  fun awaitingReview(session: SessionRow, serverId: String): Boolean {
    // Orca 调度只读会话是后台 worker：跑完只回到空闲，不计入用户「待查看」。
    if (session.readOnly || session.orchestrated) return false
    if (session.running || session.blank) return false
    // 当前正在看的那条不算待查看：屏幕上就是它的内容。
    if (serverId == host.currentServerId && session.id == host.currentSessionId) return false
    val stamp = session.updatedAt
    if (stamp <= 0L) return false
    // 账本键按「所属机器」写（seedSeen 用 server.id），这里必须用同一把键查，
    // 否则非当前机器的每条历史会话都查不到时间戳，被误判成待查看涌进进行中。
    return stamp > (seenAt[SessionKey(serverId, session.id)] ?: 0L)
  }

  /** 记下「这条看过了」：点开它、或者它自己的更新被我们看到时调用。 */
  fun markSeen(sessionId: String, stamp: Long) {
    if (sessionId.isEmpty() || stamp <= 0L) return
    val key = keyOf(sessionId)
    val old = seenAt[key] ?: 0L
    if (stamp > old) seenAt[key] = stamp
  }

  /**
   * 已经点过一次的终态会话：进行中区「点过才移出」用的 ack 集合。
   *
   * key 是会话 id（终态里 updatedAt 不再变，单凭 id 就够）。任务完成或失败后
   * 只要没点过，就一直留在「进行中」里让人看见；点过那一下才真正移出。
   */
  private val actionedAt = HashMap<SessionKey, Long>()

  /**
   * 本轮 App 运行期间「见过它非空闲」的会话。
   *
   * 「进行中」区留的是「我看着它跑完、还没点开」，前提是本轮真的跑过它。冷启动时
   * 抽屉里几十条历史会话逐条都是终态，只按「没点过」判的话会一次性全涌进进行中
   * （0.3.119 真机就这么炸的）。所以只有这里登记过的会话，跑完才有资格留一次。
   */
  private val engaged = HashSet<SessionKey>()

  /** 这条会话本轮跑过没有（跑过才谈得上「跑完还没点」）。 */
  fun wasEngaged(sessionId: String, serverId: String = host.currentServerId): Boolean =
    engaged.contains(SessionKey(serverId, sessionId))

  /** 每份新快照登记一次：算出非空闲就算本轮跑过，登记一次就够。 */
  fun trackEngaged(next: SessionSnapshot) {
    for (server in next.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          // 只读的 Orca 调度会话跑完不需要用户点开确认，不进「进行中」的未确认集合。
          if (session.readOnly || session.orchestrated) continue
          if (session.id.isNotEmpty() && stateOf(session, server.id) != SessionState.IDLE) {
            engaged.add(SessionKey(server.id, session.id))
          }
        }
      }
    }
  }

  /** 这条会话的终态是不是已经点过一次（点过就该从「进行中」移出了）。
   *
   * 没有记录 = 没点过。有记录时按 updatedAt 比：新一轮的 updatedAt 更大，旧的那次
   * 点击就作废、重新算没点过。`updatedAt` 取不到（0）时按 0 比——0 不大于记录，
   * 于是「点过」成立；旧写法要求 `stamp > 0L`，这类会话点多少次都出不去。
   */
  fun wasActioned(sessionId: String, stamp: Long, serverId: String = host.currentServerId): Boolean {
    val seen = actionedAt[SessionKey(serverId, sessionId)] ?: return false
    return stamp <= seen
  }

  /** 记下「这条点过了」：从抽屉点开它时调用。只留更大的 stamp，别让旧轮次把新轮次盖掉。 */
  fun markActioned(sessionId: String, stamp: Long) {
    if (sessionId.isEmpty()) return
    val key = keyOf(sessionId)
    val old = actionedAt[key]
    if (old == null || stamp > old) actionedAt[key] = stamp
  }

  /**
   * 一条会话此刻该画成哪种状态。
   *
   * 判定顺序就是紧急程度：卡在等人回答 > 失败没看过 > 正在跑 > 跑完没看过 > 空闲。
   * 失败排在「正在跑」之前：error 是上一轮 turn/end 带回来的终态信号，跑新一轮会清掉，
   * 不会跟在跑里的任务抢。一个人同时只能看一条会话，所以「正在看的这条」永远不算待查看——
   * 屏幕上就是它的内容，再标蓝等于让人反复确认自己正在看的东西。
   */
  fun stateOf(session: SessionRow, serverId: String = host.currentServerId): SessionState = when {
    session.waiting.isNotEmpty() -> SessionState.ASK
    // 失败信号：只在「没点过」时亮红叉，点开一次就降下去，别让人反复看同一个错。
    session.error.isNotEmpty() && !wasActioned(session.id, session.updatedAt, serverId) -> SessionState.ERROR
    session.running -> SessionState.RUNNING
    awaitingReview(session, serverId) -> SessionState.REVIEW
    else -> SessionState.IDLE
  }

  /** 「进行中」清单：抽屉那一列、底栏数字与影子条共用这一份判定。 */
  fun activeSessions(): List<Triple<String, String, SessionRow>> {
    val out = ArrayList<Triple<String, String, SessionRow>>()
    for (server in host.snapshot.servers) {
      // 离线机器的列表是上次回填的缓存，状态停在断开那一刻。
      // 「进行中」回答的是现在还有什么在跑，缓存里的 RUNNING 不算。
      if (!server.online) continue
      for (ws in server.workspaces) {
        for (s in ws.sessions) {
          val isCurrent = server.id == host.currentServerId && s.id == host.currentSessionId
          // 当前会话不靠「看过没点过」留在进行中：人正看着它跑完，不需要再点一下确认。
          val pendingAck = !isCurrent
            && wasEngaged(s.id, server.id) && !wasActioned(s.id, s.updatedAt, server.id)
          if (!s.blank && (stateOf(s, server.id) != SessionState.IDLE || pendingAck)) {
            out.add(Triple(server.id, server.platform, s))
          }
        }
      }
    }
    return out
  }

  /** 当前会话的标题，取不到就空串（顶栏退回机器名）。 */
  fun sessionTitle(): String? {
    val id = host.currentSessionId
    if (id.isEmpty()) return null
    for (server in host.snapshot.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          if (session.id == id) return session.title.takeIf { it.isNotEmpty() }
        }
      }
    }
    return null
  }

  /** 一条会话在快照里的更新时间，取不到就 0（意味着「没有可比的基准」）。 */
  fun updatedAtOf(sessionId: String): Long {
    for (server in host.snapshot.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          if (session.id == sessionId) return session.updatedAt
        }
      }
    }
    return 0L
  }

  /** 第一次见到一条会话时，把它当前的时间当作「已看过」。 */
  fun seedSeen(next: SessionSnapshot) {
    for (server in next.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          val key = SessionKey(server.id, session.id)
          if (!seenAt.containsKey(key)) seenAt[key] = session.updatedAt
        }
      }
    }
  }

  /** 同一时刻只弹一个提醒；关掉之前来的新事件留到下一次快照再说。 */
  private var alertShowing = false

  /** 第一份快照只铺底不弹窗：冷启动时把历史待答全弹一遍等于一次弹了十条。 */
  private var alertsPrimed = false

  /** App 是否在前台。前台有对话框，后台只有系统通知能叫人回来。 */
  private var foreground = true

  /** MainActivity 的生命周期回调入口。 */
  fun setForeground(on: Boolean) {
    foreground = on
  }

  /** 把「现在就有待答/待查看」的会话记成「已提醒过」，不弹窗。 */
  internal fun primeAlerts(next: SessionSnapshot) {
    ensureAnnouncedLoaded()
    for (server in next.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          val sig = alertSignature(session, server.id) ?: continue
          rememberAnnounced(server.id, session.id, sig)
        }
      }
    }
    alertsPrimed = true
  }

  /** 这条会话「值得提醒」时的签名；空闲或正在跑返回 null（跑完了才算一件事）。 */
  private fun alertSignature(session: SessionRow, serverId: String): String? {
    // Orca 调度只读会话由 Orca 协调器管理：完成、等待、失败都不弹窗、不发系统通知。
    if (session.readOnly || session.orchestrated) return null
    return when (stateOf(session, serverId)) {
    SessionState.ASK -> "ask:${session.waiting}"
    SessionState.REVIEW -> "review:${session.updatedAt}"
    // 跑挂了也得叫一声：只在抽屉里画个红叉，人得自己想起来去翻。
    SessionState.ERROR -> "error:${session.updatedAt}"
    else -> null
    }
  }

  /** 这次提醒该走哪个通知渠道。 */
  private fun noticeKindOf(session: SessionRow, serverId: String): String = when (stateOf(session, serverId)) {
    SessionState.ASK -> session.waitKind.ifEmpty { "ask" }
    SessionState.REVIEW -> "done"
    SessionState.ERROR -> "error"
    else -> "done"
  }

  /**
   * 弹窗用哪种提醒类型。通知渠道是字符串（要传给系统通知），弹窗要的是
   * [NoticeKind] 这种明确类型：完成与失败不能再压成 asking:Boolean。
   */
  private fun dialogKindOf(session: SessionRow, serverId: String): NoticeKind = when (stateOf(session, serverId)) {
    SessionState.ASK -> when (session.waitKind) {
      "plan" -> NoticeKind.PLAN
      "approval" -> NoticeKind.APPROVAL
      else -> NoticeKind.ASK
    }
    SessionState.REVIEW -> NoticeKind.DONE
    SessionState.ERROR -> NoticeKind.ERROR
    else -> NoticeKind.DONE
  }

  /** 通知的标题与正文：机器名进标题，会话标题进正文，锁屏上一眼分得清是哪台在叫。 */
  private fun noticeText(server: ServerSessions, session: SessionRow, kind: String): Pair<String, String> {
    val host = server.name.ifEmpty { "DSH Pocket" }
    val title = session.title.ifEmpty { GeneratedStrings.t("未命名会话") }
    return when (kind) {
      "ask" -> GeneratedStrings.t("{host} · 等你回答", mapOf("host" to host)) to "$title：${session.waiting}"
      "plan" -> GeneratedStrings.t("{host} · 计划评审", mapOf("host" to host)) to "$title：${session.waiting}"
      "approval" -> GeneratedStrings.t("{host} · 待审批", mapOf("host" to host)) to "$title：${session.waiting}"
      "error" -> GeneratedStrings.t("{host} · 任务失败", mapOf("host" to host)) to "$title：${session.error}"
      else -> GeneratedStrings.t("{host} · 任务完成", mapOf("host" to host)) to GeneratedStrings.t("{title}：跑完了，点开看结果", mapOf("title" to title))
    }
  }

  /** 检查这一份快照里有没有「刚发生」的待处理事件，有就弹一次窗。 */
  fun maybeAlert(next: SessionSnapshot) {
    // 中间快照里的离线/陈旧只是「还没轮到」，不能当成新的待处理事件去提醒。
    if (next.pending) return
    if (!alertsPrimed) {
      primeAlerts(next)
      return
    }
    if (alertShowing) return
    ensureAnnouncedLoaded()
    for (server in next.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          if (session.blank || (server.id == host.currentServerId && session.id == host.currentSessionId)) continue
          val sig = alertSignature(session, server.id) ?: continue
          if (announced[SessionKey(server.id, session.id)] == sig) continue
          rememberAnnounced(server.id, session.id, sig)
          alertShowing = true
          // 后台只有系统通知能叫人，前台已经有对话框，不重复响。
          // 正在看的那台也不发：页面自己那条轮询通道已经为它发过了。
          if (!foreground && server.id != host.currentServerId) {
            val kind = noticeKindOf(session, server.id)
            val text = noticeText(server, session, kind)
            NoticePost.post(activity, kind, text.first, text.second)
          }
          val serverLabel = server.name.ifEmpty { "DSH Pocket" }
          val workspaceLabel = ws.title.ifBlank { ws.path.substringAfterLast('/') }
          SessionNoticeDialog(
            activity,
            host.shell,
            server.id,
            session,
            dialogKindOf(session, server.id),
            serverLabel,
            workspaceLabel,
          ) { alertShowing = false }.show()
          return
        }
      }
    }
  }

  /** 供壳查询：第一份快照是否已铺底（壳决定是否走 prime 分支）。 */
  fun isPrimed(): Boolean = alertsPrimed
}
