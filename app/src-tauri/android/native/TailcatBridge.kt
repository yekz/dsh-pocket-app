package com.yekz.dshpocket.native

import io.tailcat.ConnectionPath
import io.tailcat.NodePrivateKey
import io.tailcat.StartupTrace
import io.tailcat.TailcatAddress
import io.tailcat.TailcatClient
import io.tailcat.TailcatConnection
import org.json.JSONObject
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 直连隧道（tailcat）的 App 端。
 *
 * 一台手机可能同时给多台电脑各开一条隧道。每条隧道在手机上各占一个回环端口：
 * 本机连 `127.0.0.1:<localPort>` 就等于连到对应电脑的代理。Rust 按地址把回环口
 * 归给正确的电脑，不会再出现两台电脑共用一条隧道、会话串台。
 *
 * 只监听 127.0.0.1：手机上的别的 App 连不上，隧道入口不对外。
 */
object TailcatBridge {

  /** 与电脑端助手一致：隧道内固定端口。 */
  const val TUNNEL_PORT = 48941

  /** 一条电脑隧道的全部运行态。 */
  private class Tunnel(val address: String) {
    var client: TailcatClient? = null
    var server: ServerSocket? = null
    var localPort: Int = 0
    var lastError: String = ""
    val running = AtomicBoolean(false)
  }

  private val lock = Any()
  /** key = 电脑的 tailcatUrl，一条隧道一台电脑。 */
  private val tunnels = LinkedHashMap<String, Tunnel>()

  // 持久化的设备私钥：nodekey 由它算出，跨重连稳定。电脑端白名单按这个 key 认设备，
  // 每次现生成会让白名单随重连失效，所以必须存住。手机一份私钥 → 可进多台电脑白名单。
  private var context: android.content.Context? = null
  private var cachedPrivateKey: NodePrivateKey? = null

  private val pump = Executors.newCachedThreadPool { r ->
    Thread(r, "tailcat-pipe").apply { isDaemon = true }
  }

  /** 由 Activity 注入 context，用于读写持久化私钥。必须在 connect/nodekey 前调。 */
  fun init(context: android.content.Context) {
    this.context = context.applicationContext
  }

  private fun prefs() = context?.getSharedPreferences("dshpocket_tailcat", android.content.Context.MODE_PRIVATE)

  /** 稳定的设备私钥：首次生成并落盘，之后复用同一份。失败时退回内存态（本次稳定）。 */
  private fun nodePrivateKey(): NodePrivateKey = synchronized(lock) {
    cachedPrivateKey?.let { return@synchronized it }
    val saved = prefs()?.getString("privateKey", null)
    val key = try {
      if (!saved.isNullOrEmpty()) NodePrivateKey(unhex(saved)) else NodePrivateKey.generate()
    } catch (_: Throwable) {
      NodePrivateKey.generate()
    }
    prefs()?.edit()?.putString("privateKey", hex(key.rawValue))?.apply()
    cachedPrivateKey = key
    key
  }

  /** 上报给电脑白名单的设备标识，格式 nodekey:<64hex>。 */
  fun nodekey(): String = nodePrivateKey().publicKey.toString()

