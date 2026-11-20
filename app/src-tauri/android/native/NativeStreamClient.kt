package com.yekz.dshpocket.native

import android.os.Handler
import android.os.Looper
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import org.json.JSONArray
import org.json.JSONObject

/**
 * 原生聊天的数据连接：SSE 长连到本机 LineRelay 的回环口。
 *
 * 鉴权不在这里做：LineRelay 在无 cookie 时按当前线路补 token 参数，proxy 侧统一 authCheck。
 * 客户端只认固定路径、续传游标、按 SSE 规范拆行，把 (event, data, id) 交给上层渲染。
 * 用 JDK 自带的 HttpURLConnection + BufferedReader，不装新依赖。
 */
class NativeStreamClient(
  private val onFrame: (event: String, data: String, id: String?) -> Unit,
  private val onState: (state: State, detail: String) -> Unit,
) {
  enum class State { CONNECTING, CONNECTED, CLOSED, ERROR }

  companion object {
    const val STREAM_PATH = "/__dsh-pocket/native/stream"
    const val NATIVE_SEND_PATH = "/__dsh-pocket/native/send"
    const val NATIVE_HISTORY_PATH = "/__dsh-pocket/native/history"
    const val NATIVE_CANCEL_PATH = "/__dsh-pocket/native/cancel"
    // 与 LineRelay 的槽位一一对应：回环 IP 必须跟着 port 走，写 127.0.0.1 会连不上。
    const val RELAY_IP_A = "127.0.0.2"
    const val RELAY_PORT_A = 47821
    const val RELAY_IP_B = "127.0.0.3"
    const val RELAY_PORT_B = 47822

    /** port 决定回环 IP：A 槽 47821 用 127.0.0.2，B 槽 47822 用 127.0.0.3。 */
    fun hostFor(port: Int): String = if (port == RELAY_PORT_B) RELAY_IP_B else RELAY_IP_A

    private const val CONNECT_TIMEOUT_MS = 5_000
    private const val READ_TIMEOUT_MS = 10_000
    // 历史一次可能回几百轮，给 15s 余量；超时回调 null，上层下次重进再拉。
    private const val HISTORY_TIMEOUT_MS = 15_000
    private const val MAX_BACKOFF_MS = 15_000L
  }

  @Volatile private var stopped = false
  @Volatile private var port: Int = 0
  @Volatile private var lastEventId: String? = null
  @Volatile private var connection: HttpURLConnection? = null
  private val main = Handler(Looper.getMainLooper())
  private var thread: Thread? = null

  fun start(port: Int) {
    if (thread != null) return
    this.port = port
    stopped = false
    postState(State.CONNECTING, "")
    thread = Thread({ loop() }, "native-stream").apply { isDaemon = true; start() }
  }

  fun stop() {
    stopped = true
    try { connection?.disconnect() } catch (_: Throwable) {}
    thread = null
  }

  /**
   * 发一条用户消息：后台线程 POST 到 /__dsh-pocket/native/send，主线程回调。
   *
   * body 是 {"sessionId":..., "text":...}；鉴权由 LineRelay 补 token，这里不拼 PIN。
   * 非 2xx 视为失败，响应体前 200 字作为错误详情带回。
   */
  fun sendMessage(sessionId: String, text: String, parts: JSONArray? = null, callback: (ok: Boolean, error: String) -> Unit) {
    val targetPort = port
    Thread({
      var conn: HttpURLConnection? = null
      try {
        val url = URL("http://" + hostFor(targetPort) + ":" + targetPort + NATIVE_SEND_PATH)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "POST"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = READ_TIMEOUT_MS
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")

        val body = JSONObject().apply {
          put("sessionId", sessionId)
          put("text", text)
          // 图片附件：lib/native/send.mjs 会把它翻成宿主认的 image content part。
          if (parts != null && parts.length() > 0) put("parts", parts)
        }.toString()
        val out: OutputStream = conn.outputStream
        try {
          out.write(body.toByteArray(Charsets.UTF_8))
          out.flush()
        } finally {
          try { out.close() } catch (_: Throwable) {}
        }

        val code = conn.responseCode
        if (code !in 200..299) {
          val detail = runCatching { conn.errorStream?.bufferedReader()?.readText()?.take(200) }.getOrNull()
          postResult(callback, false, "HTTP " + code + (if (detail.isNullOrEmpty()) "" else " · " + detail))
        } else {
          postResult(callback, true, "")
        }
      } catch (t: Throwable) {
        postResult(callback, false, t.message ?: t.javaClass.simpleName)
      } finally {
        conn?.disconnect()
      }
    }, "native-send").apply { isDaemon = true; start() }
  }

  /**
   * 拉已落盘的轮次：GET /__dsh-pocket/native/history?sessionId=…
   *
   * 重进会话时屏幕上不能只有新消息，所以进页面先拉一次历史。
   * 失败或非 2xx 回调 null（上层据此保持 historyLoaded=false，下次再试），不抛异常。
   */
  fun fetchHistory(sessionId: String, callback: (JSONArray?) -> Unit) {
    val targetPort = port
    if (targetPort <= 0 || sessionId.isEmpty()) {
      main.post { callback(null) }
      return
    }
    Thread({
      var conn: HttpURLConnection? = null
      var result: JSONArray? = null
      try {
        val query = URLEncoder.encode(sessionId, "UTF-8")
        val url = URL("http://" + hostFor(targetPort) + ":" + targetPort + NATIVE_HISTORY_PATH + "?sessionId=" + query)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "GET"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = HISTORY_TIMEOUT_MS
        conn.setRequestProperty("Accept", "application/json")
        if (conn.responseCode in 200..299) {
          val text = conn.inputStream.bufferedReader().use { it.readText() }
          val body = runCatching { JSONObject(text) }.getOrNull()
          if (body?.optBoolean("ok", false) == true) result = body.optJSONArray("turns")
        }
      } catch (_: Throwable) {
        result = null
      } finally {
        conn?.disconnect()
      }
      main.post { callback(result) }
    }, "native-history").apply { isDaemon = true; start() }
  }

  /**
   * 停止生成：POST /__dsh-pocket/native/cancel {"sessionId":…}
   *
   * 网页模式的停止走 ReadableStream.cancel，原生侧没有那条流，所以走这条独立通道。
   * 非 2xx 视为失败，响应体前 200 字作为错误详情带回。
   */
  fun cancelRun(sessionId: String, callback: (ok: Boolean, error: String) -> Unit) {
    val targetPort = port
    if (targetPort <= 0 || sessionId.isEmpty()) {
      postResult(callback, false, "中继未就绪")
      return
    }
    Thread({
      var conn: HttpURLConnection? = null
      try {
        val url = URL("http://" + hostFor(targetPort) + ":" + targetPort + NATIVE_CANCEL_PATH)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "POST"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = READ_TIMEOUT_MS
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")

        val body = JSONObject().put("sessionId", sessionId).toString()
        val out: OutputStream = conn.outputStream
        try {
          out.write(body.toByteArray(Charsets.UTF_8))
          out.flush()
        } finally {
          try { out.close() } catch (_: Throwable) {}
        }

        val code = conn.responseCode
        if (code !in 200..299) {
          val detail = runCatching { conn.errorStream?.bufferedReader()?.readText()?.take(200) }.getOrNull()
          postResult(callback, false, "HTTP " + code + (if (detail.isNullOrEmpty()) "" else " · " + detail))
        } else {
          postResult(callback, true, "")
        }
      } catch (t: Throwable) {
        postResult(callback, false, t.message ?: t.javaClass.simpleName)
      } finally {
        conn?.disconnect()
      }
    }, "native-cancel").apply { isDaemon = true; start() }
  }

  private fun loop() {
    var backoff = 500L
    while (!stopped) {
      try {
        connectOnce()
        backoff = 500L
      } catch (t: Throwable) {
        if (stopped) break
        postState(State.ERROR, t.message ?: t.javaClass.simpleName)
        try { Thread.sleep(backoff) } catch (_: InterruptedException) { break }
        backoff = minOf(backoff * 2, MAX_BACKOFF_MS)
      }
    }
    postState(State.CLOSED, "")
  }

  private fun connectOnce() {
    val url = URL("http://" + hostFor(port) + ":" + port + STREAM_PATH)
    val conn = url.openConnection() as HttpURLConnection
    connection = conn
    conn.connectTimeout = CONNECT_TIMEOUT_MS
    conn.readTimeout = 0
    conn.requestMethod = "GET"
    conn.setRequestProperty("Accept", "text/event-stream")
    lastEventId?.let { conn.setRequestProperty("Last-Event-ID", it) }
    conn.doInput = true
    conn.connect()
    if (conn.responseCode !in 200..299) {
      throw IllegalStateException("SSE HTTP " + conn.responseCode)
    }
    postState(State.CONNECTED, "")

    val reader = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8))
    var event = "message"
    val data = StringBuilder()
    var id: String? = null
    reader.use { r ->
      while (!stopped) {
        val line = r.readLine() ?: break
        when {
          line.isEmpty() -> {
            if (data.isNotEmpty()) {
              id?.let { lastEventId = it }
              postFrame(event, data.toString().removeSuffix("\n"), id)
            }
            event = "message"
            data.setLength(0)
            id = null
          }
          line.startsWith("id:") -> id = line.substring(3).removePrefix(" ")
          line.startsWith("event:") -> event = line.substring(6).removePrefix(" ")
          line.startsWith("data:") -> data.append(line.substring(5).removePrefix(" ")).append("\n")
          line.startsWith(":") -> Unit
        }
      }
    }
  }

  private fun postState(state: State, detail: String) = main.post { onState(state, detail) }
  private fun postFrame(event: String, data: String, id: String?) = main.post { onFrame(event, data, id) }
  private fun postResult(callback: (ok: Boolean, error: String) -> Unit, ok: Boolean, error: String) =
    main.post { callback(ok, error) }
}
