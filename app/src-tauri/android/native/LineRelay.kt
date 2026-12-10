package com.yekz.dshpocket.native

import io.tailcat.TailcatConnection
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/** 常驻 WebView 的两个回环槽位。cookie 按域名共享，只换端口挡不住串味，必须换 IP。 */
const val RELAY_IP_A = "127.0.0.2"
const val RELAY_PORT_A = 47821
const val RELAY_IP_B = "127.0.0.3"
const val RELAY_PORT_B = 47822

private const val CONNECT_TIMEOUT_MS = 10_000
private const val HEAD_MAX = 32 * 1024
private const val BUF = 16 * 1024
private const val READ_TIMEOUT_MS = 45_000L
private const val IDLE_TICK_MS = 5_000L

/**
 * 目标切换后等导航响应写完再断连接。始终没有导航（同机换线）时的兜底时长。
 * 3 秒远大于过渡页的写出时间，不会把首屏导航又拖进竞态。
 */
private const val DROP_FALLBACK_MS = 3_000L
private const val RATE_WINDOW_MS = 400L
// cookie 名来自契约生成物，避免与代理侧各写一份。
private const val TOKEN_COOKIE = GeneratedContracts.TOKEN_COOKIE

/** 导航 503 回切上报的去重窗口：同一跳可能被预开连接重放多次，只报第一发。 */
private const val NAV_FAIL_DEDUPE_MS = 5_000L
private val navFailLock = Any()
private var lastNavFailAtMs = 0L

/** 代理握手第二跳的标记参数，见 lib/proxy.mjs 的 HANDSHAKE_HOP_PARAM。 */
private const val HANDSHAKE_HOP_PARAM = "dsh-pocket-hop"

/** 导航地址上的一次性参数，见 lib.rs 的 NAV_BUST_PARAM。转发上游前要摘掉。 */
private const val NAV_BUST_PARAM = "dsh-pocket-nav"

/** 单调毫秒，看门狗与活跃时刻共用。顶层函数，嵌套的 Link 也能调。 */
private fun nowMs(): Long = android.os.SystemClock.elapsedRealtime()


/**
 * 本机回环中继：页面永远停在 `http://<回环 IP>:<port>`，换线只换转发目标。
 *
 * 为什么要有它：三条线路（内网 / 中转 / Tailcat）的地址互不相同，换网时
 * 页面地址一变就得整页重载，草稿、滚动位置、正在跑的会话全丢。让页面停在
 * 一个固定地址上，换线只是换这里转发到哪里，页面里的 SSE / WebSocket 自己
 * 重连，用户看到的就是「网络切了一下，内容还在」。
 *
 * 三个必须自己做的决定：
 *
 * 1. **只监听回环 IP**（127.0.0.0/8 整段）：这个口不做鉴权（鉴权在上游的电脑侧），
 *    绑 0.0.0.0 等于把免登录入口开给同网段。
 * 2. **Host 必须写上游自己的名字**：电脑侧按 Host 判断「是不是公网来源」，
 *    透传回环地址会被当成回环来源而免登录。
 * 3. **每个请求补当前线路的 token**：换线后旧 cookie 已经作废，不补就是一片 401。
 */
class RelayInstance(val ip: String, val port: Int) {

  /** 连上游的超时。真机上内网直连与中转都在几十毫秒内，10 秒只用来兜住死网。 */

  /** 请求头/响应头的上限。正常头几百字节，超过这个数只能是坏了。 */


  /**
   * 一条连接空闲多久就认定它已经死了。
   *
   * SSE 心跳 20 秒一次，WebSocket 也有 ping。超过两轮心跳一个字节都没收到，
   * 只能是那条 TCP 已经在中间断了——关 Wi-Fi 时对端不会发 RST，`read` 会
   * 永远阻塞，页面永远等不到 EOF，消息流就冻在那里。这时必须自己关掉两端。
   */

  /** 空闲看门狗的检查间隔。 */

  /**
   * 固定监听口。
   *
   * 页面 origin 就是 `http://<回环 IP>:<port>`，而 WebView 的 HTTP 缓存按 origin 分区：
   * 端口每次都随机，等于每次冷启动都换一个 origin，上一次已经下好的插件 bundle 全部作废。
   * 首屏要拉 55 个插件的 client bundle（未压缩 23.9 MB，gzip 后约 7.5 MB），中转出口
   * 只有 2.7 Mbps 时这就是二十几秒的流量。端口固定下来，同一台电脑的第二次打开就只剩
   * 几次 304。
   *
   * 被别的进程占了就退回系统分配——宁可这次不省流量，也不能起不来。
   */
  /** 速率采样间隔：顶栏每 600ms 读一次，这里比它稍小一点就够。 */

  /** 与 lib/proxy.mjs 的 TOKEN_COOKIE 同名：上游靠它认「已经登录过」。 */

  private data class Target(
    /** 线路名：lan / relay / tailcat，只用于显示与排障。 */
    val line: String,
    /** `direct` 直连 host:port；`tailcat` 经隧道拨。 */
    val mode: String,
    val host: String,
    val port: Int,
    val tls: Boolean,
    val hostHeader: String,
    val token: String,
    /** 地址簿里的机器 id。插件缓存按它分桶：三条线路的 Host 各不相同，只有这个不变。 */
    val machine: String,
    /** tailcat 隧道按地址分桶；拨隧道要用它找对应那条，不能用 machine（那是机器 id）。 */
    val tailcatUrl: String = "",
  )

  private val lock = Any()
  private var server: ServerSocket? = null
  private var localPort = 0
  private var lastError = ""

  private val rateLock = Any()
  private var rateAt = 0L
  private var rateBytes = 0L
  private var rate = 0L

  /**
   * 最近一段的下载速率（字节/秒）。
   *
   * 用两次采样之差算，不用滑动窗口：顶栏每 600ms 读一次，窗口再大也只是同一件事。
   * 采样间隔不短于 400ms——更密的话字节数还不够大，数字会跳得看不出趋势。
   */
  fun bytesPerSecond(): Long = synchronized(rateLock) {
    val now = nowMs()
    val bytes = responseBytes
    // 计数清零过（重新打开会话会 reset）：把基准一起挪到新值，别算出个负数。
    if (bytes < rateBytes) rateBytes = bytes
    val dt = now - rateAt
    if (dt >= RATE_WINDOW_MS) {
      if (dt > 0) rate = (bytes - rateBytes) * 1000 / dt
      rateAt = now
      rateBytes = bytes
    }
    rate
  }

