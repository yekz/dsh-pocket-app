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
 * 电脑端的助手在隧道里固定开一个端口（[TUNNEL_PORT]），落到电脑的代理上。
 * 这里把「隧道里的那个端口」映射成手机上的一个回环端口：本机 TCP 连
 * `127.0.0.1:<localPort>` 就等于连到电脑的代理。Rust 侧现有的 HTTP 客户端
 * （ureq）只需把 base URL 换成这个回环地址，别的都不用改——这也是选回环转发
 * 而不是在 Rust 里重写一套 HTTP 的原因。
 *
 * 只监听 127.0.0.1：手机上的别的 App 连不上，隧道入口不对外。
 */
object TailcatBridge {

  /** 与电脑端助手一致：隧道内固定端口。 */
  const val TUNNEL_PORT = 48941

  private val lock = Any()
  private var client: TailcatClient? = null
  private var address: String = ""
  private var server: ServerSocket? = null
  private var localPort: Int = 0
  private var lastError: String = ""
  private val running = AtomicBoolean(false)

  // 持久化的设备私钥：nodekey 由它算出，跨重连稳定。电脑端白名单按这个 key 认设备，
  // 每次现生成会让白名单随重连失效，所以必须存住。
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
  private fun pathName(): String = when (val p = client?.path) {
    is ConnectionPath.Direct -> "direct"
    is ConnectionPath.Relay -> "relay"
    null -> "idle"
  }

  /**
   * 连上一台电脑并开始接受本机连接。
   *
   * 失败不抛：把原因写进 `error` 返回，界面显示「直连不可用」而不是崩掉。
   * 已经在连同一台时不重建（重连由调用方显式先 [close]）。
   */
  fun connect(addressText: String, timeoutMs: Long = 30_000): String = synchronized(lock) {
    val want = addressText.trim()
    if (want.isEmpty()) return@synchronized stateJson(error = "缺少 tc 地址")
    if (client != null && address == want) return@synchronized stateJson()
    closeLocked()
    address = want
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
      localPort = ss.localPort
      server = ss
      client = c
      running.set(true)
      lastError = ""
      pump.execute { acceptLoop(ss) }
      stateJson()
    } catch (e: Throwable) {
      lastError = e.message ?: e.javaClass.simpleName
      closeLocked()
      stateJson(error = lastError)
    }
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

  fun status(): String = synchronized(lock) { stateJson() }

  /**
   * 给本机中继用：开一条进隧道的连接（落到电脑侧代理）。
   *
   * 与 [connect] 里那条回环转发不同，这里不自己起监听口——中继已经是页面唯一的入口，
   * 它按线路决定是直连上游还是经这条隧道拨。隧道没连上就返回 null，中继回 503，
   * 页面显示「线路连不上」，不会静默把请求发到别的地方。
   */
  fun dialTunnel(): TailcatConnection? {
    val c = synchronized(lock) { client } ?: return null
    return try {
      c.dialTCP(TUNNEL_PORT)
    } catch (e: Throwable) {
      lastError = e.message ?: e.javaClass.simpleName
      null
    }
  }

  fun close(): String = synchronized(lock) {
    closeLocked()
    stateJson()
  }

  private fun closeLocked() {
    running.set(false)
    try { server?.close() } catch (_: Throwable) {}
    server = null
    localPort = 0
    try { client?.close() } catch (_: Throwable) {}
    client = null
    address = ""
  }

  private fun acceptLoop(ss: ServerSocket) {
    while (running.get()) {
      val socket = try { ss.accept() } catch (_: Throwable) { break }
      val c = synchronized(lock) { client } ?: run { closeQuietly(socket); break }
      pump.execute { pipe(socket, c) }
    }
  }

  /**
   * 一条本机连接 ↔ 一条隧道连接，双向搬字节。
   *
   * 任何一头出错就两边都关：半开连接会让 Rust 侧一直等到读超时，
   * 表现为「请求卡 30 秒」，比直接失败更难查。
   */
  private fun pipe(socket: Socket, c: TailcatClient) {
    val conn = try {
      c.dialTCP(TUNNEL_PORT)
    } catch (e: Throwable) {
      lastError = e.message ?: e.javaClass.simpleName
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

  private fun stateJson(error: String = lastError): String {
    val obj = JSONObject()
    obj.put("available", client != null)
    obj.put("address", if (client != null) address else "")
    obj.put("port", localPort)
    obj.put("path", pathName())
    obj.put("error", error)
    return obj.toString()
  }
}
