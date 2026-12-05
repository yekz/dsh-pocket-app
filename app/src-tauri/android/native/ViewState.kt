package com.yekz.dshpocket.native

import org.json.JSONObject

/**
 * Rust `view_state::ViewState` 的 Kotlin 投影：nav 事件下发的单一权威视图状态。
 *
 * 三栏（顶栏 / 底栏 / 会话抽屉）与设置面板都从这一份派生状态刷新，不再各自读
 * bootstrap 快照或 localStorage 镜像。pageKind 由 Rust 算好后下发，Kotlin 不
 * 重复从 URL scheme 猜——那正是 0.3.194 「原生页被后台冲成网页」的病根。
 *
 * 只做容错解析，不缓存、不推断：字段缺失或类型不对都退默认值，永远不抛异常。
 */
internal data class ViewState(
  val seq: Long = 0,
  /** Rust 推事件统一带的全局代次，与 seq 的导航回合语义不同。 */
  val gen: Long = 0,
  /** 该 kind 的单调帧序。同一 gen 的连续两帧靠它区分，避免被当作重复帧丢掉。 */
  val eventSeq: Long = 0,
  val serverId: String = "",
  val sessionId: String = "",
  val viewMode: String = "web",
  val pageKind: String = "remote",
  val url: String = "",
) {
  companion object {
    /** 从 nav 事件载荷解析；整包不可解析返回 null，调用方据此跳过本次刷新。 */
    fun fromNav(raw: String): ViewState? {
      val o: JSONObject = Json.parseObject(raw) ?: return null
      val mode = Json.str(o, "viewMode", "web")
      return ViewState(
        seq = Json.long(o, "seq"),
        gen = Json.long(o, "gen"),
        eventSeq = Json.long(o, "eventSeq"),
        serverId = Json.str(o, "serverId"),
        sessionId = Json.str(o, "sessionId"),
        viewMode = if (mode == "native") "native" else "web",
        pageKind = Json.str(o, "pageKind", "remote"),
        url = Json.str(o, "url"),
      )
    }
  }
}
