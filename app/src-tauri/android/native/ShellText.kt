package com.yekz.dshpocket.native

import org.json.JSONObject

/**
 * 壳侧的纯文本解析函数：更新包解析、版本比较、错误归一化。
 *
 * 原属 NativeShell，只依赖 JSONObject 与 UpdateDialog.UpdateInfo，不碰 View、桥、状态。
 * 单独放这里，壳保留同签名转发。
 */
internal object ShellText {
  /** 没有 `error` 键时，错误提示最多展示这么多个字（整串 JSON 对用户没有意义）。 */
  const val REASON_MAX_CHARS = 120

  fun parseUpdate(raw: String): UpdateDialog.UpdateInfo? {
    val root = try {
      JSONObject(raw)
    } catch (e: Throwable) {
      return null
    }
    val info = root.optJSONObject("info") ?: return null
    val latest = info.optString("version", "")
    if (latest.isEmpty()) return null
    val files = info.optJSONObject("files")
    val android = files?.optJSONObject("android")
    return UpdateDialog.UpdateInfo(
      latest = latest,
      notes = info.optString("notes", ""),
      url = android?.optString("url", "") ?: "",
    )
  }

  /** 逐段比数字：`0.3.9` < `0.3.10`，`1.0` > `0.99.99`。段数不同按 0 补齐。 */
  fun compareVersion(a: String, b: String): Int {
    if (b.isEmpty()) return 1
    val left = a.split('.')
    val right = b.split('.')
    for (i in 0 until maxOf(left.size, right.size)) {
      val x = left.getOrNull(i)?.takeWhile { it.isDigit() }?.toIntOrNull() ?: 0
      val y = right.getOrNull(i)?.takeWhile { it.isDigit() }?.toIntOrNull() ?: 0
      if (x != y) return if (x > y) 1 else -1
    }
    return 0
  }

  fun errorOf(text: String): String? {
    val trimmed = text.trim()
    if (!trimmed.startsWith("{")) return null
    return try {
      JSONObject(trimmed).optString("error", "").ifEmpty { null }
    } catch (e: Throwable) {
      null
    }
  }

  /** 失败原因给人看的那半句；确实没有 `error` 就退到原文前一段，别把整串 JSON 摊出来。 */
  fun reasonOf(text: String): String =
    errorOf(text) ?: text.trim().take(REASON_MAX_CHARS)
}