  /** 起不来时的原因：诊断面板要能说清「为什么页面没走中继」。 */
  fun errorText(): String = lastError

  @Volatile
  private var target: Target? = null

  /**
   * 转发目标是否已落地。冷启动的 SSE 首波必须等它为真再发：
   * 端口由 shell.lineRelayPort 先到，目标由 openSession 的 NavTarget 后到，
   * 只等端口就会把首波请求发进「目标为空」的窗口，换回 LineRelay 的 503。
   */
  fun hasTarget(): Boolean = target != null

  /** 经这条中继走过的请求数与响应字节数。进度层用它回答「那几秒到底有没有在传东西」。 */
  @Volatile
  private var requestCount = 0

  @Volatile
  private var responseBytes = 0L

  private val running = AtomicBoolean(false)

  /** 正在服务的页面连接：换线时全关掉，让页面按同源重连、自然走新线路。 */
  private val live = ConcurrentHashMap.newKeySet<Socket>()

  /** 正在用的上游连接。换线/超时要连它一起关——只关页面侧唤不醒阻塞在上游读的线程。 */
  private val liveUpstreams = ConcurrentHashMap.newKeySet<Upstream>()

  /** 每条页面连接的空闲时刻，供看门狗判断。 */
  private val links = ConcurrentHashMap<Socket, Link>()

  /** 一条页面连接 + 它此刻的上游。 */
  private class Link(val client: Socket) {
    @Volatile
    var upstream: Upstream? = null

    @Volatile
    var lastReadAt: Long = nowMs()

    @Volatile
    var closed: Boolean = false
  }

  private val pool = Executors.newCachedThreadPool { r ->
    Thread(r, "line-relay").apply { isDaemon = true }
  }

  /** 起中继并返回端口。重复调用返回同一个端口；起不来返回 0。 */
  fun start(): Int = synchronized(lock) {
    server?.let { return it.localPort }
    val bindAddr = InetAddress.getByName(ip)
    // 每个槽位绑自己的固定口：缓存能不能跨启动复用，全看这个数字。
    val steadyServer = try {
      ServerSocket(port, 64, bindAddr)
    } catch (e: Throwable) {
      null
    }
    val ss = steadyServer ?: try {
      ServerSocket(0, 64, bindAddr)
    } catch (e: Throwable) {
      lastError = e.message ?: e.javaClass.simpleName
      noteWarn("中继绑定失败 ip=$ip port=$port: $lastError")
      return 0
    }
    return try {
      server = ss
      localPort = ss.localPort
      steady = steadyServer != null
      running.set(true)
      pool.execute { acceptLoop(ss) }
      pool.execute { idleWatch() }
      localPort
    } catch (e: Throwable) {
      lastError = e.message ?: e.javaClass.simpleName
      0
    }
  }

  /** 这次是不是绑在固定口上。false 表示缓存跨启动不会复用。 */
  fun steady(): Boolean = steady

