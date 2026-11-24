package com.yekz.dshpocket.native

import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * 会话图片条的字节客户端。
 *
 * 清单随 /native/history 一起下发，只有 attachment 引用；这里按引用现取 data URL。
 * 走 LineRelay 回环口，鉴权由中继补 token；回调切回主线程，调用方只管解码与画。
 */
object NativeAttachment {
  const val PATH = "/__dsh-pocket/native/attachment"

  private const val CONNECT_TIMEOUT_MS = 5_000
  private const val READ_TIMEOUT_MS = 15_000
  private val main = Handler(Looper.getMainLooper())
  private val pool = Executors.newCachedThreadPool { r ->
    Thread(r, "native-attachment").apply { isDaemon = true }
  }

  /** POST {sessionId, attachment} → data URL；失败回调 null，调用方留占位。 */
  fun fetch(port: Int, sessionId: String, attachment: JSONObject, cb: (String?) -> Unit) {
    if (port <= 0 || sessionId.isEmpty() || !attachment.has("attachmentId")) {
      main.post { cb(null) }
      return
    }
    pool.execute {
      var conn: HttpURLConnection? = null
      var result: String? = null
      try {
        val url = URL("http://" + NativeStreamClient.hostFor(port) + ":" + port + PATH)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "POST"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = READ_TIMEOUT_MS
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
        val body = JSONObject()
          .put("sessionId", sessionId)
          .put("attachment", attachment)
          .toString()
        conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        if (conn.responseCode in 200..299) {
          val reply = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
          if (reply.optBoolean("ok", false) && !reply.isNull("dataUrl")) {
            val dataUrl = reply.optString("dataUrl", "")
            if (dataUrl.startsWith("data:image/")) result = dataUrl
          }
        }
      } catch (_: Throwable) {
        result = null
      } finally {
        conn?.disconnect()
      }
      main.post { cb(result) }
    }
  }
}
