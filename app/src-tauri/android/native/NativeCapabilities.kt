package com.yekz.dshpocket.native

import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * 能力端点的原生客户端：模型列表/切换、命令列表/执行、提问卡/回答。
 *
 * 端点 POST /__dsh-pocket/native/capabilities 由 lib/native/capabilities.mjs 提供，
 * 请求体 {action, sessionId, ...}，响应是 text/event-stream，只有一个
 * `event: CAP_RESULT` 事件，其 data 行是 JSON 结果。
 *
 * 走中继回环口而不是直连宿主：LineRelay 转发时自动补当前线路的 ?token=，
 * Kotlin 侧不用管凭据。回调在线程池线程上执行，调用方自己切主线程。
 */
object NativeCapabilities {

  /** 能力端点路径，与 lib/native/capabilities.mjs 的 NATIVE_CAPABILITIES_PATH 同一口径。 */
  const val PATH = "/__dsh-pocket/native/capabilities"

  private const val CONNECT_TIMEOUT_MS = 5_000
  private const val READ_TIMEOUT_MS = 15_000
  private const val MAX_BODY_BYTES = 2 * 1024 * 1024

  private val pool = Executors.newCachedThreadPool { r ->
    Thread(r, "native-capabilities").apply { isDaemon = true }
  }

  /** 后台 POST 一次能力调用，结果回 [cb]。端口无效时回 ok=false，不抛。 */
  fun call(port: Int, body: JSONObject, cb: (JSONObject) -> Unit) {
    if (port <= 0) {
      cb(failure(GeneratedStrings.t("本机中继未就绪")))
      return
    }
    pool.execute {
      val result = try {
        parseResult(post(port, body.toString()))
      } catch (err: Exception) {
        failure(err.message ?: GeneratedStrings.t("能力调用失败"))
      }
      // 高亮规则随 models.list 下发，喂给独立模块；没有就保持空，不影响列表。
      if (body.optString("action", "") == "models.list") ModelDecorations.adopt(result)
      cb(result)
    }
  }

  private fun post(port: Int, body: String): String {
    val url = URL("http://" + NativeStreamClient.hostFor(port) + ":" + port + PATH)
    val conn = url.openConnection() as HttpURLConnection
    try {
      conn.requestMethod = "POST"
      conn.connectTimeout = CONNECT_TIMEOUT_MS
      conn.readTimeout = READ_TIMEOUT_MS
      conn.instanceFollowRedirects = false
      conn.doOutput = true
      conn.setRequestProperty("content-type", "application/json")
      conn.setRequestProperty("accept", "text/event-stream")
      conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
      val code = conn.responseCode
      val stream = if (code in 200..299) conn.inputStream else conn.errorStream
      val text = stream?.let { readCapped(it) } ?: ""
      if (code !in 200..299) throw IllegalStateException("HTTP " + code + " " + text.take(120))
      return text
    } finally {
      conn.disconnect()
    }
  }

  private fun readCapped(input: java.io.InputStream): String {
    val bytes = ByteArrayOutputStream()
    BufferedInputStream(input).use { buf ->
      val chunk = ByteArray(8192)
      while (true) {
        val n = buf.read(chunk)
        if (n <= 0) break
        bytes.write(chunk, 0, n)
        if (bytes.size() > MAX_BODY_BYTES) break
      }
    }
    // 逐块 UTF-8 解码会把跨块边界的中文截成 U+FFFD：按字节收齐，末尾一次解码。
    val raw = bytes.toByteArray()
    return String(raw, Charsets.UTF_8)
  }

  /** 解析 SSE：找 event: CAP_RESULT 的块，拼 data 行并解析 JSON。 */
  fun parseResult(sse: String): JSONObject {
    val blocks = sse.split("\n\n", "\r\n\r\n")
    for (block in blocks) {
      val lines = block.split("\n").map { it.trimEnd('\r') }
      if (lines.none { it.trim() == "event: CAP_RESULT" }) continue
      val data = lines.filter { it.startsWith("data:") }
        .joinToString("\n") { it.removePrefix("data:").removePrefix(" ") }
      if (data.isEmpty()) continue
      return try {
        JSONObject(data)
      } catch (err: Exception) {
        failure(GeneratedStrings.t("能力结果解析失败"))
      }
    }
    return failure(GeneratedStrings.t("能力端点未返回结果"))
  }

  private fun failure(message: String): JSONObject = JSONObject()
    .put("ok", false)
    .put("error", JSONObject().put("code", "native-capability").put("message", message))
}
