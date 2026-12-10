package com.yekz.dshpocket.native

import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors

/**
 * 原生排队消息坞的数据客户端。
 *
 * 队列权威在 DSH 宿主 inbox，本客户端只读快照 + 提交三种操作，不自己缓存队列。
 * 走 LineRelay 回环口，鉴权由中继补 token；回调切回主线程，调用方直接改 View。
 */
object NativeQueue {
  const val PATH = "/__dsh-pocket/native/queue"

  data class Image(
    val attachmentId: String,
    val mediaType: String,
    val name: String,
    /** data:image/...;base64,...；读取失败时为 null，UI 留占位。 */
    val dataUrl: String?,
  )

  data class Item(val id: String, val text: String, val images: List<Image>)

  data class Snapshot(val running: Boolean, val items: List<Item>) {
    val isEmpty: Boolean get() = items.isEmpty()
  }

  private const val CONNECT_TIMEOUT_MS = 5_000
  private const val READ_TIMEOUT_MS = 15_000
  private val main = Handler(Looper.getMainLooper())
  private val pool = Executors.newCachedThreadPool { r ->
    Thread(r, "native-queue").apply { isDaemon = true }
  }

  /** GET ?sessionId=… → 快照；失败回调 null，调用方保留上一次画面。 */
  fun fetch(port: Int, sessionId: String, cb: (Snapshot?) -> Unit) {
    if (port <= 0 || sessionId.isEmpty()) {
      main.post { cb(null) }
      return
    }
    pool.execute {
      var conn: HttpURLConnection? = null
      var result: Snapshot? = null
      try {
        val query = URLEncoder.encode(sessionId, "UTF-8")
        val url = URL("http://" + NativeStreamClient.hostFor(port) + ":" + port + PATH + "?sessionId=" + query)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "GET"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = READ_TIMEOUT_MS
        conn.setRequestProperty("Accept", "application/json")
        if (conn.responseCode in 200..299) {
          val body = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
          if (body.optBoolean("ok", false)) result = parseSnapshot(body)
        }
      } catch (_: Throwable) {
        result = null
      } finally {
        conn?.disconnect()
      }
      main.post { cb(result) }
    }
  }

  /** POST 一条操作：kind = edit / remove / steer，edit 另带 text。 */
  fun update(port: Int, sessionId: String, itemId: String, kind: String, text: String?, cb: (Boolean, String) -> Unit) {
    if (port <= 0 || sessionId.isEmpty() || itemId.isEmpty()) {
      main.post { cb(false, GeneratedStrings.t("中继未就绪")) }
      return
    }
    pool.execute {
      var conn: HttpURLConnection? = null
      try {
        val url = URL("http://" + NativeStreamClient.hostFor(port) + ":" + port + PATH)
        conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "POST"
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = READ_TIMEOUT_MS
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
        val action = JSONObject().put("kind", kind)
        if (kind == "edit") action.put("text", text.orEmpty())
        val body = JSONObject()
          .put("sessionId", sessionId)
          .put("itemId", itemId)
          .put("action", action)
          .toString()
        conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        val code = conn.responseCode
        if (code in 200..299) {
          main.post { cb(true, "") }
        } else {
          val detail = runCatching { conn.errorStream?.bufferedReader()?.readText()?.take(120) }.getOrNull()
          main.post { cb(false, "HTTP " + code + if (detail.isNullOrEmpty()) "" else " · " + detail) }
        }
      } catch (t: Throwable) {
        main.post { cb(false, t.message ?: t.javaClass.simpleName) }
      } finally {
        conn?.disconnect()
      }
    }
  }

  private fun parseSnapshot(body: JSONObject): Snapshot {
    val running = body.optBoolean("running", false)
    val items = ArrayList<Item>()
    val array = body.optJSONArray("items") ?: return Snapshot(running, items)
    for (i in 0 until array.length()) {
      val row = array.optJSONObject(i) ?: continue
      val id = row.optString("id", "")
      if (id.isEmpty()) continue
      val images = ArrayList<Image>()
      val imgs = row.optJSONArray("images")
      if (imgs != null) {
        for (j in 0 until imgs.length()) {
          val img = imgs.optJSONObject(j) ?: continue
          val dataUrl = if (img.isNull("dataUrl")) null else img.optString("dataUrl", "")
          images.add(Image(
            attachmentId = img.optString("attachmentId", ""),
            mediaType = img.optString("mediaType", "image/png"),
            name = img.optString("name", ""),
            dataUrl = if (dataUrl.isNullOrEmpty()) null else dataUrl,
          ))
        }
      }
      items.add(Item(id, row.optString("text", ""), images))
    }
    return Snapshot(running, items)
  }
}
