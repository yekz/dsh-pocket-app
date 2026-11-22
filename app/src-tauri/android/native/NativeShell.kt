package com.yekz.dshpocket.native

import android.app.Activity
import android.content.Context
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
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.yekz.dshpocket.MainActivity
import org.json.JSONObject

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
) : NativeShellSink.Listener, ShellActions {

  /** 所有原生层的容器。加进 decorView 后就在 WebView 之上。 */
  private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())

  private val announced = HashMap<String, String>()
  private val announcedPrefs by lazy {
    activity.getSharedPreferences("dsh_pocket_notice", android.content.Context.MODE_PRIVATE)
  }

  init {
    // 私钥要落 SharedPreferences，先把 context 交给 TailcatBridge。
    TailcatBridge.init(activity)
    // 插件缓存要落到 app 的 cacheDir，同样先拿到 context。
    PluginCache.init(activity)
    // 网络变化要常驻监听：只在抽屉挂载时注册的话，用户停在会话页里拔 Wi-Fi
    // 就没人告诉 Rust，退避最长会等 320 秒，表现是「半天没反应」。
    registerNetworkWatch()
    // 本机中继要和进程一样长寿：它在，页面就永远停在 http://127.0.0.1:<端口>，
    // 换网只换它的转发目标，不用重载页面。等用户点开抽屉才起就晚了。
    startLineRelay()
    reportLogTimezone()
    // 崩溃记录要独立落盘：先拿到 filesDir，再装未捕获异常兜底。
    CrashLog.init(activity)
    installCrashLog()
  }

  /** 落盘的去重表读回来一次。第一份快照之前调用即可：init 里这些属性还没初始化。 */
  private var announcedLoaded = false
  private fun ensureAnnouncedLoaded() {
    if (announcedLoaded) return
    announcedLoaded = true
    announcedPrefs.all.forEach { (id, sig) -> if (sig is String) announced[id] = sig }
  }

  /** 记下「这个签名已经叫过」，同时落到磁盘，重启不再重放。 */
  private fun rememberAnnounced(sessionId: String, sig: String) {
    announced[sessionId] = sig
    if (announcedPrefs.all.size > 400) announcedPrefs.edit().clear().apply()
    announcedPrefs.edit().putString(sessionId, sig).apply()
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
          "未捕获异常 ${thread.name}: ${error.javaClass.name}: ${error.message}\n" +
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
      relayNote = "中继起不来：${LineRelay.errorText().ifEmpty { "端口不可用" }}"
      return
    }
    // 端口不固定就等于换了 origin，WebView 的 HTTP 缓存整片作废：首屏要重拉十几 MB
    // 插件 bundle。这里只有一件事要做——把原因记下来，别让「今天怎么这么慢」无从查。
    if (!LineRelay.steady()) flash("中继端口被占用，本次缓存不复用")
    val body = JSONObject().put("port", port)
    NativeShellBridge.submit("shell.lineRelayPort", body.toString())
      .whenComplete { raw, err ->
        val text = raw ?: ""
        // 只有 Rust 回 {"port":N} 才算送到；回错误说明这一趟丢了，必须再排一次。
        if (err != null || text.contains("\"error\"")) {
          relayPort = 0
          relayNote = "端口没送到：${text.take(80).ifEmpty { err?.message ?: "未知错误" }}"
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
  private var footBar: FootBarView? = null
  private var drawer: DrawerView? = null
  private var rightDrawer: RightDrawerView? = null

  /** 底栏浮窗：任务 / 目标 / 智能体团队 / 共享任务四张卡的明细层。 */
  private var livePanel: LivePanelView? = null

  /** 最近一拍的完整读数。浮窗开着时每拍都拿它重画，不重发请求。 */
  private var liveSnapshot: LiveSnapshot? = null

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
   * 会话产物预览层：代码 / Markdown 在 App 内用它渲染，点和下载彻底分开。
   * 开着时独占返回键与横滑手势（panelSideFor 返回 0），避免被抽屉抢走。
   */
  private var artifactPreview: WebView? = null
  private var artifactPreviewOverlay: android.widget.FrameLayout? = null
  private var previewOverlayOpen = false
  /** 进入预览前的状态栏配色，关闭预览时还原，避免预览层污染宿主。 */
  private var previewStatusBarRestore: (() -> Unit)? = null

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

  private var drawerOpen = false
  /** 桥上下文还没就绪时的重试次数，就绪后归零。 */
  private var bridgeReadyTries = 0

  /** 最近一次线路状态与快照，供各层重画。 */
  override var statuses: List<LineStatus> = emptyList()

  /** 开着的诊断面板，以及它显示的那台机器。状态推送来了只回填这一张。 */
  private var heartbeat: HeartbeatPanel? = null
  private var heartbeatId: String = ""
    private set
  var snapshot: SessionSnapshot = SessionSnapshot()
    private set
  // 每次冷启动强制原生；只有本次会话点过切换才跟随 Rust 的 viewMode（重启又回原生）。
  private var viewModeToggledThisSession = false
  override var bootstrap: Bootstrap = Bootstrap().copy(viewMode = "native")
    private set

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
      refreshBootstrap(true)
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

    // 底栏浮窗：层级比底栏低一级——先加浮窗、后加底栏，底栏盖住浮窗。
    // 这样它从底栏背后向上抽出时，滑出过程被底栏挡住，观感是「从底栏下面长出来」。
    // 遮罩仍铺满全屏（只到浮窗自己这一层），自己只由胶囊和遮罩关闭；
    // 层级仍在二级面板之下——设置页打开时它必须被盖住。
    val live = LivePanelView(activity, this)
    host.addView(
      live,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )
    livePanel = live

    // 底栏要先于抽屉加进来：抽屉打开时整屏铺开、自己带版本号与两颗工具的脚注，
    // 要把它底下那条底栏完全盖住。加在后面就变成「抽屉盖不住底栏」，底边露两条。
    val foot = FootBarView(activity, this)
    host.addView(
      foot,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM),
    )
    footBar = foot
    // 冷启动就处于原生模式时也要隐藏底栏两端按键（onViewState 只在模式变化时触发）。
    foot.setNativeChrome(bootstrap.viewMode == "native")
    ViewCompat.requestApplyInsets(foot)
    // 冷启动就是横屏时，建完立刻收成右侧竖轨（mount 里 addView 会覆盖 layoutParams）。
    foot.setLandscape(isLandscape())
    // 快照还没回来时先写 0：底栏那颗数字不能挂着上一次进程留下的数。
    foot.renderActive(0)

    val panel = DrawerView(activity, this)
    host.addView(
      panel,
      FrameLayout.LayoutParams(Theme.drawerWidth(activity), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.START),
    )
    panel.translationX = -Theme.drawerWidth(activity).toFloat()
    panel.visibility = View.GONE
    drawer = panel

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
        bottomMargin = Theme.dp(activity, 56f)  // 底栏 40dp + 手势区约 16dp
      },
    )
    chatView = chat
    // 按顶栏/底栏的真实边界对一次 margin，消除写死的 54/56dp 与实际高度不符造成的空白。
    // 只按 bar.bottom / foot.top 量，不叠 ime（键盘交给 host 的 inset padding 统一处理）。
    val fitChatBars = {
      val bar = topBar
      val foot = footBar
      val lp = chat.layoutParams as? FrameLayout.LayoutParams
      if (bar != null && foot != null && lp != null && host.height > 0) {
        val top = bar.bottom
        val bottom = host.height - foot.top
        if (top > 0 && bottom > 0 && (lp.topMargin != top || lp.bottomMargin != bottom)) {
          lp.topMargin = top
          lp.bottomMargin = bottom
          chat.layoutParams = lp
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
          flash("打不开这条会话：${err.message ?: "未知错误"}")
        }
        return@whenComplete
      }
      val obj = try { Json.parseObject(raw ?: "") } catch (_: Throwable) { null }
      val script = obj?.optString("js", "") ?: ""
      if (script.isEmpty()) {
        activity.runOnUiThread {
          if (seq != openSeq) return@runOnUiThread
          flash("打不开这条会话：没拿到页面脚本")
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
        renderTopBar()
        drawer?.render(snapshot)
        // 等页面把会话钩子挂上再注入；脚本自带重试。
        pool.evaluate(serverId, script)
        refreshLive()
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
        footBar?.setNativeChrome(bootstrap.viewMode == "native")
        renderTopBar()
        panels.renderSettings()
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
    // 快照可能比 bootstrap 先到：那次回调早于这里，等不到第二份就永远不开。
    maybeOpenNativeChatOnBoot()
    if (nativeBootRestorePending) refreshSessions(null)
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
      return
    }
    val pick = newestSession() ?: return
    nativeBootRestorePending = false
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
    NativeShellBridge.submit("shell.sessions").whenComplete { raw, err ->
      val text = raw ?: ""
      val failure = when {
        err != null -> err.message ?: err.javaClass.simpleName
        text.isEmpty() -> "桥没有返回内容"
        else -> errorOf(text) ?: ""
      }
      val parsed = if (failure.isEmpty()) SessionParser.parseSessions(text) else SessionSnapshot()
      activity.runOnUiThread {
        sessionsNote = when {
          failure.isNotEmpty() -> "读取失败：$failure"
          parsed.servers.isEmpty() -> "这次没有取到会话（点 ↻ 重试）"
          else -> ""
        }
        snapshot = parsed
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
        done?.invoke()
      }
    }
    // 五秒还没回来就把话说明白：抽屉里一直「正在读取会话…」等于不说。
    // 真机上这段等待来自逐台机器的 HTTP 超时，不看着点会被当成卡死。
    mainHandler.postDelayed({
      if (sessionsNote.isEmpty() &&
        snapshot.servers.isEmpty() &&
        System.currentTimeMillis() - startedAt >= SESSIONS_SLOW_MS
      ) {
        sessionsNote = "读取还没回来（已 ${(System.currentTimeMillis() - startedAt) / 1000} 秒），点 ↻ 重试"
        if (drawerOpen) drawer?.render(snapshot)
      }
    }, SESSIONS_SLOW_MS)
  }

  /**
   * 「进行中」清单：抽屉那一列与底栏的数字共用这一份判定。
   *
   * 收的不是「正在跑」，而是「还没轮到你处理」：跑着的、卡在等你回答的、
   * 上一轮失败的都算。终态要留到点过一次才移出，但前提是本轮真的跑过它——
   * 冷启动那一屏历史会话逐条都是终态，不设这道闸就全涌进来。
   *
   * 判定只写这一处：抽屉按它铺行、底栏按它的条数写数字，两处各算一遍迟早对不上。
   */
  override fun activeSessions(): List<Triple<String, String, SessionRow>> {
    val out = ArrayList<Triple<String, String, SessionRow>>()
    for (server in snapshot.servers) {
      // 离线机器的列表是上次回填的缓存（stale），状态停在断开那一刻。
      // 「进行中」回答的是「现在还有什么在跑」，缓存里的 RUNNING 不是现在的状态。
      if (!server.online) continue
      for (ws in server.workspaces) {
        for (s in ws.sessions) {
          if (!s.blank && (
              stateOf(s) != SessionState.IDLE ||
                (wasEngaged(s.id) && !wasActioned(s.id, s.updatedAt))
              )
          ) {
            out.add(Triple(server.id, server.platform, s))
          }
        }
      }
    }
    return out
  }

  override fun servers(): List<ServerInfo> = bootstrap.servers

  /**
   * 当前正在看的那条会话：顶栏标题、抽屉里的高亮都靠它。
   *
   * 由 [openSession] 成功时记下，切机器或回本地页时清空。不从会话快照里猜——
   * 快照里没有「哪条是当前的」这个字段，猜错就会把另一条高亮起来。
   */
  override var currentSessionId: String = ""
    private set

  /**
   * 当前正在看的是哪台机器：顶栏的平台图标、标题兜底与内/公两行读数都靠它。
   *
   * 顶栏以前拿 `statuses` 里「第一个在线的」当当前机器——地址簿第一台是 Mac 时，
   * 点开另一台的会话，图标和延迟还停在 Mac 上。哪台是当前机器只有 [openSession]
   * 的入参知道，快照与状态里都没有这个字段。
   */
  override var currentServerId: String = ""
    private set

  /**
   * 上一次写给页面的视口形态（`mobile` 或 `desktop:<可用CSS宽>`）。
   *
   * 只在形态变化时重写一遍 meta，避免每次布局回调都往页面里塞脚本——
   * 布局回调节奏是每帧一次。
   */
  private var lastViewportKey: String = ""
  /** 上一次注入时所在的 URL；换页要作废 `lastViewportKey`，否则新文档永远等不到注入。 */
  private var lastRailUrl: String = ""

  /**
   * 已经跑完、但用户还没点开看过的会话（抽屉「进行中」区里的蓝色那类）。
   *
   * 判据只用一件事：这条会话的 `updatedAt` 比上次点开它时更晚。
   * 不去读宿主的「已读」状态——那条信息不在会话快照里，硬猜会把没看过的
   * 显示成看过了。看过就把它记进 seenAt，updatedAt 再变才会重新变蓝。
   */
  private val seenAt = HashMap<String, Long>()

  /** 一条会话是不是「已完成待查看」。 */
  fun awaitingReview(session: SessionRow): Boolean {
    if (session.running || session.blank) return false
    // 当前正在看的那条不算待查看：屏幕上就是它的内容。
    if (session.id == currentSessionId) return false
    val stamp = session.updatedAt
    if (stamp <= 0L) return false
    return stamp > (seenAt[session.id] ?: 0L)
  }

  /** 记下「这条看过了」：点开它、或者它自己的更新被我们看到时调用。 */
  fun markSeen(sessionId: String, stamp: Long) {
    if (sessionId.isEmpty() || stamp <= 0L) return
    val old = seenAt[sessionId] ?: 0L
    if (stamp > old) seenAt[sessionId] = stamp
  }

  /**
   * 已经点过一次的终态会话：进行中区「点过才移出」用的 ack 集合。
   *
   * key 是会话 id（终态里 updatedAt 不再变，单凭 id 就够）。任务完成或失败后
   * 只要没点过，就一直留在「进行中」里让人看见；点过那一下才真正移出。
   */
  private val actionedAt = HashMap<String, Long>()

  /**
   * 本轮 App 运行期间「见过它非空闲」的会话。
   *
   * 「进行中」区留的是「我看着它跑完、还没点开」，前提是本轮真的跑过它。冷启动时
   * 抽屉里几十条历史会话逐条都是终态，只按「没点过」判的话会一次性全涌进进行中
   * （0.3.119 真机就这么炸的）。所以只有这里登记过的会话，跑完才有资格留一次。
   */
  private val engaged = HashSet<String>()

  /** 这条会话本轮跑过没有（跑过才谈得上「跑完还没点」）。 */
  fun wasEngaged(sessionId: String): Boolean = engaged.contains(sessionId)

  /** 每份新快照登记一次：算出非空闲就算本轮跑过，登记一次就够。 */
  private fun trackEngaged(next: SessionSnapshot) {
    for (server in next.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          if (session.id.isNotEmpty() && stateOf(session) != SessionState.IDLE) engaged.add(session.id)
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
  fun wasActioned(sessionId: String, stamp: Long): Boolean {
    val seen = actionedAt[sessionId] ?: return false
    return stamp <= seen
  }

  /** 记下「这条点过了」：从抽屉点开它时调用。只留更大的 stamp，别让旧轮次把新轮次盖掉。 */
  override fun markActioned(sessionId: String, stamp: Long) {
    if (sessionId.isEmpty()) return
    val old = actionedAt[sessionId]
    if (old == null || stamp > old) actionedAt[sessionId] = stamp
  }

  /**
   * 一条会话此刻该画成哪种状态。
   *
   * 判定顺序就是紧急程度：卡在等人回答 > 失败没看过 > 正在跑 > 跑完没看过 > 空闲。
   * 失败排在「正在跑」之前：error 是上一轮 turn/end 带回来的终态信号，跑新一轮会清掉，
   * 不会跟在跑里的任务抢。一个人同时只能看一条会话，所以「正在看的这条」永远不算待查看——
   * 屏幕上就是它的内容，再标蓝等于让人反复确认自己正在看的东西。
   */
  override fun stateOf(session: SessionRow): SessionState = when {
    session.waiting.isNotEmpty() -> SessionState.ASK
    // 失败信号：只在「没点过」时亮红叉，点开一次就降下去，别让人反复看同一个错。
    session.error.isNotEmpty() && !wasActioned(session.id, session.updatedAt) -> SessionState.ERROR
    session.running -> SessionState.RUNNING
    awaitingReview(session) -> SessionState.REVIEW
    else -> SessionState.IDLE
  }

  /**
   * 已经就哪种状态提醒过：会话 id → 那次的签名。
   *
   * 提醒只针对「变化」，不对「状态」反复响：同一条会话一直卡在等人回答，
   * 每次快照刷新都弹一次是骚扰。签名变了（换了个问题、或者又跑完一轮）才算新事件。
   *
   * 磁盘上的记录不跨进程保存：重启 App 后先按第一份快照铺一遍底（见 [primeAlerts]），
   * 之后才是变化。
   */

  /** 同一时刻只弹一个提醒；关掉之前来的新事件留到下一次快照再说。 */
  private var alertShowing = false

  /** 第一份快照只铺底不弹窗：冷启动时把历史待答全弹一遍等于一次弹了十条。 */
  private var alertsPrimed = false

  /**
   * App 是否在前台。
   *
   * 前台时新的待办已经用 [SessionNoticeDialog] 挡在屏幕上了，再发一条系统通知
   * 是同一件事响两次；后台或锁屏时没人看着界面，只有系统通知能叫人回来。
   * 由 MainActivity 的 onResume / onPause 更新。
   */
  private var foreground = true

  /** MainActivity 的生命周期回调入口。 */
  fun setForeground(on: Boolean) {
    foreground = on
  }

  /**
   * 把「现在就有待答/待查看」的会话记成「已提醒过」，不弹窗。
   *
   * 只铺一遍底，之后靠 [maybeAlert] 抓变化。不这么做的话，冷启动第一次快照里
   * 几条历史待答会在启动瞬间连着弹。
   */
  private fun primeAlerts(next: SessionSnapshot) {
    ensureAnnouncedLoaded()
    for (server in next.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          val sig = alertSignature(session) ?: continue
          rememberAnnounced(session.id, sig)
        }
      }
    }
    alertsPrimed = true
  }

  /** 这条会话「值得提醒」时的签名；空闲或正在跑返回 null（跑完了才算一件事）。 */
  private fun alertSignature(session: SessionRow): String? = when (stateOf(session)) {
    SessionState.ASK -> "ask:${session.waiting}"
    SessionState.REVIEW -> "review:${session.updatedAt}"
    // 跑挂了也得叫一声：只在抽屉里画个红叉，人得自己想起来去翻。
    SessionState.ERROR -> "error:${session.updatedAt}"
    else -> null
  }

  /**
   * 这次提醒该走哪个通知渠道。
   *
   * 卡在等人回答时类型来自插件（审批 / 计划评审 / 普通提问各占一个渠道），
   * 老插件不报 waitKind，一律按 ask 处理——那是最需要立刻看的一类。
   */
  private fun noticeKindOf(session: SessionRow): String = when (stateOf(session)) {
    SessionState.ASK -> session.waitKind.ifEmpty { "ask" }
    SessionState.REVIEW -> "done"
    SessionState.ERROR -> "error"
    else -> "done"
  }

  /** 通知的标题与正文：机器名进标题，会话标题进正文，锁屏上一眼分得清是哪台在叫。 */
  private fun noticeText(server: ServerSessions, session: SessionRow, kind: String): Pair<String, String> {
    val host = server.name.ifEmpty { "DSH Pocket" }
    val title = session.title.ifEmpty { "未命名会话" }
    return when (kind) {
      "ask" -> "$host · 等你回答" to "$title：${session.waiting}"
      "plan" -> "$host · 计划评审" to "$title：${session.waiting}"
      "approval" -> "$host · 待审批" to "$title：${session.waiting}"
      "error" -> "$host · 任务失败" to "$title：${session.error}"
      else -> "$host · 任务完成" to "$title：跑完了，点开看结果"
    }
  }

  /**
   * 检查这一份快照里有没有「刚发生」的待处理事件，有就弹一次窗。
   *
   * 只看别人：当前正在看的那条会话不提醒——人就在它里面，还弹窗说「有条会话跑完了」
   * 只会挡住他自己正在读的内容。
   */
  private fun maybeAlert(next: SessionSnapshot) {
    if (!alertsPrimed) {
      primeAlerts(next)
      return
    }
    if (alertShowing) return
    ensureAnnouncedLoaded()
    for (server in next.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          if (session.blank || session.id == currentSessionId) continue
          val sig = alertSignature(session) ?: continue
          if (announced[session.id] == sig) continue
          rememberAnnounced(session.id, sig)
          alertShowing = true
          val asking = stateOf(session) == SessionState.ASK
          // 后台只有系统通知能叫人，前台已经有对话框，不重复响。
          // 正在看的那台也不发：页面自己那条轮询通道（MainActivity.NotifyBridge）
          // 已经为它发过了，壳再发一次就是同一件事两条通知。
          if (!foreground && server.id != currentServerId) {
            val kind = noticeKindOf(session)
            val text = noticeText(server, session, kind)
            NoticePost.post(activity, kind, text.first, text.second)
          }
          SessionNoticeDialog(activity, this, server.id, session, asking) { alertShowing = false }.show()
          return
        }
      }
    }
  }

  /**
   * 第一次见到一条会话时，把它当前的时间当作「已看过」。
   *
   * 不做这一步，冷启动第一条快照里的几十条历史会话会全部变成待查看——
   * 用户看到的是一片蓝，而不是「哪几条刚跑完」。代价是重启后看不到
   * 上一次会话留下的待查看标记，这个取舍比满屏蓝色好。
   */
  private fun seedSeen(next: SessionSnapshot) {
    for (server in next.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          if (!seenAt.containsKey(session.id)) seenAt[session.id] = session.updatedAt
        }
      }
    }
  }

  /** 当前会话的标题，取不到就空串（顶栏退回机器名）。 */
  fun sessionTitle(): String? {
    val id = currentSessionId
    if (id.isEmpty()) return null
    for (server in snapshot.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          if (session.id == id) return session.title.takeIf { it.isNotEmpty() }
        }
      }
    }
    return null
  }

  /** 一条会话在快照里的更新时间，取不到就 0（意味着「没有可比的基准」）。 */
  private fun updatedAtOf(sessionId: String): Long {
    for (server in snapshot.servers) {
      for (ws in server.workspaces) {
        for (session in ws.sessions) {
          if (session.id == sessionId) return session.updatedAt
        }
      }
    }
    return 0L
  }

  /** 电脑名。快照优先（用户改过名就是最新的），地址簿兜底（会话快照还没回来时）。 */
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
    if (LineRelay.trafficRequests() == 0) return "本页没有经过中继的请求"
    return "经中继 " + LineRelay.trafficText() + " · " + PluginCache.summary()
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
   * 顶栏/底栏/会话抽屉/设置面板的「状态变了要重画」全部由它统一触发，
   * 各事件分支不再各写一份刷新组合。bootstrap.viewMode 是只读 val，
   * 顶栏按钮文案据此显示，所以这里用 copy 换新快照而不是改字段。
   */
  private fun onViewState(vs: ViewState) {
    // 还没点过切换：忽略 Rust 报的 viewMode，始终按原生；点过之后才跟随用户选择。
    val effectiveMode = if (viewModeToggledThisSession) vs.viewMode else "native"
    if (bootstrap.viewMode != effectiveMode) {
      bootstrap = bootstrap.copy(viewMode = effectiveMode)
    }
    syncFootChrome()
    renderAllBars()
  }

  /**
   * 底栏两端按键（工作区抽屉 / 侧边栏 / 右侧栏 / 横竖屏）只在原生聊天页开着时收起。
   * bootstrap.viewMode 可能滞后于真正显示的页面，message flow 里就按 chatView.open
   * 这个权威状态判定；两样都算，任一为原生就收。
   */
  private fun syncFootChrome() {
    footBar?.setNativeChrome(chatView?.open == true || bootstrap.viewMode == "native")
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
    footBar?.renderActive(activeSessions().size)
    if (drawerOpen) drawer?.render(snapshot)
    panels.renderSettings()
    // 翻转改了底栏形状（横栏 ↔ 右侧竖轨）：浮窗开着就按新尺寸重铺一次，不等下一拍读数。
    if (isLivePanelOpen()) syncLivePanel()
    refreshLive()
  }

  /** 顶栏标题与内/公两行一起重画。所有 render 调用点都走这里，别各写一份参数。 */
  private fun renderTopBar() {
    // 横屏整屏都给页面用：0.3.85 在横屏把 #__pocket_top 整个 display:none 掉，
    // 因为那时正文已经是电脑版布局，机器名与延时没有位置也不该抢高度。
    topBar?.visibility = topBarVisibility()
    topBar?.render(bootstrap, statuses, sessionTitle(), snapshotPlatform(), currentServerId)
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
   * 拉一次任务/子代理计数，喂给底栏胶囊。
   *
   * 这是壳唯一主动轮询的东西：计数变化没有任何事件可订阅，而底栏那颗是
   * 「现在有没有东西在跑」的唯一提示。频次压到 3 秒，没有会话时不发。
   */
  fun refreshLive() {
    val sessionId = currentSessionId
    if (sessionId.isEmpty()) {
      liveSnapshot = null
      footBar?.renderLive(null, null)
      // 会话都没了，目标态一并熄掉，靶心不能留在上一拍的状态。
      footBar?.renderGoal(false)
      drawer?.renderGoal(false)
      // 胶囊这时整颗隐藏：浮窗还开着的话，用户就没有能点回去关它的东西了。
      closeLivePanel()
      return
    }
    val body = JSONObject().put("sessionId", sessionId).toString()
    NativeShellBridge.submit("shell.live", body).whenComplete { raw, err ->
      if (err != null || raw == null) return@whenComplete
      // 一份 JSON 两处用：底栏只要计数，浮窗要明细，别为同一份数据发两次请求。
      val snapshot = parseLiveSnapshot(raw) ?: return@whenComplete
      val todo = LiveCount(
        total = snapshot.todoTotal,
        completed = snapshot.todoCompleted,
        inProgress = snapshot.todoInProgress,
      )
      val agent = LiveCount(total = snapshot.agentTotal, running = snapshot.agentRunning)
      liveSnapshot = snapshot
      // 目标靶心两处共用同一信号：进行中或受阻才算 active，暂停/完成就熄掉。
      val goalActive = snapshot.goal != null && snapshot.goal.phase != "complete"
      activity.runOnUiThread {
        footBar?.renderLive(todo, agent)
        footBar?.renderGoal(goalActive)
        drawer?.renderGoal(goalActive)
        if (isLivePanelOpen()) syncLivePanel()
      }
    }
  }

  /** 按当前版式重画浮窗。读数每拍都变，但重播开启动画会让人觉得点错了。 */
  private fun syncLivePanel(animate: Boolean = false) {
    val panel = livePanel ?: return
    panel.open(liveSnapshot ?: LiveSnapshot(), isLandscape(), footBarHeight(), topBarHeight(), animate)
  }

  private fun footBarHeight(): Int = if (footBar?.visibility == View.VISIBLE) footBar?.height ?: 0 else 0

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

  /** 抽屉骨架行要说的话：空串表示正在读，非空就把原因写出来。 */
  override var sessionsNote: String = ""
    private set

  override fun saveServer(json: String, done: (String) -> Unit) {
    NativeShellBridge.submit("shell.saveServer", json).whenComplete { raw, err ->
      activity.runOnUiThread { done(if (err != null) "{\"error\":\"$err\"}" else (raw ?: "")) }
      refreshBootstrap()
    }
  }

  override fun deleteServer(id: String, done: (String) -> Unit) {
    NativeShellBridge.submit("shell.deleteServer", "{\"id\":\"$id\"}").whenComplete { raw, err ->
      activity.runOnUiThread { done(if (err != null) "{\"error\":\"$err\"}" else (raw ?: "")) }
      refreshBootstrap()
    }
  }

  /**
   * 按当前视图模式打开会话。原生抽屉与「跑完」通知都走这里，不再无条件远程导航：
   * native 模式下 WebView 停在本地页，调页面桥函数开聊天页；web 模式才走 shell.openSession。
   * 否则切到原生后点会话，WebView 又被导航回远程 DSH 页。
   */
  override fun openSessionInMode(serverId: String, sessionId: String) {
    if (serverId.isEmpty() || sessionId.isEmpty()) return
    if (bootstrap.viewMode == "native") {
      // 先记下机器+会话再显示画面：chatView.show() 按当前会话判断要不要清屏重拉，
      // 顺序反了就会拿上一条会话的消息铺在新会话上。
      activity.runOnUiThread {
        currentServerId = serverId
        currentSessionId = sessionId
        markSeen(sessionId, updatedAtOf(sessionId))
        renderTopBar()
        drawer?.render(snapshot)
        refreshLive()
        chatView?.show()
        syncFootChrome()
      }
      // 页面侧也要收一次目标：本地页的 lastViewed 与侧边栏选中态靠它。原生模式下
      // app/src/main.js:1056 只报目标不挂 React，所以这一步不会盖住原生聊天页。
      evalScript("window.__pocketOpenChatView('" + serverId + "','" + sessionId + "')")
      // 原生模式也必须走一次会话打开：NavTarget、中继目标（lineRelay）与端口只在这条路上
      // 登记。少了它中继没有转发目标，原生流的 SSE 与历史都会吃 503。页面在原生模式下
      // 只报目标不挂 React（app/src/main.js 的 viewMode 分支），所以不会盖住原生聊天页。
      openSession(serverId, sessionId)
      return
    }
    openSession(serverId, sessionId)
  }

  /** 归档会话：把 client 注入的归档钩子打到目标机器，命中常驻页就走那台机器的 WebView。 */
  override fun archiveSession(serverId: String, sessionId: String) {
    if (serverId.isEmpty() || sessionId.isEmpty()) return
    val quotedId = JSONObject.quote(sessionId)
    val js = "globalThis.__dshPocketArchiveSession && globalThis.__dshPocketArchiveSession($quotedId)"
    val pool = residentPool
    if (pool != null && pool.hasResident(serverId)) {
      pool.evaluate(serverId, js)
    } else {
      evalScript(js)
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
    return ws?.id ?: ""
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
    NativeShellBridge.submit("shell.openSession", body).whenComplete { raw, err ->
      val text = raw ?: ""
      val why = if (err != null) (err.message ?: "打不开这条会话") else errorOf(text)
      if (why != null) {
        // 连电脑都没找到这类失败根本走不到导航，进度层收不到任何 stage；
        // 不在这里把结论写出来，用户只会看到遮罩一闪而过。
        activity.runOnUiThread { openProgress?.fail(why) }
        activity.runOnUiThread { flash(why) }
        return@whenComplete
      }
      // 记下当前会话：顶栏标题与抽屉高亮都靠它。放在成功分支里——
      // 打不开的会话若也记下来，顶栏会显示一条根本没打开的标题。
      activity.runOnUiThread {
        currentServerId = serverId
        currentSessionId = sessionId
        // 点开就算看过了：蓝色待查看点要当场消掉，不能等下一次快照刷新。
        // 时间戳取这条会话当前的 updatedAt，之后它再更新才会重新变蓝。
        markSeen(sessionId, updatedAtOf(sessionId))
        renderTopBar()
        drawer?.render(snapshot)
        refreshLive()
      }
    }
  }

  /**
   * 工作区加号：在某台机器的某工作区新建会话。走 Rust 的 `new_session_inner`，
   * 和 openSession 同源——页面不在那台机器时先切过去，加载完补建，不丢点击。
   */
  override fun newSession(serverId: String, workspaceId: String) {
    if (serverId.isEmpty() || workspaceId.isEmpty()) return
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
    if (crossMachine) openProgress?.begin(nameOfServer(serverId), "新建会话")
    val body = JSONObject()
      .put("serverId", serverId)
      .put("workspaceId", workspaceId)
      .toString()
    NativeShellBridge.submit("shell.newSession", body).whenComplete { raw, err ->
      val text = raw ?: ""
      val why = if (err != null) (err.message ?: "新建会话失败") else errorOf(text)
      if (why != null) {
        activity.runOnUiThread { openProgress?.fail(why) }
        activity.runOnUiThread { flash(why) }
        return@whenComplete
      }
      // 新建期间抽屉会被原生收起；成功后再铺一帧，让会话列表刷新出来。
      // 这一句必须写：不写的话「当前在哪台电脑」留在上一台，之后同一台上的
      // 每次切会话都被判成跨机器，进度层就一直闪。
      activity.runOnUiThread {
        currentServerId = serverId
        drawer?.render(snapshot)
        refreshLive()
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
   * 展开/收起底栏浮窗（点底栏那颗计数胶囊）。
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
    closeArtifactPreview()
    livePanelOpen = true
    syncLivePanel(animate = true)
    footBar?.setPanelOpen(true)
  }

  override fun closeLivePanel() {
    if (!livePanelOpen) return
    livePanelOpen = false
    livePanel?.close()
    footBar?.setPanelOpen(false)
  }

  override fun isLivePanelOpen(): Boolean = livePanelOpen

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
    val changed = serverId != currentServerId || sessionId != currentSessionId
    currentServerId = serverId
    currentSessionId = sessionId
    if (changed) {
      activity.runOnUiThread {
        markSeen(sessionId, updatedAtOf(sessionId))
        renderTopBar()
        refreshLive()
      }
    }
    // 原生模式下聊天画面由 Kotlin 接管，必须在这里接力：本地页的 openChatView 在原生模式
    // 只报目标就返回，没人再调 show()，冷启动就会停在本地页的空态（WebView 背后是空白）。
    if (bootstrap.viewMode == "native") {
      activity.runOnUiThread {
        chatView?.show()
        syncFootChrome()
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
      refreshLive()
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
        activity.runOnUiThread { flash("打不开这个链接") }
      }
    }
  }

  /**
   * 会话产物预览：把代码 / Markdown 产物装进 App 内独立 WebView。
   *
   * 独立 WebView 而不是复用主 WebView：预览页要盖在抽屉之上、单独吃返回键与右滑手势，
   * 复用会污染远程页的历史栈与导航权威。url 指向本机回环的 /__dsh-pocket/preview，
   * token 由 LineRelay 按当前线路自动补，这里不碰凭据。
   */
  override fun showArtifactPreview(name: String, url: String) {
    if (url.isEmpty()) return
    closeArtifactPreview()
    val activity = activity
    val statusBar = activity.resources.getIdentifier("status_bar_height", "dimen", "android")
      .let { if (it > 0) activity.resources.getDimensionPixelSize(it) else 0 }

    // 预览 WebView 是独立层，状态栏配色要自己做：页面深色时白字无法辨认。
    // 跟随系统 uiMode 明暗，保存原值供关闭时还原。
    val night = (activity.resources.configuration.uiMode
      and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
      android.content.res.Configuration.UI_MODE_NIGHT_YES
    val pageBg = if (night) android.graphics.Color.rgb(0x1E, 0x1E, 0x1E)
      else android.graphics.Color.rgb(0xFA, 0xF9, 0xF7)
    val window = activity.window
    val origColor = window.statusBarColor
    val origLight = WindowCompat.getInsetsController(window, window.decorView)
      ?.isAppearanceLightStatusBars == true
    previewStatusBarRestore = {
      window.statusBarColor = origColor
      WindowCompat.getInsetsController(window, window.decorView)
        ?.isAppearanceLightStatusBars = origLight
    }
    window.statusBarColor = pageBg
    WindowCompat.getInsetsController(window, window.decorView)
      ?.isAppearanceLightStatusBars = !night

    val outer = android.widget.FrameLayout(activity).apply {
      setBackgroundColor(pageBg)
      // 整块覆盖层压在宿主最上层；WebView 自带 topMargin 避开系统状态栏。
      fitsSystemWindows = false
    }

    val web = WebView(activity).apply {
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      // 主壳 MainActivity.kt:427 用 false：true 会缩放页面，把标题顶下一大截。
      settings.loadWithOverviewMode = false
      settings.useWideViewPort = true
      settings.setSupportZoom(true)
      settings.builtInZoomControls = true
      settings.displayZoomControls = false
      webViewClient = android.webkit.WebViewClient()
      // 只暴露关闭与就绪两个方法；HTML 由本仓库生成，文件内容已按 JSON 转义。
      addJavascriptInterface(object {
        @android.webkit.JavascriptInterface
        fun close() { activity.runOnUiThread { closeArtifactPreview() } }
        @android.webkit.JavascriptInterface
        fun ready() { /* 渲染完成信号，供自动化验收读取 */ }
      }, "DshPreview")
    }

    outer.addView(web, android.widget.FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
    ).apply { topMargin = statusBar })
    host.addView(outer, android.widget.FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
    ))
    artifactPreview = web
    artifactPreviewOverlay = outer
    previewOverlayOpen = true
    web.loadUrl(url)
    android.util.Log.d("DshPocket", "[artifact] 预览打开：$name")
  }

  /** 关预览层：返回键、页面里的返回按钮、右滑返回都走这里。 */
  private fun closeArtifactPreview() {
    if (!previewOverlayOpen) return
    previewOverlayOpen = false
    previewStatusBarRestore?.invoke()
    previewStatusBarRestore = null
    artifactPreviewOverlay?.let { (it.parent as? ViewGroup)?.removeView(it) }
    artifactPreview?.let { wv ->
      wv.stopLoading()
      wv.clearHistory()
      wv.destroy()
    }
    artifactPreview = null
    artifactPreviewOverlay = null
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
      flash("下载服务不可用")
      return
    }
    val safe = name.substringAfterLast('/').replace(Regex("[\\/:*?\"<>|]"), "_")
      .ifBlank { "artifact" }
    val req = android.app.DownloadManager.Request(Uri.parse(url))
      .setTitle(safe)
      .setDescription("会话产物")
      .setNotificationVisibility(android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
      .setDestinationInExternalPublicDir(android.os.Environment.DIRECTORY_DOWNLOADS, safe)
    try {
      dm.enqueue(req)
      flash("已开始下载：$safe")
      android.util.Log.d("DshPocket", "[artifact] 下载入队：$safe")
    } catch (e: Throwable) {
      flash("下载失败：${e.message ?: "未知错误"}")
    }
  }

  /**
   * 查一次更新。清单里有比当前更新的版本就回调那份信息，否则回调 null。
   * 版本比较只认数字段：`0.3.10` 必须大于 `0.3.9`，字符串比较会判反。
   */
  override fun checkUpdate(done: (UpdateDialog.UpdateInfo?) -> Unit) {
    NativeShellBridge.submit("shell.checkUpdate").whenComplete { raw, err ->
      val text = raw ?: ""
      val info = if (err == null && errorOf(text) == null) parseUpdate(text) else null
      val newer = info != null && compareVersion(info.latest, bootstrap.version) > 0
      activity.runOnUiThread { done(if (newer) info else null) }
    }
  }

  private fun parseUpdate(raw: String): UpdateDialog.UpdateInfo? {
    val root = try {
      JSONObject(raw)
    } catch (e: Throwable) {
      return null
    }
    val info = root.optJSONObject("info") ?: return null
    val latest = info.optString("version", "")
    if (latest.isEmpty()) return null
    val files = info.optJSONObject("files")
    val android = files?.optJSONObject("android")
    return UpdateDialog.UpdateInfo(
      latest = latest,
      notes = info.optString("notes", ""),
      url = android?.optString("url", "") ?: "",
    )
  }

  /** 逐段比数字：`0.3.9` < `0.3.10`，`1.0` > `0.99.99`。段数不同按 0 补齐。 */
  private fun compareVersion(a: String, b: String): Int {
    if (b.isEmpty()) return 1
    val left = a.split('.')
    val right = b.split('.')
    for (i in 0 until maxOf(left.size, right.size)) {
      val x = left.getOrNull(i)?.takeWhile { it.isDigit() }?.toIntOrNull() ?: 0
      val y = right.getOrNull(i)?.takeWhile { it.isDigit() }?.toIntOrNull() ?: 0
      if (x != y) return if (x > y) 1 else -1
    }
    return 0
  }

  /**
   * 改「那台电脑插件」里的任务通知开关。和页面设置页改的是同一个值：
   * 通知由页面里的插件弹，App 本地存一份没有意义，所以必须写回远端。
   */
  fun notifySet(serverId: String, on: Boolean, done: (Boolean) -> Unit) {
    if (serverId.isEmpty()) {
      flash("先挑一台在线的电脑")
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
          flash(if (err != null) (err.message ?: "改不动这台电脑的通知开关") else reasonOf(text))
        }
        done(ok && text.contains("\"notify\":true"))
      }
      if (ok) refreshSessions(null)
    }
  }

  /**
   * 改「那台电脑插件」里某一类通知的开关。与 [notifySet] 同一个远端设置，只是粒度到事件类型。
   * 写回后刷一次快照，原生设置页下一帧就能拿到新的 notifyKinds 回显。
   */
  fun notifySetKind(serverId: String, kind: String, on: Boolean, done: (Boolean) -> Unit) {
    if (serverId.isEmpty()) {
      flash("先挑一台在线的电脑")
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
          flash(if (err != null) (err.message ?: "改不动这台电脑的通知开关") else reasonOf(text))
        }
        // Rust 桥回 {"on": true/false}；用 opt 读，回包还没升级时不至于误判成关。
        val applied = Json.bool(Json.parseObject(text), "on", on)
        done(ok && applied)
      }
      if (ok) refreshSessions(null)
    }
  }

  /**
   * 桥的回包是不是一块 `{"error": "..."}`。
   *
   * 只认**顶层**的 `error` 键：正文里出现「error」这几个字不算失败——会话标题、模型名、
   * 甚至 `errors: []` 都能带出这个词，按字样判会把正常的会话列表说成读取失败，然后把
   * 整串 JSON 塞进抽屉。
   */
  private fun errorOf(text: String): String? {
    val trimmed = text.trim()
    if (!trimmed.startsWith("{")) return null
    return try {
      JSONObject(trimmed).optString("error", "").ifEmpty { null }
    } catch (e: Throwable) {
      null
    }
  }

  /** 失败原因给人看的那半句；确实没有 `error` 就退到原文前一段，别把整串 JSON 摊出来。 */
  private fun reasonOf(text: String): String =
    errorOf(text) ?: text.trim().take(REASON_MAX_CHARS)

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
        writeViewMode(next, info.optString("sid", ""))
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
    val body = JSONObject().put("mode", mode).put("serverId", currentServerId).put("sessionId", sid).toString()
    NativeShellBridge.submit("shell.viewMode", body).whenComplete { raw, err ->
      val text = raw ?: ""
      if (err != null || errorOf(text) != null) {
        activity.runOnUiThread { flash("切换模式失败") }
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
    }
        refreshBootstrap(force = true)
      }
    }
  }

  /**
   * 横竖屏。走 MainActivity 已有的 `applyMode()`——方向是 Activity 的属性，
   * 写在自己的 SharedPreferences 里，壳这边只转一次手。
   */
  override fun setLandscape(on: Boolean) {
    val target = activity as? MainActivity ?: run {
      flash("这个宿主不支持切换方向")
      return
    }
    target.setLandscape(on)
    // 切换方向时 MainActivity 会重载页面（换 UA + dsh-layout），本机这层要跟着重画：
    // 底栏换成右侧竖轨，顶栏在横屏没有位置（见 renderTopBar），正文要让出竖轨的宽度。
    footBar?.setLandscape(on)
    footBar?.render()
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

  /** 横屏竖轨的像素宽度；竖屏与「顶底栏已让位」时为 0。 */
  private fun railPx(): Int =
    if (chromeHidden || !isLandscape()) 0 else Theme.dp(activity, FootBarView.RAIL_DP)

  /**
   * 横向的两个边距：left 给抽屉让位，right 给竖轨让位。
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
      "rail: setMargin 请求 left=$left right=$right width=$targetWidth 当前 width=${start.width} 窗口宽=$windowW",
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
        "rail: 应用后 left=${cur?.leftMargin} width=${cur?.width} wv宽=${wv.width} 视口宽=$windowW",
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
    refreshSessions(null)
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
   * 顶栏横屏本就 GONE；竖轨是原生 FootBarView，固定在右缘不推，
   * 否则右缘会凭空多出一条与页面无关的空白。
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
    val targets = listOfNotNull(webView, topBar, footBar, chatView)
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
      if (px <= VISIBLE_PX && !drawerOpen) d.visibility = View.GONE
    }
    rightDrawer?.let { r ->
      val px = (width - r.translationX).coerceIn(0f, width)
      rightPx = px
      if (px <= VISIBLE_PX && !rightOpen) r.visibility = View.GONE
    }
  }

  /**
   * 这一手该由哪块板跟：左 = -1、右 = 1、不该接 = 0。
   *
   * 顺序是「已露出来的量 → 开合状态 → 方向」。只认布尔的话，半开的一侧不算可见，
   * 另一侧就会把这一手抢走，表现成两块板同时往外露。
   */
  fun panelSideFor(dx: Float): Int {
    // 预览层开着时独占手势：画布不再接管横滑，右滑交给预览 WebView 自己处理。
    if (previewOverlayOpen) return 0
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
      if (!drawerOpen) {
        drawerOpen = true
        panel.visibility = View.VISIBLE
        panel.render(snapshot)
        refreshSessions(null)
      }
      panel.animate().translationX(0f).setDuration(ANIM_MS).start()
      pushDrawer(width, ANIM_MS)
      return
    }
    if (drawerOpen) {
      closeDrawer()
      return
    }
    // 没开成：滑回原处，别停在半开。
    scrim.visibility = View.GONE
    panel.animate().translationX(-width).setDuration(ANIM_MS)
      .withEndAction { if (!drawerOpen) panel.visibility = View.GONE }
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
      if (!drawerOpen) panel.visibility = View.GONE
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
  private var rightOpen = false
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
  fun openRightDrawer() {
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
    footBar?.visibility = if (hidden) View.GONE else View.VISIBLE
    // 横屏时底栏是一条右侧竖轨，正文为它让出了宽度；面板打开要连那条宽度一起收掉，
    // 否则积分面板右边会缺一块、页面也还是按窄视口排。
    applyRailSpace()
    // 不再把状态栏 / 导航栏像素喂给页面：WebView 自己已经被 MainActivity.applyBarsPadding
    // 让出了系统栏（topMargin / bottomMargin），视口顶端就在状态栏下沿。面板再叠一次
    // inset 就是重复计算，真机上表现为面板顶上平白空掉一大块。
  }

  /** 顶栏该不该显示只看一件事：竖屏才出现（横屏整屏让给页面）。 */
  private fun topBarVisibility(): Int = if (isLandscape()) View.GONE else View.VISIBLE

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

  /** 返回键：通知页 → 日志页 → 设置页 → 右抽屉 → 左抽屉 → 交给系统。返回 true 表示已消费。 */
  fun handleBack(): Boolean {
    // 预览层在最上面：返回键先关它，别让下面的抽屉跟着一起收。
    if (previewOverlayOpen) {
      closeArtifactPreview()
      return true
    }
    if (chatView?.open == true) {
      chatView?.close()
      syncFootChrome()
      return true
    }
    if (panels.handleBack()) return true
    // 浮窗盖住正文、层级低于二级面板，所以排在面板之后、抽屉之前。
    if (isLivePanelOpen()) {
      closeLivePanel()
      return true
    }
    if (rightOpen) {
      closeRightDrawer()
      return true
    }
    if (drawerOpen) {
      closeDrawer()
      return true
    }
    return false
  }

  // ---- 轻提示 ----

  override fun flash(message: String) {
    snack.text = message
    snack.setBackgroundDrawable(Theme.rounded(Theme.palette(activity).ink, Theme.dp(activity, 8f).toFloat()))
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
    when (kind) {
      NativeShellSink.KIND_STATUS -> {
        val parsed = SessionParser.parseStatus(payloadJson)
        if (parsed.isNotEmpty()) applyStatuses(parsed)
      }
      NativeShellSink.KIND_SESSIONS -> {
        snapshot = SessionParser.parseSessions(payloadJson)
        // 冷启动的快照常常是推过来的（不经过 refreshSessions）：补开聊天页也要认这条路。
        maybeOpenNativeChatOnBoot()
        // 先补「已看过」的基准，再判要不要提醒：顺序反了会把刚记录的已读当成新事件。
        seedSeen(snapshot)
        trackEngaged(snapshot)
        maybeAlert(snapshot)
        renderAllBars()
      }
      NativeShellSink.KIND_ARTIFACTS -> {
        // 产物快照从 Rust 推来。下载链接要能在系统浏览器里打开（ACTION_VIEW 没有
        // WebView cookie），所以用本机回环绝对地址；token 交给 LineRelay 自动补。
        // 必须按当前机器取中继槽位：常驻多机时 A/B 各绑一个回环口（127.0.0.1 /
        // 127.0.0.2），每台页面的 token 与目标都不同；用全局 relayPort 会把机器 B
        // 的产物链接发进 A 槽，下错文件或 401。forMachine 空串回退默认 A（单机路径）。
        val servers = ArtifactParser.parseArtifacts(payloadJson)
        val instance = LineRelay.forMachine(currentServerId)
        val port = instance.port()
        val base = if (port > 0) "http://${instance.ip}:$port" else ""
        rightDrawer?.renderArtifacts(servers, base)
      }
      NativeShellSink.KIND_UPDATE -> panels.renderSettings()
      NativeShellSink.KIND_READY -> {
        // Rust 侧桥上下文注册好了：把之前扑空的调用立刻补一遍，别等轮询。
        // 已经成功拉到过地址簿就不再重复（就绪事件可能先于/晚于首次成功各来一次）。
        bridgeReadyTries = 0
        retryScheduled = false
        if (!bootstrapped) {
          syncLanCapable()
          refreshBootstrap(true)
        }
      }
      NativeShellSink.KIND_VIEW -> {
        val view = try { org.json.JSONObject(payloadJson).optString("view") } catch (e: Throwable) { "" }
        if (view == "settings") openSettings()
      }
      NativeShellSink.KIND_TAILCAT_ENROLLED -> {
        // tc 地址已由 Rust 写回地址簿：重拉一次，ensureTailcatFromBootstrap 据此自动建隧道。
        refreshBootstrap(true)
      }
      NativeShellSink.KIND_OPEN_PROGRESS -> applyOpenProgress(payloadJson)
      NativeShellSink.KIND_NAV -> applyNav(payloadJson)
    }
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
      if (relay != null) {
        val machine = relay.optString("machine", "")
        val instance = LineRelay.forMachine(machine)
        // 目标变了只登记待断。首个导航响应写完前断连接，Chrome 预开的空闲连接会拿到
        // 零字节，页面报 net::ERR_EMPTY_RESPONSE（0.3.194 只修了 serve 里的 closeOthers）。
        if (instance.setTarget(relay.toString())) LineRelay.scheduleDropAfterNav()
      }
      // 同一帧的 ViewState 投影送进单一回调：顶栏/底栏/抽屉一次刷齐，
      // 不再让 nav 只登记中继、把「刷哪几栏」留给各事件分支各自猜。
      ViewState.fromNav(raw)?.let { onViewState(it) }
      NativeShellBridge.submit("shell.navAck", org.json.JSONObject().put("seq", seq).toString())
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
      overlay.fail(text.ifEmpty { "打不开这条会话" })
      return
    }
    if (stage == STAGE_NAVIGATE) {
      startTrafficTick(overlay)
      // 中继没启用时页面会开在真实线路上：这件事必须当场说出来，否则
      // 「缓存不命中、每次重下十几秒」看起来像缓存坏了。
      if (relayPort <= 0) {
        val why = relayNote.ifEmpty { "端口没到 Rust" }
        overlay.stage(stage, text.ifEmpty { stage } + " · 中继未启用（" + why + "）")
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
    private const val SIDEBAR_JS = """
      (function(){
        var names=['打开侧边栏','展开侧边栏','收起侧边栏','打开左侧边栏','收起左侧边栏'];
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
    private const val RIGHTBAR_JS = """
      (function(){
        var open=false;
        var p=document.querySelector('[data-sidebar-right-panel]');
        if(p&&p.hasAttribute('data-sidebar-right-open'))open=true;
        var f=document.querySelector('[data-mobile-nav="frame"]');
        if(f&&f.hasAttribute('data-rightbar-fullscreen'))open=true;
        var col=document.querySelector('[data-rightbar-col]');
        if(col&&col.getBoundingClientRect().width>4)open=true;
        var names=open?['收起右侧边栏','收起右侧栏']:['打开右侧边栏','展开右侧栏','打开右侧栏','展开右侧栏'];
        for(var i=0;i<names.length;i++){
          var b=document.querySelector('button[aria-label="'+names[i]+'"]');
          if(b){ b.click(); return; }
        }
        if(open){ document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); }
      })();
    """

    /** 底栏计数的轮询间隔：计数没有可订阅的事件，3 秒够用又不浪费。 */
    const val LIVE_POLL_MS = 3000L
    /** 会话读取多久没回来就直说，别让抽屉一直挂着「正在读取会话…」。 */
    const val SESSIONS_SLOW_MS = 5000L
    /** 桥上下文就绪的重试间隔与上限：25 × 200ms = 5s，覆盖 setup 的启动窗口；就绪事件会提前结束。 */
    const val BRIDGE_READY_DELAY_MS = 200L
    const val BRIDGE_READY_TRIES = 25
    /** 短时间内的重复刷新直接丢掉；重试与就绪事件用 force 绕过。 */
    const val REFRESH_DEDUPE_MS = 800L
    /** 状态多新算「刚跟着 bootstrap 刷过」，不必再来一份。 */
    const val STATUS_FRESH_MS = 800L
    /** 没有 `error` 键时，错误提示最多展示这么多个字（整串 JSON 对用户没有意义）。 */
    const val REASON_MAX_CHARS = 120
  }
}