  /** 经中继走过的请求数与响应字节（只算真实转发的，不算本地缓存命中）。 */
  fun trafficText(): String {
    val bytes = responseBytes
    val mb = String.format(java.util.Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
    return GeneratedStrings.t("{count} 次请求 · {size}", mapOf("count" to requestCount.toString(), "size" to mb.toString()))
  }

  fun trafficRequests(): Int = requestCount

  fun resetTraffic() {
    requestCount = 0
    responseBytes = 0L
  }

  /** 端口，0 表示中继没起来。Rust 用它拼页面地址。 */
  @Volatile private var steady = false
  /** 换机器后的第一次导航要强制带 token（见 setTarget）。 */
  @Volatile private var tokenForced = false

  fun port(): Int = localPort

  /**
   * 换转发目标。Rust 每次状态刷新都会调一次，值没变就什么都不做
   * （否则每秒重建一次连接，比不换还糟）。
   *
   * 这里只落目标，不动正在跑的连接：调用点可能就是那些连接自己的线程
   *（首个请求同步取目标时就是这样），顺手关掉会把自己杀掉。
   * 要断就由调用方显式调 [dropConnections]。
   */
  fun setTarget(json: String): Boolean {
    val next = parse(json) ?: return false
    if (next == target) return false
    target = next
    resetTokenCookie()
    // 清 cookie 是异步的，紧接着那次导航很可能还带着上一台的旧凭据过去。
    // 于是「换机器后的第一次导航」强制补 ?token=，之后照常（有 cookie 就摘）。
    // 不能每次都强制：上游对带 token 的请求就是「种 cookie + 302 到干净地址」，
    // 每次都补等于把它的 302 顶回去，页面直接 ERR_TOO_MANY_REDIRECTS。
    tokenForced = true
    return true
  }

  /**
   * 换线时清掉回环口的凭据 cookie，让下一次请求重新走 `?token=` 那条路。
   *
   * 不能自己种：上游存的不是明文口令，是 `sha256(口令:sessionKey)`（lib/proxy.mjs 的
   * cookieFor）。把明文写进去，`authCheck` 一个都对不上，之后每个请求都算一次失败，
   * 页面停在登录页并很快被限流锁 60 秒。
   * 清掉之后第一个请求没有 cookie，中继补 `?token=`，上游自己种正确的 cookie 并 302
   * 到干净地址——那一跳只发生一次。
   */
  private fun resetTokenCookie() {
    val port = server?.localPort ?: return
    if (port <= 0) return
    try {
      android.webkit.CookieManager.getInstance()
        .setCookie("http://$ip:$port/", "$TOKEN_COOKIE=; Path=/; Max-Age=0")
    } catch (_: Throwable) {
    }
  }

  /**
   * 把正在跑的页面连接全关掉，逼它们按同源重连、自然走新线路。
   *
   * 换线后旧连接还挂在旧线路上：不关的话用户能看到半分钟的旧数据，
   * 甚至一条已经断了的线还在「流」。
   */
  fun dropConnections() {
    for (link in links.values.toList()) {
      closeBoth(link)
    }
    for (s in live.toList()) {
      try { s.close() } catch (_: Throwable) {}
    }
    for (up in liveUpstreams.toList()) {
      try { up.close() } catch (_: Throwable) {}
    }
    live.clear()
    liveUpstreams.clear()
  }

  /**
   * 换目标后断掉除 [except] 以外的连接。
   *
   * [except] 是刚写完导航响应的那条连接：它已切到新目标，页面还要复用。
   * 关掉刚 flush 的 socket 可能触发 RST、把响应字节一起丢掉，所以必须排除。
   */
  fun dropConnectionsExcept(except: java.net.Socket) {
    val keepUp = links[except]?.upstream
    for (link in links.values.toList()) {
      if (link.client === except) continue
      closeBoth(link)
    }
    for (s in live.toList()) {
      if (s === except) continue
      try { s.close() } catch (_: Throwable) {}
      live.remove(s)
    }
    for (up in liveUpstreams.toList()) {
      if (up === keepUp) continue
      try { up.close() } catch (_: Throwable) {}
      liveUpstreams.remove(up)
    }
  }

  /** 这条页面连接是否属于本实例。导航后的断连只应作用于拥有它的槽位。 */
  fun owns(client: java.net.Socket): Boolean = links.containsKey(client) || live.contains(client)

  /**
   * 两端一起关。
   *
   * 只关页面侧不够：`pipeBoth` 的下载线程阻塞在 `uin.read` 上，页面侧 socket
   * 关掉唤不醒它（它读的是上游），那条线程会带着上游连接一直挂着，下次换线
   * 又叠一条。关上游才会让 `read` 返回 -1 或抛异常，循环退出。
   */
  private fun closeBoth(link: Link) {
    if (link.closed) return
    link.closed = true
    val up = link.upstream
    link.upstream = null
    if (up != null) {
      liveUpstreams.remove(up)
      try { up.close() } catch (_: Throwable) {}
    }
    try { link.client.close() } catch (_: Throwable) {}
    live.remove(link.client)
    links.remove(link.client)
  }

  /** 空闲看门狗：一条连接太久没读到任何字节，就认为它已经断了。 */
  private fun idleWatch() {
    while (running.get()) {
      try { Thread.sleep(IDLE_TICK_MS) } catch (_: Throwable) { break }
      val now = nowMs()
      for (link in links.values.toList()) {
        val idle = now - link.lastReadAt
        if (idle > READ_TIMEOUT_MS) {
          lastError = "连接空闲 ${idle}ms，已断开"
          closeBoth(link)
        }
      }
    }
  }

  fun status(): String {
    val t = target
    val obj = JSONObject()
    obj.put("port", localPort)
    obj.put("line", t?.line ?: "")
    obj.put("error", lastError)
    return obj.toString()
  }

  fun stop() {
    running.set(false)
    try { server?.close() } catch (_: Throwable) {}
    server = null
    // LRU 淘汰实例时也要断净：只关页面侧唤不醒阻塞在上游 read 的线程，
    // 残留的上游连接和读线程会一直挂着。断连入口按 link 关双端并清掉 liveUpstreams。
    dropConnections()
  }

  /**
   * 当前转发目标。没有就同步问一次 Rust。
   *
   * 页面第一个请求可能比状态推送早到（导航发生在 active 落账的同一刻），
   * 这时不能直接回 503——那是白屏，页面不会自己重试。这里在后台线程同步取一次，
   * 取到就继续，取不到才认输。
   */
  private fun currentTarget(): Target? = target ?: refreshTarget()

  /**
   * 从壳里同步取一次转发目标。
   *
   * 只在「页面导航」这条路上强制刷新：换电脑时 Rust 先改 active 再导航，而 `pocket://status`
   * 是异步推到 Kotlin 的，导航往往先到——不刷新就会拿上一台电脑的目标去取页面，真机表现
   * 是「切电脑先卡几秒、然后跳回首页」。资源请求仍在导航之后，不必每条都问。
   */
  private fun refreshTarget(): Target? {
    // 从唯一权威取目标：shell.navState 带着 NavTarget 与由它派生的 lineRelay。
    // 早先读 shell.status 也可以，但那是「线路状态」事件，和导航权威是两份状态；
    // 权威收敛后统一走这里，导航首请求拿到的目标一定来自同一个 NavTarget。
    val raw = try {
      NativeShellBridge.callSync("shell.navState")
    } catch (_: Throwable) {
      return target
    }
    val relay = try {
      Json.parseObject(raw)?.optJSONObject("lineRelay")
    } catch (_: Throwable) {
      null
    } ?: return target
    setTarget(relay.toString())
    return target
  }

  private fun parse(json: String): Target? = try {
    val o = JSONObject(json)
    val host = o.optString("host", "")
    val port = o.optInt("port", 0)
    if (host.isEmpty() || port <= 0) {
      null
    } else {
      Target(
        line = o.optString("line", ""),
        mode = o.optString("mode", "direct"),
        host = host,
        port = port,
        tls = o.optBoolean("tls", false),
        hostHeader = o.optString("hostHeader", host),
        token = o.optString("token", ""),
        machine = o.optString("machine", o.optString("hostHeader", host)),
        tailcatUrl = o.optString("tailcatUrl", ""),
      )
    }
  } catch (_: Throwable) {
    null
  }

  private fun acceptLoop(ss: ServerSocket) {
    while (running.get()) {
      val socket = try { ss.accept() } catch (_: Throwable) { break }
      val link = Link(socket)
      live.add(socket)
      links[socket] = link
      pool.execute { serve(link) }
    }
  }

  // ── 一条页面连接 ────────────────────────────────────────────────────────

  /**
   * 记一条页面导航到应用内日志（诊断面板可见）。
   *
   * 用户报「卡在某个页面」时，必须能看到页面到底请求了哪条地址、回来什么状态码、
   * 以及代理有没有回握手过渡页——没有这三样就只能靠猜。
   */
  private fun note(message: String) = LineRelay.note(message)

  /** WARN 通道的转发。start() 里绑口失败要靠它写日志，类内调用不能直接够到 object。 */
  private fun noteWarn(message: String) = LineRelay.noteWarn(message)

  /**
   * 写进日志的请求地址：只留 pathname，query 整条丢掉。
   *
   * `req.path` 是原始 request-target。没有凭据 cookie 时 [withToken] 会把 `token=<PIN>`
   * 拼进 query，整条写进 pocket-log.txt 就是把设备访问密码明文落盘。
   * 诊断只需要知道页面请求了哪个路径，query 没有增量信息。
   */
  private fun logPath(path: String): String {
    return path.substringBefore('?')
  }

  /** 只记页面级导航：静态资源与 API 不记，否则一个首屏就是几十行。 */
  private fun isNav(head: Head): Boolean {
    if (head.method != "GET") return false
    // 原生聊天页的数据端点不是页面导航。HttpURLConnection 不设 sec-fetch-dest，
    // 路径又没有扩展名，会被下面的兜底判成导航：每条 stats/queue/history 都触发
    // refreshTarget（同步 navState + settings.json 磁盘读 + 锁），每 2.5s 一拍。
    // 这里在兜底之前直接排除，目标仍由 currentTarget() 从 applyNav 推送的缓存取。
    if (head.path.startsWith("/__dsh-pocket/native/")) return false
    if (head.path.startsWith("/plugins/")) return false
    val dest = head.header("sec-fetch-dest")
    if (dest != null) return dest == "document"
    val p = head.path.substringBefore('?')
    return !p.contains('.') && !p.startsWith("/api") && !p.startsWith("/dsh-pocket")
  }

  private fun serve(link: Link) {
    val client = link.client
    var up: Upstream? = null
    try {
      client.tcpNoDelay = true
      val cin = BufferedInputStream(client.getInputStream())
      val cout = client.getOutputStream()
      var uin: BufferedInputStream? = null
      var uout: OutputStream? = null
      var upTarget: Target? = null

      while (running.get()) {
        val rawHead = readHead(cin)
        if (rawHead.isNullOrEmpty()) break
        val req = Head(rawHead)
        requestCount += 1
        val nav = isNav(req)
        // 导航类请求一律现问一次目标：换电脑时导航比状态推送先到，用旧目标会把上一台
        // 电脑的页面取回来，再被下一次状态推送到断掉，用户看到的就是「卡几秒、跳首页」。
        val t = if (nav) refreshTarget() else currentTarget()
        if (t == null) {
          if (nav) note("[nav] 线路尚未就绪 ${logPath(req.path)}")
          fallback(cout, GeneratedStrings.t("线路尚未就绪"))
          break
        }
        if (nav) note("[nav] → http://$ip:$port${logPath(req.path)} 经 ${t.line} ${t.host}:${t.port}")
        // 目标变了（换线）：旧上游整条扔掉，用新线路重开。
        if (up != null && upTarget != t) {
          liveUpstreams.remove(up)
          up?.close()
          link.upstream = null
          up = null
          uin = null
          uout = null
        }
        // 这里曾经在每次导航时把别的连接统统关掉（closeOthers），本意是
        // 「旧页面的 SSE/WS 早点断」。实际后果是：Chrome 会预先开好一条空闲连接，
        // 过渡页的 meta refresh 正好复用它，而我们在它复用之前把那条连接关了——
        // 页面拿到零字节，报 net::ERR_EMPTY_RESPONSE，任何会话都打不开。
        // 旧页面自己的连接会随导航销毁，不需要我们代为关闭。
        if (up == null || uin == null || uout == null) {
          val fresh = connect(t)
          if (fresh == null) {
            if (nav) note("[nav] 线路连不上 ${logPath(req.path)}")
            fallback(cout, GeneratedStrings.t("线路连不上"))
            break
          }
          up = fresh
          upTarget = t
          link.upstream = fresh
          liveUpstreams.add(fresh)
          uin = BufferedInputStream(fresh.input)
          uout = fresh.output
        }
        // 插件包命中本地缓存：字节直接从磁盘写给页面，这条请求连上游都不开。
        val cached = PluginCache.wants(req.method, req.path)
        if (cached) {
          val hit = PluginCache.serve(t.machine, req.path, cout)
          // 打出来，因为「页面说插件包加载失败」时唯一能分辨的是：我们到底回了字节没有。
          // 命中却仍失败 → 问题在页面侧；未命中 → 问题在取包那一段。
          note("cache ${if (hit == PluginCache.Hit.MISS) "miss" else "hit"} ${if (hit == PluginCache.Hit.MISS) 0 else PluginCache.lastServedBytes()}B ${shortPath(req.path)}")
          if (hit != PluginCache.Hit.MISS) {
            cout.flush()
            link.lastReadAt = nowMs()
            continue
          }
        }
        uout.write(rewriteRequest(req, t, nav).toByteArray(Charsets.ISO_8859_1))
        uout.flush()
        if (!copyBody(cin, uout, req, response = false)) break

        val rawResp = readHead(uin) ?: break
        link.lastReadAt = nowMs()
        val resp = Head(rawResp)
        if (resp.start.isEmpty()) break
        if (nav) {
          val hs = resp.header("x-dsh-pocket-handshake")?.let { " handshake=$it" }.orEmpty()
          note("[nav] ← ${resp.status}${hs} ${logPath(req.path)}")
          // 中转通了但电脑端没开公网访问：这条线当场判死，不等看门狗下一轮（真机实测 12 秒）。
          if (resp.status == 503) synchronized(navFailLock) {
            val now = nowMs()
            if (now - lastNavFailAtMs > NAV_FAIL_DEDUPE_MS) {
              lastNavFailAtMs = now
              NativeShellBridge.submit("shell.lineFailed", JSONObject()
                .put("machine", t.machine)
                .put("line", t.line)
                .put("status", 503).toString())
            }
          }
        }
        cout.write(rewriteResponse(resp, t).toByteArray(Charsets.ISO_8859_1))
        cout.flush()
        if (resp.status == 101) {
          // 升级成功之后是裸字节流（WebSocket），再按 HTTP 解析就会把它撕碎。
          pipeBoth(link, cin, cout, uin, uout)
          break
        }
        // 插件包没命中：转发的同时捞一份完整 body，读完再落盘。异常大的响应不进内存。
        val sink = if (cached && resp.status == 200) BodySink(PluginCache.MAX_ENTRY_BYTES) else null
        // 响应体走一层计数流：进度层要能看到「这几秒到底传了多少字节」。
        // 顺手续空闲时刻：SSE 这类长响应只有「服务端往下写」这一个方向的活动，
        // 页面侧没有新请求头可读。只看 lastReadAt 会把活的流判成空闲，45 秒断一次。
        if (!copyBody(uin, CountingOut(cout) { n -> responseBytes += n; link.lastReadAt = nowMs() }, resp, response = true, sink = sink)) break
        if (sink != null && !sink.overflow) {
          PluginCache.store(t.machine, req.path, resp.start, resp.lines.drop(1), sink.bytes())
        }
        cout.flush()
        // 目标切换登记的待断连接，只在导航响应写完后再断。断早了 Chrome 预开的
        // 空闲连接会拿到零字节，页面报 net::ERR_EMPTY_RESPONSE。
        LineRelay.maybeFlushDropAfterNav(nav, client)
        if (!keepAlive(req, resp)) break
      }
    } catch (_: Throwable) {
      // 页面断开、换线时被关、上游失败：都是常态，不记日志刷屏。
    } finally {
      if (up != null) liveUpstreams.remove(up)
      up?.close()
      link.upstream = null
      live.remove(client)
      links.remove(client)
      try { client.close() } catch (_: Throwable) {}
    }
  }

  private fun pipeBoth(
    link: Link,
    cin: InputStream,
    cout: OutputStream,
    uin: InputStream,
    uout: OutputStream,
  ) {
    val client = link.client
    val upTask = pool.submit {
      try {
        val buf = ByteArray(BUF)
        while (true) {
          val n = cin.read(buf)
          if (n < 0) break
          link.lastReadAt = nowMs()
          uout.write(buf, 0, n)
          uout.flush()
        }
      } catch (_: Throwable) {
      } finally {
        try { client.shutdownOutput() } catch (_: Throwable) {}
      }
    }
    try {
      val buf = ByteArray(BUF)
      while (true) {
        val n = uin.read(buf)
        if (n < 0) break
        // 每收到一段就记一次：SSE 心跳一到就续命，真断了才让看门狗动手。
        link.lastReadAt = nowMs()
        cout.write(buf, 0, n)
        cout.flush()
      }
    } catch (_: Throwable) {
    } finally {
      upTask.cancel(true)
    }
  }

  // ── 上游 ────────────────────────────────────────────────────────────────

  /** 上游连接：直连的 socket 与隧道连接都收成这一层，后面的读写就一种写法。 */
  private abstract class Upstream {
    abstract val input: InputStream
    abstract val output: OutputStream
    abstract fun close()
  }
  private class TunnelUpstream(private val conn: TailcatConnection) : Upstream() {
    override val input: InputStream = TunnelInput(conn)
    override val output: OutputStream = TunnelOutput(conn)
    override fun close() {
      try { conn.close() } catch (_: Throwable) {}
    }
  }

  private class SocketUpstream(private val sock: Socket) : Upstream() {
    override val input: InputStream = sock.getInputStream()
    override val output: OutputStream = sock.getOutputStream()
    override fun close() {
      try { sock.close() } catch (_: Throwable) {}
    }
  }

  private fun connect(t: Target): Upstream? = try {
    if (t.mode == "tailcat") {
      val conn = TailcatBridge.dialTunnel(t.tailcatUrl)
      if (conn == null) {
        lastError = "隧道未连上"
        null
      } else {
        TunnelUpstream(conn)
      }
    } else {
      val raw = Socket()
      raw.tcpNoDelay = true
      raw.connect(InetSocketAddress(t.host, t.port), CONNECT_TIMEOUT_MS)
      // 直连的上游自己会超时（隧道连接没有这个 API，靠看门狗兜）。
      raw.soTimeout = READ_TIMEOUT_MS.toInt()
      val sock: Socket = if (t.tls) wrapTls(raw, t) else raw
      SocketUpstream(sock)
    }
  } catch (e: Throwable) {
    lastError = e.message ?: e.javaClass.simpleName
    null
  }

  /** TLS 终结：页面那一段只能是 http（回环口装不上受信证书），加密只到上游这一段。 */
  private fun wrapTls(raw: Socket, t: Target): Socket {
    val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
    val ssl = factory.createSocket(raw, t.host, t.port, true) as SSLSocket
    // 不校验主机名就等于给中间人开门；中转用的是真证书，能校验就该校验。
    val params = ssl.sslParameters
    params.endpointIdentificationAlgorithm = "HTTPS"
    ssl.sslParameters = params
    ssl.startHandshake()
    return ssl
  }

  private class TunnelInput(private val conn: TailcatConnection) : InputStream() {
    override fun read(): Int {
      val one = ByteArray(1)
      return if (conn.read(one, 0, 1, 0) <= 0) -1 else one[0].toInt() and 0xff
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int = conn.read(b, off, len, 0)
  }

  private class TunnelOutput(private val conn: TailcatConnection) : OutputStream() {
    override fun write(b: Int) {
      write(byteArrayOf(b.toByte()), 0, 1)
    }

    override fun write(b: ByteArray, off: Int, len: Int) {
      conn.write(b, off, len)
    }

    override fun flush() {}
  }

  // ── HTTP 头与分帧 ───────────────────────────────────────────────────────

  private class Head(raw: String) {
    val lines: List<String> = raw.split("\r\n")
    val start: String = lines.firstOrNull().orEmpty()

    private val pairs: List<Pair<String, String>> = lines.drop(1).filter { it.isNotEmpty() }.mapNotNull { line ->
      val i = line.indexOf(':')
      if (i <= 0) null else line.substring(0, i).trim().lowercase() to line.substring(i + 1).trim()
    }

    fun header(name: String): String? = pairs.firstOrNull { it.first == name.lowercase() }?.second

    val isChunked: Boolean
      get() = header("transfer-encoding")?.lowercase()?.contains("chunked") == true

    val contentLength: Int
      get() = header("content-length")?.toIntOrNull() ?: -1

    val status: Int
      get() = start.split(' ').getOrNull(1)?.toIntOrNull() ?: 0

    val method: String
      get() = start.substringBefore(' ')

    val path: String
      get() = start.split(' ').getOrNull(1) ?: "/"
  }

  /** 读到空行为止（含空行）。对端提前关就返回 null。 */
  private fun readHead(input: InputStream): String? {
    val sb = StringBuilder()
    var state = 0
    while (true) {
      val b = input.read()
      if (b < 0) return if (sb.isEmpty()) null else sb.toString()
      sb.append(b.toChar())
      state = when {
        (state == 0 || state == 2) && b == 13 -> state + 1
        (state == 1 || state == 3) && b == 10 -> state + 1
        else -> if (b == 13) 1 else 0
      }
      if (state == 4) return sb.substring(0, sb.length - 2)
      if (sb.length > HEAD_MAX) return sb.toString()
    }
  }

  private fun readLine(input: InputStream): String? {
    val sb = StringBuilder()
    var last = -1
    while (true) {
      val b = input.read()
      if (b < 0) return if (sb.isEmpty()) null else sb.toString()
      if (last == 13 && b == 10) return sb.substring(0, sb.length - 1)
      sb.append(b.toChar())
      last = b
      if (sb.length > HEAD_MAX) return sb.toString()
    }
  }

  /**
   * 按分帧规则搬 body。
   *
   * 三种情况：有 `Content-Length` 就搬那么多；`Transfer-Encoding: chunked` 就按块搬；
   * 两个都没有时，请求没有 body、响应是「连到关」——后者搬完这条连接就作废。
   */
  private fun copyBody(
    input: InputStream,
    out: OutputStream,
    head: Head,
    response: Boolean,
    sink: BodySink? = null,
  ): Boolean {
    if (head.isChunked) return copyChunked(input, out, sink)
    val len = head.contentLength
    if (len >= 0) return copyN(input, out, len, sink)
    if (!response) return true
    if (head.status == 204 || head.status == 304 || head.status / 100 == 1) return true
    val buf = ByteArray(BUF)
    while (true) {
      val n = input.read(buf)
      if (n < 0) return true
      out.write(buf, 0, n)
      sink?.write(buf, 0, n)
      out.flush()
    }
  }

  private fun copyN(input: InputStream, out: OutputStream, count: Int, sink: BodySink? = null): Boolean {
    var left = count
    val buf = ByteArray(BUF)
    while (left > 0) {
      val n = input.read(buf, 0, minOf(buf.size, left))
      if (n < 0) return false
      out.write(buf, 0, n)
      sink?.write(buf, 0, n)
      out.flush()
      left -= n
    }
    return true
  }

  private fun copyChunked(input: InputStream, out: OutputStream, sink: BodySink? = null): Boolean {
    while (true) {
      val line = readLine(input) ?: return false
      out.write((line + "\r\n").toByteArray(Charsets.ISO_8859_1))
      out.flush()
      val size = line.substringBefore(';').trim().toIntOrNull(16) ?: return false
      if (size == 0) {
        // 末尾可能有 trailer，读到空行为止
        while (true) {
          val tail = readLine(input) ?: return false
          out.write((tail + "\r\n").toByteArray(Charsets.ISO_8859_1))
          out.flush()
          if (tail.isEmpty()) return true
        }
      }
      if (!copyN(input, out, size, sink)) return false
      // 每块数据后面跟着自己的 CRLF
      val gap = readLine(input) ?: return false
      out.write((gap + "\r\n").toByteArray(Charsets.ISO_8859_1))
      out.flush()
    }
  }

  /**
   * 转发途中旁路一份完整 body，用来落盘进插件缓存。
   *
   * 超过上限就丢弃并置 overflow——宁可这次不缓存，也不能为了缓存把几百 MB 搬进内存。
   */
  /** 把写出去的字节记到 [responseBytes]，其余照常透传。 */
  private class CountingOut(
    private val inner: OutputStream,
    private val onCount: (Int) -> Unit,
  ) : OutputStream() {
    override fun write(b: Int) {
      inner.write(b)
      onCount(1)
    }

    override fun write(b: ByteArray, off: Int, len: Int) {
      inner.write(b, off, len)
      onCount(len)
    }

    override fun flush() {
      inner.flush()
    }
  }

  private class BodySink(private val cap: Int) {
    private val out = java.io.ByteArrayOutputStream()

    @Volatile
    var overflow = false
      private set

    fun write(buf: ByteArray, off: Int, len: Int) {
      if (overflow) return
      if (out.size() + len > cap) {
        overflow = true
        return
      }
      out.write(buf, off, len)
    }

    fun bytes(): ByteArray = out.toByteArray()
  }

  private fun keepAlive(req: Head, resp: Head): Boolean {
    if (resp.header("connection")?.lowercase()?.contains("close") == true) return false
    if (req.header("connection")?.lowercase()?.contains("close") == true) return false
    // 既没长度也没分块：只能读到对端关，那就没法在这个连接上再发下一个请求。
    if (!resp.isChunked && resp.contentLength < 0 && resp.status != 204 && resp.status != 304 && resp.status / 100 != 1) {
      return false
    }
    return true
  }

  /**
   * 请求头改写：Host 换成上游的、连接保持、token 换成当前线路的。
   *
   * token 换掉是因为换线后旧 cookie 已经作废；页面里那些请求还带着旧地址上的
   * 查询串，不换的话换线后一片 401，看起来像「换线把登录弄丢了」。
   */
  private fun rewriteRequest(head: Head, t: Target, nav: Boolean = false): String {
    val sb = StringBuilder()
    val cookie = head.header("cookie") ?: ""
    val force = nav && tokenForced
    if (force) tokenForced = false
    // 导航是换机器的入口：cookie 按域名存、不按端口存，两台电脑共用
    // http://127.0.0.1:<端口> 这一个源。上一台留下的 dsh_pocket_token 会让本机的
    // 代理认不出我们，而 withToken 看到 cookie 就把 ?token= 摘掉，结果跳到
    // 「请输入访问密码」。所以导航这一拍扔掉旧凭据，强制带上当前这台的 pin。
    sb.append(head.method).append(' ')
      .append(withToken(head.path, t.token, hasCookie = !force && cookie.contains("$TOKEN_COOKIE=")))
      .append(" HTTP/1.1\r\n")
    var sawHost = false
    for (line in head.lines.drop(1)) {
      if (line.isEmpty()) continue
      val name = line.substringBefore(':').trim().lowercase()
      when (name) {
        "host" -> {
          sb.append("Host: ").append(t.hostHeader).append("\r\n")
          sawHost = true
        }
        // 浏览器给代理用的头，上游不认；透传有时还会让上游以为是隧道请求。
        "proxy-connection" -> {}
        // 导航要换掉上一台电脑的登录凭据，别的 cookie 照旧。
        "cookie" ->
          if (force) {
            val kept = dropPocketCookie(line.substringAfter(':').trim())
            if (kept.isNotEmpty()) sb.append("Cookie: ").append(kept).append("\r\n")
          } else {
            sb.append(line).append("\r\n")
          }
        // WebSocket / SSE 升级请求必须原样保留：改写成 keep-alive 上游就不做协议升级，
        // 浏览器等不到 101，页面停在「正在加载工作区」、会话也开不了。
        "connection" ->
          if (line.contains("upgrade", ignoreCase = true)) sb.append(line).append("\r\n")
          else sb.append("Connection: keep-alive\r\n")
        else -> sb.append(line).append("\r\n")
      }
    }
    if (!sawHost) sb.append("Host: ").append(t.hostHeader).append("\r\n")
    sb.append("\r\n")
    return sb.toString()
  }

  /** 去掉 pocket 自己的登录 cookie，其余原样保留。 */
  private fun dropPocketCookie(value: String): String {
    return value.split(';')
      .map { it.trim() }
      .filter { it.isNotEmpty() && !it.startsWith("$TOKEN_COOKIE=") }
      .joinToString("; ")
  }

  /**
   * 响应头改写：只动绝对跳转地址。
   *
   * 上游把自己写成 `https://<自己>/?token=…` 时，浏览器会离开回环口——一离开，
   * 页面就重新绑死在当前线路上，换网又得重载。改回相对路径就留在原地。
   */
  private fun rewriteResponse(head: Head, t: Target): String {
    val sb = StringBuilder()
    sb.append(head.start).append("\r\n")
    for (line in head.lines.drop(1)) {
      if (line.isEmpty()) continue
      val name = line.substringBefore(':').trim().lowercase()
      if (name == "location") {
        sb.append("Location: ").append(relativize(line.substringAfter(':').trim(), t)).append("\r\n")
      } else if (name == "set-cookie") {
        sb.append("Set-Cookie: ").append(relaxCookie(line.substringAfter(':').trim())).append("\r\n")
      } else {
        sb.append(line).append("\r\n")
      }
    }
    sb.append("\r\n")
    return sb.toString()
  }

  /**
   * 回环口是 http，`Secure` 的 cookie 会被 WebView 直接丢掉。
   *
   * 上游（dsh web 与插件代理）都以为自己在 https 后面，下发
   * `dsh_pocket_token=…; Secure`。这个标记在 http 源上等于「别存」，
   * 于是每个请求都缺凭据、每次都重新握手，页面就停在「正在进入…」，
   * 后续资源也因未认证拿到错误页（表现是 Failed to load plugins）。
   * `Domain` 同理要摘：回环口就是自己的源，带域反而可能对不上。
   */
  private fun relaxCookie(value: String): String {
    val kept = value.split(';').map { it.trim() }.filter { it.isNotEmpty() }.filterNot { part ->
      val lower = part.lowercase()
      lower == "secure" || lower.startsWith("domain=")
    }
    return kept.joinToString("; ")
  }

  private fun relativize(value: String, t: Target): String {
    val marker = "://" + t.hostHeader
    val at = value.indexOf(marker)
    if (at < 0) return value
    val rest = value.substring(at + marker.length)
    return if (rest.startsWith("/")) rest else "/$rest"
  }

  /**
   * 只在还没有凭据 cookie 时才把 `?token=` 补进地址。
   *
   * 上游对带 token 的请求是「种 cookie + 302 到干净地址」。我们每个请求都补 token，
   * 那个 302 就永远收敛不了——页面直接 ERR_TOO_MANY_REDIRECTS。
   * cookie 已经在身上时把 token 摘掉：地址干净，上游不再跳。
   */
  private fun withToken(path: String, token: String, hasCookie: Boolean): String {
    val q = path.indexOf('?')
    val base = if (q >= 0) path.substring(0, q) else path
    // `token=` 由这里按当前线路补；`dsh-pocket-nav=` 是给我们自己看的导航标记
    // （强迫 WebView 重新取文档），上游不认识它，留着只会让上游当成另一种请求。
    val kept = if (q >= 0) {
      path.substring(q + 1).split('&').filter {
        it.isNotEmpty() && !it.startsWith("token=") && !it.startsWith("$NAV_BUST_PARAM=")
      }
    } else {
      emptyList()
    }
    // 第二跳（dsh-pocket-hop）要重新种 cookie，必须把 PIN 带回去：代理那边靠它
    // 在同一个源里再发一次 Set-Cookie。这里跟着 cookie 一起摘掉的话，第二跳就变成
    // 「没有 PIN、也没有新 cookie」的空转，页面会停在过渡页反复刷新。
    val hop = kept.any { it.startsWith("$HANDSHAKE_HOP_PARAM=") }
    if ((hasCookie && !hop) || token.isEmpty()) {
      return if (kept.isEmpty()) base else base + "?" + kept.joinToString("&")
    }
    return base + "?" + (kept + "token=$token").joinToString("&")
  }

  /** 目标还没有/连不上时回一个干脆的 503，让页面显示真实原因而不是一直转圈。 */
  /** 日志里的短路径：路径压到 44 字符，带一小段 rev，够对上缓存条目。 */
  private fun shortPath(path: String): String {
    val base = path.substringBefore('?')
    val rev = path.substringAfter("rev=", "").take(12)
    return if (rev.isEmpty()) base.take(60) else "${base.take(44)} rev=$rev"
  }

  private fun fallback(out: OutputStream, reason: String) {
    val body = reason.toByteArray(Charsets.UTF_8)
    val head = StringBuilder()
      .append("HTTP/1.1 503 Service Unavailable\r\n")
      .append("Content-Type: text/plain; charset=utf-8\r\n")
      .append("Content-Length: ").append(body.size).append("\r\n")
      .append("Connection: close\r\n\r\n")
      .toString()
    try {
      out.write(head.toByteArray(Charsets.ISO_8859_1))
      out.write(body)
      out.flush()
    } catch (_: Throwable) {
    }
  }
}

/**
 * 中继槽位门面。
 *
 * 单机历史路径只用 A 槽；常驻多 WebView 时按机器分 A/B。所有老调用点走
 * 默认 A，因此这里对它们完全兼容；新增的多机逻辑用 [forMachine] 取实例。
 */
object LineRelay {
  private val instances = java.util.concurrent.ConcurrentHashMap<String, RelayInstance>()
  private val lock = Any()

  /**
   * 日志兜底遮罩：消息里出现 `token=<PIN>` 一律打成 `token=***`。
   *
   * 调用点已经只记 pathname（见 [RelayInstance.logPath]），这里再兜一次：以后谁往
   * 日志里拼了整条地址，也不会把设备访问密码写进 pocket-log.txt。
   */
  private val TOKEN_IN_LOG = Regex("""token=[^&\s"]*""")

  private fun redactForLog(message: String): String = message.replace(TOKEN_IN_LOG, "token=***")

  /**
   * 记一条日志到应用内日志（诊断面板可见）。
   *
   * 真机排障只有这一条可见通道：页面卡住、渲染进程被回收、注入失败，都要留下痕迹，
   * 否则只能靠猜。桥没装好时静默丢弃，绝不因为写日志把 App 带走。
   */
  fun note(message: String) {
    try {
      val text = redactForLog(message).replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ")
      NativeShellBridge.submit("shell.logWrite", "{\"level\":\"info\",\"message\":\"$text\"}")
    } catch (_: Throwable) {
    }
  }

  /**
   * 记一条 WARN：业务路径失败但被兜底接住时用，避免线上失败无声。
   *
   * 与 [note] 同理，桥没装好时静默丢弃——日志写入自身不许把 App 带走。
   */
  fun noteWarn(message: String) {
    try {
      val text = redactForLog(message).replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ")
      NativeShellBridge.submit("shell.logWrite", "{\"level\":\"warn\",\"message\":\"$text\"}")
    } catch (_: Throwable) {
    }
  }

  /** 机器 → 槽位映射，由 NativeShell 在 WebView 建/淘汰后登记。 */
  private val slotOfMachine = java.util.concurrent.ConcurrentHashMap<String, Int>()

  /** 默认的 A 槽实例（单机历史路径）。 */
  private val defaultInstance: RelayInstance by lazy { RelayInstance(RELAY_IP_A, RELAY_PORT_A) }

  /**
   * 目标切换后待断的标记。
   *
   * nav 事件与首个导航请求并发：立刻 dropConnectionsAll 会关掉 Chrome 预开的连接，
   * 过渡页拿到零字节，页面报 net::ERR_EMPTY_RESPONSE。这里只登记，真正断连点在
   * serve() 写完导航响应之后；一直没导航则由定时器兜底。
   */
  private val dropAfterNavPending = java.util.concurrent.atomic.AtomicBoolean(false)
  private val dropFallbackExecutor = Executors.newSingleThreadScheduledExecutor { r ->
    Thread(r, "relay-drop-fallback").apply { isDaemon = true }
  }

  /** 目标变了：登记一次延后断连，等首个导航响应写完再断。 */
  fun scheduleDropAfterNav() {
    if (!dropAfterNavPending.compareAndSet(false, true)) return
    note("[nav] 登记延后断连，等首个导航响应写完")
    dropFallbackExecutor.schedule({
      if (dropAfterNavPending.compareAndSet(true, false)) {
        note("[nav] 无导航到达，兜底断连")
        dropConnectionsAll()
      }
    }, DROP_FALLBACK_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
  }

  /**
   * serve() 写完导航响应后调用。只有导航请求的响应能消费待断标记。
   *
   * 当前这条导航连接不关：它刚拿到新目标的响应，页面还要复用它做下一步（过渡页刷新）。
   * 只断其它连接（旧线路的 SSE/WS）。断连发生在响应 flush 之后，页面不会再拿到零字节；
   * 关掉刚 flush 的 socket 还可能触发 RST 把响应字节一起丢掉，所以必须排除当前连接。
   */
  fun maybeFlushDropAfterNav(nav: Boolean, currentClient: java.net.Socket) {
    if (!nav) return
    if (!dropAfterNavPending.compareAndSet(true, false)) return
    note("[nav] 首个导航响应写完，断开旧连接")
    dropAfterNavOnOwner(currentClient)
  }

  /**
   * 只断拥有这条导航连接的中继实例。
   *
   * B 槽导航时默认 A 实例并没有这条连接；在它身上 dropConnectionsExcept 排除项落空，
   * 会把 A 槽的 SSE/WS 与上游全关掉。
   */
  private fun dropAfterNavOnOwner(currentClient: java.net.Socket) {
    val owner = (listOf(defaultInstance) + instances.values).firstOrNull { it.owns(currentClient) }
      ?: return
    owner.dropConnectionsExcept(currentClient)
  }

  fun forMachine(machine: String): RelayInstance {
    // A 槽就是历史单机那条中继：必须复用同一实例，否则两个实例抢绑同一固定端口。
    if (slotOfMachine[machine] != 1) return defaultInstance
    return synchronized(lock) {
      instances.computeIfAbsent(machine) { RelayInstance(RELAY_IP_B, RELAY_PORT_B) }
    }
  }

  /** 换网时把所有实例的连接都断掉：两台常驻页的 SSE 都可能卡在旧链路的 read 上。 */
  fun dropConnectionsAll() {
    defaultInstance.dropConnections()
    instances.values.forEach { it.dropConnections() }
  }

  /** 默认实例：单机历史路径与顶栏速率用。 */
  private fun current(): RelayInstance = defaultInstance

  /** 登记一台机器占哪个槽位（0=A，1=B），建/淘汰 WebView 时调。 */
  fun assignSlot(machine: String, slot: Int) {
    slotOfMachine[machine] = slot
  }

  /** 撤掉一台机器的槽位分配（LRU 淘汰时调），并关掉它的中继。 */
  fun release(machine: String) {
    val slot = slotOfMachine.remove(machine)
    if (slot == 1) {
      instances.remove(machine)?.stop()
    }
    // A 槽是共享的默认实例，不随单台机器淘汰而关闭。
  }

  // ── 兼容旧调用：全部转发到默认 A 槽 ──────────────────────────────────
  fun start(): Int = current().start()
  fun port(): Int = current().port()
  fun errorText(): String = current().errorText()
  fun steady(): Boolean = current().steady()
  fun setTarget(json: String): Boolean = current().setTarget(json)
  fun hasTarget(): Boolean = current().hasTarget()
  fun dropConnections() = current().dropConnections()
  fun trafficText(): String = current().trafficText()
  fun trafficRequests(): Int = current().trafficRequests()
  fun resetTraffic() = current().resetTraffic()
  fun bytesPerSecond(): Long = current().bytesPerSecond()
  fun status(): String = current().status()
  fun stop() = current().stop()
}
