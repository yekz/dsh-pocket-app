package com.yekz.dshpocket.native

import android.content.Context
import org.json.JSONObject

/**
 * 原生模式上次选中的模型：按机器 id 分桶存在手机本地。
 *
 * 记忆放 App 侧，生效仍走既有的 `models.select` 端点——模型归宿主持有，App 只改芯片文字会让
 * 用户以为选中了 A，实际发话仍走宿主默认。
 */
internal object NativeModelMemory {
  private const val PREFS = "dsh_pocket_last_model"
  private const val KEY_PICKS = "picks"

  data class Pick(val provider: String, val model: String, val label: String)

  /** 记下某台电脑上最后一次点选成功的模型。坏数据直接丢，不让记忆写坏。 */
  fun remember(context: Context, serverId: String, pick: Pick) {
    if (serverId.isEmpty() || pick.provider.isEmpty() || pick.model.isEmpty()) return
    try {
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val root = try {
        JSONObject(prefs.getString(KEY_PICKS, null) ?: "{}")
      } catch (_: Throwable) {
        JSONObject()
      }
      root.put(serverId, JSONObject()
        .put("provider", pick.provider)
        .put("model", pick.model)
        .put("label", pick.label))
      prefs.edit().putString(KEY_PICKS, root.toString()).apply()
    } catch (_: Throwable) {
    }
  }

  /** 读某台电脑的上次选择。没有记录或记录残缺都返回 null，走宿主默认。 */
  fun last(context: Context, serverId: String): Pick? {
    if (serverId.isEmpty()) return null
    return try {
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val root = JSONObject(prefs.getString(KEY_PICKS, null) ?: "{}")
      val obj = root.optJSONObject(serverId) ?: return null
      val provider = obj.optString("provider", "")
      val model = obj.optString("model", "")
      if (provider.isEmpty() || model.isEmpty()) null
      else Pick(provider, model, obj.optString("label", model))
    } catch (_: Throwable) {
      null
    }
  }
}
