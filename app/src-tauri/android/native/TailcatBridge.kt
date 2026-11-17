package com.yekz.dshpocket.native

import io.tailcat.ConnectionPath
import io.tailcat.TailcatClient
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

  private val pump = Executors.newCachedThreadPool { r ->
    Thread(r, "tailcat-pipe").apply { isDaemon = true }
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
      val c = TailcatClient.connect(want, io.tailcat.ClientConfiguration(connectTimeoutMillis = timeoutMs))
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

  fun status(): String = synchronized(lock) { stateJson() }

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
