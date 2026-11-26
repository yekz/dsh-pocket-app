package com.yekz.dshpocket.native

import android.os.Handler
import android.os.Looper
import android.util.Base64
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * 会话图片条的字节客户端。
 *
 * 清单随 /native/history 一起下发，只有 attachment 引用；这里按引用取 data URL。
 * 先查 [NativeImageCache]，命中就不碰线路；未命中走 LineRelay 回环口，
 * 鉴权由中继补 token，取回后按 id 落盘。回调切回主线程，调用方只管解码与画。
 */
object NativeAttachment {
  const val PATH = "/__dsh-pocket/native/attachment"

  private const val CONNECT_TIMEOUT_MS = 5_000
  private const val READ_TIMEOUT_MS = 15_000

  /** 与 Node 侧 IMAGE_MEDIA_TYPES 同口径；命中路径拼 data URL 时用它挡非法类型。 */
  private val MEDIA_TYPES = setOf("image/png", "image/jpeg", "image/webp", "image/gif")

  private val main = Handler(Looper.getMainLooper())
  private val pool = Executors.newCachedThreadPool { r ->
    Thread(r, "native-attachment").apply { isDaemon = true }
  }

  /** POST {sessionId, attachment} → data URL；失败回调 null，调用方留占位。 */
  fun fetch(port: Int, sessionId: String, attachment: JSONObject, cb: (String?) -> Unit) {
    val attachmentId = if (attachment.has("attachmentId")) attachment.optString("attachmentId", "") else ""
    if (port <= 0 || sessionId.isEmpty() || attachmentId.isEmpty()) {
      main.post { cb(null) }
      return
    }
    pool.execute {
      var conn: HttpURLConnection? = null
      var result: String? = null
      val cached = NativeImageCache.get(attachmentId)
      if (cached != null) {
        val type = attachment.optString("mediaType", "").let { if (MEDIA_TYPES.contains(it)) it else "image/png" }
        result = "data:" + type + ";base64," + Base64.encodeToString(cached, Base64.NO_WRAP)
        android.util.Log.d("DshPocket", "[image-cache] hit " + attachmentId.take(12) + " " + cached.size + "B")
      } else {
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
              if (dataUrl.startsWith("data:image/")) {
                result = dataUrl
                runCatching {
                  val bytes = Base64.decode(dataUrl.substring(dataUrl.indexOf(',') + 1), Base64.NO_WRAP)
                  NativeImageCache.put(attachmentId, bytes, SessionStore.currentMachine())
                }
                android.util.Log.d("DshPocket", "[image-cache] store " + attachmentId.take(12))
              }
            }
          }
        } catch (_: Throwable) {
          result = null
        } finally {
          conn?.disconnect()
        }
      }
      main.post { cb(result) }
    }
  }
}