  private fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }

  private fun unhex(text: String): ByteArray {
    require(text.length % 2 == 0 && text.length == 64) { "bad private key hex" }
    return ByteArray(text.length / 2) { i -> text.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
  }

  /** 现在走的路径：direct / relay / idle。面板与自动切换读它。 */
  private fun pathName(t: Tunnel): String = when (val p = t.client?.path) {
    is ConnectionPath.Direct -> "direct"
    is ConnectionPath.Relay -> "relay"
    null -> "idle"
  }

  private fun stateJson(t: Tunnel, error: String = t.lastError): String {
    val obj = JSONObject()
    obj.put("available", t.client != null)
    // 始终带地址：断连的隧道也要按地址上报（port=0），Rust 才能把那条线标成不通。
    obj.put("address", t.address)
    obj.put("port", t.localPort)
    obj.put("path", pathName(t))
    obj.put("error", error)
    return obj.toString()
  }

  /**
   * 连上一台电脑并开始接受本机连接。每台电脑各一条隧道，互不干扰。
   *
   * 失败不抛：把原因写进隧道的 error 返回，界面显示「直连不可用」而不是崩掉。
   * 已经在连同一台时不重建（重连由调用方显式先 [close]）。
   */
  fun connect(addressText: String, timeoutMs: Long = 30_000): String = synchronized(lock) {
    val want = addressText.trim()
    if (want.isEmpty()) return@synchronized emptyStateJson(GeneratedStrings.t("缺少 tc 地址"))
    val t = tunnels.getOrPut(want) { Tunnel(want) }
    if (t.client != null) return@synchronized stateJson(t)
    t.lastError = ""
    return try {
      val cfg = io.tailcat.ClientConfiguration(
        privateKey = nodePrivateKey(),
        connectTimeoutMillis = timeoutMs,
      )
      // 自己构造 trace 再走 connectTraced：TailcatClient.connect 内部固定传 null，
      // 走它就等于把 vendor 层埋好的 derpReady / wgEstablished / directValidated
      // 全部丢掉，超时只剩兜底的 timeout:connect-overall，定位不到卡在哪一层。
      val trace = StartupTrace()
      val c = try {
        TailcatClient.connectTraced(TailcatAddress.parse(want), cfg, trace)
      } finally {
        reportTrace(trace, timeoutMs)
      }
      val ss = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
      t.localPort = ss.localPort
      t.server = ss
      t.client = c
      t.running.set(true)
      t.lastError = ""
      pump.execute { acceptLoop(t, ss) }
      stateJson(t)
    } catch (e: Throwable) {
      t.lastError = e.message ?: e.javaClass.simpleName
      closeLocked(t)
      stateJson(t, error = t.lastError)
    }
  }

  private fun emptyStateJson(error: String): String {
    val obj = JSONObject()
    obj.put("available", false)
    obj.put("address", "")
    obj.put("port", 0)
    obj.put("path", "idle")
    obj.put("error", error)
    return obj.toString()
  }

  /**
   * 把这次连接的打点快照送进电脑侧日志。
   *
   * Kotlin 侧没有直写 native_log 的通道，只能经桥上报，由 Rust 落到同一份日志。
   * 上报失败不影响连接本身——打点是诊断用的，不能反过来把主流程搞挂。
   */
  private fun reportTrace(trace: StartupTrace, timeoutMs: Long) {
    try {
      val events = trace.snapshot()
      if (events.isEmpty()) return
      val parts = events.joinToString(" → ") { "${it.name}@${it.atMillis}ms" }
      val body = JSONObject()
        .put("budget", timeoutMs)
        .put("events", parts)
      NativeShellBridge.submit("shell.tailcatTrace", body.toString())
    } catch (_: Throwable) {
    }
  }

  /** 所有隧道的状态数组，上报给 Rust 按地址分发。 */
  fun statuses(): String = synchronized(lock) {
    val arr = org.json.JSONArray()
    for (t in tunnels.values) arr.put(stateJson(t))
    arr.toString()
  }

  /** 是否已有这条地址的隧道在连（供 bootstrap 去重）。 */
  fun isConnected(addressText: String): Boolean = synchronized(lock) {
    val want = addressText.trim()
    val t = tunnels[want]
    t != null && t.client != null
  }

  /** 取某台电脑当前状态；没有该隧道时返回未连接的空状态。 */
  fun statusFor(addressText: String): String = synchronized(lock) {
    val t = tunnels[addressText.trim()]
    if (t == null) emptyStateJson("") else stateJson(t)
  }

  /**
   * 给本机中继用：按电脑地址开一条进隧道的连接（落到那台电脑的代理）。
   * 隧道没连上就返回 null，中继回 503，页面显示「线路连不上」，不会串到别的电脑。
   */
  fun dialTunnel(addressText: String): TailcatConnection? {
    val t = synchronized(lock) { tunnels[addressText.trim()] }
    val c = t?.client ?: return null
    return try {
      c.dialTCP(TUNNEL_PORT)
    } catch (e: Throwable) {
      synchronized(lock) { t.lastError = e.message ?: e.javaClass.simpleName }
      null
    }
  }

  /** 关掉一条地址的隧道；不传地址则全关。 */
  fun close(addressText: String? = null): String = synchronized(lock) {
    if (addressText == null) {
      for (t in tunnels.values) closeLocked(t)
      tunnels.clear()
    } else {
      val key = addressText.trim()
      tunnels.remove(key)?.let { closeLocked(it) }
    }
    statuses()
  }

  private fun closeLocked(t: Tunnel) {
    t.running.set(false)
    try { t.server?.close() } catch (_: Throwable) {}
    t.server = null
    t.localPort = 0
    try { t.client?.close() } catch (_: Throwable) {}
    t.client = null
  }

  private fun acceptLoop(t: Tunnel, ss: ServerSocket) {
    while (t.running.get()) {
      val socket = try { ss.accept() } catch (_: Throwable) { break }
      val c = synchronized(lock) { t.client } ?: run { closeQuietly(socket); break }
      pump.execute { pipe(socket, c, t) }
    }
  }

  /**
   * 一条本机连接 ↔ 一条隧道连接，双向搬字节。
   *
   * 任何一头出错就两边都关：半开连接会让 Rust 侧一直等到读超时，
   * 表现为「请求卡 30 秒」，比直接失败更难查。
   */
  private fun pipe(socket: Socket, c: TailcatClient, t: Tunnel) {
    val conn = try {
      c.dialTCP(TUNNEL_PORT)
    } catch (e: Throwable) {
      synchronized(lock) { t.lastError = e.message ?: e.javaClass.simpleName }
      closeQuietly(socket)
      return
    }
    val up = pump.submit {
      try {
        val input = socket.getInputStream()
        val buf = ByteArray(16 * 1024)
        while (true) {
          val n = input.read(buf)
          if (n < 0) break
          conn.write(buf, 0, n)
        }
        try { conn.shutdownOutput() } catch (_: Throwable) {}
      } catch (_: Throwable) {
      } finally {
        closeQuietly(socket)
      }
    }
    try {
      val buf = ByteArray(16 * 1024)
      while (true) {
        val n = try { conn.read(buf, 0, buf.size, 0) } catch (_: Throwable) { -1 }
        if (n < 0) break
        socket.getOutputStream().write(buf, 0, n)
        socket.getOutputStream().flush()
      }
    } catch (_: Throwable) {
    } finally {
      try { conn.close() } catch (_: Throwable) {}
      closeQuietly(socket)
      up.cancel(true)
    }
  }

  private fun closeQuietly(socket: Socket) {
    try { socket.close() } catch (_: Throwable) {}
  }
}
