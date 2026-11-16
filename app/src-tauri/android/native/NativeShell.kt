package com.yekz.dshpocket.native

import android.app.Activity
import android.content.Context
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.TextView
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
) : NativeShellSink.Listener {

  /** 所有原生层的容器。加进 decorView 后就在 WebView 之上。 */
  private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())

  private val host = FrameLayout(activity)

  private val scrim = View(activity)
  private val snack = Theme.text(activity, 13f, Color.WHITE).apply {
    setPadding(Theme.dp(activity, 16f), Theme.dp(activity, 10f), Theme.dp(activity, 16f), Theme.dp(activity, 10f))
    visibility = View.GONE
  }

  private var topBar: TopBarView? = null
  private var footBar: FootBarView? = null
  private var drawer: DrawerView? = null
  private var settings: SettingsView? = null
  private var logView: LogView? = null
  private var logOpen = false
  private var webView: WebView? = null

  private var drawerOpen = false
  private var settingsOpen = false
  /** 桥上下文还没就绪时的重试次数，就绪后归零。 */
  private var bridgeReadyTries = 0

  /** 最近一次线路状态与快照，供各层重画。 */
  var statuses: List<LineStatus> = emptyList()
    private set
  var snapshot: SessionSnapshot = SessionSnapshot()
    private set
  var bootstrap: Bootstrap = Bootstrap()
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
   * Rust 的 `setup` 在原生壳挂载之后才注册桥的上下文，冷启动时第一批调用
   * （bootstrap / status / setLanCapable）会拿到 `{"error":"shell not installed"}`。
   * 这些调用原来失败就没人再发，于是抽屉永远「还没有添加电脑」、顶栏永远空着——
   * 真机上就是这个现象。这里退避重试到上下文就绪为止。
   */
  private fun bridgeNotReady(raw: String?): Boolean = raw?.contains("shell not installed") == true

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

  /** 只在 mount 期间注册；卸载要注销，否则 Activity 泄漏。 */
  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  fun mount() {
    if (host.parent != null) return
    host.setBackgroundColor(Color.TRANSPARENT)
    decor.addView(
      host,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )

    scrim.setBackgroundColor(0x66141413)
    scrim.visibility = View.GONE
    scrim.setOnClickListener { closeDrawer() }
    host.addView(scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    val bar = TopBarView(activity, this)
    host.addView(
      bar,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP),
    )
    topBar = bar

    // 底栏要先于抽屉加进来：抽屉打开时整屏铺开、自己带版本号与两颗工具的脚注，
    // 要把它底下那条底栏完全盖住。加在后面就变成「抽屉盖不住底栏」，底边露两条。
    val foot = FootBarView(activity, this)
    host.addView(
      foot,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM),
    )
    footBar = foot

    val panel = DrawerView(activity, this)
    host.addView(
      panel,
      FrameLayout.LayoutParams(Theme.drawerWidth(activity), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.START),
    )
    panel.translationX = -Theme.drawerWidth(activity).toFloat()
    panel.visibility = View.GONE
    drawer = panel

    val settingsPanel = SettingsView(activity, this)
    host.addView(
      settingsPanel,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )
    settingsPanel.visibility = View.GONE
    settings = settingsPanel

    val logs = LogView(activity, this)
    host.addView(
      logs,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )
    logs.visibility = View.GONE
    logView = logs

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
    unregisterNetworkWatch()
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

  private fun unregisterNetworkWatch() {
    val cb = networkCallback ?: return
    networkCallback = null
    val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    try {
      cm.unregisterNetworkCallback(cb)
    } catch (e: Throwable) {
    }
  }

  fun attachWebView(view: WebView) {
    webView = view
    refreshBootstrap()
  }

  fun currentWebView(): WebView? = webView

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
        bootstrap = parsed
        renderTopBar()
        settings?.render()
      }
    }
    refreshStatus()
  }

  fun refreshStatus(force: Boolean = false) {
    if (statusInFlight) return
    if (!force && SystemClock.elapsedRealtime() - bootstrapAtMs > STATUS_FRESH_MS) {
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
      val parsed = SessionParser.parseStatus(raw)
      if (parsed.isEmpty()) return@whenComplete
      activity.runOnUiThread {
        statuses = parsed
        renderTopBar()
      }
    }
  }

  fun refreshSessions() {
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
        if (drawerOpen) drawer?.render(snapshot)
        settings?.render()
        // 会话标题与底栏计数都从会话快照来得：快照更新了就得跟着刷一遍，
        // 否则标题停在旧会话、底栏计数也不动。
        renderTopBar()
        refreshLive()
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

  fun servers(): List<ServerInfo> = bootstrap.servers

  /**
   * 当前正在看的那条会话：顶栏标题、抽屉里的高亮都靠它。
   *
   * 由 [openSession] 成功时记下，切机器或回本地页时清空。不从会话快照里猜——
   * 快照里没有「哪条是当前的」这个字段，猜错就会把另一条高亮起来。
   */
  var currentSessionId: String = ""
    private set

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

  /** 顶栏标题与内/公两行一起重画。所有 render 调用点都走这里，别各写一份参数。 */
  private fun renderTopBar() {
    // 横屏整屏都给页面用：0.3.85 在横屏把 #__pocket_top 整个 display:none 掉，
    // 因为那时正文已经是电脑版布局，机器名与延时没有位置也不该抢高度。
    topBar?.visibility = if (isLandscape()) View.GONE else View.VISIBLE
    topBar?.render(bootstrap, statuses, sessionTitle())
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
      footBar?.renderLive(null, null)
      return
    }
    val body = JSONObject().put("sessionId", sessionId).toString()
    NativeShellBridge.submit("shell.live", body).whenComplete { raw, err ->
      if (err != null || raw == null) return@whenComplete
      val text = raw.trim()
      if (!text.startsWith("{")) return@whenComplete
      val todo: LiveCount
      val agent: LiveCount
      try {
        val root = JSONObject(text)
        if (root.optString("error", "").isNotEmpty()) return@whenComplete
        val t = root.optJSONObject("todos")
        val a = root.optJSONObject("agents")
        todo = LiveCount(
          total = t?.optInt("total", 0) ?: 0,
          completed = t?.optInt("completed", 0) ?: 0,
          inProgress = t?.optInt("inProgress", 0) ?: 0,
        )
        agent = LiveCount(
          total = a?.optInt("total", 0) ?: 0,
          running = a?.optInt("running", 0) ?: 0,
        )
      } catch (e: Throwable) {
        return@whenComplete
      }
      activity.runOnUiThread { footBar?.renderLive(todo, agent) }
    }
  }

  /** 底栏计数的表：只在挂着的时候跑，卸载时一定要摘，否则 Activity 泄漏。 */
  private val livePoller = object : Runnable {
    override fun run() {
      refreshLive()
      mainHandler.postDelayed(this, LIVE_POLL_MS)
    }
  }

  /** 抽屉骨架行要说的话：空串表示正在读，非空就把原因写出来。 */
  var sessionsNote: String = ""
    private set

  fun saveServer(json: String, done: (String) -> Unit) {
    NativeShellBridge.submit("shell.saveServer", json).whenComplete { raw, err ->
      activity.runOnUiThread { done(if (err != null) "{\"error\":\"$err\"}" else (raw ?: "")) }
      refreshBootstrap()
    }
  }

  fun deleteServer(id: String, done: (String) -> Unit) {
    NativeShellBridge.submit("shell.deleteServer", "{\"id\":\"$id\"}").whenComplete { raw, err ->
      activity.runOnUiThread { done(if (err != null) "{\"error\":\"$err\"}" else (raw ?: "")) }
      refreshBootstrap()
    }
  }

  /**
   * 切到某条会话。走 Rust 的 `open_session_inner`，和远程页里点会话是同一条逻辑：
   * 页面还没加载就先记 pending，加载完由 on_page_load 补那一跳。
   */
  fun openSession(serverId: String, sessionId: String) {
    if (serverId.isEmpty() || sessionId.isEmpty()) return
    val body = JSONObject()
      .put("serverId", serverId)
      .put("sessionId", sessionId)
      .toString()
    NativeShellBridge.submit("shell.openSession", body).whenComplete { raw, err ->
      val text = raw ?: ""
      val why = if (err != null) (err.message ?: "打不开这条会话") else errorOf(text)
      if (why != null) {
        activity.runOnUiThread { flash(why) }
        return@whenComplete
      }
      // 记下当前会话：顶栏标题与抽屉高亮都靠它。放在成功分支里——
      // 打不开的会话若也记下来，顶栏会显示一条根本没打开的标题。
      activity.runOnUiThread {
        currentSessionId = sessionId
        renderTopBar()
        drawer?.render(snapshot)
        refreshLive()
      }
    }
  }

  /** 侧边栏（宿主的左侧会话列表）开关：点宿主那颗按钮，别自己画一套。 */
  fun toggleSidebar() {
    evalScript(SIDEBAR_JS)
  }

  /** 右侧栏（文件 / 子代理面板）开关。宿主两套结构不同，判据写在脚本里。 */
  fun toggleRightbar() {
    evalScript(RIGHTBAR_JS)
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

  /** 交系统打开链接（更新包直链）。 */
  fun openExternal(url: String) {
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
   * 查一次更新。清单里有比当前更新的版本就回调那份信息，否则回调 null。
   * 版本比较只认数字段：`0.3.10` 必须大于 `0.3.9`，字符串比较会判反。
   */
  fun checkUpdate(done: (UpdateDialog.UpdateInfo?) -> Unit) {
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
      if (ok) refreshSessions()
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
   * 横竖屏。走 MainActivity 已有的 `applyMode()`——方向是 Activity 的属性，
   * 写在自己的 SharedPreferences 里，壳这边只转一次手。
   */
  fun setLandscape(on: Boolean) {
    val target = activity as? MainActivity ?: run {
      flash("这个宿主不支持切换方向")
      return
    }
    target.setLandscape(on)
    // 切换方向时 MainActivity 会重载页面（换 UA + dsh-layout），本机这层要跟着重画：
    // 底栏图标换成对应朝向，顶栏在横屏没有位置（见 renderTopBar）。
    footBar?.render()
    renderTopBar()
    settings?.render()
  }

  fun isLandscape(): Boolean = (activity as? MainActivity)?.isLandscape() ?: false

  // ---- 抽屉 ----

  fun openDrawer() {
    if (drawerOpen) return
    val panel = drawer ?: return
    drawerOpen = true
    panel.visibility = View.VISIBLE
    scrim.visibility = View.VISIBLE
    scrim.alpha = 0f
    panel.animate().translationX(0f).setDuration(ANIM_MS).start()
    scrim.animate().alpha(1f).setDuration(ANIM_MS).start()
    panel.render(snapshot)
    refreshSessions()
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
    scrim.animate().cancel()
    panel.visibility = View.VISIBLE
    scrim.visibility = View.VISIBLE
    panel.translationX = px
    scrim.alpha = (px + width) / width
  }

  /** 松手吸附。open 为真就展开（并拉一次会话），否则收回。 */
  fun settle(open: Boolean) {
    val panel = drawer ?: return
    val width = Theme.drawerWidth(activity).toFloat()
    if (open) {
      if (!drawerOpen) {
        drawerOpen = true
        panel.visibility = View.VISIBLE
        scrim.visibility = View.VISIBLE
        panel.render(snapshot)
        refreshSessions()
      }
      panel.animate().translationX(0f).setDuration(ANIM_MS).start()
      scrim.animate().alpha(1f).setDuration(ANIM_MS).start()
      return
    }
    if (drawerOpen) {
      closeDrawer()
      return
    }
    // 没开成：滑回原处，别停在半开。
    panel.animate().translationX(-width).setDuration(ANIM_MS)
      .withEndAction { if (!drawerOpen) panel.visibility = View.GONE }
      .start()
    scrim.animate().alpha(0f).setDuration(ANIM_MS)
      .withEndAction { if (!drawerOpen) scrim.visibility = View.GONE }
      .start()
  }

  fun closeDrawer() {
    if (!drawerOpen) return
    val panel = drawer ?: return
    drawerOpen = false
    val width = Theme.drawerWidth(activity).toFloat()
    panel.animate().translationX(-width).setDuration(ANIM_MS).withEndAction {
      if (!drawerOpen) panel.visibility = View.GONE
    }.start()
    scrim.animate().alpha(0f).setDuration(ANIM_MS).withEndAction {
      if (!drawerOpen) scrim.visibility = View.GONE
    }.start()
  }

  fun isDrawerOpen(): Boolean = drawerOpen

  // ---- 设置页 ----

  fun openSettings() {
    if (settingsOpen) return
    val panel = settings ?: return
    closeDrawer()
    settingsOpen = true
    panel.render()
    panel.visibility = View.VISIBLE
  }

  fun closeSettings() {
    if (!settingsOpen) return
    settings?.visibility = View.GONE
    settingsOpen = false
  }

  fun isSettingsOpen(): Boolean = settingsOpen

  // ---- 日志页 ----

  fun openLog() {
    if (logOpen) return
    val panel = logView ?: return
    closeDrawer()
    closeSettings()
    logOpen = true
    panel.visibility = View.VISIBLE
    panel.reload()
  }

  fun closeLog() {
    if (!logOpen) return
    logView?.visibility = View.GONE
    logOpen = false
  }

  fun isLogOpen(): Boolean = logOpen

  /** 扫码添加：交给页面里那份实现（jsQR 已在页面里，原生不重复引二维码库）。 */
  fun scanAdd() {
    closeSettings()
    val host = activity as? com.yekz.dshpocket.MainActivity ?: return
    host.scanAdd()
  }

  /** 返回键：设置页 → 抽屉 → 交给系统。返回 true 表示已消费。 */
  fun handleBack(): Boolean {
    if (logOpen) {
      closeLog()
      return true
    }
    if (settingsOpen) {
      closeSettings()
      return true
    }
    if (drawerOpen) {
      closeDrawer()
      return true
    }
    return false
  }

  // ---- 轻提示 ----

  fun flash(message: String) {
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
        if (parsed.isNotEmpty()) {
          statuses = parsed
          renderTopBar()
        }
      }
      NativeShellSink.KIND_SESSIONS -> {
        snapshot = SessionParser.parseSessions(payloadJson)
        if (drawerOpen) drawer?.render(snapshot)
        settings?.render()
      }
      NativeShellSink.KIND_UPDATE -> settings?.render()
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
    }
  }


  private companion object {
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
