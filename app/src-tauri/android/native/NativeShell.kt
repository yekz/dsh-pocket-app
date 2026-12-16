package com.yekz.dshpocket.native

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Uri
import android.net.Network
import android.net.NetworkCapabilities
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.yekz.dshpocket.MainActivity
import org.json.JSONObject
import java.io.File
import java.util.Locale

/**
 * 原生壳的宿主：所有原生层挂在这个 FrameLayout 上，位于 WebView 之上。
 *
 * 关键取舍：**抽屉是覆盖式的，不推页面**。
 * 旧方案（app/src/style.css:412-413 与 lib.rs:4598）把正文 translateX 让位，
 * 而 DSH 的正文在 fixed / portal 容器里，推不动——真机上就是「右侧内容没跟着动、
 * 像被裁掉左半」。覆盖式没有这个问题，也省掉每帧一次整页合成。
 *
 * 层级（自下而上）：WebView（Tauri 的）→ scrim → drawer → settings → topBar → snack。
 */
class NativeShell(
  private val activity: Activity,
  private val decor: ViewGroup,
  /** Activity 级唯一状态家。主题重挂只换订阅，这个实例不重建。 */
  private val store: NativeStateStore,
) : NativeShellSink.Listener, ShellActions, LedgerHost {

  /** 所有原生层的容器。加进 decorView 后就在 WebView 之上。 */
  private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())

  /** 事件总线：专用 handler 消费后返回 true，其余由 onEvent 调一次核心分发。 */
  private val eventBus by lazy {
    ShellEventBus(
      onSettings = { openSettings() },
      onTailcatEnrolled = { requestSync("machine", "force", immediate = true) },
      onUpdate = { panels.renderSettings() },
    )
  }

  /** 会话账本与提醒判定。壳只做委托与转发，判定逻辑见 SessionLedger。 */
  private val ledger by lazy { SessionLedger(activity, this) }

  // ---- LedgerHost：给账本模块的窄依赖 ----
  override val shell: ShellActions get() = this


  init {
    // 私钥要落 SharedPreferences，先把 context 交给 TailcatBridge。
    TailcatBridge.init(activity)
    // 插件缓存要落到 app 的 cacheDir，同样先拿到 context。
    PluginCache.init(activity)
    // 网络变化要常驻监听：只在抽屉挂载时注册的话，用户停在会话页里拔 Wi-Fi
    // 就没人告诉 Rust，退避最长会等 320 秒，表现是「半天没反应」。
    registerNetworkWatch()
    // 会话图片字节缓存也在 cacheDir，启动就初始化，进会话时直接命中。
    NativeImageCache.init(activity)
    // 本机中继要和进程一样长寿：它在，页面就永远停在 http://127.0.0.1:<端口>，
    // 换网只换它的转发目标，不用重载页面。等用户点开抽屉才起就晚了。
    startLineRelay()
    // 会话副本写 App 私有 filesDir：正文比插件包敏感，也不能被系统随手清掉。
    SessionStore.init(activity)
    // 代码查看器的文件副本也在 filesDir，启动就交给统一缓存对象管键与归属。
    CodeViewCache.init(activity)
    reportLogTimezone()
    // 崩溃记录要独立落盘：先拿到 filesDir，再装未捕获异常兜底。
    CrashLog.init(activity)
    installCrashLog()
  }


  /**
   * 未捕获异常先落日志，再交给系统默认处理。
   *
   * 真机闪退只有这一条线索：进程一死，界面上的东西全没了，日志面板也打不开。
   * 写进应用内日志后，重启 App 就能在诊断里看到崩在哪一行。
   */
  private fun installCrashLog() {
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      // 顺序不能反：文件同步写，桥是异步的，进程死得快时那条可能发不出去。
      CrashLog.record(thread.name, error)
      try {
        LineRelay.note(
          GeneratedStrings.t("未捕获异常 ${thread.name}: ${error.javaClass.name}: ${error.message}\n") +
            error.stackTraceToString().take(2000)
        )
      } catch (_: Throwable) {
      }
      previous?.uncaughtException(thread, error)
    }
  }

  /**
   * 起本机回环中继并把端口报给 Rust。
   *
   * 端口必须在页面加载前到 Rust 手里：Rust 拿它拼页面地址，晚到一步页面就会
   * 先开到某条线路的真实地址上，之后再换回回环口又是一次重载。
   */
  // 日志时间必须和手机系统时间一致：排障的人先看「几点出的问题」。
  // 时区只有手机侧知道，Rust 侧不猜，启动时报一次。
  private fun reportLogTimezone() {
    val minutes = java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000
    NativeShellBridge.submit("shell.logTz", JSONObject().put("offsetMinutes", minutes).toString())
  }

  private fun startLineRelay() {
    val port = LineRelay.start()
    if (port <= 0) {
      // 起不来就别装作起来了：面板要能写出原因，否则「页面为什么开在真实线路上」无从查。
      relayPort = 0
      relayNote = GeneratedStrings.t("中继起不来：{error}", mapOf("error" to (LineRelay.errorText().ifEmpty { "端口不可用" })))
      return
    }
    // 端口不固定就等于换了 origin，WebView 的 HTTP 缓存整片作废：首屏要重拉十几 MB
    // 插件 bundle。这里只有一件事要做——把原因记下来，别让「今天怎么这么慢」无从查。
    if (!LineRelay.steady()) flash(GeneratedStrings.t("中继端口被占用，本次缓存不复用"))
    val body = JSONObject().put("port", port)
    NativeShellBridge.submit("shell.lineRelayPort", body.toString())
      .whenComplete { raw, err ->
        val text = raw ?: ""
        // 只有 Rust 回 {"port":N} 才算送到；回错误说明这一趟丢了，必须再排一次。
        if (err != null || text.contains("\"error\"")) {
          relayPort = 0
          relayNote = GeneratedStrings.t("端口没送到：{error}", mapOf("error" to (text.take(80).ifEmpty { err?.message ?: "未知错误" })))
          scheduleBridgeRetry()
          return@whenComplete
        }
        relayPort = port
        relayNote = ""
      }
  }

  private val host = FrameLayout(activity)
  /** 二级面板（设置/日志/崩溃/通知）的开关与层级，见 PanelController。 */
  private val panels = PanelController(activity, host, ::closeDrawer)

  private val scrim = View(activity)
  private val snack = Theme.text(activity, 13f, Color.WHITE).apply {
    setPadding(Theme.dp(activity, 16f), Theme.dp(activity, 10f), Theme.dp(activity, 16f), Theme.dp(activity, 10f))
    visibility = View.GONE
  }

  private var topBar: TopBarView? = null
  private var drawer: DrawerView? = null
  /** 进行中会话影子条：贴会话页左缘，几何照抄抽屉的真实行框。 */
  private var shadowView: SessionShadowView? = null
  private var rightDrawer: RightDrawerView? = null

  /** 底栏浮窗：任务 / 目标 / 智能体团队 / 共享任务四张卡的明细层。 */
  private var livePanel: LivePanelView? = null

  /** 最近一拍的完整读数。浮窗开着时每拍都拿它重画，不重发请求。 */
  private var liveSnapshot: LiveSnapshot? = null
  /** 这份读数属于哪条会话：晚到的旧回包不能给新会话上色。 */
  private var liveSnapshotSessionId: String = ""

  /** 浮窗是否开着。收起动画要 140ms，用视图可见性当状态会让动画中途再点变成空转。 */
  private var livePanelOpen = false

  /**
   * 打开会话时的进度层，层级最高：导航期间页面不在，只有它能显示「现在在等什么」。
   */
  private var openProgress: OpenProgressOverlay? = null

  /**
   * 原生聊天页：native 模式下取代 WebView 里的 React 聊天。
   * P2 只挂空壳验证连接；层级在二级面板之上、进度层之下。
   */
  private var chatView: NativeChatView? = null

  /**
   * 原生首屏：原生模式没有打开的会话时盖住 WebView 本地页的那一屏。
   * 与聊天页同级挂在正文区，两页互斥：聊天页开着就让位，关掉再回来。
   */
  private var homeView: NativeHomeView? = null

  /** 导航期间的流量刷新器。收尾或失败都要停，否则遮罩撤了还在跑。 */
  private var trafficTick: Runnable? = null
  private var webView: WebView? = null

  /**
   * 每台电脑一个常驻 WebView 的池（当前关闭，单 WebView 为主路径）。
   *
   * 关闭原因：池自建第二个 WebView 之后，槽位复用主 WebView、异步回包乱序、
   * 渲染进程被回收这几处只能在真机上暴露，连着出「点 A 打开 B」「切过去闪退」
   * 「网页模式显示本地骨架屏」。单 WebView 换电脑靠一次导航：慢一点，但稳。
   *
   * 重新打开时，`lib.rs` 的 `page_on_relay` 与 `mobile_page_on_server` 要一起
   * 改回按机器判（现在是按主 WebView 的 URL 判，那是单 WebView 的判据）。
   */
  private var residentPool: ResidentWebViewPool? = null

  /** MainActivity 建好配置器后调：把常驻池接进来。 */
  fun configureResidentPool(configurator: WebViewConfigurator) {
    if (!RESIDENT_WEBVIEWS) return
    if (residentPool != null) return
    residentPool = ResidentWebViewPool(activity, configurator, this) { slots ->
      val body = org.json.JSONObject()
        .put("slots", org.json.JSONArray().also { arr ->
          slots.forEach { (id, slot) -> arr.put(org.json.JSONObject().put("id", id).put("port", if (slot == 1) RELAY_PORT_B else RELAY_PORT_A)) }
        })
        .toString()
      NativeShellBridge.submit("shell.relaySlots", body)
        .whenComplete { raw, _ -> if (bridgeNotReady(raw)) scheduleBridgeRetry() }
    }
  }

  /** 抽屉开关只读 Store 的 chrome，Activity 与 Shell 不再各存一份。 */
  private var drawerOpen: Boolean
    get() = store.current.chrome.drawerOpen
    set(value) = store.setChrome { it.copy(drawerOpen = value) }
  /** 桥上下文还没就绪时的重试次数，就绪后归零。 */
  private var bridgeReadyTries = 0

  /** 最近一次线路状态与快照，供各层重画。 */
  override var statuses: List<LineStatus> = emptyList()
  override var promptHint: String = ""
  override var chatBusy: Boolean = false
  override var chatElapsed: String = ""

  /**
   * 聊天页的 busy 是即时信号，顶栏不能等下一次导航或快照才刷。
   * 这里同时收口写入：视图报告状态，壳改自己的投影并只重画呼吸点。
   */
  override fun onChatBusyChanged(busy: Boolean) {
    chatBusy = busy
    activity.runOnUiThread { topBar?.setBusy(busy) }
  }

  /** 本地写入留一条 DSH_DEBUG 帧，脚本可读到权威数据到达前的即时状态。 */
  private fun logDebugLocal(kind: String, id: String, extra: String) {
    val running = snapshot.servers.sumOf { server -> server.workspaces.sumOf { ws -> ws.sessions.count { it.running } } }
    val total = snapshot.servers.sumOf { server -> server.workspaces.sumOf { ws -> ws.sessions.size } }
    val payload = org.json.JSONObject()
      .put("scope", "localUpdate")
      .put("kind", kind)
      .put("id", id)
      .put("extra", extra)
      .put("runningSessions", running)
      .put("totalSessions", total)
      .put("hasLocalNew", localNewSessionId.isNotEmpty())
    android.util.Log.d("DSH_DEBUG", payload.toString())
  }

  /** 本地事件直接改当前会话行：running / 更新时间先上屏，不等插件往返。 */
  override fun setLocalSessionRunning(running: Boolean) {
    val sid = currentSessionId
    if (sid.isEmpty()) return
    // 首次提问 / 停止就是保护窗口的终点。此后按权威状态收敛，不再护着本地行。
    protectedNewWorkspaces.clear()
    protectedNewSessionId = ""
    val now = System.currentTimeMillis()
    snapshot = snapshot.copy(
      servers = snapshot.servers.map { server ->
        if (server.id != currentServerId) {
          server
        } else {
          server.copy(
            workspaces = server.workspaces.map { ws ->
              ws.copy(
                sessions = ws.sessions.map { row ->
                  if (row.id != sid) row else row.copy(
                    running = running,
                    blank = false,
                    updatedAt = maxOf(row.updatedAt, now),
                    promptAt = if (row.promptAt == 0L) now else row.promptAt,
                    turnAt = if (running && row.turnAt == 0L) now else row.turnAt,
                  )
                }
              )
            }
          )
        }
      }
    )
    trackEngaged(snapshot)
    logDebugLocal("running", sid, running.toString())
    chatView?.syncRunning(sessionRow(sid))
    drawer?.render(snapshot)
    renderAllBars()
    shadowView?.render()
  }

  /** 插入一条本地进行中行。新建会话还没有权威 id 时用临时 id，避免用户看着空白等同步。 */
  private fun insertLocalNewSession(serverId: String, workspaceId: String, title: String): String {
    val id = localNewPrefix + System.currentTimeMillis()
    localNewSessionId = id
    localNewWorkspaceId = workspaceId
    protectedNewWorkspaces.add(workspaceId)
    protectedNewSessionId = ""
    val now = System.currentTimeMillis()
    val row = SessionRow(
      id = id, title = title, running = true, blank = false,
      updatedAt = now, promptAt = now, turnAt = now,
    )
    snapshot = snapshot.copy(servers = snapshot.servers.map { server ->
      if (server.id != serverId) server else {
        val workspaces = server.workspaces.map { ws ->
          if (ws.id != workspaceId && ws.path != workspaceId) ws else ws.copy(sessions = ws.sessions + row)
        }
        val next = if (workspaces.any { it.id == workspaceId || it.path == workspaceId }) workspaces
        else workspaces + WorkspaceRow(id = workspaceId, sessions = listOf(row))
        server.copy(workspaces = next)
      }
    })
    trackEngaged(snapshot)
    logDebugLocal("newSession", id, workspaceId)
    drawer?.render(snapshot)
    renderAllBars()
    shadowView?.render()
    return id
  }

  /** 保护窗口内，权威 blank 行不撤销本地进行中态。只改显示字段，不另算业务。 */
  private fun protectBlankRow(workspaceId: String, row: SessionRow): SessionRow {
    if (!protectedNewWorkspaces.contains(workspaceId) || !row.blank) return row
    if (protectedNewSessionId.isEmpty()) {
      // 第一条被权威认出的空行就是刚建的会话。只认这一条，工作区其它空会话照旧。
      protectedNewSessionId = row.id
    } else if (row.id != protectedNewSessionId) {
      return row
    }
    logDebugLocal("protect", row.id, workspaceId)
    val now = System.currentTimeMillis()
    return row.copy(
      running = true,
      blank = false,
      updatedAt = maxOf(row.updatedAt, now),
      promptAt = if (row.promptAt == 0L) now else row.promptAt,
      turnAt = if (row.turnAt == 0L) now else row.turnAt,
    )
  }

  /** 权威数据到达就撤掉临时行；按整份快照或目标工作区的 patch 收敛。 */
  private fun dropLocalNew(next: SessionSnapshot, workspaceId: String = ""): SessionSnapshot {
    val id = localNewSessionId
    if (id.isEmpty() && protectedNewWorkspaces.isEmpty()) return next
    val servers = next.servers.map { server ->
      server.copy(workspaces = server.workspaces.map { ws ->
        val sessions = ws.sessions
          .filterNot { it.id == id || it.id.startsWith(localNewPrefix) }
          .map { protectBlankRow(ws.id, it) }
        ws.copy(sessions = sessions)
      })
    }
    localNewSessionId = ""
    localNewWorkspaceId = ""
    return next.copy(servers = servers)
  }
  /** 开着的诊断面板，以及它显示的那台机器。状态推送来了只回填这一张。 */
  private var heartbeat: HeartbeatPanel? = null
  private var heartbeatId: String = ""
    private set
  override var snapshot: SessionSnapshot = SessionSnapshot()
    private set

  /** 本地新建的临时行：权威快照 / patch 到达后按工作区收敛，绝不长期留在列表里。 */
  private var localNewSessionId: String = ""
  private var localNewWorkspaceId: String = ""
  private val localNewPrefix = "local-new-"
  /** 首次提问前受保护的工作区。权威 blank patch 不撤销这里本地进行中的新会话行。 */
  private val protectedNewWorkspaces = HashSet<String>()
  /** 首次空白 patch 认出的真实会话 id。只保护这一条，不护整个工作区。 */
  private var protectedNewSessionId: String = ""
  // 每次冷启动强制原生；只有本次会话点过切换才跟随 Rust 的 viewMode（重启又回原生）。
  private var viewModeToggledThisSession = false
  override var bootstrap: Bootstrap = Bootstrap().copy(viewMode = "native")
    private set

  /** 当前正在看的那条会话；由 openSession 成功时记下，切机器或回本地页时清空。 */
  @Volatile override var currentSessionId: String = ""
    private set

  // 异步回包的会话归属守卫（审计 K3/K9）。回包在工作线程，壳状态在主线程写，
  // 用序号/会话 id 让旧回包自己早退，比在途门吞掉新请求更安全。
  /** refreshSessions 的请求序号：只有最新一发的回包可以落快照。 */
  @Volatile private var sessionsSeq = 0
  /** refreshLive 当前在途的会话：切会话时不能被上一发的在途门挡住。 */
  @Volatile private var liveSessionId: String = ""

  /** 当前正在看的是哪台机器；顶栏的平台图标与标题兜底靠它。 */
  override var currentServerId: String = ""
    private set

  /** host 积分快照的机器行（credits 事件）。按 currentServerId 选一行画右栏，切机器时重选。 */
  private var hostCreditsServers: List<CreditServer> = emptyList()
  /** artifacts 事件的机器行：总结条与右抽屉共用这份项目/git 快照，不再另发 HTTP。 */
  private var artifactServers: List<ArtifactServer> = emptyList()

  /**
   * 上一次写给页面的视口形态（`mobile` 或 `desktop:<可用CSS宽>`）。
   * 只在形态变化时重写 meta，避免布局回调每帧都往页面塞脚本。
   */
  private var lastViewportKey: String = ""
  /** 上一次注入时所在的 URL；换页要作废 lastViewportKey，否则新文档永远等不到注入。 */
  private var lastRailUrl: String = ""

  /** 同一时刻只留一份 bootstrap / status 在飞，短时间内重复调用直接丢掉（见 refreshBootstrap）。 */
  private var bootstrapInFlight = false
  private var statusInFlight = false
  private var bootstrapAtMs = 0L
  /** 成功拉到过一次地址簿（就绪事件据此决定还要不要补一遍）。 */
  private var bootstrapped = false
  /** 重试链是否已排上（同一时刻只留一条）。 */
  private var retryScheduled = false
  /**
   * 本地页报过目标会话、但当时还不知道视图模式（bootstrap 未到，viewMode 停在默认 web）。
   * 地址簿回来后再补一次原生聊天页的显示，否则冷启动就停在本地页空态。
   */
  private var pendingChatTarget = false
  /** 冷启动把本地页导航到聊天落地页这件事只做一次。 */
  private var nativeBootRestored = false
  /** 冷启动补开原生聊天页还没兑现（等第一份有内容的会话快照）。 */
  private var nativeBootRestorePending = false
  // 冷启动恢复期间的加载态在首页正文里，不盖住顶栏、底栏、抽屉与首页按钮。

  /**
   * 把「现在是不是 Wi-Fi」告诉 Rust。
   *
   * 手机在蜂窝上时，每条内网线注定连不通，却要等满超时才算完；不告诉后端，
   * 抽屉就会一直停在「正在读取会话…」。网络一切换就重报一次。
   */
  fun syncLanCapable() {
    val capable = lanCapableNow()
    NativeShellBridge.submit("shell.setLanCapable", JSONObject().put("capable", capable).toString())
      .whenComplete { raw, _ -> if (bridgeNotReady(raw)) scheduleBridgeRetry() }
  }

  /**
   * App 前后台：直接告诉 Rust 停 / 启后台探测与 SSE 订阅。
   *
   * 安卓原生视图下页面的 visibilitychange 不会落到本地页（WebView 显示的是远程页），
   * 靠 `app/src/main.js` 那条同步<br>前台的路径在这里走不通。改由 Activity 生命周期直接调，
   * 后台收掉长连接，回前台 bump gen 重连。
   */
  fun setPollingPaused(paused: Boolean) {
    NativeShellBridge.submit("shell.setPollingPaused", JSONObject().put("paused", paused).toString())
  }

  /**
   * 把 Tailcat 隧道状态上报给 Rust，让它把直连当第三条线路探。
   *
   * 连接建立的动作在 [TailcatBridge]；这里只负责把结果搬过 JNI 桥。
   * `stateJson()` 已经是 `{available,address,port,path,error}`，Rust 侧
   * 认的是 `{connected,localPort,path,error}`，字段名对不上，这里做一次转换。
   */
  fun syncTailcatState() {
    // 每台电脑各报一条隧道状态（含 address），Rust 按地址把回环口归给正确的电脑。
    val states = org.json.JSONArray(TailcatBridge.statuses())
    val out = org.json.JSONArray()
    for (i in 0 until states.length()) {
      val state = states.optJSONObject(i) ?: continue
      val port = Json.long(state, "port").toInt()
      out.put(JSONObject()
        .put("connected", Json.bool(state, "available") && port > 0)
        .put("localPort", port)
        .put("path", Json.str(state, "path", "idle"))
        .put("error", Json.str(state, "error"))
        .put("address", Json.str(state, "address")))
    }
    NativeShellBridge.submit("shell.tailcatStatus", out.toString())
      .whenComplete { raw, _ -> if (bridgeNotReady(raw)) scheduleBridgeRetry() }
  }

  /**
   * 把本机稳定的 tailcat nodekey 报给 Rust。Rust 在探测到内网/公网通后，
   * 用这个 key 经已认证 RPC 向电脑注册白名单，拿回 tc 地址并完成全自动建隧道。
   * 私钥在 TailcatBridge 里持久化，nodekey 跨重连稳定，只需上报一次。
   */
  fun syncTailcatIdentity() {
    val key = TailcatBridge.nodekey()
    val body = JSONObject().put("nodekey", key)
    NativeShellBridge.submit("shell.tailcatIdentity", body.toString())
      .whenComplete { raw, _ -> if (bridgeNotReady(raw)) scheduleBridgeRetry() }
  }

  /**
   * Rust 的 `setup` 在原生壳挂载之后才注册桥的上下文，冷启动时第一批调用
   * （bootstrap / status / setLanCapable）会拿到 `{"error":"shell not installed"}`。
   * 这些调用原来失败就没人再发，于是抽屉永远「还没有添加电脑」、顶栏永远空着——
   * 真机上就是这个现象。这里退避重试到上下文就绪为止。
   */
  // submit() 在桥还没装好时会把异常包成 {"error":"bridge: …"}，
  // 只认 "shell not installed" 会漏掉这一类，那次提交就石沉大海。
  private fun bridgeNotReady(raw: String?): Boolean =
    raw?.contains("shell not installed") == true || raw?.contains("\"error\":\"bridge") == true

  /**
   * 桥还没就绪：排**一条**重试链，就绪后把三件事一起补一遍。
   *
   * 原来每个失败的调用各排各的（bootstrap 一条、status 一条、setLanCapable 一条），
   * 冷启动那一段就变成三条链同时每 200ms 重试，一次启动打出十几条「shell not installed」。
   * 三个调用要的是同一个前提（上下文注册好），补也该一起补。
   */
  private fun scheduleBridgeRetry() {
    if (retryScheduled || bridgeReadyTries >= BRIDGE_READY_TRIES) return
    retryScheduled = true
    bridgeReadyTries += 1
    mainHandler.postDelayed({
      retryScheduled = false
      // 中继端口必须先补：冷启动时 init 早于桥就绪，端口没送到 Rust 的话，页面会直接开到
      // 线路真实地址上——看起来一切正常，实际整页绕过中继：插件缓存永不命中、换网要重载。
      startLineRelay()
      reportLogTimezone()
      syncLanCapable()
      requestSync("machine", "force", immediate = true)
      refreshStatus(true)
    }, BRIDGE_READY_DELAY_MS)
  }

  /** 现在是不是 Wi-Fi/有线。读不到网络就按「没有内网」处理：宁可多试一次公网。 */
  fun lanCapableNow(): Boolean {
    val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
    val network = cm.activeNetwork ?: return false
    val caps = cm.getNetworkCapabilities(network) ?: return false
    return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
  }

  /** 进程存活期间一直有效：Activity 与 NativeShell 同生命周期，不注销也不会泄漏。 */
  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  fun mount() {
    if (host.parent != null) return
    // Android 上没有 LANG/LC_ALL 环境变量，Rust 首次启动探测不到系统语言，会停在中文。
    // Kotlin 侧在 ExitTracker.init 已定好语言，这里把同一语言推给 Rust，
    // 让经桥回传的文案（超时、线路状态等）与原生界面一致。
    setLanguage(GeneratedStrings.currentLang())
    host.setBackgroundColor(Color.TRANSPARENT)
    decor.addView(
      host,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )
    // host 挂在 decorView 上（MATCH_PARENT），adjustResize 只缩 content 区不缩 decor，
    // 所以键盘弹起时 host 不会自己缩，输入框被盖住。这里用 ime inset 给 host 加 bottom padding，
    // 让整层内容（含聊天页/底栏）一起上移。不重复叠 bottomMargin（那会造成中间空块）。
    ViewCompat.setOnApplyWindowInsetsListener(host) { v, insets ->
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      if (v.paddingBottom != ime) v.setPadding(v.paddingLeft, v.paddingTop, v.paddingRight, ime)
      insets
    }
    ViewCompat.requestApplyInsets(host)

    // 竖屏是「推开」：这层不压暗，只负责接「点一下关」。
    // 横屏是「盖住」：抽屉压在正文上，这层要真的压暗，否则用户看不出哪里是被盖住的正文。
    scrim.setBackgroundColor(Theme.palette(activity).scrim)
    scrim.visibility = View.GONE
    scrim.setOnClickListener { closeDrawer() }
    host.addView(scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    val bar = TopBarView(activity, this)
    host.addView(
      bar,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP),
    )
    topBar = bar
    // 重挂之后要重问一次安全区：切日夜会把整层拆了重建，新顶栏在构造期请求 insets 时
    // 还没挂进窗口，系统不回派，顶栏就顶进状态栏里（实测切换主题后标题压住时钟）。
    ViewCompat.requestApplyInsets(bar)

    // 底栏浮窗：任务 / 目标 / 智能体团队 / 共享任务的明细层，仍可独立打开。
    // 底栏已移除，遮罩铺满全屏，关闭只靠浮窗自己的按钮；层级在二级面板之下。
    val live = LivePanelView(activity, this)
    host.addView(
      live,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )
    livePanel = live

    val panel = DrawerView(activity, this)
    host.addView(
      panel,
      FrameLayout.LayoutParams(Theme.drawerWidth(activity), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.START),
    )
    panel.translationX = -Theme.drawerWidth(activity).toFloat()
    // INVISIBLE 而不是 GONE：抽屉收起时仍参与布局，才能量出进行中行的真实屏幕 y 给影子条。
    panel.visibility = View.INVISIBLE
    drawer = panel

    // 影子条挂在 decor 层（WebView 之上）：WebView 是 Tauri 单独挂的，
    // 放在 host 里会被它盖住，抽屉收起后就看不见了。
    // 竖屏抽屉推开时正文右移 4dp 竖缝，影子条贴 decor 左缘正好落在缝里。
    val shadow = SessionShadowView(activity, this)
    shadow.visibility = View.GONE
    decor.addView(
      shadow,
      FrameLayout.LayoutParams(
        Theme.dp(activity, 4f),
        ViewGroup.LayoutParams.MATCH_PARENT,
        Gravity.START,
      ),
    )
    shadowView = shadow

    // 右侧抽屉：和左边对称的一层，贴在右缘。加在顶底栏之后、设置页之前——要盖住顶底栏，
    // 又必须被全屏的设置页盖住。整屏高度是它存在的理由：面板要贴满全高、顶底栏跟着位移，
    // 就不能像网页版那样被 WebView 的边距夹在中间。
    val right = RightDrawerView(activity, this)
    host.addView(
      right,
      FrameLayout.LayoutParams(Theme.drawerWidth(activity), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END),
    )
    right.translationX = Theme.drawerWidth(activity).toFloat()
    right.visibility = View.GONE
    rightDrawer = right

    // 二级面板按层级挂载：设置 → 日志 → 崩溃 → 通知（通知盖在最上）。
    panels.attach(this)

    // 原生聊天页：替换正文 WebView，但必须保留现有顶栏 / 底栏——它们承载模式切换、
    // 线路读数、抽屉 / 面板入口，设计稿里自绘的标题不在这里用。上下 margin 让出两栏
    // 的高度，聊天区只落在两栏之间；顶栏标题仍由 TopBarView.render 跟会话名走。
    val chat = NativeChatView(activity, this)
    chat.visibility = View.GONE
    // 层级：原生聊天页压在 WebView 上，但在顶栏 / 底栏 / 抽屉 / 二级面板之下。
    // 加到末尾会盖住抽屉与设置弹层（真机实测：底栏任务入口和抽屉里的弹层被原生盖住）。
    host.addView(
      chat,
      0,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply {
        topMargin = Theme.dp(activity, 54f)     // 顶栏 44dp + 状态栏超出 10dp
        bottomMargin = Theme.dp(activity, 2f)  // 底栏已移除，只留手势区
      },
    )
    chatView = chat

    // 原生首屏：和聊天页同一层，两页互斥。冷启动无会话时它挡住底下那份 WebView 空态。
    homeView = NativeHomeView(activity, this)
    val home = homeView ?: return
    home.visibility = View.GONE
    host.addView(
      home,
      0,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply {
        topMargin = Theme.dp(activity, 54f)
        bottomMargin = Theme.dp(activity, 2f)
      },
    )

    // 按顶栏真实边界对一次 margin，消除写死的 54dp 与实际高度不符造成的空白。
    // 底边只留 16dp 手势区；不叠 ime（键盘交给 host 的 inset padding 统一处理）。
    val fitChatBars = {
      val top = topBar?.bottom ?: 0
      val bottom = Theme.dp(activity, 16f)
      if (top > 0 && bottom > 0) {
        for (v in listOf(chat, home)) {
          val lp = v.layoutParams as? FrameLayout.LayoutParams ?: continue
          if (lp.topMargin != top || lp.bottomMargin != bottom) {
            lp.topMargin = top
            lp.bottomMargin = bottom
            v.layoutParams = lp
          }
        }
      }
    }
    host.post { fitChatBars() }

    // 进度层最后加：跨机器切会话要导航，页面一换本地页的 JS 就没了，这段等待只有原生层能画。
    val progress = OpenProgressOverlay(activity)
    host.addView(
      progress,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )
    openProgress = progress

    host.addView(
      snack,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
        bottomMargin = Theme.dp(activity, 88f)
      },
    )

    NativeShellSink.add(this)
    // 冷启动先画原生首屏，不让 WebView 本地页的空态抢先露出。
    syncHome()
    // 先报网络类型再拉数据：手机上走蜂窝时，内网那条线注定白等一个超时。
    syncLanCapable()
    registerNetworkWatch()
    refreshBootstrap()
    refreshStatus()
    // 计数只在挂着的时候轮询；没有当前会话时 refreshLive 自己跳过。
    mainHandler.postDelayed(livePoller, LIVE_POLL_MS)
  }

  fun unmount() {
    NativeShellSink.remove(this)
    mainHandler.removeCallbacks(livePoller)
    // 网络回调、抽屉的两种 ticker 都跟着壳走。少了这几行，重挂与销毁后
    // 后台还在每秒改已经移除的 View，真机表现为白烧电与偶发 NPE。
    networkCallback?.let { cb ->
      val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      runCatching { cm?.unregisterNetworkCallback(cb) }
      networkCallback = null
    }
    drawer?.stopTicker()
    (host.parent as? ViewGroup)?.removeView(host)
  }

  private fun registerNetworkWatch() {
    if (networkCallback != null) return
    val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val cb = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) = syncLanCapable()
      override fun onLost(network: Network) = syncLanCapable()
      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = syncLanCapable()
    }
    try {
      cm.registerDefaultNetworkCallback(cb)
      networkCallback = cb
    } catch (e: Throwable) {
      // 没权限或系统太老：退化成「开抽屉时再报一次」。
    }
  }

  override fun attachWebView(view: WebView) {
    webView = view
    // 原生聊天页可能在 WebView 挂上之前就开了（冷启动先报目标、后建页面）。
    // 那种时序下 chatView.show() 取不到 WebView，藏不了；页面建好以后这里补一刀，
    // 否则网页整张贴在原生页上面，用户看到的是网页空态而不是聊天。
    if (chatView?.open == true) view.visibility = View.INVISIBLE
    // 原生首屏也会盖住 WebView 本地页；WebView 晚于壳挂上来时在这里补齐。
    syncHome()
    // 冷启动就是横屏时，竖轨的宽度得在拿到 WebView 后立刻让出来。
    applyRailSpace()
    // 只在自己切方向时让一次不够：转屏、窗口重排、Tauri 重新挂布局参数都会把边距
    // 抹回全屏（实测横屏下 WebView 边界仍是整屏 3840）。布局每变一次就再对一次，
    // setMargin 里"值没变就不写"的短路保证不会自己触发自己。
    view.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> applyRailSpace() }
    // 挂载那一刻 layoutParams 还是 null（日志里能看到），布局回调也不一定会来第二趟；
    // 所以排队等一次消息循环，再补一拍兜底。
    view.post { applyRailSpace() }
    view.postDelayed({ applyRailSpace() }, 600L)
    refreshBootstrap()
    // 重挂原生壳（切日夜）时页面不会重报：注入立面里同一个会话只喊一次，壳这边就成了空的。
    // 唯一还知道答案的是页面自己，挂好这里问一句，补回胶囊与标题。
    view.evaluateJavascript(
      "(function(){try{var f=window.__pocketSessionNow;return f?String(f()):''}catch(e){return ''}})()",
    ) { raw ->
      val sid = raw?.trim()?.trim('"').orEmpty()
      if (sid.isNotEmpty() && sid != "null") notePageSession(sid)
    }
  }

  /**
   * 可编程验证用：把「当前在哪台电脑的哪条会话、页面停在哪、进度层是否盖着」写成一行 JSON。
   *
   * 模拟器里 `uiautomator dump` 会因为界面常驻动画报 `could not get idle state`，
   * 截图又读不出地址与会话 id；这条通道让 adb 直接核对状态，不用点坐标。
   */
  fun debugState(): String {
    val url = currentWebView()?.url.orEmpty()
    return JSONObject()
      .put("server", currentServerId)
      .put("session", currentSessionId)
      .put("url", url)
      .put("onRelay", url.startsWith("http://127.0.0.2:") || url.startsWith("http://127.0.0.3:"))
      .put("relayPort", LineRelay.port())
      .put("viewMode", bootstrap.viewMode)
      .put("chatOpen", chatView?.open == true)
      .put("overlayVisible", openProgress?.visibility == android.view.View.VISIBLE)
      .toString()
  }

  override fun currentWebView(): WebView? = webView

  /**
   * 常驻路径：切到这台机器的 WebView（首次则登记槽位并加载它的回环地址），
   * 然后让 Rust 算「点开会话」的脚本注入进去——整条路不导航，页面不重载。
   */
  /**
   * 点开会话的请求序号。
   *
   * openResident 是异步的：rapid 点两台电脑的会话时，两次请求的回包到达顺序不保证。
   * 没有序号就会出现「先点 A、后点 B，A 的回包最后到，把页面切回 A」，真机现象就是
   * 「切另一台电脑的会话，最后打开的却是会话 B」。只有最新一次点击的回包能动手。
   */
  private var openSeq = 0

  /**
   * 一次切会话只刷一次栏。
   *
   * 点会话、非驻留回包、nav 事件三处都会落到这里，主线程把多次投递合并成一次
   * renderAllBars。调度发生在 navAck 提交之后：此时中继目标已落地，画面按新会话重画。
   * refreshLive 自带按会话在途门，合并不改变取数去重，只是不重复建 View。
   */
  @Volatile private var pendingNavRender = false
  private val navRender = Runnable {
    if (!pendingNavRender) return@Runnable
    pendingNavRender = false
    renderAllBars()
    syncHome()
  }

  private fun scheduleNavRender() {
    if (pendingNavRender) return
    pendingNavRender = true
    mainHandler.post(navRender)
  }

  /**
   * 统一同步请求的本地合并点。
   * 用户动作 immediate，后台推送合到一拍。数据域按 kind 区分，scope 只记归属不记数据。
   * 产物 / 项目 / git 由 Rust 推送落地，这里不再重复拉一次。
   */
  private val syncPending = java.util.Collections.synchronizedMap(HashMap<String, String>())
  private val syncImmediate = java.util.Collections.synchronizedSet(HashSet<String>())
  private val syncFlush = Runnable {
    val pending = synchronized(syncPending) { HashMap(syncPending).also { syncPending.clear() } }
    synchronized(syncImmediate) { syncImmediate.clear() }
    for ((kind, scope) in pending) {
      when (kind) {
        "sessions", "notify" -> refreshSessions(null)
        "live" -> refreshLive()
        "machine" -> refreshBootstrap(scope == "force")
        else -> Unit
      }
    }
  }

  /** 通知壳同步管理方拉一次数据。immediate 用于新建 / 停止 / 回答等用户动作。 */
  fun requestSync(kind: String, scope: String = "", immediate: Boolean = false) {
    synchronized(syncPending) { syncPending[kind] = scope }
    if (immediate) synchronized(syncImmediate) { syncImmediate.add(kind) }
    mainHandler.removeCallbacks(syncFlush)
    mainHandler.postDelayed(syncFlush, if (immediate) 0L else 120L)
  }

  private fun openResident(
    serverId: String,
    sessionId: String,
    workspaceId: String,
    pool: ResidentWebViewPool,
    isNew: Boolean,
  ) {
    val seq = ++openSeq
    val wasResident = pool.hasResident(serverId)
    // 首次：必须先选槽位，才能把端口一起告诉 Rust，否则它算的是 A 的地址。
    // ensure 不依赖 url（B 槽的 loadUrl 挪到拿到 Rust 回环地址之后）。
    val slot = if (wasResident) pool.slotOf(serverId) else pool.ensure(serverId)
    val portHint = if (slot == 1) RELAY_PORT_B else RELAY_PORT_A
    val body = JSONObject()
      .put("serverId", serverId)
      .put("sessionId", sessionId)
      .put("workspaceId", workspaceId)
      .put("port", portHint)
      .toString()
    // Rust 记 active + 算回环地址和注入脚本。不导航。
    NativeShellBridge.submit("shell.residentTarget", body).whenComplete { raw, err ->
      if (seq != openSeq) return@whenComplete
      if (err != null) {
        activity.runOnUiThread {
          if (seq != openSeq) return@runOnUiThread
          flash(GeneratedStrings.t("打不开这条会话：{error}", mapOf("error" to (err.message ?: "未知错误"))))
        }
        return@whenComplete
      }
      val obj = try { Json.parseObject(raw ?: "") } catch (_: Throwable) { null }
      val script = obj?.optString("js", "") ?: ""
      if (script.isEmpty()) {
        activity.runOnUiThread {
          if (seq != openSeq) return@runOnUiThread
          flash(GeneratedStrings.t("打不开这条会话：没拿到页面脚本"))
        }
        return@whenComplete
      }
      activity.runOnUiThread {
        // 回包回来时用户可能已经点了别的机器：那次点击会再取一个新序号，
        // 这里的 seq 就过期了，直接丢弃，否则会把页面切回上一台。
        if (seq != openSeq) return@runOnUiThread
        // 页面是不是还停在这台机器自己的回环页上。渲染进程被回收过、或页面被
        // 导航走（切模式）都会让这条为假，那就重新加载，而不是把错页面显示出来。
        val onPage = pool.isOnMachine(serverId)
        if (!onPage) {
          val url = obj?.optString("url", "") ?: ""
          if (!url.isNullOrEmpty()) pool.loadIntoSlot(serverId, url)
        }
        pool.activate(serverId)
        currentServerId = serverId
        if (!isNew && sessionId.isNotEmpty()) {
          currentSessionId = sessionId
          markSeen(sessionId, updatedAtOf(sessionId))
        }
        // 常驻 WebView 的新建没有 Rust 回包 id：先插本地进行中行，插件数据到达后收敛。
        if (isNew) insertLocalNewSession(serverId, workspaceId, workspaceId)
        renderTopBar()
        drawer?.render(snapshot)
        // 等页面把会话钩子挂上再注入；脚本自带重试。
        pool.evaluate(serverId, script)
        requestSync("live", sessionId, immediate = true)
        applyHostCredits()
      }
    }
  }

  /** 这台电脑是不是已经常驻。常驻就走切页，不导航。 */
  fun hasResident(machine: String): Boolean = residentPool?.hasResident(machine) == true

  /** 内存告警：回收非当前的常驻页。 */
  fun onLowMemory() {
    residentPool?.releaseAllButCurrent()
  }

  // ---- 数据 ----

  /**
   * 拉一次地址簿（顺带刷状态）。
   *
   * 冷启动那一下会同时被三条路叫醒：挂载时、桥就绪事件、以及失败后的退避重试。
   * 三条都发就是三份 bootstrap + 三份 status，真机上还会连带四次「拉会话」——
   * 界面看着一样，但每次冷启动都白烧一轮逐台机器探测。所以同一时刻只留一份在飞，
   * 短时间内重复调用直接丢掉；真正需要补一遍的（重试、就绪事件）走 `force`。
   */
  fun refreshBootstrap(force: Boolean = false) {
    if (bootstrapInFlight) return
    val now = SystemClock.elapsedRealtime()
    if (!force && now - bootstrapAtMs < REFRESH_DEDUPE_MS) return
    bootstrapInFlight = true
    bootstrapAtMs = now
    NativeShellBridge.submit("shell.bootstrap").whenComplete { raw, err ->
      bootstrapInFlight = false
      if (err != null || raw == null) {
        scheduleBridgeRetry()
        return@whenComplete
      }
      if (bridgeNotReady(raw)) {
        scheduleBridgeRetry()
        return@whenComplete
      }
      val parsed = SessionParser.parseBootstrap(raw) ?: return@whenComplete
      bridgeReadyTries = 0
      bootstrapped = true
      activity.runOnUiThread {
        // 每次冷启动强制原生：未点过切换时忽略 Rust bootstrap 里的 web。
        bootstrap = if (viewModeToggledThisSession) parsed else parsed.copy(viewMode = "native")
        // 地址簿到齐才知道是不是原生模式：冷启动也要把底栏两端按键按模式收口。
        syncHome()
        renderTopBar()
        panels.renderSettings()
        // 原生模式：Rust 照常下发 nav 权威与中继目标，只跳过 WebView 导航。
        // 这一页对原生聊天没有任何数据，却要在慢链路上拉满 7.5MB 插件包。
        if (bootstrap.viewMode == "native") {
          NativeShellBridge.submit("shell.suppressWebNav", "{\"suppress\":true}")
        }
        // 地址簿到齐才知道是不是原生模式：前面先到的目标会话在这里补开。
        if (pendingChatTarget && bootstrap.viewMode == "native" && chatView?.open != true) {
          chatView?.show()
          syncFootChrome()
        }
        restoreNativeChatOnBoot()
      }
      // Tailcat 是 App 内自己实现的直连隧道：哪台电脑配了 tc 地址，
      // 就在这里建一条隧道并把状态报给 Rust，让它把直连当第三条线路探。
      // 没配的电脑不会动，避免每次冷启动都白连一遍。
      ensureTailcatFromBootstrap(parsed.servers)
      // 全自动配对：先上报本机 nodekey，Rust 探测到内网/公网通后据此注册白名单。
      syncTailcatIdentity()
    }
    refreshStatus()
  }

  /**
   * 冷启动进原生模式时，记下「等会话快照到齐就补开聊天页」。
   *
   * 冷启动时 WebView 停在本地页的会话列表（地址不带 `?pocket_view=chat`），本地页不认为
   * 「要开哪条会话」，原生聊天页也就没人开——屏幕上只剩空态「还没有打开的会话」。
   * 这一秒 `shell.sessions` 还必然是空的（Rust 的探网线程刚起），所以不在这里拉，
   * 只立一个待办标记，等第一份有内容的会话快照到达时由 maybeOpenNativeChatOnBoot 兑现。
   */
  private fun restoreNativeChatOnBoot() {
    if (nativeBootRestored) return
    if (bootstrap.viewMode != "native") return
    if (chatView?.open == true) return
    nativeBootRestored = true
    if (currentSessionId.isNotEmpty()) return
    nativeBootRestorePending = true
    showBootLoading()
    // 快照可能比 bootstrap 先到：那次回调早于这里，等不到第二份就永远不开。
    maybeOpenNativeChatOnBoot()
    if (nativeBootRestorePending) requestSync("sessions", currentServerId, immediate = true)
  }

  /**
   * 恢复期间的加载态画在首页正文里：转圈加一句说明，不盖住任何入口。
   * 恢复期间用户仍可开抽屉、切别的电脑，所以这里只切首页状态，不往 host 加 View。
   */
  private fun showBootLoading() {
    homeView?.setLoading(true)
    // 所有电脑都离线时快照可能永远不来，不能让用户对着转圈一直等。
    mainHandler.postDelayed({ hideBootLoading() }, 8000L)
  }

  private fun hideBootLoading() {
    homeView?.setLoading(false)
  }

  /**
   * 会话快照到齐后补开原生聊天页：挑最近更新过的那条交给 openSessionInMode。
   *
   * 只兑现一次。用户自己点过会话（currentSessionId 已就位）或聊天页已经开着就作废，
   * 免得把用户正在看的那条顶掉。一条非空会话都没有（新装、所有电脑离线）就继续等。
   */
  private fun maybeOpenNativeChatOnBoot() {

    if (!nativeBootRestorePending) return
    if (chatView?.open == true || currentSessionId.isNotEmpty()) {
      nativeBootRestorePending = false
      hideBootLoading()
      syncHome()
      return
    }
    val pick = newestSession() ?: return
    nativeBootRestorePending = false
    hideBootLoading()
    openSessionInMode(pick.first, pick.second)
  }

  /** 最近更新过的一条非空会话（跨电脑取最大 updatedAt，离线机器的缓存不算）。 */
  private fun newestSession(): Pair<String, String>? {
    var best: Pair<String, String>? = null
    var bestAt = Long.MIN_VALUE
    for (server in snapshot.servers) {
      if (!server.online) continue
      for (ws in server.workspaces) {
        for (s in ws.sessions) {
          if (s.blank) continue
          if (s.updatedAt > bestAt) {
            bestAt = s.updatedAt
            best = Pair(server.id, s.id)
          }
        }
      }
    }
    return best
  }

  /**
   * 给地址簿里每台配了 tailcatUrl 的电脑各建一条直连隧道。
   *
   * 每条隧道一台电脑、一个回环口（TailcatBridge 按地址持有多个 client）。
   * 建完（或失败）都要 syncTailcatState，让 Rust/面板看到每台连通或错误原因。
   */
  private fun ensureTailcatFromBootstrap(servers: List<ServerInfo>) {
    val withTunnel = servers.mapNotNull { s ->
      val addr = s.tailcatUrl.trim()
      if (addr.isEmpty()) null else addr
    }.distinct()
    if (withTunnel.isEmpty()) {
      // 一台都没配：也要上报一次「未连接」，清掉可能残留的旧状态。
      syncTailcatState()
      return
    }
    // 已连着的地址跳过，只连还没连的。TailcatBridge.connect 内部也认这个，
    // 这里先挡一道省掉每次 bootstrap 都走一遍握手。
    val pending = withTunnel.filter { !TailcatBridge.isConnected(it) }
    if (pending.isEmpty()) {
      syncTailcatState()
      return
    }
    java.util.concurrent.Executors.newSingleThreadExecutor { t ->
      Thread(t, "tailcat-connect").apply { isDaemon = true }
    }.execute {
      try {
        for (addr in pending) TailcatBridge.connect(addr)
      } catch (e: Throwable) {
        android.util.Log.w("DshPocket", "tailcat connect failed: ${e.message}")
      } finally {
        activity.runOnUiThread { syncTailcatState() }
      }
    }
  }

  fun refreshStatus(force: Boolean = false) {
    if (statusInFlight) return
    if (!force && SystemClock.elapsedRealtime() - bootstrapAtMs < STATUS_FRESH_MS) {
      // 刚跟着 bootstrap 刷过就不再补一次：一次冷启动只要一份状态。
      return
    }
    statusInFlight = true
    NativeShellBridge.submit("shell.status").whenComplete { raw, err ->
      statusInFlight = false
      if (err != null || raw == null) return@whenComplete
      if (bridgeNotReady(raw)) {
        scheduleBridgeRetry()
        return@whenComplete
      }
      // 转发目标跟着状态一起来：换线后 Rust 把新目标写进 status，
      // 这里一应用，新连接就走新线路，页面本身不动。
      applyRelayTarget(raw)
      // 端口自愈：桥比壳晚就绪时，init 里那次提交会石沉大海。这里拿 Rust 认的端口核对，
      // 是 0 就代表整页还开着真实线路地址（插件缓存不命中、换网要重载），当场补送。
      if (statusPort(raw) == 0) startLineRelay()
      val parsed = SessionParser.parseStatus(raw)
      if (parsed.isEmpty()) return@whenComplete
      activity.runOnUiThread { applyStatuses(parsed) }
    }
  }

  /**
   * 拉一遍会话快照。
   *
   * [done] 在 UI 线程回调，且**无论成功失败都会调**：抽屉里那颗刷新图标靠它停下来，
   * 漏调一次就是图标永远在转，比没有反馈更糟。
   */
  /**
   * 线路状态到齐后统一落地。
   *
   * 三处都得跟着动：顶栏读数、抽屉里的心跳条、开着的诊断面板。分散在两处推送回调里各写一遍，
   * 加一处就漏一处——之前顶栏与抽屉的读数就是这样短暂对不上的。
   */
  /**
   * 把 status 里的 `lineRelay` 交给中继。
   *
   * 解析失败就当没有目标（中继会对新连接回 503），不抛：状态推送是高频路径，
   * 一次坏包不该把原生壳带崩。
   */
  /** 上一轮看到的换网版本号。-1 表示还没见过，第一次只记不动作。 */
  private var lastNetworkRev: Long = -1
  /** Rust 认的中继端口：0 表示没送到，页面正开在真实线路上。诊断面板据此显示。 */
  override var relayPort: Int = 0
    private set

  /** 端口这条路的最后一句结论：空串表示一切正常。 */
  override var relayNote: String = ""
    private set

  /**
   * 中继目标是否落地。nav 事件的 lineRelay 是 Rust 同帧推来的权威，
   * [hostRelayReady] 在 [applyNav] 里同步更新。这里只读缓存，不进桥。
   *
   * 旧实现用 callSync("shell.navState") 问权威，但该调用来自主线程：Rust 侧
   * navState 要 shared 锁，而下发 nav 事件的线程可能正持着它——两边互等，
   * 真机 25s ANR「DSH Pocket 没有响应」。nav 帧里的 lineRelay 已经是权威的
   * 同一份派生，不需要再同步问一次。
   */
  @Volatile
  private var hostRelayReady = false

  override fun lineRelayReady(): Boolean = hostRelayReady

  /**
   * 中继目标是不是给这条会话的。换会话时 [hostRelayReady] 还是上一条留下的 true，
   * 只判它会带着旧目标发首波、吃 503。nav 事件落地时记下目标属于哪条会话，
   * 这里按会话判；nav 没带会话 id（只换机器）时不收紧，沿用布尔即可。
   */
  @Volatile
  private var relayReadyForSession = ""

  override fun lineRelayReadyFor(sessionId: String): Boolean =
    hostRelayReady && sessionId.isNotEmpty() &&
      (relayReadyForSession.isEmpty() || relayReadyForSession == sessionId)

  /** 状态里 Rust 记住的中继端口；读不到按 0 处理。 */
  private fun statusPort(raw: String): Int {
    val obj = Json.parseObject(raw) ?: return 0
    val port = Json.long(obj, "lineRelayPort").toInt()
    relayPort = port
    return port
  }

  private fun applyRelayTarget(raw: String) {
    try {
      val obj = Json.parseObject(raw) ?: return
      val rev = Json.long(obj, "networkRev")
      val relay = obj.optJSONObject("lineRelay")
      var changed = false
      // 换目标/换网要断连接的那个实例：常驻多机按机器取，单机历史路径 machine 为空落默认 A 槽。
      val machine = relay?.optString("machine", "") ?: ""
      val instance = LineRelay.forMachine(machine)
      if (relay != null && instance.setTarget(relay.toString())) {
        // 换了线路：旧连接还挂在旧线路上，必须断。
        changed = true
      }
      if (lastNetworkRev >= 0 && rev != lastNetworkRev) {
        // 换了网但目标没变（中转 → 中转，同一个域名）：地址看不出来，可那条 TCP
        // 已经不可能活着了。不断的话页面那条 SSE 会一直阻塞在 read 上，消息流
        // 就冻在那里，等下一轮心跳也等不到——中间断的链路不会发 FIN。
        changed = true
      }
      lastNetworkRev = rev
      // 与 applyNav 同一条路径：登记待断，等首个导航响应写完再断。
      // status 与 nav 在一次点击里一起下发，这里立刻断会复现同一个零字节竞态。
      if (changed) LineRelay.scheduleDropAfterNav()
    } catch (_: Throwable) {
    }
  }

  private fun applyStatuses(parsed: List<LineStatus>) {
    statuses = parsed
    syncPluginRevs(parsed)
    renderTopBar()
    drawer?.refreshLines()
    val panel = heartbeat
    if (panel != null && panel.isShowing) {
      parsed.firstOrNull { it.id == heartbeatId }?.let(panel::refresh)
    }
  }

  /**
   * 电脑端报上来的插件集合版本变了，就清掉那台机器的插件缓存。
   *
   * 只认「上一次见过且非空」的比较：第一次见到只做记录，不当成换代——否则每次冷启动
   * 都会把缓存清一遍，等于没有缓存。空串表示老版本插件不报，不动缓存。
   */
  private fun syncPluginRevs(parsed: List<LineStatus>) {
    val prefs = activity.getSharedPreferences("dshpocket_cache_rev", android.content.Context.MODE_PRIVATE)
    for (st in parsed) {
      if (st.pluginRev.isEmpty()) continue
      if (st.id.isEmpty()) continue
      val last = prefs.getString(st.id, null)
      // 换代就静默清掉：这是后台自愈，不打断正在看的页面，也没有需要用户决定的事。
      if (last != null && last != st.pluginRev) PluginCache.clear(st.id)
      if (last != st.pluginRev) prefs.edit().putString(st.id, st.pluginRev).apply()
    }
  }

  /**
   * 打开某台机器的诊断面板。
   *
   * 同一时刻只留一个：连点两下不该叠出两层卡片，第二层还会盖住第一层的关闭按钮。
   */
  override fun showHeartbeat(serverId: String, name: String, platform: String, line: LineStatus) {
    heartbeat?.takeIf { it.isShowing }?.dismiss()
    heartbeatId = serverId
    heartbeat = HeartbeatPanel(activity, this, serverId, name, platform).also {
      it.refresh(line)
      it.show()
    }
  }

  override fun refreshSessions(done: (() -> Unit)?) {
    val startedAt = System.currentTimeMillis()
    val seq = ++sessionsSeq
    sessionLoadError = ""
    sessionReadStartedAt = startedAt
    reading.clear()
    readingStart.clear()
    NativeShellBridge.submit("shell.sessions").whenComplete { raw, err ->
      if (seq != sessionsSeq) return@whenComplete
      val text = raw ?: ""
      val failure = when {
        err != null -> err.message ?: err.javaClass.simpleName
        text.isEmpty() -> GeneratedStrings.t("桥没有返回内容")
        else -> errorOf(text) ?: ""
      }
      val parsed = if (failure.isEmpty()) SessionParser.parseSessions(text) else SessionSnapshot()
      activity.runOnUiThread {
        if (seq != sessionsSeq) return@runOnUiThread
        // 空快照只是「这一刻还没读到」，不是失败。等待文案由 sessionsNote 现算。
        sessionLoadError = if (failure.isNotEmpty()) GeneratedStrings.t("读取失败：{detail}", mapOf("detail" to failure.toString())) else ""
        snapshot = dropLocalNew(parsed)
        // 主动拉取这条路也要回灌：推送与拉取只到一份时，按钮不能停在旧态。
        chatView?.syncRunning(sessionRow(currentSessionId))
        // 冷启动补开原生聊天页要等这份快照：它没内容时挑不出会话，只能等下一份。
        maybeOpenNativeChatOnBoot()
        // 第一次见到的会话按当前时间当作「已看过」：不这么做，冷启动那几十条
        // 历史会话会全部变成蓝色待查看，一眼看过去全在闪。
        seedSeen(parsed)
        trackEngaged(parsed)
        // 冷启动第一份快照只铺底不弹窗（见 primeAlerts），之后的快照才抓变化。
        if (!alertsPrimed) primeAlerts(parsed) else maybeAlert(parsed)
        // 三栏与实时计数统一由这一处刷齐，别再各写一份组合漏掉顶栏。
        renderAllBars()
        syncHome()
        done?.invoke()
      }
    }
  }


  /** 电脑名。快照优先（用户改过名就是最新的），地址簿兜底（会话快照还没回来时）。 */
  // ---- 会话账本与提醒：判定委托给 SessionLedger，这里只保留对外签名 ----
  override fun activeSessions(): List<Triple<String, String, SessionRow>> = ledger.activeSessions()
  /** 抽屉量出的真实行框转给影子条；两份 View 不在同一父容器，屏幕坐标是唯一公共语言。 */
  override fun publishActiveRowGeometry(rows: List<ActiveRowGeometry>) {
    shadowView?.publishRows(rows)
  }
  /** 原生聊天页是否打开：影子条据此判会话页。 */
  override val chatOpen: Boolean get() = chatView?.open == true

  /** 全量会话投影里的那一行：聊天页要在切会话时读它自己的模型。 */
  override fun sessionRow(sessionId: String): SessionRow? {
    for (server in snapshot.servers) {
      for (workspace in server.workspaces) {
        val row = workspace.sessions.firstOrNull { it.id == sessionId }
        if (row != null) return row
      }
    }
    return null
  }
  override fun servers(): List<ServerInfo> = bootstrap.servers
  /** Rust 下发的单会话补丁：只按机器 + 工作区 + id 合并目标行，其它机器与会话保持原样。 */
  private fun applySessionPatch(patch: SessionPatch) {
    if (patch.sessionId.isEmpty() || patch.serverId.isEmpty()) return
    logDebugLocal("patch", patch.sessionId, patch.op + "|" + patch.rev)
    snapshot = mergeSessionPatch(snapshot, patch)
    // 与全量快照同一套后处理：已读基准、进行中登记、提醒与三栏刷新都不能漏。
    chatView?.syncRunning(sessionRow(currentSessionId))
    seedSeen(snapshot)
    trackEngaged(snapshot)
    maybeAlert(snapshot)
    renderAllBars()
  }

  private fun mergeSessionPatch(snap: SessionSnapshot, patch: SessionPatch): SessionSnapshot {
    val servers = snap.servers.map { server ->
      if (server.id != patch.serverId) return@map server
      val matching = server.workspaces.filter { ws ->
        ws.id == patch.workspaceId || ws.path == patch.workspaceId || ws.sessions.any { it.id == patch.sessionId }
      }
      // 本地临时行在权威 patch 落同一工作区时撤掉，不能和真实会话并排。
      if (patch.op == "upsert" && localNewSessionId.isNotEmpty()) {
        localNewSessionId = ""
        localNewWorkspaceId = ""
      }
      if (matching.isEmpty() && patch.op == "remove") return@map server
      val effective = protectBlankRow(patch.workspaceId, patch.row)
      if (effective != patch.row) logDebugLocal("protect", patch.sessionId, patch.workspaceId)
      val workspaces = if (matching.isEmpty()) {
        // Orca 调度虚拟分组的补丁可能先于全量快照到达：组名用 i18n 值兜底，不能显示成「工作区」。
        val title = if (patch.workspaceId == "__orca_orchestrated__") GeneratedStrings.t("Orca 调度") else ""
        server.workspaces + WorkspaceRow(id = patch.workspaceId, title = title, sessions = listOf(effective))
      } else {
        server.workspaces.map { ws ->
          if (ws !in matching) ws else {
            val current = ws.sessions.filterNot { it.id.startsWith(localNewPrefix) }
            val sessions = if (patch.op == "remove") {
              current.filterNot { it.id == patch.sessionId }
            } else if (current.any { it.id == patch.sessionId }) {
              current.map { if (it.id == patch.sessionId) effective else it }
            } else {
              current + effective
            }
            ws.copy(sessions = sessions)
          }
        }
      }
      server.copy(workspaces = workspaces)
    }
    return snap.copy(servers = servers)
  }
  override fun stateOf(session: SessionRow, serverId: String): SessionState = ledger.stateOf(session, serverId)
  override fun markActioned(sessionId: String, stamp: Long) {
    ledger.markActioned(sessionId, stamp)
    // 点完会话它立刻移出进行中区，影子条要同步刷新，不等 nav ack 那一拍。
    shadowView?.render()
  }
  fun awaitingReview(session: SessionRow, serverId: String): Boolean = ledger.awaitingReview(session, serverId)
  fun markSeen(sessionId: String, stamp: Long) = ledger.markSeen(sessionId, stamp)
  fun wasEngaged(sessionId: String): Boolean = ledger.wasEngaged(sessionId)
  fun wasActioned(sessionId: String, stamp: Long): Boolean = ledger.wasActioned(sessionId, stamp)
  fun sessionTitle(): String? = ledger.sessionTitle()
  private fun updatedAtOf(sessionId: String): Long = ledger.updatedAtOf(sessionId)
  private fun seedSeen(next: SessionSnapshot) = ledger.seedSeen(next)
  private fun trackEngaged(next: SessionSnapshot) = ledger.trackEngaged(next)
  private fun primeAlerts(next: SessionSnapshot) = ledger.primeAlerts(next)
  private fun maybeAlert(next: SessionSnapshot) = ledger.maybeAlert(next)
  fun setForeground(on: Boolean) = ledger.setForeground(on)
  private val alertsPrimed: Boolean get() = ledger.isPrimed()

  /**
   * 导航期间每 0.5 秒把「已传多少」贴到最后一行。
   *
   * 这一步最容易被误读：缓存命中时页面根本不发请求，等待全在 JS 解析与插件激活上；
   * 只有肉眼看到字节在涨，才能确认是在下载。
   */
  private fun startTrafficTick(overlay: OpenProgressOverlay) {
    stopTrafficTick()
    val tick = object : Runnable {
      override fun run() {
        overlay.tail(LineRelay.trafficText())
        mainHandler.postDelayed(this, 500L)
      }
    }
    trafficTick = tick
    mainHandler.postDelayed(tick, 500L)
  }

  private fun stopTrafficTick() {
    trafficTick?.let { mainHandler.removeCallbacks(it) }
    trafficTick = null
  }

  /** 本次打开的流量结论：0 次请求说明这一页压根没经过中继，别谎报「命中缓存」。 */
  private fun trafficSummary(): String {
    if (LineRelay.trafficRequests() == 0) return GeneratedStrings.t("本页没有经过中继的请求")
    return GeneratedStrings.t("经中继 ") + LineRelay.trafficText() + " · " + PluginCache.summary()
  }

  private fun nameOfServer(serverId: String): String {
    snapshot.servers.firstOrNull { it.id == serverId }?.name?.takeIf { it.isNotEmpty() }?.let { return it }
    return bootstrap.servers.firstOrNull { it.id == serverId }?.name ?: ""
  }

  /** 会话标题，取不到就空——进度层拿空标题只写「正在准备…」。 */
  private fun titleOfSession(serverId: String, sessionId: String): String {
    for (server in snapshot.servers) {
      if (server.id != serverId) continue
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          if (session.id == sessionId) return session.title
        }
      }
    }
    return ""
  }

  /**
   * 视图状态单一回调：Rust nav 事件解析成 [ViewState] 后只送到这里。
   *
   * 全字段投影进 Store：机器、会话、模式、页面类型、代次。旧实现只取 viewMode，
   * 其余下载即丢，身份改由点击回包和页面回报多处写入——那正是跨会话污染的来源。
   * seq 是导航回合序号，用来丢弃迟到的 nav；gen 是全局代次，交给 Store 判新旧。
   */
  private var lastNavSeq = 0L

  private fun onViewState(vs: ViewState) {
    if (vs.seq > 0L && vs.seq <= lastNavSeq) return
    lastNavSeq = maxOf(lastNavSeq, vs.seq)
    // 还没点过切换：忽略 Rust 报的 viewMode，始终按原生；点过之后才跟随用户选择。
    val effectiveMode = if (viewModeToggledThisSession) vs.viewMode else "native"
    if (bootstrap.viewMode != effectiveMode) {
      bootstrap = bootstrap.copy(viewMode = effectiveMode)
    }
    // 老插件不发 gen，退用 nav seq 当代次，保证每帧仍能投进 Store。
    val gen = if (vs.gen > 0L) vs.gen else vs.seq
    store.dispatch(
      StateIntent.IdentityChanged(gen, SessionKey(vs.serverId, vs.sessionId), effectiveMode, vs.pageKind, vs.eventSeq)
    )
    // 不能在这里写 currentServerId / currentSessionId：nav 早帧的身份可能为空，
    // 而 loadHistory() 用 currentSessionId，空值就静默 return，会话页只剩空白。
    // 这两个字段的写入权仍在 openSessionInMode / noteCurrentTarget / notePageSession。
  }

  /** 底栏已移除，聊天页开合不再需要同步底栏按键。 */
  private fun syncFootChrome() = Unit

  /**
   * 首屏显隐的唯一入口。原生模式且没有聊天页打开时显示原生首页，并藏掉 WebView 本地页；
   * 一旦聊天页打开（或切回网页模式）就让位，把 WebView 放回来。
   *
   * 「有上次会话」那一态的卡片数据取自同一份快照的最近一条非空会话，
   * 没有就把空态画出来。两态共用一个 View，不另开一屏。
   */
  private fun syncHome() {
    val home = homeView ?: return
    val show = bootstrap.viewMode == "native" && chatView?.open != true
    if (!show) {
      home.visibility = View.GONE
      // 切网页时 bootstrap 还是 native，这一支会先藏掉 WebView；等权威刷成 web
      // 再进来时若不放回，顶栏底栏都在、正文却是空屏。原生聊天页开着时由它接管画面。
      if (chatView?.open != true) currentWebView()?.visibility = View.VISIBLE
      return
    }
    val pick = newestSession()
    val row = if (pick == null) null else newestSessionRow(pick.second)
    homeView?.render(
      if (pick == null || row == null) null else Triple(pick.first, pick.second, row),
      nameOfServer(pick?.first.orEmpty()),
    )
    home.visibility = View.VISIBLE
    // 底下的 WebView 本地页也有一个空态：不藏掉就成了两屏叠在一起。
    currentWebView()?.visibility = View.INVISIBLE
  }

  /** 按 id 在快照里找那条会话，取不到就给空行，首屏还能画卡片的标题兜底。 */
  private fun newestSessionRow(sessionId: String): SessionRow? {
    for (server in snapshot.servers) {
      for (ws in server.workspaces) {
        for (s in ws.sessions) {
          if (s.id == sessionId) return s
        }
      }
    }
    return null
  }

  /**
   * 一次性刷新所有由会话/状态派生的栏位。
   *
   * 顺序固定：顶栏（模式按钮 + 标题）、底栏会话计数、会话抽屉、设置面板、底栏实时计数。
   * 曾经 KIND_SESSIONS 只刷了抽屉+底栏+设置面板，漏掉顶栏和实时计数，
   * 切会话后标题停在旧值、计数不动；收敛到这一处后不会再漏。
   */
  private fun renderAllBars() {
    renderTopBar()
    // 抽屉即使收起也要 render：进行中行的几何要发布给影子条，
    // 否则冷启动没开过抽屉时影子条拿不到对齐坐标。
    drawer?.render(snapshot)
    shadowView?.render()
    panels.renderSettings()
    // 翻转改了顶栏尺寸：浮窗开着就按新尺寸重铺一次，不等下一拍读数。
    if (isLivePanelOpen()) syncLivePanel()
    requestSync("live", currentSessionId)
  }

  /** 顶栏标题与内/公两行一起重画。所有 render 调用点都走这里，别各写一份参数。 */
  private fun renderTopBar() {
    // 横屏整屏都给页面用：0.3.85 在横屏把 #__pocket_top 整个 display:none 掉，
    // 因为那时正文已经是电脑版布局，机器名与延时没有位置也不该抢高度。
    topBar?.visibility = topBarVisibility()
    // 原生首屏还没进会话，顶栏说「哪台电脑」；聊天页开着或网页模式正在看某条会话，
    // 就跟着显示会话名。网页模式没有 chatView，单靠它判会把标题永远停在机器名。
    val inSession = chatView?.open == true || bootstrap.viewMode != "native"
    val title = if (inSession) sessionTitle() else null
    // 计划徽标跟当前会话行走：切会话后旧行的 active 不能留在顶栏。
    val planActive = inSession && currentSessionId.isNotEmpty() &&
      sessionRow(currentSessionId)?.planActive == true
    topBar?.setPlanMode(planActive)
    topBar?.render(bootstrap, statuses, title, snapshotPlatform(), currentServerId, promptHint)
  }

  /**
   * 从会话快照里取「这台机器是什么系统」。
   *
   * 扫码添加只写 id / 名字 / 两条线路，`platform` 是空的；真值只有等 Rust 拉到
   * 会话快照才带回来（`ServerSessions.platform` 来自宿主的 `host.platform`）。
   * 顶栏图标认不出平台就画方框，所以这里必须兜这一层。
   */
  private fun snapshotPlatform(): String {
    // 优先用「当前正在看的这台」：没有就退回第一个在线的，再退回第一条，
    // 与顶栏选机器用的是同一套顺序，两处不能各猜各的。
    val current = currentServerId.ifEmpty {
      statuses.firstOrNull { it.online }?.id ?: statuses.firstOrNull()?.id ?: ""
    }
    return snapshot.servers.firstOrNull { it.id == current && it.platform.isNotEmpty() }?.platform
      ?: snapshot.servers.firstOrNull { it.platform.isNotEmpty() }?.platform
      ?: ""
  }

  /**
   * 拉一次任务/子代理计数，喂给底栏浮窗与右侧抽屉。
   *
   * 这是壳唯一主动轮询的东西：计数变化没有任何事件可订阅，浮窗是
   * 「现在有没有东西在跑」的唯一提示。频次压到 3 秒，没有会话时不发。
   */
  /** 计数轮询的在途门与超时兜底：慢链路上 3 秒一发会堆出十条请求。 */
  @Volatile private var liveInFlight = false
  private val liveHandler = android.os.Handler(android.os.Looper.getMainLooper())
  private val liveTimeout = Runnable { liveInFlight = false }

  fun refreshLive() {
    // 首屏盖住聊天页时不刷浮窗读数，免得把上一会话的明细带过来。
    if (homeView?.visibility == View.VISIBLE) {
      return
    }
    val sessionId = currentSessionId
    if (sessionId.isEmpty()) {
      liveSnapshot = null
      liveSnapshotSessionId = ""
      // 会话没了：右侧抽屉的目标态一并熄掉，靶心不能留在上一拍的状态。
      drawer?.renderGoal(false, "")
      // 没有会话就收掉浮窗，不留上一会话的明细。
      closeLivePanel()
      return
    }
    // 在途门认会话：同会话在途才跳过；切会话后必须放行，否则新会话的浮窗最长空 15s。
    if (liveInFlight && liveSessionId == sessionId) return
    liveInFlight = true
    liveSessionId = sessionId
    liveHandler.removeCallbacks(liveTimeout)
    liveHandler.postDelayed(liveTimeout, 15_000L)
    val body = JSONObject().put("sessionId", sessionId).toString()
    NativeShellBridge.submitReply("shell.live", body).whenComplete { reply, err ->
      // 先认这条回包属于哪一次请求：旧会话回包晚到时，新会话的在途门与 15s 超时
      // 必须留着，否则新会话的轮询会堆在隧道里且再没有兜底释放（审计 M-31）。
      if (liveSessionId != sessionId) return@whenComplete
      liveInFlight = false
      liveHandler.removeCallbacks(liveTimeout)
      // 回包复核会话：慢链路上旧会话的回包不能落进新会话的计数/浮窗（审计 K3）。
      if (sessionId != currentSessionId) return@whenComplete
      val gen = reply?.gen ?: 0L
      val eventSeq = reply?.eventSeq ?: 0L
      val key = SessionKey(currentServerId, sessionId)
      val reason = when {
        err != null -> err.message ?: err.javaClass.simpleName
        reply == null || reply.body.isEmpty() -> GeneratedStrings.t("桥没有返回内容")
        else -> ""
      }
      // 失败必须写进状态机：静默 return 会让浮窗继续画上一会话的数字。
      if (reason.isNotEmpty()) {
        liveSnapshot = null
        liveSnapshotSessionId = ""
        store.dispatch(StateIntent.DomainFailed(gen, key, "live", reason, eventSeq))
        return@whenComplete
      }
      // 一份 JSON 两处用：抽屉只要目标态，浮窗要明细，别为同一份数据发两次请求。
      val snapshot = parseLiveSnapshot(reply!!.body)
      if (snapshot == null) {
        liveSnapshot = null
        liveSnapshotSessionId = ""
        store.dispatch(StateIntent.DomainFailed(gen, key, "live", GeneratedStrings.t("读数解析失败"), eventSeq))
        return@whenComplete
      }
      store.dispatch(StateIntent.DomainReady(gen, key, "live", snapshot, eventSeq))
      val todo = LiveCount(
        total = snapshot.todoTotal,
        completed = snapshot.todoCompleted,
        inProgress = snapshot.todoInProgress,
        segments = snapshot.todoSegments,
      )
      val agent = LiveCount(total = snapshot.agentTotal, running = snapshot.agentRunning)
      // 宿主用 Timeline 代替 Todo 时 todo 为空，这时把时间线叶子计数推给胶囊；
      // 壳保证 todo 与 timeline 不会同时有值，底栏不用自己做二选一。
      val timeline = if (snapshot.timeline.enabled) {
        LiveCount(
          total = snapshot.timeline.total,
          completed = snapshot.timeline.completed,
          inProgress = snapshot.timeline.inProgress,
          segments = snapshot.timeline.segments,
        )
      } else null
      liveSnapshot = snapshot
      liveSnapshotSessionId = sessionId
      // 目标靶心两处共用同一信号：进行中或受阻才算 active，暂停/完成就熄掉。
      val goalActive = snapshot.goal != null && snapshot.goal.phase != "complete"
      // 轮次上限为 0 表示宿主没给轮次计划，两处靶心都不挂数字。
      val goalRounds = snapshot.goal?.let { goal ->
        if (goal.maxRounds > 0) "${goal.roundsStarted}/${goal.maxRounds}" else ""
      } ?: ""
      activity.runOnUiThread {
        // 主线程再判一次：whenComplete 在工作线程，切会话可能发生在排队期间。
        if (sessionId != currentSessionId) return@runOnUiThread
        drawer?.renderGoal(goalActive, sessionId, goalRounds)
        if (isLivePanelOpen()) syncLivePanel()
      }
    }
  }

  /** 按当前版式重画浮窗。读数每拍都变，但重播开启动画会让人觉得点错了。 */
  private fun syncLivePanel(animate: Boolean = false) {
    val panel = livePanel ?: return
    // 上一会话的快照晚到时画空态，不让它带着旧任务/目标/团队数据出现在新会话。
    if (liveSnapshotSessionId != currentSessionId) {
      panel.open(LiveSnapshot(), isLandscape(), footBarHeight(), topBarHeight(), animate)
      return
    }
    panel.open(liveSnapshot ?: LiveSnapshot(), isLandscape(), footBarHeight(), topBarHeight(), animate)
  }

  /** 底栏已移除：浮窗按屏幕底缘铺开，不再给任何栏留高度。 */
  private fun footBarHeight(): Int = 0

  private fun topBarHeight(): Int = if (topBar?.visibility == View.VISIBLE) topBar?.height ?: 0 else 0

  /** 底栏计数的表：只在挂着的时候跑，卸载时一定要摘，否则 Activity 泄漏。 */
  private val livePoller = object : Runnable {
    override fun run() {
      refreshLive()
      // 抽屉开着时顺带补一次线路状态：Rust 只在「状态变了」时推，万一某次推送
      // 丢了（桥没就绪、进程刚起），抽屉会一直挂着旧读数。这个调用自带节流，
      // 三条线路都没变时只是一次本地比较。
      if (drawer != null) refreshStatus()
      // 顺带兜一次视口：换页/重载之后新文档的 meta 是默认手机视口，
      // 而注入时机与 `onPageFinished` 谁先谁后没有保证。这里按 3 秒一拍的
      // 低频轮询补一次，命中 `lastViewportKey` 短路时只做一次字符串比较。
      applyRailSpace()
      // 旧 WebView（这台模拟器是 Chrome 95）缺 AbortSignal.throwIfAborted，
      // DSH 的 replaceMain 一进来就调它，缺了就抛 TypeError，点会话/工作区全废。
      // 代理侧 lib/proxy.mjs 已注入，但要重启 DSH 才生效；这里兜一道，
      // APK 更新即刻生效，不依赖电脑端代理版本。3 秒一拍覆盖换页后的新文档。
      ensureWebPolyfills()
      mainHandler.postDelayed(this, LIVE_POLL_MS)
    }
  }

  /**
   * 给页面补上旧 WebView 缺的 API。每次都跑（JS 自身幂等），
   * 因为换页/重载后是新 document，原型补丁随之丢失。logcat 只在首次真装上记一行。
   */
  private var webPolyfillLogged = false
  private fun ensureWebPolyfills() {
    val js = """
      (function(){
        try {
          if (self.AbortSignal && !self.AbortSignal.prototype.throwIfAborted) {
            self.AbortSignal.prototype.throwIfAborted = function(){
              if (this.aborted) { throw this.reason; }
            };
            return 'installed';
          }
          return 'present';
        } catch (e) { return 'error:' + e; }
      })()
    """.trimIndent()
    evalWithResult(js) { r ->
      val v = r?.trim('"') ?: "null"
      if (v == "installed" && !webPolyfillLogged) {
        webPolyfillLogged = true
        android.util.Log.d("DshPocket", "webPolyfill: throwIfAborted installed")
      } else if (v != "installed" && v != "present") {
        android.util.Log.d("DshPocket", "webPolyfill: result=$r")
      }
    }
  }

  /** 读会话时出错才写这里。空快照不是错误，Waiting 文案由 [sessionsNote] 现算。 */
  private var sessionLoadError = ""
  /** 本轮开始拉会话的时刻。0 表示还没起轮询，秒数按 0 算。 */
  private var sessionReadStartedAt = 0L
  /** 每台机器当前在试哪条线。Rust 事件都在主线程到达，这里不需要加锁。 */
  private val reading = LinkedHashMap<String, SessionReadProgress>()
  /** 每台机器这一轮的起点。并行拉取时不能拿最早那次的起点给所有机器共用。 */
  private val readingStart = HashMap<String, Long>()

  /** 兼容旧的全局读取点；有机器 id 时一律走 [sessionsNoteFor]。 */
  override val sessionsNote: String get() = sessionsNoteFor("")

  /** 某台电脑骨架行的等待文案：机器名、线路序号与已等秒数都按那台机器自己算。 */
  override fun sessionsNoteFor(id: String): String {
    if (sessionLoadError.isNotEmpty()) return sessionLoadError
    if (snapshot.servers.isNotEmpty() || bootstrap.servers.isEmpty()) return ""
    val r = reading[id]
    val start = readingStart[r?.id ?: id] ?: sessionReadStartedAt
    val at = if (start > 0L) start else System.currentTimeMillis()
    val sec = ((System.currentTimeMillis() - at).coerceAtLeast(0L) / 1000L).coerceAtMost(599L)
    if (r == null || r.label.isEmpty()) return GeneratedStrings.t("正在读取会话…（已 {seconds} 秒）", mapOf("seconds" to sec.toString()))
    return GeneratedStrings.t("正在读取 {name}（{label} {index}/{total}，已 {seconds} 秒）", mapOf("name" to r.name.ifBlank { r.id }, "label" to r.label.toString(), "index" to r.index.toString(), "total" to r.total.toString(), "seconds" to sec.toString()))
  }

  /** 收到一条逐线进度：新的一轮（index=1）给那台机器重置起点，done 帧撤掉它。 */
  private fun applyReadProgress(row: SessionReadProgress) {
    if (row.done) {
      reading.remove(row.id)
      readingStart.remove(row.id)
    } else {
      if (row.index == 1 || !readingStart.containsKey(row.id)) {
        readingStart[row.id] = System.currentTimeMillis()
      }
      reading[row.id] = row
    }
    if (drawerOpen && snapshot.servers.isEmpty()) drawer?.render(snapshot)
  }

  override fun saveServer(json: String, done: (String) -> Unit) {
    NativeShellBridge.submit("shell.saveServer", json).whenComplete { raw, err ->
      activity.runOnUiThread { done(if (err != null) "{\"error\":\"$err\"}" else (raw ?: "")) }
      requestSync("machine", "force", immediate = true)
    }
  }

  override fun deleteServer(id: String, done: (String) -> Unit) {
    NativeShellBridge.submit("shell.deleteServer", "{\"id\":\"$id\"}").whenComplete { raw, err ->
      // 删电脑时连设备侧正文一起清，别在手机上留一份没人能打开的会话副本。
      SessionStore.clearServer(id)
      activity.runOnUiThread { done(if (err != null) "{\"error\":\"$err\"}" else (raw ?: "")) }
      requestSync("machine", "force", immediate = true)
    }
  }

  /**
   * 按当前视图模式打开会话。原生抽屉与「跑完」通知都走这里，不再无条件远程导航：
   * native 模式下 WebView 停在本地页，调页面桥函数开聊天页；web 模式才走 shell.openSession。
   * 否则切到原生后点会话，WebView 又被导航回远程 DSH 页。
   */
  override fun openSessionInMode(serverId: String, sessionId: String) {
    if (serverId.isEmpty() || sessionId.isEmpty()) return
    SwitchTiming.begin(sessionId)
    if (bootstrap.viewMode == "native") {
      // 先记下机器+会话再显示画面：chatView.show() 按当前会话判断要不要清屏重拉，
      // 顺序反了就会拿上一条会话的消息铺在新会话上。栏位不在这里重画，统一交给 nav ack。
      activity.runOnUiThread {
        currentServerId = serverId
        // 缓存键按机器隔离。绑定要早于取数，否则首屏会把别的电脑的同名会话读进来。
        SessionStore.bindServer(serverId)
        currentSessionId = sessionId
        markSeen(sessionId, updatedAtOf(sessionId))
      }
      // 原生模式也必须走一次会话打开：NavTarget、中继目标（lineRelay）与端口只在这条路上
      // 登记。少了它中继没有转发目标，原生流的 SSE 与历史都会吃 503。
      // 顺序：先发导航让目标落地，再 show 起流。反了的话首波会撞上「端口已到、目标未到」的窗口。
      openSession(serverId, sessionId)
      // 页面桥的那次上报在原生模式下只为了拿 JNI 回包再 show 一遍。这里直接报目标，
      // 页面侧 lastViewed 由冷启动与页面主动上报负责，不付 eval 与第二次 View 重建。
      noteCurrentTarget(serverId, sessionId)
      return
    }
    openSession(serverId, sessionId)
  }

  /**
   * 归档会话：走插件端点写宿主注册表，不依赖 DSH 页面里的钩子。
   *
   * 原生模式冷启动不再加载 DSH 网页（114a097），`__dshPocketArchiveSession` 根本不在页面上；
   * 旧实现 inject 一发 JS 就当成功，宿主其实没写归档集合，8 秒后乐观隐藏回滚，
   * 用户看到的就是「归档了，一刷新又回来」。Rust 按机器选线路、带 PIN POST，
   * 失败写日志；抽屉那边的回滚定时器负责把行放回去。
   */
  override fun archiveSession(serverId: String, sessionId: String) {
    if (serverId.isEmpty() || sessionId.isEmpty()) return
    val params = JSONObject()
      .put("serverId", serverId)
      .put("sessionId", sessionId)
      .toString()
    NativeShellBridge.submit("shell.archive", params).whenComplete { raw, err ->
      val ok = err == null && runCatching {
        JSONObject(raw ?: "").optBoolean("ok")
      }.getOrDefault(false)
      if (!ok) {
        android.util.Log.w("DshPocket", "archive: 归档失败 server=$serverId reason=${raw ?: err?.message}")
      }
    }
  }

  /**
   * 切到某条会话。走 Rust 的 `open_session_inner`，和远程页里点会话是同一条逻辑：
   * 页面还没加载就先记 pending，加载完由 on_page_load 补那一跳。
   */
  // 会话落在哪个工作区。抽屉里的会话是按工作区分组的，这里反查一次即可；
  // 查不到返回空串，Rust 侧会退回「只开会话」的老路。
  private fun workspaceOf(serverId: String, sessionId: String): String {
    val server = snapshot.servers.firstOrNull { it.id == serverId } ?: return ""
    val ws = server.workspaces.firstOrNull { row -> row.sessions.any { it.id == sessionId } }
    // Orca 调度是虚拟分组，不是宿主工作区：传空让 Rust 只开会话，不把虚拟 id 当工作区。
    if (ws == null || ws.id == "__orca_orchestrated__") return ""
    return ws.id
  }

  /**
   * 换电脑前把 WebView 的 HTTP 缓存清掉。
   *
   * 两台电脑共用同一个源（`http://127.0.0.1:47821`），缓存分区也是同一个。页面里的插件包地址带
   * `rev=`，而 rev 按插件产物的元数据算：另一台电脑重建过插件目录时 rev 会变，缓存里留着的
   * 旧 HTML 仍指向旧 rev，上游对过期 rev 回的是「200 + 空 body」，页面就报
   * `HTML did not preload @deepseek-ai/dsh-client-modules/client.js`。清掉之后重新拉一次页面。
   */
  fun openSession(serverId: String, sessionId: String) {
    if (serverId.isEmpty() || sessionId.isEmpty()) return

    // 常驻多机：这台机器已经常驻就直接切过去 + 注入，不导航。页面、草稿、会话列表全在。
    // 首次用这台机器则登记槽位、由 Rust 算回环地址，让页面加载在它自己的 WebView 上。
    val pool = residentPool
    if (pool != null) {
      val workspaceId = workspaceOf(serverId, sessionId)
      openResident(serverId, sessionId, workspaceId, pool, isNew = false)
      return
    }

    // 先在本地把名字凑出来铺一层进度：跨机器要导航，页面换掉以后这份标题就再也取不到了。
    // 拿不到名字就留空，进度层自己写「另一台电脑」——猜一个名字比空着更糟。
    // 同一台电脑里换会话不铺进度层：页面不换、注入在几百毫秒内完成，
    // 盖一层遮罩只是闪一下，比不加还吵。
    val crossMachine = serverId != currentServerId
    PluginCache.resetStats()
    LineRelay.resetTraffic()
    if (crossMachine) openProgress?.begin(nameOfServer(serverId), titleOfSession(serverId, sessionId))
    val body = JSONObject()
      .put("serverId", serverId)
      .put("sessionId", sessionId)
      // 这条会话属于哪个工作区：换电脑后页面是重新载入的，工作区还没接上，
      // 直接开会话会被 DSH 判成未知会话，留下的就是空会话。
      .put("workspaceId", workspaceOf(serverId, sessionId))
      .toString()
    // 非驻留路径和常驻路径共用序号：A→B 连切时，A 的迟到回包不能再写当前身份。
    val seq = ++openSeq
    NativeShellBridge.submit("shell.openSession", body).whenComplete { raw, err ->
      if (seq != openSeq) return@whenComplete
      val text = raw ?: ""
      val why = if (err != null) (err.message ?: GeneratedStrings.t("打不开这条会话")) else errorOf(text)
      if (why != null) {
        // 连电脑都没找到这类失败根本走不到导航，进度层收不到任何 stage；
        // 不在这里把结论写出来，用户只会看到遮罩一闪而过。
        activity.runOnUiThread {
          if (seq != openSeq) return@runOnUiThread
          openProgress?.fail(why)
        }
        activity.runOnUiThread {
          if (seq != openSeq) return@runOnUiThread
          flash(why)
        }
        return@whenComplete
      }
      // 记下当前会话：顶栏标题与抽屉高亮都靠它。放在成功分支里——
      // 打不开的会话若也记下来，顶栏会显示一条根本没打开的标题。
      SwitchTiming.mark("nav-ack")
      activity.runOnUiThread {
        // 入队到执行之间还可能再切一次：过期的回包连身份都不许写。
        if (seq != openSeq) return@runOnUiThread
        currentServerId = serverId
        currentSessionId = sessionId
        // 点开就算看过了：蓝色待查看点要当场消掉，不能等下一次快照刷新。
        // 时间戳取这条会话当前的 updatedAt，之后它再更新才会重新变蓝。
        markSeen(sessionId, updatedAtOf(sessionId))
      }
    }
  }

  /**
   * 工作区加号：在某台机器的某工作区新建会话。走 Rust 的 `new_session_inner`，
   * 和 openSession 同源——页面不在那台机器时先切过去，加载完补建，不丢点击。
   */
  override fun newSession(serverId: String, workspaceId: String, agentPreset: String?) {
    if (serverId.isEmpty() || workspaceId.isEmpty()) return
    logDebugLocal("newSessionEnter", "", "$serverId|$workspaceId")
    val pool = residentPool
    if (pool != null) {
      openResident(serverId, "", workspaceId, pool, isNew = true)
      return
    }
    // 新建和切会话走同一条连接链路（探测、验密码、导航），等待也一样长，所以同一层进度。
    // 同一台电脑里新建不铺：页面不换，注入在几百毫秒内完成。
    val crossMachine = serverId != currentServerId
    PluginCache.resetStats()
    LineRelay.resetTraffic()
    // 换电脑就等于换一份页面：不清缓存，取回来的还是上一台留下的 HTML，
    // 里面的插件 rev 属于上一台，页面会报「HTML did not preload」。
    if (crossMachine) openProgress?.begin(nameOfServer(serverId), GeneratedStrings.t("新建会话"))
    val body = JSONObject()
      .put("serverId", serverId)
      .put("workspaceId", workspaceId)
      .apply { if (!agentPreset.isNullOrEmpty()) put("agentPreset", agentPreset) }
      .toString()
    NativeShellBridge.submit("shell.newSession", body).whenComplete { raw, err ->
      val text = raw ?: ""
      val why = if (err != null) (err.message ?: GeneratedStrings.t("新建会话失败")) else errorOf(text)
      if (why != null) {
        logDebugLocal("newSessionFail", "", why)
        activity.runOnUiThread { openProgress?.fail(why) }
        activity.runOnUiThread { flash(why) }
        return@whenComplete
      }
      // 原生模式桥会回宿主刚建出的会话 id。拿到它就收抽屉、开新会话，
      // 和点抽屉里一条会话走同一条路；不写的话用户只看到抽屉还开着，像没点。
      val sid = try { JSONObject(text).optString("sessionId", "") } catch (_: Throwable) { "" }
      val title = try { JSONObject(text).optString("workspaceTitle", "") } catch (_: Throwable) { "" }
      activity.runOnUiThread {
        if (sid.isNotEmpty()) {
          pendingNewSessionId = sid
          pendingNewSessionTitle = title
          closeDrawer()
          openSessionInMode(serverId, sid)
          // 新行还没随快照推送到达，先按回包在工作区里补一条进行中会话，抽屉立刻可见。
          // 权威快照 / patch 到达后按 id 覆盖；本地事件不等插件往返。
          val now = System.currentTimeMillis()
          val row = SessionRow(
            id = sid, title = title, running = true, blank = false,
            updatedAt = now, promptAt = now, turnAt = now,
          )
          protectedNewWorkspaces.add(workspaceId)
          protectedNewSessionId = ""
          snapshot = snapshot.copy(servers = snapshot.servers.map { server ->
            if (server.id != serverId) server else server.copy(workspaces = server.workspaces.map { ws ->
              if ((ws.id != workspaceId && ws.path != workspaceId) || ws.sessions.any { it.id == sid }) ws
              else ws.copy(sessions = ws.sessions + row)
            })
          })
          trackEngaged(snapshot)
          logDebugLocal("newSession", sid, workspaceId)
          drawer?.render(snapshot)
          renderAllBars()
          shadowView?.render()
          // 真快照一到就替换乐观行；取数失败也不会让这一行永远留着。
          requestSync("sessions", serverId, immediate = true)
          requestSync("live", sid, immediate = true)
          // 新会话直接进输入态。post 排在 show() 的 UI 投递之后，不会被收起态冲掉。
          chatView?.post { chatView?.focusForNewSession() }
          // 新会话沿用这台电脑上次的模型：只调既有 models.select，不依赖插件侧状态。
          chatView?.applyRememberedModel(serverId, sid)
          // 模式芯片读宿主给这条新会话的 preset，不用工具名猜。
          chatView?.applyCurrentMode(serverId, sid)
        } else {
          // 网页模式没有 id：页面里的钩子已经建好，照旧只刷新抽屉。
          // 记下当前电脑：不写的话「当前在哪台」留在上一台，之后同机切会话
          // 都会被判成跨机器，进度层一直闪。
          currentServerId = serverId
          drawer?.render(snapshot)
          requestSync("live", "", immediate = true)
          applyHostCredits()
        }
      }
    }
  }

  /** 侧边栏（宿主的左侧会话列表）开关：点宿主那颗按钮，别自己画一套。 */
  override fun toggleSidebar() {
    evalScript(SIDEBAR_JS)
  }

  /** 右侧栏（文件 / 子代理面板）开关。宿主两套结构不同，判据写在脚本里。 */
  override fun toggleRightbar() {
    evalScript(RIGHTBAR_JS)
  }

  /**
   * 展开/收起底栏浮窗（聊天页总结条左侧与浮窗按钮都能调）。
   *
   * 浮窗是原生画的，不转给页面：宿主那份任务面板藏在插件里，手机上要开抽屉、滑回对话
   * 才点得到，看一眼进度得走三步。四段（任务 / 目标 / 智能体团队 / 共享任务）都在
   * `/__dsh-pocket/live` 这份投影里，原生层直接画。
   */
  override fun toggleLivePanel() {
    android.util.Log.d("DshPocket", "[live] toggle 当前=" + livePanelOpen + " 面板=" + (livePanel != null) + " 快照=" + (liveSnapshot != null))
    if (isLivePanelOpen()) closeLivePanel() else openLivePanel()
  }

  private fun openLivePanel() {
    // 抽屉与浮窗都是「盖住正文」的层，同屏两个会互相抢遮罩，开这个先收那个。
    closeDrawer()
    closeRightDrawer()
    closeCodeViewer()
    livePanelOpen = true
    syncLivePanel(animate = true)
  }

  override fun closeLivePanel() {
    if (!livePanelOpen) return
    livePanelOpen = false
    livePanel?.close()
  }

  override fun isLivePanelOpen(): Boolean = livePanelOpen

  /** debug 通道专用：只打开，不 toggle；现有按钮继续走 toggleLivePanel。 */
  override fun debugOpenFloating() {
    if (!isLivePanelOpen()) openLivePanel()
  }

  /**
   * 本会话共享任务条数，给输入栏团队图标上色。
   *
   * 与底栏同一份 /live 快照，不另发请求；快照带取数时的会话 id，旧会话晚到的回包
   * 不能让新会话的图标亮起来。没有快照（还没取到或没有会话）按 0，走默认色。
   */
  override fun teamTaskTotal(sessionId: String): Int =
    if (sessionId.isNotEmpty() && sessionId == liveSnapshotSessionId) liveSnapshot?.team?.total ?: 0 else 0

  /** 总结条取浮窗同一份快照：会话对不上就给 null，旧回包不能画进新会话。 */
  override fun stripLive(sessionId: String): LiveSnapshot? =
    if (sessionId.isNotEmpty() && sessionId == liveSnapshotSessionId) liveSnapshot else null

  /** 总结条取右抽屉同一份 artifacts 快照：优先当前机器，没对上就用第一行。 */
  override fun stripProject(): ProjectInfo? {
    val servers = artifactServers
    if (servers.isEmpty()) return null
    return (servers.firstOrNull { it.id == currentServerId } ?: servers.first()).project
  }

  /** 新建会话回包带的标题。新行还没进快照时，抽屉乐观行与总结条左侧都用这一份。 */
  private var pendingNewSessionId: String = ""
  private var pendingNewSessionTitle: String = ""

  /**
   * 总结条左半区的项目名。
   * 新建会话还没进会话快照时取回包标题；之后按当前会话所在工作区取标题，
   * 工作区没有标题再退回路径末段。右侧已经显示分支，左侧不再重复分支。
   */
  override fun stripProjectName(sessionId: String): String {
    if (sessionId.isEmpty()) return ""
    if (sessionId == pendingNewSessionId && pendingNewSessionTitle.isNotEmpty()) return pendingNewSessionTitle
    for (server in snapshot.servers) {
      for (ws in server.workspaces) {
        if (!ws.sessions.any { it.id == sessionId }) continue
        val title = ws.title.trim()
        if (title.isNotEmpty()) return title
        val fromPath = ws.path.trim().trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
        if (fromPath.isNotEmpty()) return fromPath
      }
    }
    return stripProject()?.cwd?.trim()?.trimEnd('/', '\\')?.substringAfterLast('/')?.substringAfterLast('\\') ?: ""
  }

  /**
   * 页面报上「现在看的是哪条会话」。
   *
   * 壳原来只在 [openSession] 里记当前会话，于是直连、切机器、或用户自己在宿主里
   * 切了会话时，底栏进度一直空着——要等去抽屉里点一下那条会话才有数。
   */
  /**
   * 本地聊天页点会话的瞬间回报当前机器 + 会话。顶栏据此立即重画，不等会话快照。
   *
   * 与 [notePageSession] 的分工：那边只从远程页拿到会话 id，机器只能靠快照猜；
   * 这边是本地页点侧边栏，机器 id 与会话 id 都是确切的，是「当前在看哪台哪条」的权威来源。
   * 快照（[snapshotPlatform] / [sessionTitle] 的兜底）只在冷启动、还没有点击时生效。
   */
  fun noteCurrentTarget(serverId: String, sessionId: String) {
    if (serverId.isEmpty() || sessionId.isEmpty()) return
    if (sessionId != pendingNewSessionId) { pendingNewSessionId = ""; pendingNewSessionTitle = "" }
    val changed = serverId != currentServerId || sessionId != currentSessionId
    currentServerId = serverId
    currentSessionId = sessionId
    if (changed) {
      activity.runOnUiThread {
        markSeen(sessionId, updatedAtOf(sessionId))
        renderTopBar()
        requestSync("live", sessionId, immediate = true)
        // 页面报了新机器：右栏积分按新机器重选。
        applyHostCredits()
      }
    }
    // 原生模式下聊天画面由 Kotlin 接管，必须在这里接力：本地页的 openChatView 在原生模式
    // 只报目标就返回，没人再调 show()，冷启动就会停在本地页的空态（WebView 背后是空白）。
    if (bootstrap.viewMode == "native") {
      activity.runOnUiThread {
        chatView?.show()
        syncFootChrome()
        syncHome()
      }
    } else {
      pendingChatTarget = true
    }
  }

  fun notePageSession(sessionId: String) {
    if (sessionId.isEmpty() || sessionId == currentSessionId) return
    currentSessionId = sessionId
    activity.runOnUiThread {
      renderTopBar()
      requestSync("live", sessionId)
    }
  }

  /**
   * 在页面里跑一段脚本。
   *
   * 侧栏与右侧栏的按钮在远程页里，宿主没给公开接口，只能按 aria-label 找；
   * 找不到时静默——弹「找不到按钮」比什么都不做更烦人。
   */
  private fun evalScript(script: String) {
    val view = webView ?: return
    view.post {
      try {
        view.evaluateJavascript(script, null)
      } catch (e: Throwable) {
        // 页面正在换页时 evaluate 会抛，下一次点还有机会。
      }
    }
  }

  /**
   * 带返回值的 eval：切原生前从远程页读当前 URL 与会话 id。
   * evaluateJavascript 的回调在主线程，用 withResolvers 风格的 CompletableFuture
   * 接住；页面换页抛错时回 null，让调用方走兜底，不能卡住切换。
   */
  private fun evalWithResult(script: String, onResult: (String?) -> Unit) {
    val view = webView
    if (view == null) { onResult(null); return }
    // evaluateJavascript 的回调在远程页跳转/重载时会永久丢失（实测切原生卡死在这一步，
    // settings 都没写）。用 once 保证只回一次，并挂一个主线程超时兜底：
    // 拿不到就回 null，让调用方走 lastViewed / sessionsData 兜底，绝不卡住切换。
    var done = false
    val once: (String?) -> Unit = { value ->
      if (!done) { done = true; onResult(value) }
    }
    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
      if (!done) {
        done = true
        onResult(null)
      }
    }, 1500L)
    view.post {
      try {
        view.evaluateJavascript(script) { value -> once(value) }
      } catch (e: Throwable) {
        once(null)
      }
    }
  }

  /** 交系统打开链接（更新包直链）。 */
  override fun openExternal(url: String) {
    if (url.isEmpty()) return
    val body = JSONObject().put("url", url).toString()
    NativeShellBridge.submit("shell.openExternal", body).whenComplete { raw, err ->
      val text = raw ?: ""
      if (err != null || errorOf(text) != null) {
        activity.runOnUiThread { flash(GeneratedStrings.t("打不开这个链接")) }
      }
    }
  }

  /**
   * 更新入口专用：弹系统浏览器选择器。
   *
   * GitHub Release 的 APK 直链带两次跨域 302 与 Content-Disposition: attachment，
   * 部分 ROM 上系统默认浏览器角色被绕过，更新误开 Chrome。让用户每次自己选浏览器。
   * 这里不写死包名、不 setPackage，链接也不改；只把选择权交给用户。
   */
  override fun openExternalChooser(url: String) {
    if (url.isEmpty()) return
    try {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      activity.startActivity(Intent.createChooser(intent, GeneratedStrings.t("选择浏览器打开更新链接")))
    } catch (_: Throwable) {
      flash(GeneratedStrings.t("打不开这个链接"))
    }
  }


  /**
   * 其他文件走系统 DownloadManager。
   *
   * 之前 open_external 在 Android 上是 ACTION_VIEW，指向带 content-disposition 的下载链接，
   * 系统把它当网页交给浏览器，于是「点下载打开 dsh 网页」。DownloadManager 真正落盘。
   * token 由 LineRelay 按当前线路补；这里不手拼凭据。
   */
  override fun downloadArtifact(url: String, name: String) {
    if (url.isEmpty()) return
    val dm = activity.getSystemService(Context.DOWNLOAD_SERVICE) as? android.app.DownloadManager ?: run {
      flash(GeneratedStrings.t("下载服务不可用"))
      return
    }
    val safe = name.substringAfterLast('/').replace(Regex("[\\/:*?\"<>|]"), "_")
      .ifBlank { "artifact" }
    val req = android.app.DownloadManager.Request(Uri.parse(url))
      .setTitle(safe)
      .setDescription(GeneratedStrings.t("会话产物"))
      .setNotificationVisibility(android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
      .setDestinationInExternalPublicDir(android.os.Environment.DIRECTORY_DOWNLOADS, safe)
    try {
      dm.enqueue(req)
      flash(GeneratedStrings.t("已开始下载：{name}", mapOf("name" to safe)))
      android.util.Log.d("DshPocket", "[artifact] 下载入队：$safe")
    } catch (e: Throwable) {
      flash(GeneratedStrings.t("下载失败：{error}", mapOf("error" to (e.message ?: "未知错误"))))
    }
  }

  /**
   * 下载前确认：产物行点击走这里，用户点「下载」才真的入队。
   *
   * 与 [downloadArtifact] 的差别只在确认这一步：抽屉里的下载按钮是明确意图，
   * 产物行点击是「想看看这个文件」，直接写进手机存储太唐突。
   */
  override fun confirmDownloadArtifact(url: String, name: String, path: String) {
    if (url.isEmpty()) return
    activity.runOnUiThread {
      DownloadConfirmDialog(activity, name, path) { downloadArtifact(url, name) }.show()
    }
  }

  /**
   * 图片产物：取原始字节交图片查看器。
   *
   * 不走 fetchFile——那条路按文本读回包，二进制过一遍 UTF-8 就废了。
   * token 由 LineRelay 按当前线路补，这里不手拼凭据。
   */
  override fun openImageArtifact(path: String, name: String) {
    if (path.isEmpty()) return
    val port = relayPort
    if (port <= 0) {
      flash(GeneratedStrings.t("线路还没就绪，稍后再点"))
      return
    }
    val display = name.ifBlank { path.substringAfterLast('/').substringAfterLast('\\') }
    val url = "http://" + NativeStreamClient.hostFor(port) + ":" + port +
      RightDrawerView.FILE_DOWNLOAD_PATH +
      "?path=" + Uri.encode(path) + "&name=" + Uri.encode(display)
    val viewer = ImageViewerDialog(activity, display)
    viewer.show()
    Thread({
      val bytes = runCatching { fetchImageBytes(url) }.getOrNull()
      activity.runOnUiThread { viewer.setImage(bytes) }
    }, "image-open").start()
  }

  /** 取一个文件的原始字节；失败回 null，由查看器给占位说明。 */
  private fun fetchImageBytes(url: String): ByteArray? {
    val conn = java.net.URL(url).openConnection() as? java.net.HttpURLConnection ?: return null
    return try {
      conn.connectTimeout = 8_000
      conn.readTimeout = 20_000
      if (conn.responseCode !in 200..299) return null
      conn.inputStream.use { it.readBytes() }
    } catch (_: Throwable) {
      null
    } finally {
      conn.disconnect()
    }
  }

  /**
   * 原生代码查看器的数据源：按机器 id 走 Rust bridge 的文件端点拉内容，
   * 鉴权与工作区白名单由插件侧判定，这里不碰 token。回包交给调用方决定是否落盘。
   */
  override fun fetchFile(serverId: String, path: String, name: String, done: (String) -> Unit) {
    val params = JSONObject().put("serverId", serverId).put("path", path).put("name", name).toString()
    NativeShellBridge.submit("shell.fetchFile", params).whenComplete { raw, err ->
      val text = if (err != null) {
        JSONObject().put("ok", false).put("error", err.message ?: GeneratedStrings.t("拉取失败")).toString()
      } else {
        raw ?: JSONObject().put("ok", false).put("error", GeneratedStrings.t("空回包")).toString()
      }
      val obj = runCatching { JSONObject(text) }.getOrNull()
      if (obj?.optBoolean("ok") == true) {
        // 缓存键按完整路径展平：同名文件在不同目录不互相覆盖。机器 id 写旁车，
        // 设置页才能按电脑分别显示与清理；写失败不影响这次返回给查看器。
        CodeViewCache.store(serverId, path, obj.optString("content", ""))
      }
      done(text)
    }
  }

  /** 原生查看器的 diff 取数：git 走 path+scope，会话改动走 sessionId+seq+index。 */
  override fun fetchDiff(serverId: String, path: String, scope: String, sessionId: String, seq: String, index: String, done: (String) -> Unit) {
    val params = JSONObject()
      .put("serverId", serverId).put("gitPath", path).put("scope", scope)
      .put("sessionId", sessionId).put("seq", seq).put("index", index).toString()
    NativeShellBridge.submit("shell.fetchDiff", params).whenComplete { raw, err ->
      val text = if (err != null) {
        JSONObject().put("ok", false).put("error", err.message ?: GeneratedStrings.t("取 diff 失败")).toString()
      } else {
        raw ?: JSONObject().put("ok", false).put("error", GeneratedStrings.t("空回包")).toString()
      }
      done(text)
    }
  }

  /** 产物预览统一入口：拉内容 → 取 diff → 开原生查看器。三个入口共用，避免各写一份取数顺序。 */
  override fun openArtifact(name: String, path: String, gitScope: String, sessionId: String, seq: String, index: String) {
    if (path.isEmpty()) return
    val machine = currentServerId
    fetchFile(machine, path, name) { raw ->
      val obj = runCatching { JSONObject(raw) }.getOrNull()
      if (obj?.optBoolean("ok") != true) {
        activity.runOnUiThread { flash(GeneratedStrings.t("打不开文件：{error}", mapOf("error" to (obj?.optString("error", "拉取失败") ?: "拉取失败")))) }
        return@fetchFile
      }
      val hasDiff = gitScope.isNotEmpty() || (sessionId.isNotEmpty() && seq.isNotEmpty() && index.isNotEmpty())
      if (!hasDiff) {
        activity.runOnUiThread { showCodeViewer(name, path, "") }
        return@fetchFile
      }
      fetchDiff(machine, path, gitScope, sessionId, seq, index) { diffRaw ->
        val diff = runCatching { JSONObject(diffRaw) }.getOrNull()?.optString("diff", "") ?: ""
        activity.runOnUiThread { showCodeViewer(name, path, diff) }
      }
    }
  }

  /**
   * 打开 App 内原生代码查看器。fetchFile 已按完整路径把内容写进 filesDir，这里按同一把键读回；
   * diff 可选（工具卡里由 old_string/new_string 生成），没有就只显示预览态。
   */
  override fun showCodeViewer(name: String, path: String, diff: String) {
    closeCodeViewer()
    val text = CodeViewCache.read(path) ?: run {
      flash(GeneratedStrings.t("读取本地文件失败：本地副本不存在"))
      return
    }
    val viewer = CodeViewerView(activity, { closeCodeViewer() }) { url ->
      val lower = url.trim().lowercase(Locale.ROOT)
      if (lower.startsWith("http://") || lower.startsWith("https://")
        || lower.startsWith("mailto:") || lower.startsWith("tel:")) {
        openExternal(url)
      } else {
        flash(GeneratedStrings.t("这个链接打不开：") + url)
      }
    }
    viewer.load(name, text, diff)
    host.addView(viewer, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    codeViewer = viewer
  }

  private var codeViewer: CodeViewerView? = null

  private fun closeCodeViewer() {
    codeViewer?.let { (it.parent as? ViewGroup)?.removeView(it) }
    codeViewer = null
  }

  /** 打开全屏表格查看器。rows 已由 Markdown 解析好，这里只负责挂全屏覆盖层。 */
  override fun showTableViewer(rows: List<List<String>>) {
    closeTableViewer()
    val viewer = TableViewerView(activity, rows) { closeTableViewer() }
    host.addView(viewer, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    tableViewer = viewer
  }

  private var tableViewer: TableViewerView? = null

  private fun closeTableViewer() {
    tableViewer?.let { (it.parent as? ViewGroup)?.removeView(it) }
    tableViewer = null
  }

  /**
   * 查一次更新。bridge 现在回 `{ok, info}` 或 `{ok:false, error}`：
   * 取数失败与「真的没新版」分开回，UI 不再把失败说成「已是最新版本」。
   * 版本比较只认数字段：`0.3.10` 必须大于 `0.3.9`，字符串比较会判反。
   */
  override fun checkUpdate(done: (UpdateDialog.UpdateResult) -> Unit) {
    NativeShellBridge.submit("shell.checkUpdate").whenComplete { raw, err ->
      val text = raw ?: ""
      val result = when {
        err != null -> UpdateDialog.UpdateResult(false, error = reasonOf(err.message ?: GeneratedStrings.t("桥接失败")))
        errorOf(text) != null -> UpdateDialog.UpdateResult(false, error = reasonOf(text))
        else -> {
          val root = runCatching { org.json.JSONObject(text) }.getOrNull()
          if (root == null || !root.optBoolean("ok", false)) {
            val why = root?.optString("error", "").orEmpty().ifEmpty { GeneratedStrings.t("更新清单没有返回") }
            UpdateDialog.UpdateResult(false, error = why)
          } else {
            val info = parseUpdate(text)
            if (info == null) {
              UpdateDialog.UpdateResult(false, error = GeneratedStrings.t("更新清单缺少版本信息"))
            } else if (compareVersion(info.latest, bootstrap.version) > 0 && info.url.isNotBlank()) {
              // 有新版本但清单里没有安卓包：静默当作没更新，不弹「发现新版本」框。
              UpdateDialog.UpdateResult(true, info = info)
            } else {
              UpdateDialog.UpdateResult(true)
            }
          }
        }
      }
      activity.runOnUiThread { done(result) }
    }
  }

  // ---- 纯文本解析委托给 ShellText ----
  private fun parseUpdate(raw: String): UpdateDialog.UpdateInfo? = ShellText.parseUpdate(raw)
  private fun compareVersion(a: String, b: String): Int = ShellText.compareVersion(a, b)
  private fun errorOf(text: String): String? = ShellText.errorOf(text)
  private fun reasonOf(text: String): String = ShellText.reasonOf(text)


  /**
   * 改「那台电脑插件」里的任务通知开关。和页面设置页改的是同一个值：
   * 通知由页面里的插件弹，App 本地存一份没有意义，所以必须写回远端。
   */
  fun notifySet(serverId: String, on: Boolean, done: (Boolean) -> Unit) {
    if (serverId.isEmpty()) {
      flash(GeneratedStrings.t("先挑一台在线的电脑"))
      return
    }
    val body = JSONObject()
      .put("id", serverId)
      .put("on", on)
      .toString()
    NativeShellBridge.submit("shell.notifySet", body).whenComplete { raw, err ->
      val text = raw ?: ""
      val ok = err == null && errorOf(text) == null
      activity.runOnUiThread {
        if (!ok) {
          flash(if (err != null) (err.message ?: GeneratedStrings.t("改不动这台电脑的通知开关")) else reasonOf(text))
        }
        done(ok && text.contains("\"notify\":true"))
      }
      if (ok) requestSync("sessions", currentServerId, immediate = true)
    }
  }

  /**
   * 改「那台电脑插件」里某一类通知的开关。与 [notifySet] 同一个远端设置，只是粒度到事件类型。
   * 写回后刷一次快照，原生设置页下一帧就能拿到新的 notifyKinds 回显。
   */
  fun notifySetKind(serverId: String, kind: String, on: Boolean, done: (Boolean) -> Unit) {
    if (serverId.isEmpty()) {
      flash(GeneratedStrings.t("先挑一台在线的电脑"))
      return
    }
    val body = JSONObject()
      .put("id", serverId)
      .put("kind", kind)
      .put("on", on)
      .toString()
    NativeShellBridge.submit("shell.notifySetKind", body).whenComplete { raw, err ->
      val text = raw ?: ""
      val ok = err == null && errorOf(text) == null
      activity.runOnUiThread {
        if (!ok) {
          flash(if (err != null) (err.message ?: GeneratedStrings.t("改不动这台电脑的通知开关")) else reasonOf(text))
        }
        // Rust 桥回 {"on": true/false}；用 opt 读，回包还没升级时不至于误判成关。
        val applied = Json.bool(Json.parseObject(text), "on", on)
        done(ok && applied)
      }
      if (ok) requestSync("sessions", currentServerId, immediate = true)
    }
  }


  /**
   * 原生/网页模式切换。权威在 Rust settings.json——网页模式下 WebView 停在当前电脑的
   * 回环页，本地页的 localStorage 根本加载不到，所以只有壳侧能可靠地读写并让顶栏显示。
   *
   * 两条路都只写模式，落地页由 writeViewMode 统一决定：切原生落本地 ?pocket_view=chat
   * 开原生聊天页；切网页经 openResident 回当前电脑的回环页——和点会话走同一条常驻路径，
   * 不再有缓存远程 URL 那条旁路（那条路会让网页模式实际停在远程真实地址，会话固定不动）。
   */
  override fun toggleViewMode() {
    val next = if (bootstrap.viewMode == "native") "web" else "native"
    if (next == "native") {
      // 切原生：读远程页当前会话，落本地聊天页后直接开这条会话。
      // pocketCurrentSession 是注入脚本里的现成函数（屏幕标记 → localStorage → URL），
      // 读不到就给空串，让 Rust/本地页走 lastViewed / sessionsData 兜底。
      evalWithResult(
        "(function(){var s=(typeof pocketCurrentSession==='function')?pocketCurrentSession():'';" +
          "return JSON.stringify({sid:s||''})})()"
      ) { value ->
        val info = try {
          JSONObject(value?.trim('"')?.replace("\\\"", "\"") ?: "{}")
        } catch (e: Throwable) { JSONObject() }
        val sid = info.optString("sid", "")
        // 网页模式里新建的会话不经壳的 open_session_js，壳的 currentSessionId 可能还停在
        // 切进网页之前那条。切回原生若不先同步，原生聊天页拿旧 id 发消息，宿主回
        // `session "..." not found`（HTTP 502）。这里把网页读到的会话 id 认下来，
        // notePageSession 只在 id 真变化时写入并刷顶栏，重复值无副作用。
        if (sid.isNotEmpty() && sid != "null") notePageSession(sid)
        writeViewMode(next, sid)
      }
      return
    }
    // 切网页：只写模式，writeViewMode 走常驻池回当前会话的回环页。
    writeViewMode(next, currentSessionId)
  }

  /**
   * 写视图模式并决定落地页。serverId/sessionId 交给 Rust 拼原生聊天落地链接；
   * 网页模式不再接远程地址旁路，统一经 openResident 回当前电脑的回环页。
   */
  private fun writeViewMode(mode: String, sid: String) {
    // 只有真的要显示网页时才恢复导航；从网页切回原生要重新抑制，
    // 否则之后的每次原生切会话又会白拉一遍 DSH 整页。
    if (mode == "web") NativeShellBridge.submit("shell.suppressWebNav", "{\"suppress\":false}")
    else NativeShellBridge.submit("shell.suppressWebNav", "{\"suppress\":true}")
    val body = JSONObject().put("mode", mode).put("serverId", currentServerId).put("sessionId", sid).toString()
    NativeShellBridge.submit("shell.viewMode", body).whenComplete { raw, err ->
      val text = raw ?: ""
      if (err != null || errorOf(text) != null) {
        activity.runOnUiThread { flash(GeneratedStrings.t("切换模式失败")) }
        return@whenComplete
      }
      val root = try { JSONObject(text) } catch (e: Throwable) { null } ?: run {
        return@whenComplete
      }
      activity.runOnUiThread {
        // 用户已主动切换：本次会话后续允许跟随 Rust 的 viewMode。
        viewModeToggledThisSession = true
        // 切原生前先把池页全部退场、把壳的当前 WebView 换回主 WebView。
        // 否则下面的 loadUrl 会打在池页上，把那台电脑的常驻页导航成本地聊天页，
        // 再切回网页就得整页重载——常驻的意义全没了。
        if (mode != "web") residentPool?.hide()
        // 切回网页必须把原生聊天页收起来：它盖在 WebView 上面，show() 还把 WebView 设成
        // INVISIBLE，不 close 就只有原生页挡着，表现就是「切不回网页」。
        if (mode == "web") {
      chatView?.close()
      syncFootChrome()
      syncHome()
    }
        // 空 sid（冷启动就在原生、还没开过会话）不能走 openResident：Rust 会把它当成
        // 「新建会话」造出一条空条目。这种情况退回 Rust 的会话屏落地页，让本地页自己续。
        val wentResident = if (mode == "web" && residentPool != null &&
          currentServerId.isNotEmpty() && sid.isNotEmpty()) {
          // 网页模式与点会话合一条路：回当前电脑的回环页，会话列表/状态/子代理都走回环中继。
          // openResident 会核对 WebView 是不是还在这台机器上，不是就重新加载回环地址。
          val pool = residentPool!!
          openResident(currentServerId, sid, workspaceOf(currentServerId, sid), pool, isNew = false)
          true
        } else {
          false
        }
        val backToMachine = mode == "web" && currentServerId.isNotEmpty() &&
          sid.ifEmpty { currentSessionId }.isNotEmpty()
        if (!wentResident && backToMachine) {
          // 单 WebView：切回网页就是回这台电脑的页。走 openSession 才会按已知线路
          // 算出中继地址（view_entry），比拿远程真实地址直连更稳，也不丢缓存。
          openSession(currentServerId, sid.ifEmpty { currentSessionId })
        } else if (!wentResident) {
          // 切原生落本地聊天页（app_chat_link），或没有当前机器的兜底：Rust 给的会话落地页。
          // 远程 DSH 页是 SPA，eval 的 location.href= 会被路由守卫吞掉，必须真 loadUrl。
          val url = root.optString("url", "")
          if (url.isNotEmpty()) {
            val view = webView
            if (view != null) {
              try {
                view.loadUrl(url)
              } catch (e: Throwable) {
                evalScript("location.href=" + JSONObject.quote(url))
              }
            } else {
              evalScript("location.href=" + JSONObject.quote(url))
            }
          }
        }
        // P3：切原生落地后由 Kotlin 聊天 View 接管画面，不再挂 React chat.jsx。
        if (mode == "native") {
      chatView?.show()
      syncFootChrome()
      syncHome()
    }
        requestSync("machine", "force", immediate = true)
      }
    }
  }

  /**
   * 横竖屏。走 MainActivity 已有的 `applyMode()`——方向是 Activity 的属性，
   * 写在自己的 SharedPreferences 里，壳这边只转一次手。
   */
  override fun setLandscape(on: Boolean) {
    val target = activity as? MainActivity ?: run {
      flash(GeneratedStrings.t("这个宿主不支持切换方向"))
      return
    }
    target.setLandscape(on)
    // 切换方向时 MainActivity 会重载页面（换 UA + dsh-layout），本机这层要跟着重画：
    // 顶栏在横屏没有位置（见 renderTopBar），底栏已移除，正文不再让出竖轨宽度。
    renderTopBar()
    applyRailSpace()
    panels.renderSettings()
  }

  /**
   * 横屏时正文右侧让出一条竖轨的宽度。
   *
   * 竖轨是叠在 WebView 上面的，不让宽度就会被它压住一条，用户说的「视窗应该根据
   * 页面上给了它多少就自适应多少」就是这个：视口本身要窄掉 56dp，页面才会按新
   * 宽度重排（媒体查询/弹性布局都认视口宽度，不认别的东西）。
   *
   * 用外边距而不是 padding：WebView 的 padding 不搬内容层，只有外边距才真的缩视口。
   * 上下的边距归 MainActivity 管（`applyBarsPadding`），它只写 top/bottom，这里写
   * right 不会被打架——所以每次方向变化都要重设一次，别的地方会重置 layoutParams。
   */
  private fun applyRailSpace() {
    val wv = webView ?: return
    if (wv.layoutParams !is ViewGroup.MarginLayoutParams) {
      wv.postDelayed({ applyRailSpace() }, 200L)
      return
    }
    // 换页了就把上次的视口形态作废：它记的是上一份文档的状态。
    // 导航到新页面（本地页 → 远程 DSH）之后新文档的 meta 是默认手机视口，
    // 短路会让注入永远不再发生 —— 横屏下就成了「页面按整屏宽排版、右边空一条」。
    val here = wv.url ?: ""
    if (here != lastRailUrl) {
      lastRailUrl = here
      lastViewportKey = ""
    }
    if (!isLandscape()) {
      // 竖屏恢复整屏宽（可能刚从横屏切回来），位移按当前开合重新落一次。
      setMargin(0, 0, 0L)
      applyContentInset(wv, false)
      // 不能直接写 0f：那样会把正开着的抽屉的位移一起抹掉，正文弹回原位、
      // 面板照样铺在屏幕上，看起来又变回「盖住」。
      applyShift(0L)
      return
    }
    // 横屏：视口只让出右侧竖轨。抽屉是覆盖式，不参与视口宽度 ——
    // 宽度一旦随抽屉变化，页面就要重排，正文被挤成窄列、抽屉旁留白（真机 0.3.117 报告）。
    setMargin(0, railPx(), 0L)
    applyContentInset(wv, true)
    applyShift(0L)
  }

  /**
   * 声明视口主权：viewport 由原生壳决定，页面注入脚本不要再抢写。
   *
   * 横屏视口 = 屏幕宽 − 右侧竖轨（见 [applyRailSpace]），抽屉是覆盖式、不参与宽度。
   * 页面按 device-width 自己重排。这条 meta 横竖屏都一样，只写一次即可。
   *
   * `__pocketNativeViewport` 给页面里的 `syncLand` 看：它原本在 resize/orientationchange
   * 时把 meta 抢回 `width=1280` —— 视口一变必然触发 resize，一旦被抢回，Android WebView
   * 不重新应用那个动态 initial-scale，页面又按 1280 CSS 全宽排版，抽屉与正文之间就露出
   * 一条白带（用户真机 0.3.114 报告）。`data-pocket-native` 是「原生壳接管」标记，
   * 横竖屏都打：横屏豁免页面那条 `width:calc(100vw - var(--bar-rail))` 的双扣规则，
   * 两种方向都让页面立面不再给抽屉垫内边距（原生抽屉是覆盖层，垫出来就是白条）。
   *
   * 不调页面里的 `__pocketSyncLand`：它是注入脚本闭包里的函数，注入没跑到这份文档时
   * 根本不存在，等它等于永远等不到 —— 这正是之前横屏时好时坏的原因。
   */
  private fun applyContentInset(wv: WebView, landscape: Boolean) {
    val key = if (landscape) "land-native" else "port-native"
    if (key == lastViewportKey) return
    lastViewportKey = key
    // 两种形态都要清一次横向滚动：上一份视口的 scrollX 会被浏览器保留下来，
    // 竖屏切回来只看得到页面中间一段（真机上表现为左侧一列被裁的侧栏残片）。
    val js = if (landscape) """
      (function () {
        window.__pocketNativeViewport = 1;
        document.documentElement.setAttribute('data-pocket-native', '1');
        var want = 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover';
        var m = document.querySelector('meta[name="viewport"]');
        if (!m) {
          m = document.createElement('meta');
          m.setAttribute('name', 'viewport');
          (document.head || document.documentElement).appendChild(m);
        }
        if (m.getAttribute('content') !== want) m.setAttribute('content', want);
        document.documentElement.setAttribute('data-pocket-land', '1');
        if (window.scrollX) window.scrollTo(0, window.scrollY);
      })();
    """.trimIndent() else """
      (function () {
        window.__pocketNativeViewport = 1;
        var want = 'width=device-width, initial-scale=1, viewport-fit=cover';
        var m = document.querySelector('meta[name="viewport"]');
        if (m) m.setAttribute('content', want);
        document.documentElement.removeAttribute('data-pocket-land');
        document.documentElement.setAttribute('data-pocket-native', '1');
        if (window.scrollX) window.scrollTo(0, window.scrollY);
      })();
    """.trimIndent()
    wv.post { wv.evaluateJavascript(js, null) }
  }

  /** 底栏已移除，横屏不再有右侧竖轨。 */
  private fun railPx(): Int = 0

  /**
   * 横向的两个边距：left 给抽屉让位。
   *
   * 上下的边距归 MainActivity 管（`applyBarsPadding` 只写 top/bottom），这里只碰
   * 左右两个，互不覆盖。
   */
  private fun setMargin(left: Int, right: Int, durationMs: Long = 0L) {
    val wv = webView ?: return
    val start = wv.layoutParams as? ViewGroup.MarginLayoutParams ?: run {
      android.util.Log.d("DshPocket", "rail: setMargin 时 layoutParams 还不是 MarginLayoutParams")
      return
    }
    val fromL = start.leftMargin
    // 宿主容器（ContentFrameLayout）布局时不看右外边距：实测把 rightMargin 写到 336 之后
    // WebView 边界仍是整屏 3840。所以横屏改成直接写宽度——留出竖轨那一条，页面拿到的
    // 视口才会真的窄掉（用户要的「给多少自适应多少」）。
    //
    // 基准只能用窗口实宽（见 [windowWidthPx]）：转屏那一轮父容器可能还是旧方向的宽度，
    // 拿它算出来的宽度会短一截，短出来的那段没人画，露成一片窗口底色（真机 0.3.127）。
    // 下限留 60%：宿主回填过旧宽度之后，一次次按「窗口 − 竖轨」重算也不会把它减没。
    val windowW = windowWidthPx()
    val targetWidth = if (right > 0) {
      (windowW - left - right).coerceIn(windowW * 3 / 5, windowW)
    } else {
      ViewGroup.LayoutParams.MATCH_PARENT
    }
    android.util.Log.d(
      "DshPocket",
      GeneratedStrings.t("rail: setMargin 请求 left=$left right=$right width=$targetWidth 当前 width=${start.width} 窗口宽=$windowW"),
    )
    // 只看 layoutParams 里的宽度会踩到旧值：宿主回填过宽度之后这个值一直「等于目标」，
    // 真正的 wv.width 却还是错的，于是永远进不来。改成对一次实宽。
    if (fromL == left && wv.width == targetWidth) return
    fun apply(l: Int, w: Int) {
      val cur = wv.layoutParams as? ViewGroup.MarginLayoutParams ?: return
      if (cur.leftMargin == l && cur.width == w) return
      cur.leftMargin = l
      cur.width = w
      wv.layoutParams = cur
    }
    if (durationMs <= 0L) {
      apply(left, targetWidth)
      val cur = wv.layoutParams as? ViewGroup.MarginLayoutParams
      android.util.Log.d(
        "DshPocket",
        GeneratedStrings.t("rail: 应用后 left=${cur?.leftMargin} width=${cur?.width} wv宽=${wv.width} 视口宽=$windowW"),
      )
      return
    }
    val fromW = start.width.takeIf { it > 0 } ?: windowW
    val anim = android.animation.ValueAnimator.ofFloat(0f, 1f)
    anim.duration = durationMs
    anim.addUpdateListener { a ->
      val t = a.animatedValue as Float
      apply(
        (fromL + (left - fromL) * t).toInt(),
        (fromW + (targetWidth - fromW) * t).toInt(),
      )
    }
    anim.start()
  }

  /**
   * 窗口实宽。
   *
   * 不能读 WebView 的父容器：转屏那一轮父容器可能还带着旧方向的宽度，
   * 按它算出来的 WebView 宽度就短一截，右边露出一片窗口底色（真机 0.3.127 报告）。
   * decorView 跟着窗口走，转屏后这一轮就是新宽度。
   */
  private fun windowWidthPx(): Int {
    val w = activity.window?.decorView?.width ?: 0
    return if (w > 0) w else activity.resources.displayMetrics.widthPixels
  }

  /**
   * 横屏宽度落定后核对一次：WebView 实际宽度必须等于「窗口宽 − 竖轨」。
   *
   * 宿主在转屏过程中会用旧方向（竖屏）的宽度把 WebView 铺过一遍，之后再没人改它，
   * 用户看到的就是「页面只占左侧四成、右边一大片空」（真机 0.3.127 报告）。
   * 实测此刻祖先链都已是整窗宽，症结在 WebView 自己：**把宽度写回同一个值不会触发
   * 一次尺寸变化**，它便一直停在旧方向那一版（例：2160）。所以先把宽度顶掉 1 px，
   * 下一轮再写回目标值，逼它重新测量。最多纠正 4 轮，宽度对了就停。
   */
  private fun healRailWidth(attempt: Int = 0) {
    val wv = webView ?: return
    if (!isLandscape() || chromeHidden) return
    val expect = windowWidthPx() - railPx()
    if (kotlin.math.abs(wv.width - expect) <= 2) return
    if (attempt >= 4) {
      android.util.Log.w("DshPocket", "rail: 自愈 4 轮后仍是 wv宽=${wv.width} 期望=$expect")
      return
    }
    val lp = wv.layoutParams
    if (lp != null && lp.width == expect) {
      lp.width = expect - 1
      wv.layoutParams = lp
      wv.requestLayout()
    }
    setMargin(0, railPx(), 0L)
    wv.postDelayed({ healRailWidth(attempt + 1) }, 250L)
  }

  override fun isLandscape(): Boolean = (activity as? MainActivity)?.isLandscape() ?: false

  /**
   * 手动切换主题后重挂原生壳。
   *
   * 与系统 uiMode 变化同一条路：拆掉旧壳再装一遍，比逐个 View 换色可靠。
   * 只动原生层，WebView 和它加载的 DSH 页面不受影响。
   */
  override fun applyTheme() {
    val host = activity as? MainActivity ?: return
    host.applyTheme()
  }

  /**
   * 切换语言先同步 Rust 侧的进程语言：诊断面板里的超时与线路状态文案由 Rust 生成，
   * 只改 Kotlin 侧 GeneratedStrings 不会碰到它们。写桥是异步的，重挂壳会重新 bootstrap，
   * 那一帧已包含新语言。
   */
  override fun setLanguage(lang: String) {
    GeneratedStrings.setLang(lang)
    NativeShellBridge.submit("shell.language", JSONObject().put("language", lang).toString())
  }

  // ---- 抽屉 ----

  override fun openDrawer() {
    if (drawerOpen) return
    // 两者都是盖住正文的层：浮窗不退，抽屉推开时遮罩会叠成两层。
    closeLivePanel()
    val panel = drawer ?: return
    // 两边不能同时开：各推各的位移会互相顶掉，正文只往一边走，另一边就成了「盖住」。
    if (rightOpen) closeRightDrawer()
    drawerOpen = true
    panel.visibility = View.VISIBLE
    // 横屏是覆盖式：抽屉压在正文上，其余正文要压暗，点一下收回去。
    // 竖屏是推开式：正文自己让开了，压暗反而多余。
    scrim.visibility = if (isLandscape()) View.VISIBLE else View.GONE
    panel.animate().translationX(0f).setDuration(ANIM_MS).start()
    pushDrawer(Theme.drawerWidth(activity).toFloat(), ANIM_MS)
    panel.resumeTicker()
    panel.render(snapshot)
    // 抽屉刚开：状态色表要跟着刷一次，否则影子条第一帧颜色是空的。
    shadowView?.render()
    requestSync("sessions", currentServerId, immediate = true)
    // 同右侧：底栏 ☰、左缘接管条、返回键都从这里开，页面布尔得跟着走。
    evalScript("try{window.__pocketDrawer&&window.__pocketDrawer.sync(true)}catch(e){}")
  }

  /**
   * 抽屉开合的位移落在正文上，而不是拿遮罩把它压暗盖住。
   *
   * 0.3.85 的做法是给 `body > *` 加 `translateX(--pd-w)`，正文整块右移、顶底栏跟着移；
   * 原生壳里正文是 Tauri 的 WebView、顶栏底栏是自己的 View，所以三样一起挪。
   * 抽屉拖动时也要跟着走，所以对外公开给 DrawerView 调（名字取 pushDrawer，免得
   * 和抽屉自身 translationX 混淆）。
   *
   * 横屏例外：抽屉是覆盖式，盖在正文上，正文既不收窄也不位移（见 [applyShift]）。
   * 左抽屉那时由遮罩压暗其余正文，遮罩点一下就收。
   *
   * `durationMs > 0` 时走动画，跟抽屉面板同时起同时停；拖动时传 0 直接落位。
   */
  override fun pushDrawer(px: Float, durationMs: Long) {
    leftPx = px.coerceIn(0f, Theme.drawerWidth(activity).toFloat())
    // 横竖都由 applyShift 落位：竖屏平移三件套，横屏只对竖轨宽度。
    applyShift(durationMs)
  }

  /**
   * 原生横滚元素（会话图片条、查看器图片带）起手时锁住 Activity 的画布手势。
   *
   * Activity 在 ACTION_DOWN 先复位 swipeLocked，再 super 分发到原生视图；视图在
   * onTouchEvent 里锁上，后续 ACTION_MOVE 到 Activity 时就不再被判成开抽屉。
   * 与页面那份 lockSwipe 是同一个标志，只是入口不同：页面走 JS 桥，这里走内存调用。
   */
  override fun lockSwipe(locked: Boolean) {
    (activity as? MainActivity)?.lockSwipe(locked)
  }

  /**
   * 把左右抽屉的开合落到正文上：竖屏平移，横屏什么都不动。
   *
   * 横屏曾试过两种「让正文跟着抽屉变」的做法，都出过白带：
   * 1. meta 扣抽屉宽 + WebView 整体右移 —— Android WebView 不重新应用动态改的
   *    meta，页面仍按整屏排版，抽屉与正文之间露白（真机 0.3.114 报告）。
   * 2. 物理收窄 WebView 宽度，页面确实重排了，但布局模式仍按「横屏=电脑版」钉死，
   *    窄视口里的电脑版布局把正文挤到右侧、左边留出三成纯白（真机 0.3.117 报告）。
   *
   * 所以横屏改成覆盖式：视口宽度只由竖轨决定，抽屉和右面板都盖在正文上面。
   * 宽度不变就不会重排，也就没有白带可言。
   * 竖屏保持原样：整屏宽，正文与顶底栏一起平移 leftPx−rightPx。
   *
   * 顶栏横屏本就 GONE；底栏已移除，横屏不再给右缘留竖轨宽度。
   */
  private fun applyShift(durationMs: Long) {
    if (isLandscape()) {
      setMargin(0, railPx(), 0L)
      // 宿主可能在转屏中用旧宽度铺过一遍，这里排一次核对把宽度拉回（见 healRailWidth）。
      webView?.postDelayed({ healRailWidth() }, 250L)
      return
    }
    val shift = leftPx - rightPx
    // 原生聊天页打开时也要跟着抽屉平移，否则抽屉推开后正文让位、聊天页却留在原地。
    val targets = listOfNotNull(webView, topBar, chatView, homeView, shadowView)
    if (durationMs <= 0L) {
      targets.forEach { it.translationX = shift }
      return
    }
    targets.forEach { it.animate().translationX(shift).setDuration(durationMs).start() }
  }

  /**
   * 跟着手指走一小步。`dx` 是相对起点的水平位移（正的往右）。
   *
   * 关着时从 -宽度 起步，开着时从 0 起步；夹在 [-宽度, 0]，拖过头也不露空白。
   * 全程不碰 `drawerOpen`：那要等松手吸附完才定型，否则中途松手会把状态写错。
   */
  fun dragBy(dx: Int) {
    val panel = drawer ?: return
    val width = Theme.drawerWidth(activity).toFloat()
    val base = if (drawerOpen) 0f else -width
    val px = (base + dx).coerceIn(-width, 0f)
    panel.animate().cancel()
    panel.visibility = View.VISIBLE
    // 横屏覆盖式：跟手时遮罩也要一起亮，松手吸附再由 settle 收尾。
    if (isLandscape() && px > -width) scrim.visibility = View.VISIBLE
    // 竖屏正文跟手：抽屉露多少，正文就被推开多少。
    pushDrawer(px + width, 0L)
    panel.translationX = px
  }

  /**
   * 按两块板的真实位移对齐「露出多少」。
   *
   * 卡片动画被打断、或者某个分支中途 return 时，布尔与画面对不上：明明关着却当成
   * 开着，往那个方向滑就什么也不动。起手调一次，任何残留都在下一次自愈。
   */
  fun syncPanelVisibility() {
    val width = Theme.drawerWidth(activity).toFloat()
    drawer?.let { d ->
      val px = (d.translationX + width).coerceIn(0f, width)
      leftPx = px
      if (px <= VISIBLE_PX && !drawerOpen) d.visibility = View.INVISIBLE
    }
    rightDrawer?.let { r ->
      val px = (width - r.translationX).coerceIn(0f, width)
      rightPx = px
      if (px <= VISIBLE_PX && !rightOpen) r.visibility = View.GONE
    }
  }

  /**
   * 右滑返回接管的页面：二级页、文件查看器（含 diff 模式）与全屏表格查看器。
   * 抽屉与浮窗各有自己的拖拽关闭路径，不在这里抢手势。
   */
  fun swipeBackPageOpen(): Boolean = codeViewer != null || tableViewer != null || panels.hasOpenPage()

  /** 全屏覆盖页：表格查看器与代码查看器。打开时左右抽屉手势禁用，只留右滑返回。 */
  override fun overlayPageOpen(): Boolean = tableViewer != null || codeViewer != null

  /**
   * 这一手该由哪块板跟：左 = -1、右 = 1、不该接 = 0。
   *
   * 顺序是「已露出来的量 → 开合状态 → 方向」。只认布尔的话，半开的一侧不算可见，
   * 另一侧就会把这一手抢走，表现成两块板同时往外露。
   */
  fun panelSideFor(dx: Float): Int {
    if (leftPx > VISIBLE_PX) return -1
    if (rightPx > VISIBLE_PX) return 1
    if (drawerOpen) return -1
    if (rightOpen) return 1
    if (dx > 0f) return -1
    if (dx < 0f) return 1
    return 0
  }

  /**
   * 右面板跟手：`dx` 是手指相对起点的位移（左负右正）。
   *
   * 关着时从 0 起、开着时从满宽起，再减掉位移，夹在 [0, 宽]。换算必须落在壳里：
   * 页面拿去换算就会踩到「正文自己也在平移」的坐标反馈环。
   */
  fun dragPanelRightBy(dx: Float) {
    val width = Theme.drawerWidth(activity).toFloat()
    val base = if (rightOpen) width else 0f
    dragRight((base - dx).toInt())
  }

  /**
   * 松手吸附：按面板宽度的三分之一定去留。
   *
   * 关着要拖过三分之一才拉开；开着时往回收方向一推就收，不用再拖三分之一。
   */
  fun settleByDrag(side: Int, dx: Float) {
    if (side == 0) return
    val limit = Theme.drawerWidth(activity) / 3f
    if (side < 0) {
      if (drawerOpen) settle(dx >= 0f) else settle(dx > limit)
      return
    }
    if (rightOpen) settleRight(dx <= 0f) else settleRight(-dx > limit)
  }

  /**
   * 落在已经拉开的板里时，这一手是不是在把它推回去。
   *
   * 只放行关闭方向：左板往左推、右板往右推。反方向（往正文里拖）交回面板，
   * 免得从面板里一划就把另一块板拉出来。
   */
  fun panelPushesBack(side: Int, dx: Float): Boolean {
    if (side < 0) return drawerOpen && dx < 0f
    if (side > 0) return rightOpen && dx > 0f
    return false
  }

  /** 这一指是否落在某块板自己身上。落在板上就不该被当成画布手势接走。 */
  fun touchesPanel(x: Float, y: Float): Boolean {
    val loc = IntArray(2)
    fun inside(view: View?): Boolean {
      val v = view ?: return false
      if (v.visibility != View.VISIBLE) return false
      v.getLocationOnScreen(loc)
      return x >= loc[0] && x <= loc[0] + v.width && y >= loc[1] && y <= loc[1] + v.height
    }
    if (drawerOpen && inside(drawer)) return true
    if (rightOpen && inside(rightDrawer)) return true
    return false
  }

  /** 松手吸附。open 为真就展开（并拉一次会话），否则收回。 */
  fun settle(open: Boolean) {
    val panel = drawer ?: return
    val width = Theme.drawerWidth(activity).toFloat()
    if (open) {
      // 跟手拉开的这一路也要走 openDrawer：它负责收底栏浮窗、互斥右抽屉并同步页面布尔。
      openDrawer()
      return
    }
    if (drawerOpen) {
      closeDrawer()
      return
    }
    // 没开成：滑回原处，别停在半开。
    scrim.visibility = View.GONE
    panel.animate().translationX(-width).setDuration(ANIM_MS)
      .withEndAction { if (!drawerOpen) panel.visibility = View.INVISIBLE }
      .start()
    pushDrawer(0f, ANIM_MS)
  }

  override fun closeDrawer() {
    if (!drawerOpen) return
    val panel = drawer ?: return
    drawerOpen = false
    panel.stopTicker()
    scrim.visibility = View.GONE
    val width = Theme.drawerWidth(activity).toFloat()
    panel.animate().translationX(-width).setDuration(ANIM_MS).withEndAction {
      if (!drawerOpen) panel.visibility = View.INVISIBLE
    }.start()
    pushDrawer(0f, ANIM_MS)
    evalScript("try{window.__pocketDrawer&&window.__pocketDrawer.sync(false)}catch(e){}")
  }

  override fun isDrawerOpen(): Boolean = drawerOpen

  // ---- 右侧抽屉（现在装的是积分面板）----
  //
  // 与左侧反一个方向：左边推 +x，右边推 -x，两边都是「把正文推开」而不是盖上去。
  // 面板自己是原生 View，所以顶底栏不用再藏——它们作为被推的目标一起左移，
  // 面板盖住的那条右侧竖条由面板自己填满。网页版面板做不到这件事：它被 WebView
  // 的上下边距裁着，够不到顶底栏那两行，只能反过来把顶底栏藏掉。

  /** 左右两份位移各自停在多少；落到 View 上的只有它们的差，见 [applyShift]。 */
  private var leftPx = 0f
  private var rightPx = 0f
  /** 露出量超过它就算「这块板已经在场上」，另一侧不许抢手势。 */
  private val VISIBLE_PX = 1f

  /** 右侧抽屉是否打开：返回键据此决定「先收面板」还是退页。 */
  private var rightOpen: Boolean
    get() = store.current.chrome.rightOpen
    set(value) = store.setChrome { it.copy(rightOpen = value) }
  /** 顶底栏是否已为网页版面板让位（只给不认识新桥的旧页面用，见 setChromeHidden）。 */
  private var chromeHidden = false

  fun markRightDrawer(open: Boolean) {
    rightOpen = open
  }

  fun isRightDrawerOpen(): Boolean = rightOpen

  /** 页面把整份快照推过来（JSON 字符串；空串＝空态）。数据口径仍在页面，这里只画。 */
  fun renderRight(json: String?) {
    rightDrawer?.render(json)
  }

  /** 开到全开。重复调用只是再吸附一次——跟手拖到半开又松手时要靠这个回位。 */
  override fun openRightDrawer() {
    val panel = rightDrawer ?: return
    // 浮窗与右侧栏同在右侧：浮窗还开着就被挡住半个屏幕，先收它。
    closeLivePanel()
    // 与左侧互斥：同时开着两边各推各的，正文会只往一边走。
    if (drawerOpen) closeDrawer()
    rightOpen = true
    panel.visibility = View.VISIBLE
    panel.animate().translationX(0f).setDuration(ANIM_MS).start()
    pushRight(Theme.drawerWidth(activity).toFloat(), ANIM_MS)
    // 打开也要通知页面：App 级手势、网页版以外的一切开合都从这边发起，而积分快照
    // 只由页面推过来（renderCredits → rightSet）。不通知就一直是一块空面板。
    evalScript("try{window.__pocketRightDrawer&&window.__pocketRightDrawer.sync(true)}catch(e){}")
  }

  fun closeRightDrawer() {
    if (!rightOpen) return
    val panel = rightDrawer ?: return
    rightOpen = false
    val width = Theme.drawerWidth(activity).toFloat()
    panel.animate().translationX(width).setDuration(ANIM_MS).withEndAction {
      if (!rightOpen) panel.visibility = View.GONE
    }.start()
    pushRight(0f, ANIM_MS)
    // 返回键和面板上的 × 都是从这边直接关的，页面那边的开关状态得跟着收回来，
    // 不然它还以为面板开着，之后再想拉开会直接 return，表现成「点了没反应」。
    evalScript("try{window.__pocketRightDrawer&&window.__pocketRightDrawer.sync(false)}catch(e){}")
  }

  /** 跟手：`visiblePx` 是面板从右缘露出来的宽度。拖动期每帧进来一次，传 0 不带动画。 */
  fun dragRight(visiblePx: Int) {
    val panel = rightDrawer ?: return
    val width = Theme.drawerWidth(activity).toFloat()
    val px = visiblePx.coerceIn(0, width.toInt()).toFloat()
    panel.animate().cancel()
    panel.visibility = View.VISIBLE
    panel.translationX = width - px
    pushRight(px)
  }

  fun settleRight(open: Boolean) {
    if (open) {
      openRightDrawer()
      return
    }
    if (rightOpen) {
      closeRightDrawer()
      return
    }
    // 拖了一下没拉够：滑回屏幕外，别停在半开。这条不能并进 closeRightDrawer——
    // 它开头就按「本来就开着」提前返回，拖动期 `rightOpen` 一直是 false，并进去就漏了。
    val panel = rightDrawer ?: return
    val width = Theme.drawerWidth(activity).toFloat()
    panel.animate().translationX(width).setDuration(ANIM_MS)
      .withEndAction { if (!rightOpen) panel.visibility = View.GONE }
      .start()
    pushRight(0f, ANIM_MS)
  }

  /**
   * 把正文与顶底栏整体左推 px。
   *
   * 与 [pushDrawer] 同一条路、反一个方向：竖屏平移三个 View 就够。横屏也走平移——
   * 右侧抽屉是最后加进来的一层，横屏那条右侧竖轨本来就被面板盖住，不必再缩视口。
   */
  fun pushRight(px: Float, durationMs: Long = 0L) {
    rightPx = px.coerceIn(0f, Theme.drawerWidth(activity).toFloat())
    applyShift(durationMs)
  }

  /**
   * 兼容旧页面：网页版面板还不认识 `PocketUI.rightOpen` 时，仍由这里把顶底栏藏掉，
   * 面板才贴得到全高。新页面不调这个——面板是原生的，顶底栏跟着 [pushRight] 位移。
   */
  fun setChromeHidden(hidden: Boolean) {
    chromeHidden = hidden
    topBar?.visibility = if (hidden) View.GONE else topBarVisibility()
    // 底栏已移除，横屏不再有竖轨宽度可收；仍按当前版式对一次页面边距。
    applyRailSpace()
    // 不再把状态栏 / 导航栏像素喂给页面：WebView 自己已经被 MainActivity.applyBarsPadding
    // 让出了系统栏（topMargin / bottomMargin），视口顶端就在状态栏下沿。面板再叠一次
    // inset 就是重复计算，真机上表现为面板顶上平白空掉一大块。
  }

  /**
   * 原生顶栏只在「原生模式 + 竖屏」出现。
   *
   * 网页模式的正文是完整的 DSH 网页，它有自己的顶栏；原生顶栏是盖在 WebView 之上的
   * 一层 View，留着就会占掉顶部高度、把网页顶栏压住。切回原生的入口在左侧抽屉底部
   * （DrawerView 的模式键），不依赖这颗顶栏，所以网页模式可以直接收起来。
   * 横屏两种模式都不显示：整屏让给页面。
   */
  private fun topBarVisibility(): Int =
    if (isLandscape() || bootstrap.viewMode != "native") View.GONE else View.VISIBLE

  // ---- 二级面板：开关与层级交给 PanelController，这里只留对外入口 ----

  // 四个全屏面板都在浮窗之上，开之前先收浮窗，否则浮窗会在面板退场时突然露出来。
  override fun openSettings() {
    closeLivePanel()
    panels.openSettings()
  }

  override fun closeSettings() = panels.closeSettings()
  fun isSettingsOpen(): Boolean = panels.isSettingsOpen()

  override fun openLog() {
    closeLivePanel()
    panels.openLog()
  }

  override fun closeLog() = panels.closeLog()
  fun isLogOpen(): Boolean = panels.isLogOpen()

  override fun openCrashes() {
    closeLivePanel()
    panels.openCrashes()
  }

  override fun closeCrashes() = panels.closeCrashes()
  fun isCrashOpen(): Boolean = panels.isCrashOpen()

  override fun openNotifySettings() {
    closeLivePanel()
    panels.openNotifySettings()
  }

  override fun closeNotifySettings() = panels.closeNotifySettings()
  fun isNotifyOpen(): Boolean = panels.isNotifyOpen()

  /** 扫码添加：交给页面里那份实现（jsQR 已在页面里，原生不重复引二维码库）。 */
  override fun scanAdd() {
    closeSettings()
    val host = activity as? com.yekz.dshpocket.MainActivity ?: return
    host.scanAdd()
  }

  /** 返回键与右滑共用这一条链：按 View 的 Z 序自顶向下收，返回 true 表示已消费。 */
  fun handleBack(): Boolean {
    // 文件查看器在最上面：先关它，别让下面的抽屉跟着一起收。
    if (codeViewer != null) {
      closeCodeViewer()
      return true
    }
    // 切机/建会话的进度层盖在聊天页上：返回键先收它，别让下面的画面跟着关。
    if (openProgress?.visibility == android.view.View.VISIBLE) {
      openProgress?.finish()
      return true
    }
    // 二级面板的层级高于抽屉与浮窗；聊天页在最底层，必须最后收。
    if (panels.handleBack()) return true
    if (rightOpen) {
      closeRightDrawer()
      return true
    }
    if (drawerOpen) {
      closeDrawer()
      return true
    }
    if (isLivePanelOpen()) {
      closeLivePanel()
      return true
    }
    if (chatView?.open == true) {
      chatView?.close()
      syncFootChrome()
      syncHome()
      return true
    }
    return false
  }

  // ---- 轻提示 ----

  override fun flash(message: String) {
    snack.text = message
    snack.setBackgroundDrawable(Theme.rounded(Theme.snackBg, Theme.dp(activity, 8f).toFloat()))
    snack.visibility = View.VISIBLE
    snack.alpha = 0f
    snack.animate().alpha(1f).setDuration(120).start()
    snack.removeCallbacks(hideSnack)
    snack.postDelayed(hideSnack, 2200)
  }

  private val hideSnack = Runnable {
    snack.animate().alpha(0f).setDuration(160).withEndAction { snack.visibility = View.GONE }.start()
  }

  // ---- 事件 ----

  override fun onEvent(kind: String, payloadJson: String) {
    // 一行 logcat 只为证明「Rust 的事件真到了」。这类 JNI 投递失败是静默的：
    // 曾经 `find_class` 在原生线程上找不到 sink 类，status/sessions 全丢，界面看起来只是「一直空着」。
    android.util.Log.d("DshPocket", "shell event: $kind")
    // 解析 → 事件总线 → 专用 handler；未被消费的事件回落到本壳的核心分发。
    val event = ShellEventRouter.parse(kind, payloadJson)
    if (!eventBus.dispatch(event)) dispatchCoreEvent(event)
  }

  /** 副作用是壳状态本身的事件（会话/状态/产物/就绪/进度/导航）在此分发。 */
  private fun dispatchCoreEvent(event: ShellEvent) {
    when (event) {
      is ShellEvent.Status -> applyStatuses(event.statuses)
      is ShellEvent.Sessions -> {
        // 真快照到了就收起等待态：后续后台重算还会发进度，不该再顶着这一行。
        if (event.snapshot.servers.isNotEmpty()) {
          sessionLoadError = ""
          sessionReadStartedAt = 0L
          reading.clear()
          readingStart.clear()
        }
        snapshot = dropLocalNew(event.snapshot)
        // 权威 running 先回灌聊天页，再刷栏：按钮与顶栏不会比抽屉慢一拍。
        chatView?.syncRunning(sessionRow(currentSessionId))
        // 冷启动的快照常常是推过来的（不经过 refreshSessions）：补开聊天页也要认这条路。
        maybeOpenNativeChatOnBoot()
        // 先补「已看过」的基准，再判要不要提醒：顺序反了会把刚记录的已读当成新事件。
        seedSeen(snapshot)
        trackEngaged(snapshot)
        maybeAlert(snapshot)
        renderAllBars()
      }
      is ShellEvent.SessionsPatch -> applySessionPatch(event.patch)
      is ShellEvent.SessionsProgress -> applyReadProgress(event.row)
      is ShellEvent.Artifacts -> {
        // 常驻多机时 A/B 各绑一个回环口。事件到达时只算当前机器，切机器后
        // URL 会继续指向旧端口，所以按机器各存一份，画的时候再取。
        val baseUrls = HashMap<String, String>()
        artifactServers = event.servers
        for (s in event.servers) {
          val instance = LineRelay.forMachine(s.id)
          val port = instance.port()
          baseUrls[s.id] = if (port > 0) "http://${instance.ip}:$port" else ""
        }
        rightDrawer?.renderArtifacts(event.servers, baseUrls)
      }
      is ShellEvent.Credits -> {
        // 一次收齐全机器的积分快照；选哪台留给 applyHostCredits，切机器时复用同一条路。
        hostCreditsServers = event.servers
        applyHostCredits()
      }
      ShellEvent.Ready -> {
        // Rust 侧桥上下文注册好了：把之前扑空的调用立刻补一遍，别等轮询。
        bridgeReadyTries = 0
        retryScheduled = false
        if (!bootstrapped) {
          syncLanCapable()
          requestSync("machine", "force", immediate = true)
        }
      }
      is ShellEvent.Debug -> applyDebugEvent(event.raw)
      is ShellEvent.OpenProgress -> applyOpenProgress(event.raw)
      is ShellEvent.Nav -> applyNav(event.raw)
      // 其余事件由 eventBus 的专用 handler 处理，此处不会到达。
      else -> Unit
    }
  }

  /**
   * App 内 debug 通道的 Kotlin 侧落点。
   *
   * 端点帧只打 logcat：脚本用 adb logcat -d | grep DSH_DEBUG 取端口和 token。
   * read 帧回读本机 View 摘要，UI 动作帧调现有 ShellActions 方法。
   * 三种帧都走同一条 logcat，脚本按 scope 与 requestId 配对。
   */
  private fun applyDebugEvent(raw: String) {
    val obj = runCatching { org.json.JSONObject(raw) }.getOrNull() ?: return
    android.util.Log.d("DSH_DEBUG", raw)
    when (obj.optString("scope", "")) {
      "channel" -> Unit
      "read" -> logDebugUiState(obj.optString("requestId", ""))
      "ui" -> when (obj.optString("action", "")) {
        "ui.openLeftDrawer" -> openDrawer()
        "ui.openRightDrawer" -> openRightDrawer()
        "ui.openSettings" -> openSettings()
        "ui.openFloating" -> debugOpenFloating()
        "ui.newSession" -> {
          val serverId = obj.optString("serverId", "")
          val workspaceId = obj.optString("workspaceId", "")
          if (serverId.isEmpty() || workspaceId.isEmpty()) return
          val preset = obj.optString("agentPreset", "").ifEmpty { null }
          // NativeShellSink 已把事件切到主线程：直接走壳动作，触发本地即时写入。
          shell.newSession(serverId, workspaceId, preset)
        }
        "ui.stopSession" -> chatView?.debugStop()
        "ui.sendPrompt" -> chatView?.debugSend(obj.optString("text", ""))
      }
    }
  }

  /**
   * 回读 Kotlin 本机 View 状态。Rust 快照看不到本地即时更新的行，脚本按 requestId 配对。
   * local-new- 是新建会话的临时行，仅出现在 Kotlin 快照里，要单独标记。
   */
  private fun logDebugUiState(requestId: String) {
    val snap = snapshot
    var total = 0
    var running = 0
    var hasLocalNew = false
    val servers = org.json.JSONArray()
    for (server in snap.servers) {
      var serverTotal = 0
      var serverRunning = 0
      var serverHasLocalNew = false
      for (ws in server.workspaces) {
        for (row in ws.sessions) {
          serverTotal++
          total++
          if (row.running) {
            serverRunning++
            running++
          }
          if (row.id.startsWith(localNewPrefix)) {
            serverHasLocalNew = true
            hasLocalNew = true
          }
        }
      }
      servers.put(org.json.JSONObject().apply {
        put("id", server.id)
        put("name", server.name)
        put("sessions", serverTotal)
        put("running", serverRunning)
        put("localNew", serverHasLocalNew)
      })
    }
    val payload = org.json.JSONObject().apply {
      put("scope", "uiState")
      put("requestId", requestId)
      put("runningSessions", running)
      put("totalSessions", total)
      put("servers", servers)
      put("hasLocalNew", hasLocalNew)
    }
    android.util.Log.d("DSH_DEBUG", payload.toString())
  }

  /**
   * 按当前机器从 host 积分快照里选一行推给右抽屉。
   *
   * credits 事件一次带全部机器，页面不再按机器推积分。currentServerId 变化时
   * （nav、页面报目标、开会话回包）重调这一条，右栏才不会停在上一台。
   * 当前机器没有快照时退回第一条有快照的；全都没快照时保留那一行的 error 说明。
   */
  private fun applyHostCredits() {
    val servers = hostCreditsServers
    // 只认当前机器：没认出机器时（冷启动早帧）才退第一条；认了机器后绝不拿别台的
    // 快照或错误盖过来，否则看 Mac 会话会显示 Windows 的积分，正是串机器的成因。
    val chosen = if (currentServerId.isNotEmpty()) {
      servers.firstOrNull { it.id == currentServerId }
    } else {
      servers.firstOrNull()
    }
    rightDrawer?.renderHostCredits(chosen?.snapshotJson ?: "", chosen?.error ?: "", chosen?.at ?: 0L)
  }

  /**
   * Rust 下发的唯一权威 NavTarget。
   *
   * 收到后先把中继目标落地（导航首请求要读它），再回执。回执不是「阻塞导航的闸门」——
   * JNI 事件投递到主线程是异步的，等它反而会把简单点击拖慢；它是一次可观测信号，
   * adb dump 里 ackedSeq 追不上 seq 就能定位「Rust 推了但 Kotlin 没收到」。
   */
  private fun applyNav(raw: String) {
    try {
      val obj = Json.parseObject(raw) ?: return
      val seq = Json.long(obj, "seq")
      // Rust 同帧下发 lineRelay 对象；老插件若把它当字符串发来，兜底再解一次。
      val relay = Json.obj(obj, "lineRelay")
        ?: Json.parseObject(Json.str(obj, "lineRelay"))
      // 同帧的 lineRelay 就是 navState 的「relayReady」权威：收到就更新缓存，
      // 让冷启动门禁问本地布尔值，不在主线程同步进桥。
      hostRelayReady = relay != null
      // 目标属于哪条会话：换会话时旧的 hostRelayReady 还是 true，只判布尔会带着旧目标发首波。
      val vs = ViewState.fromNav(raw)
      relayReadyForSession = vs?.sessionId ?: ""
      if (relay != null) {
        val machine = relay.optString("machine", "")
        val instance = LineRelay.forMachine(machine)
        // 目标变了只登记待断。首个导航响应写完前断连接，Chrome 预开的空闲连接会拿到
        // 零字节，页面报 net::ERR_EMPTY_RESPONSE（0.3.194 只修了 serve 里的 closeOthers）。
        if (instance.setTarget(relay.toString())) LineRelay.scheduleDropAfterNav()
      }
      // 同一帧的 ViewState 只投影状态，渲染集中在 navAck 之后的一次调度里。
      if (vs != null) onViewState(vs)
      // 目标落地就不再等 700ms 轮询：直接唤醒聊天页起流。connect 会动 View，必须回主线程；
      // 唤醒带会话 id，只有当前正在看这条时才起，避免上一会话的 nav 迟到把新会话带偏。
      if (relay != null && vs != null && vs.sessionId.isNotEmpty()) {
        val target = vs.sessionId
        activity.runOnUiThread { chatView?.onNavTargetReady(target) }
      }
      NativeShellBridge.submit("shell.navAck", org.json.JSONObject().put("seq", seq).toString())
      // 目标已落地，三处入口（点会话 / 回包 / nav）的栏位重画在此合并成一次。
      scheduleNavRender()
    } catch (_: Throwable) {
    }
  }


  /**
   * 打开会话的进度。Rust 只推「到了哪一步、这一步在干什么」，怎么画归进度层自己。
   *
   * 名字仍以本地快照为准：`openSession` 已经把标题铺进进度层了，这里不再覆盖——
   * 跨机器时快照是上一台电脑的，用事件里的名字反而会让标题闪一下。
   */
  private fun applyOpenProgress(raw: String) {
    val o = Json.parseObject(raw) ?: return
    val stage = Json.str(o, "stage")
    if (stage.isEmpty()) return
    val text = Json.str(o, "text")
    val overlay = openProgress ?: return
    if (stage == "fail") {
      overlay.fail(text.ifEmpty { GeneratedStrings.t("打不开这条会话") })
      return
    }
    if (stage == STAGE_NAVIGATE) {
      startTrafficTick(overlay)
      // 中继没启用时页面会开在真实线路上：这件事必须当场说出来，否则
      // 「缓存不命中、每次重下十几秒」看起来像缓存坏了。
      if (relayPort <= 0) {
        val why = relayNote.ifEmpty { GeneratedStrings.t("端口没到 Rust") }
        overlay.stage(stage, text.ifEmpty { stage } + GeneratedStrings.t(" · 中继未启用（") + why + "）")
        return
      }
    }
    // 「页面已加载」这一步把本次流量摊开：字节在涨才是重下，字节不动就是页面自己在算。
    if (stage == "boot") {
      stopTrafficTick()
      overlay.stage(stage, text.ifEmpty { stage } + "（" + trafficSummary() + "）")
      return
    }
    if (stage == "done" || stage == "fail") stopTrafficTick()
    overlay.stage(stage, text.ifEmpty { stage })
  }

  private companion object {
    /** 单 WebView 为默认：换电脑走一次导航，慢但稳（见 residentPool 注释）。 */
    private const val RESIDENT_WEBVIEWS = false

    const val STAGE_NAVIGATE = "navigate"

    const val ANIM_MS = 180L
    /**
     * 侧边栏开关：宿主没给公开接口，只能点它自己那颗按钮。
     *
     * 候选串按「开/收」两种态都写一遍——按钮的 aria-label 会随状态变，
     * 只写一个的话收起状态下就点不动。全都找不到时什么也不做（见 evalScript）。
     */
    private val SIDEBAR_JS = """
      (function(){
        var names=['${GeneratedStrings.t("打开侧边栏")}','${GeneratedStrings.t("展开侧边栏")}','${GeneratedStrings.t("收起侧边栏")}','${GeneratedStrings.t("打开左侧边栏")}','${GeneratedStrings.t("收起左侧边栏")}'];
        for (var i=0;i<names.length;i++){
          var b=document.querySelector('button[aria-label="'+names[i]+'"]');
          if(b){ b.click(); return; }
        }
      })();
    """

    /**
     * 右侧栏开关：宿主有两套结构（移动壳的 frame 全屏标记 / 桌面式的列容器），
     * 先按标记判当前是开还是关，再点对应那颗按钮；判不出来就点「打开」，
     * 一个都没找到时发 Esc 让宿自己收起。
     */
    private val RIGHTBAR_JS = """
      (function(){
        var open=false;
        var p=document.querySelector('[data-sidebar-right-panel]');
        if(p&&p.hasAttribute('data-sidebar-right-open'))open=true;
        var f=document.querySelector('[data-mobile-nav="frame"]');
        if(f&&f.hasAttribute('data-rightbar-fullscreen'))open=true;
        var col=document.querySelector('[data-rightbar-col]');
        if(col&&col.getBoundingClientRect().width>4)open=true;
        var names=open?['${GeneratedStrings.t("收起右侧边栏")}','${GeneratedStrings.t("收起右侧栏")}']:['${GeneratedStrings.t("打开右侧边栏")}','${GeneratedStrings.t("展开右侧栏")}','${GeneratedStrings.t("打开右侧栏")}','${GeneratedStrings.t("展开右侧栏")}'];
        for(var i=0;i<names.length;i++){
          var b=document.querySelector('button[aria-label="'+names[i]+'"]');
          if(b){ b.click(); return; }
        }
        if(open){ document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); }
      })();
    """

    /** 底栏计数的轮询间隔：计数没有可订阅的事件，3 秒够用又不浪费。 */
    const val LIVE_POLL_MS = 3000L
    /** 桥上下文就绪的重试间隔与上限：25 × 200ms = 5s，覆盖 setup 的启动窗口；就绪事件会提前结束。 */
    const val BRIDGE_READY_DELAY_MS = 200L
    const val BRIDGE_READY_TRIES = 25
    /** 短时间内的重复刷新直接丢掉；重试与就绪事件用 force 绕过。 */
    const val REFRESH_DEDUPE_MS = 800L
    /** 状态多新算「刚跟着 bootstrap 刷过」，不必再来一份。 */
    const val STATUS_FRESH_MS = 800L
  }
}
