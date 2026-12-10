package com.yekz.dshpocket.native

/**
 * 配置串解析。一份实现，两处用：扫码结果与手动粘贴。
 *
 * 支持两种，和旧版 Web 壳 `app/src/main.js` 的 `parseQr` 完全等价：
 *
 * 1. `dshpocket://add?v=1&name=…&lan=…&lpin=…&wan=…&wpin=…`（新码，双地址）
 * 2. `http(s)://…/?token=…`（旧码，单地址：按主机名判内网还是公网）
 *
 * 为什么不直接调用页面里的 JS：原生设置页在 WebView 之上，
 * 页面那份代码在安卓上会被藏掉。两处都要解析，就要么共用这份，要么迟早分叉。
 */
object Pairing {

  data class Pair(
    val name: String,
    val lanUrl: String,
    val lanPin: String,
    val wanUrl: String,
    val wanPin: String,
    val tailcatUrl: String = "",
  )

  /** 解析失败回 null：调用方该提示「这不是配置串」，而不是存一条空记录。 */
  fun parse(raw: String): Pair? {
    val text = raw.trim()
    if (text.isEmpty()) return null
    if (text.startsWith("dshpocket://")) {
      val query = text.substringAfter('?', "")
      val q = queryOf(query)
      val lanUrl = q["lan"].orEmpty()
      val wanUrl = q["wan"].orEmpty()
      if (lanUrl.isEmpty() && wanUrl.isEmpty()) return null
      return Pair(
        name = q["name"]?.takeIf { it.isNotEmpty() } ?: GeneratedStrings.t("我的电脑"),
        lanUrl = lanUrl,
        lanPin = q["lpin"].orEmpty(),
        wanUrl = wanUrl,
        wanPin = q["wpin"].orEmpty(),
        tailcatUrl = q["tc"].orEmpty(),
      )
    }
    return legacy(text)
  }

  /** 旧码：`https://xxxx.example.com/?token=…` 这类单地址链接。 */
  private fun legacy(text: String): Pair? {
    val uri = try {
      android.net.Uri.parse(text)
    } catch (e: Throwable) {
      return null
    }
    val scheme = uri.scheme?.lowercase() ?: return null
    if (scheme != "http" && scheme != "https") return null
    val host = uri.host ?: return null
    if (host.isEmpty()) return null
    val pin = uri.getQueryParameter("token").orEmpty()
    val base = when {
      uri.path.isNullOrEmpty() || uri.path == "/" -> "$scheme://$host"
      else -> "$scheme://$host${uri.path}"
    }
    val isLan = scheme == "http" || lanHost(host)
    return if (isLan) {
      Pair(host, base, pin, "", "")
    } else {
      Pair(host, "", "", base, pin)
    }
  }

  /** 内网地址判定，和旧版同一条正则的等价写法。 */
  private fun lanHost(host: String): Boolean {
    val parts = host.split('.')
    val a = parts.getOrNull(0)?.toIntOrNull() ?: return false
    if (a == 10) return true
    if (a == 192 && parts.getOrNull(1)?.toIntOrNull() == 168) return true
    if (a == 172) {
      val b = parts.getOrNull(1)?.toIntOrNull() ?: return false
      if (b in 16..31) return true
    }
    if (a == 100) {
      val b = parts.getOrNull(1)?.toIntOrNull() ?: return false
      if (b in 64..127) return true
    }
    return false
  }

  private fun queryOf(query: String): Map<String, String> {
    if (query.isEmpty()) return emptyMap()
    val out = HashMap<String, String>()
    for (part in query.split('&')) {
      if (part.isEmpty()) continue
      val key = part.substringBefore('=')
      val value = if (part.contains('=')) part.substringAfter('=') else ""
      out[decode(key)] = decode(value)
    }
    return out
  }

  private fun decode(text: String): String = try {
    java.net.URLDecoder.decode(text, "UTF-8")
  } catch (e: Throwable) {
    text
  }
}
