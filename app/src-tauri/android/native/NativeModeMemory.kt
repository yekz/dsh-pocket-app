package com.yekz.dshpocket.native

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * 宿主模式清单：按机器存手机本地，进程内每台机器懒同步一次。
 *
 * 模式很少变，但每次进会话 / 新建会话都问宿主会让首屏多一次往返。这里把同步到的清单
 * 立刻落盘，下次冷启先用缓存画界面，再后台补一次同步。清单与当前会话的 preset 都来自
 * 能力端点的 modes.list；内置 preset 的中文名在 App 侧兜底，因为宿主常把 id 原样当 name 回传。
 */
internal object NativeModeMemory {
  private const val PREFS = "dsh_pocket_modes"
  private const val KEY_CACHE = "cache"

  data class Mode(val id: String, val name: String, val description: String, val isDefault: Boolean)
  data class Snapshot(val modes: List<Mode>, val current: String, val defaultId: String)

  /** 进程内每台机器只同步一次；冷启动后第一次用到才触发。 */
  private val synced = HashSet<String>()

  /** 宿主内置 preset 常只回 id，中文名与宿主模式选择页一致。自定义 preset 仍用宿主给的名字。 */
  private val builtInNames = mapOf(
    "standard" to "标准模式",
    "ptc" to "PTC 模式",
    "minimal" to "极简模式",
    "cordis" to "创造模式",
    "design" to "设计模式",
  )

  /** 宿主给的名字为空、或就是把 id 当名字时，用中文名兜底。 */
  fun displayName(id: String, hostName: String): String {
    if (hostName.isNotEmpty() && hostName != id) return hostName
    return builtInNames[id] ?: hostName.ifEmpty { id }
  }

  /** 展示名去掉「模式」二字：宿主给的是「标准模式」，界面只画「标准」。 */
  fun shortName(name: String): String {
    val short = name.removeSuffix("模式").trim()
    return if (short.isEmpty()) name else short
  }

  fun parse(value: JSONObject): Snapshot {
    val arr = value.optJSONArray("items") ?: JSONArray()
    val modes = ArrayList<Mode>()
    for (i in 0 until arr.length()) {
      val row = arr.optJSONObject(i) ?: continue
      val id = row.optString("id", "")
      if (id.isEmpty()) continue
      val hostName = row.optString("name", id)
      modes.add(Mode(id, displayName(id, hostName), row.optString("description", ""), row.optBoolean("isDefault", false)))
    }
    return Snapshot(modes, value.optString("current", ""), value.optString("defaultId", ""))
  }

  /** 读缓存。坏数据整份丢掉，不让一条残缺记录把模式面板画空。 */
  fun cached(context: Context, serverId: String): Snapshot {
    if (serverId.isEmpty()) return Snapshot(emptyList(), "", "")
    return try {
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val root = JSONObject(prefs.getString(KEY_CACHE, "{}") ?: "{}")
      val row = root.optJSONObject(serverId) ?: return Snapshot(emptyList(), "", "")
      val snap = parse(JSONObject().put("items", row.optJSONArray("items") ?: JSONArray())
        .put("defaultId", row.optString("defaultId", "")))
      snap
    } catch (_: Throwable) {
      Snapshot(emptyList(), "", "")
    }
  }

  /** 同步到的清单立刻落盘，按机器分桶；current 属于会话，不写缓存。 */
  fun remember(context: Context, serverId: String, snap: Snapshot) {
    if (serverId.isEmpty() || snap.modes.isEmpty()) return
    try {
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val root = try {
        JSONObject(prefs.getString(KEY_CACHE, null) ?: "{}")
      } catch (_: Throwable) {
        JSONObject()
      }
      val arr = JSONArray()
      snap.modes.forEach { arr.put(JSONObject()
        .put("id", it.id).put("name", it.name).put("description", it.description)
        .put("isDefault", it.isDefault)) }
      root.put(serverId, JSONObject().put("items", arr).put("defaultId", snap.defaultId))
      prefs.edit().putString(KEY_CACHE, root.toString()).apply()
    } catch (_: Throwable) {
    }
  }

  /**
   * 懒同步：同一进程同一台机器只跑一次。回调在调用方线程上执行，UI 更新由调用方 post。
   * 同步失败不报错，回缓存；缓存也没有就回空清单，让浮窗只留「默认」一行。
   */
  fun syncOnce(
    context: Context,
    serverId: String,
    relayPort: Int,
    sessionId: String,
    done: (Snapshot) -> Unit,
  ) {
    val cached = cached(context, serverId)
    if (serverId.isEmpty() || relayPort <= 0) {
      done(cached)
      return
    }
    val first = synchronized(synced) { synced.add(serverId) }
    // 清单本身每个进程只拉一次；带 sessionId 是读这条会话的当前模式，每次进会话都要读。
    if (!first && sessionId.isEmpty()) {
      done(cached)
      return
    }
    val body = JSONObject().put("action", "modes.list")
    if (sessionId.isNotEmpty()) body.put("sessionId", sessionId)
    NativeCapabilities.call(relayPort, body) { result ->
      if (!result.optBoolean("ok")) {
        done(cached)
        return@call
      }
      val fresh = parse(result)
      if (fresh.modes.isNotEmpty()) remember(context, serverId, fresh)
      done(if (fresh.modes.isNotEmpty()) fresh else cached)
    }
  }
}
