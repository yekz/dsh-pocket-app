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
    const val NATIVE_STATS_PATH = "/__dsh-pocket/native/stats"
    /** 本轮总结：与后端 round-summary 路由同值，逐字比对由端点守卫负责。 */
    const val NATIVE_ROUND_SUMMARY_PATH = "/__dsh-pocket/native/round-summary"
    /** 总结条：与后端 summary-strip 路由同值，逐字比对由端点守卫负责。 */
    const val NATIVE_SUMMARY_STRIP_PATH = "/__dsh-pocket/native/summary-strip"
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
    private const val STATS_TIMEOUT_MS = 10_000
    /** 摘要读盘要 stat 产物并折一轮 history，比 stats 慢，给 10s 余量；超时回调 null。 */
    private const val ROUND_SUMMARY_TIMEOUT_MS = 10_000
    private const val MAX_BACKOFF_MS = 15_000L
    /** 正常 EOF 后的重连间隔：服务端立刻关流时，无延迟重连就是空转。 */
    private const val RECONNECT_DELAY_MS = 500L
  }

  @Volatile private var stopped = false
  /** SSE 当前是否连着。换会话据此判断是否复用长连，不必每次掐掉 TCP + 上游重建。 */
  @Volatile private var connected = false
  @Volatile private var port: Int = 0
  @Volatile private var lastEventId: String? = null
  @Volatile private var connection: HttpURLConnection? = null
  // stop()/start() 复用共享 stopped 标志时旧 reader 会复活（真机实测两个 native-stream 线程
  // 同读一条流，每帧 post 两次 → 正文短语级交错重复）。每次启停递增代次，过期 reader 立退。
  @Volatile private var generation: Int = 0
  // SSE id 是全局单调 seq；按它去重，重复投递的帧不再二次 append。
  @Volatile private var lastPostedSeq: Long = 0L
  private val main = Handler(Looper.getMainLooper())
  private var thread: Thread? = null

  /** 这条端口上的流是否还活着：同目标切会话就靠它复用长连。 */
  fun isLive(port: Int): Boolean = connected && !stopped && this.port == port && thread != null

  fun start(port: Int) {
    // 换机器时端口变了，旧线程还挂着：不先拆掉它，下面的 thread != null 会让新端口起不来，
    // 流就一直连着上一台的目标。同端口的重复调用（connect 被多次触发）才该忽略。
    if (thread != null) {
      // 只有「同端口且确实连着」才复用。断线后 loop 还在 backoff 里时 thread 非空但
      // connected=false：此时必须拆掉重来，否则 start 早退、流永远不重连，页面停在空白+
      // 「正在连接…」（真机实测）。stop 会换代次让旧 loop 立刻退出，再起新线程从头 backoff。
      if (this.port == port && connected) return
      stop()
    }
    // 换机器/换槽位：端口跟着变，旧机器的 seq 不能带到新服务端的回放里。
    if (this.port != port) lastEventId = null
    this.port = port
    stopped = false
    connected = false
    generation++
    val gen = generation
    lastPostedSeq = 0L
    postState(State.CONNECTING, "")
    thread = Thread({ loop(gen) }, "native-stream").apply { isDaemon = true; start() }
  }

  fun stop() {
    stopped = true
    connected = false
    // 服务端 seq 按进程从 1 重数：停止后重连若带旧游标，会跳掉全部回放帧。
    lastEventId = null
    generation++
    try { connection?.disconnect() } catch (_: Throwable) {}
    thread = null
  }

  /**
   * 发一条用户消息：后台线程 POST 到 /__dsh-pocket/native/send，主线程回调。
   *
   * body 是 {"sessionId":..., "text":..., "requestId":...}；鉴权由 LineRelay 补 token，这里不拼 PIN。
   * requestId 由 View 分配，宿主把它写成 user/message 的 source.rpcId，用来认领乐观上屏的那条。
   * 非 2xx 视为失败，响应体前 200 字作为错误详情带回。
   */
  fun sendMessage(
    sessionId: String,
    text: String,
    requestId: String,
    parts: JSONArray? = null,
    callback: (ok: Boolean, error: String) -> Unit,
  ) {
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
          put("requestId", requestId)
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
  /** 分页拉历史：beforeSeq>0 用宿主序号取更早的页，before 只给老插件兜底。 */
  fun fetchHistoryPage(sessionId: String, before: Int, limit: Int, beforeSeq: Int = 0, callback: (JSONObject?) -> Unit) {
    val targetPort = port
    if (targetPort <= 0 || sessionId.isEmpty()) {
      main.post { callback(null) }
      return
    }
    // 设备侧副本命中就直接回包。View 拿到的形状与网络一致，不需要知道字节从哪来。
    val cached = SessionStore.page(sessionId, before, limit, beforeSeq)
    if (cached != null) {
      LineRelay.note("cache hit ${sessionId.take(8)} before=$before limit=$limit")
      main.post { callback(cached) }
      return
    }
    LineRelay.note("cache miss ${sessionId.take(8)} before=$before limit=$limit")
    Thread({
      var conn: HttpURLConnection? = null
      var result: JSONObject? = null
      try {
        val query = URLEncoder.encode(sessionId, "UTF-8")
        var path = NATIVE_HISTORY_PATH + "?sessionId=" + query + "&limit=" + limit
        if (before > 0) path += "&before=" + before
        if (beforeSeq > 0) path += "&beforeSeq=" + beforeSeq
        val url = URL("http://" + hostFor(targetPort) + ":" + targetPort + path)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "GET"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = HISTORY_TIMEOUT_MS
        conn.setRequestProperty("Accept", "application/json")
        if (conn.responseCode in 200..299) {
          val text = conn.inputStream.bufferedReader().use { it.readText() }
          val body = runCatching { JSONObject(text) }.getOrNull()
          if (body?.optBoolean("ok", false) == true) {
            // 先落盘再回调：强杀后要么有完整页，要么没有页，不会读到半份 JSON。
            SessionStore.storePage(sessionId, before, limit, body, beforeSeq)
            result = body
          }
        }
      } catch (_: Throwable) {
        result = null
      } finally {
        conn?.disconnect()
      }
      main.post { callback(result) }
    }, "native-history").apply { isDaemon = true; start() }
  }

  fun fetchHistory(sessionId: String, callback: (JSONArray?) -> Unit) {
    // 首屏 3 轮即可，更早的由上滑分页补；慢链路上这一刀省掉大半字节。
    fetchHistoryPage(sessionId, 0, 3) { body -> callback(body?.optJSONArray("turns")) }
  }

  /**
   * 只重取会话图片清单：一轮结束后图可能新落盘，历史正文已经画过就不必再拉整页。
   *
   * 走 mode=images 轻量模式：服务端只折图片引用，跳过 deriveTurns 与整段 turns 序列化。
   * 以前用 fetchHistoryPage(limit=1)，limit 只裁返回条数，服务端照样派生 200 条事件，
   * 为读一个 images 字段付整段历史的 CPU 与字节。
   */
  fun fetchImages(sessionId: String, callback: (JSONArray?) -> Unit) {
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
        val path = NATIVE_HISTORY_PATH + "?sessionId=" + query + "&mode=images"
        val url = URL("http://" + hostFor(targetPort) + ":" + targetPort + path)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "GET"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = HISTORY_TIMEOUT_MS
        conn.setRequestProperty("Accept", "application/json")
        if (conn.responseCode in 200..299) {
          val text = conn.inputStream.bufferedReader().use { it.readText() }
          val body = runCatching { JSONObject(text) }.getOrNull()
          if (body?.optBoolean("ok", false) == true) result = body.optJSONArray("images")
        }
      } catch (_: Throwable) {
        result = null
      } finally {
        conn?.disconnect()
      }
      main.post { callback(result) }
    }, "native-images").apply { isDaemon = true; start() }
  }

  /**
   * 拉宿主真实投影统计：GET /__dsh-pocket/native/stats?sessionId=…
   *
   * 底栏四项（轮/步、tok/s、缓存命中、上下文占用）只在这里取。
   * SSE 与历史里的 usage 从不带 contextWindow，旧口径算出的上下文恒 0；
   * 投影端点由 lib/native/session-stats.mjs 统一折算，Kotlin 侧只显示。
   * 失败回调 null，上层保留上一次读数，不闪空白。
   */
  fun fetchStats(sessionId: String, callback: (JSONObject?) -> Unit) {
    val targetPort = port
    if (targetPort <= 0 || sessionId.isEmpty()) {
      main.post { callback(null) }
      return
    }
    Thread({
      var conn: HttpURLConnection? = null
      var result: JSONObject? = null
      try {
        val query = URLEncoder.encode(sessionId, "UTF-8")
        val url = URL("http://" + hostFor(targetPort) + ":" + targetPort + NATIVE_STATS_PATH + "?sessionId=" + query)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "GET"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = STATS_TIMEOUT_MS
        conn.setRequestProperty("Accept", "application/json")
        if (conn.responseCode in 200..299) {
          val text = conn.inputStream.bufferedReader().use { it.readText() }
          val body = runCatching { JSONObject(text) }.getOrNull()
          if (body?.optBoolean("ok", false) == true) result = body.optJSONObject("stats")
        }
      } catch (_: Throwable) {
        result = null
      } finally {
        conn?.disconnect()
      }
      main.post { callback(result) }
    }, "native-stats").apply { isDaemon = true; start() }
  }

  /**
   * 拉一轮的总结：GET /__dsh-pocket/native/round-summary?sessionId=…&turn=…
   *
   * 走一次性 HTTP，不碰 SSE 长连（单读者由 generation + 帧游标守住）。
   * turn 是 1-based 真人轮号；轮末取最新一轮时传 0，这里省略该可选项。
   * 鉴权仍由 LineRelay 按当前线路补 token。失败或非 2xx 回调 null，上层不画卡。
   */
  fun fetchRoundSummary(sessionId: String, turn: Int, callback: (RoundSummary?) -> Unit) {
    val targetPort = port
    if (targetPort <= 0 || sessionId.isEmpty()) {
      main.post { callback(null) }
      return
    }
    Thread({
      var conn: HttpURLConnection? = null
      var result: RoundSummary? = null
      try {
        val path = NATIVE_ROUND_SUMMARY_PATH + "?sessionId=" + URLEncoder.encode(sessionId, "UTF-8") +
          if (turn > 0) "&turn=" + turn else ""
        val url = URL("http://" + hostFor(targetPort) + ":" + targetPort + path)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "GET"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = ROUND_SUMMARY_TIMEOUT_MS
        conn.setRequestProperty("Accept", "application/json")
        if (conn.responseCode in 200..299) {
          val text = conn.inputStream.bufferedReader().use { it.readText() }
          val body = runCatching { JSONObject(text) }.getOrNull()
          if (body?.optBoolean("ok", false) == true) result = RoundSummaryParser.parse(body)
        }
      } catch (_: Throwable) {
        result = null
      } finally {
        conn?.disconnect()
      }
      main.post { callback(result) }
    }, "native-round-summary").apply { isDaemon = true; start() }
  }

  /**
   * 拉总结条：GET /__dsh-pocket/native/summary-strip?sessionId=…
   * 一次 HTTP，不碰 SSE 长连。失败回调 null，上层保留空态。
   */
  fun fetchSummaryStrip(sessionId: String, callback: (SummaryStrip?) -> Unit) {
    val targetPort = port
    if (targetPort <= 0 || sessionId.isEmpty()) {
      main.post { callback(null) }
      return
    }
    Thread({
      var conn: HttpURLConnection? = null
      var result: SummaryStrip? = null
      try {
        val path = NATIVE_SUMMARY_STRIP_PATH + "?sessionId=" + URLEncoder.encode(sessionId, "UTF-8")
        val url = URL("http://" + hostFor(targetPort) + ":" + targetPort + path)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "GET"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = ROUND_SUMMARY_TIMEOUT_MS
        conn.setRequestProperty("Accept", "application/json")
        if (conn.responseCode in 200..299) {
          val text = conn.inputStream.bufferedReader().use { it.readText() }
          result = SummaryStripParser.parse(runCatching { JSONObject(text) }.getOrNull())
        }
      } catch (_: Throwable) {
        result = null
      } finally {
        conn?.disconnect()
      }
      main.post { callback(result) }
    }, "native-summary-strip").apply { isDaemon = true; start() }
  }

  /**
   * 批量拉历史轮摘要：GET /__dsh-pocket/native/round-summary?sessionId=…&turns=1,2,3
   *
   * 首屏每个可见轮都要一张卡，逐轮 GET 会让服务端按轮重读历史。这里一次请求带全部轮号，
   * 服务端读一次历史算完；回包 summaries 按轮号索引，缺的轮不画卡。
   * 实时轮末仍走 [fetchRoundSummary] 的单轮路径。失败回空字典，上层保留空态。
   */
  fun fetchRoundSummaries(sessionId: String, turns: List<Int>, callback: (Map<Int, RoundSummary>) -> Unit) {
    val targetPort = port
    if (targetPort <= 0 || sessionId.isEmpty() || turns.isEmpty()) {
      main.post { callback(emptyMap()) }
      return
    }
    Thread({
      var conn: HttpURLConnection? = null
      val out = HashMap<Int, RoundSummary>()
      try {
        val path = NATIVE_ROUND_SUMMARY_PATH + "?sessionId=" + URLEncoder.encode(sessionId, "UTF-8") +
          "&turns=" + turns.joinToString(",")
        val url = URL("http://" + hostFor(targetPort) + ":" + targetPort + path)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "GET"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = ROUND_SUMMARY_TIMEOUT_MS
        conn.setRequestProperty("Accept", "application/json")
        if (conn.responseCode in 200..299) {
          val text = conn.inputStream.bufferedReader().use { it.readText() }
          val body = runCatching { JSONObject(text) }.getOrNull()
          val summaries = if (body?.optBoolean("ok", false) == true) body.optJSONObject("summaries") else null
          summaries?.keys()?.let { keys ->
            while (keys.hasNext()) {
              val key = keys.next()
              val round = key.toIntOrNull() ?: continue
              val value = summaries.optJSONObject(key) ?: continue
              RoundSummaryParser.parse(JSONObject().put("summary", value))?.let { out[round] = it }
            }
          }
        }
      } catch (_: Throwable) {
        out.clear()
      } finally {
        conn?.disconnect()
      }
      main.post { callback(out) }
    }, "native-round-summary-batch").apply { isDaemon = true; start() }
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

  private fun loop(gen: Int) {
    var backoff = 500L
    while (!stopped && gen == generation) {
      // 每次重连先熄状态：断线期间不能让换会话误判为可复用。
      connected = false
      try {
        connectOnce(gen)
        // 干净 EOF：服务端可能刚换代，seq 从 1 重数。续传游标仍保留（服务端据此
        // 不回放旧帧），只清去重水位，新帧才不会被当成重复丢掉。
        if (!stopped && gen == generation) lastPostedSeq = 0L
        // 正常 EOF 也要隔一拍：连上即关时无延迟重连是空转。
        try { Thread.sleep(RECONNECT_DELAY_MS) } catch (_: InterruptedException) { break }
        backoff = 500L
      } catch (t: Throwable) {
        if (stopped || gen != generation) break
        postState(State.ERROR, t.message ?: t.javaClass.simpleName)
        try { Thread.sleep(backoff) } catch (_: InterruptedException) { break }
        backoff = minOf(backoff * 2, MAX_BACKOFF_MS)
      }
    }
  }

  private fun connectOnce(gen: Int) {
    val url = URL("http://" + hostFor(port) + ":" + port + STREAM_PATH)
    val conn = url.openConnection() as HttpURLConnection
    connection = conn
    conn.connectTimeout = CONNECT_TIMEOUT_MS
    conn.readTimeout = 0
    conn.requestMethod = "GET"
    conn.setRequestProperty("Accept", "text/event-stream")
    val sentCursor = lastEventId?.toLongOrNull() ?: 0L
    lastEventId?.let { conn.setRequestProperty("Last-Event-ID", it) }
    conn.doInput = true
    conn.connect()
    if (conn.responseCode !in 200..299) {
      // 中继 503 的正文写清了「线路尚未就绪」还是「线路连不上」。只读状态码会让用户
      // 看到一个无法诊断的技术串；读正文要设短读超时，避免 SSE 的无限读超时卡在这里。
      val detail = try {
        conn.readTimeout = CONNECT_TIMEOUT_MS
        conn.errorStream?.bufferedReader()?.readText()?.trim()?.take(200)
      } catch (_: Throwable) {
        null
      }
      throw IllegalStateException(
        "SSE HTTP " + conn.responseCode + (if (detail.isNullOrEmpty()) "" else " · " + detail),
      )
    }
    connected = true
    postState(State.CONNECTED, "")

    val reader = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8))
    var event = "message"
    val data = StringBuilder()
    var id: String? = null
    reader.use { r ->
      while (!stopped && gen == generation) {
        val line = r.readLine() ?: break
        when {
          line.isEmpty() -> {
            if (data.isNotEmpty()) {
              val seq = id?.toLongOrNull()
              if (seq != null && sentCursor > 0L && seq <= sentCursor) {
                // 服务端换了进程：seq 从 1 重数，它不认我们发出的续传游标。
                // 旧去重水位会把新帧全丢掉，见到换代证据就清零。
                lastPostedSeq = 0L
              }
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
  @Synchronized private fun postFrame(event: String, data: String, id: String?) {
    // id 是全局单调 seq：同一帧只往上层投递一次，堵住两条 reader 同时读时的重复 append。
    // 加锁是因为 readLine() 唤醒到代次检查之间两个 reader 可能同时进来，check-then-set 必须原子。
    val seq = id?.toLongOrNull()
    if (seq != null) {
      if (seq <= lastPostedSeq) return
      lastPostedSeq = seq
    }
    // 只把落盘后的宿主事件写进设备副本。逐字分片是进程内临时数据，后续完整事件会覆盖它。
    if (event == "session/event") {
      val frame = runCatching { JSONObject(data) }.getOrNull()
      if (frame != null && !frame.optBoolean("truncated", false)) {
        val hostSeq = frame.optJSONObject("event")?.optLong("seq", -1L) ?: -1L
        val sid = frame.optString("sessionId", "")
        if (sid.isNotEmpty() && hostSeq > 0L) SessionStore.appendEvent(sid, hostSeq, frame)
      }
    }
    main.post { onFrame(event, data, id) }
  }
  private fun postResult(callback: (ok: Boolean, error: String) -> Unit, ok: Boolean, error: String) =
    main.post { callback(ok, error) }
}
