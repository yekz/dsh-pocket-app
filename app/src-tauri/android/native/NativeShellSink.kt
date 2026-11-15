package com.yekz.dshpocket.native

import android.os.Handler
import android.os.Looper

/**
 * Rust → Kotlin 的事件入口。Rust 在后台线程调 [onEvent]，
 * 这里立刻转到主线程再分发给订阅者——订阅者可以直接改 View。
 *
 * 为什么不用 Tauri 的 event 通道：原生壳没有页面，JS 侧那条 emit 走不通。
 */
object NativeShellSink {

  /** 与 Rust 侧 `native_bridge::push_event` 的 kind 一致。 */
  const val KIND_STATUS = "status"
  const val KIND_SESSIONS = "sessions"
  const val KIND_UPDATE = "update"
  const val KIND_VIEW = "view"

  fun interface Listener {
    fun onEvent(kind: String, payloadJson: String)
  }

  private val main = Handler(Looper.getMainLooper())
  private val listeners = ArrayList<Listener>()

  @JvmStatic
  fun onEvent(kind: String, payloadJson: String) {
    // 主线程已经就位时直接跑，省一次排队；后台线程则 post 过去。
    if (Looper.myLooper() == Looper.getMainLooper()) {
      dispatch(kind, payloadJson)
    } else {
      main.post { dispatch(kind, payloadJson) }
    }
  }

  private fun dispatch(kind: String, payloadJson: String) {
    // 拷贝一份再遍历：回调里可能会注销自己。
    val snapshot = synchronized(listeners) { listeners.toList() }
    for (l in snapshot) {
      try {
        l.onEvent(kind, payloadJson)
      } catch (e: Throwable) {
        // 一个监听者抛错不能连坐其它人。
        android.util.Log.w("DshPocket", "shell listener failed: " + e.message)
      }
    }
  }

  fun add(listener: Listener) {
    synchronized(listeners) { listeners.add(listener) }
  }

  fun remove(listener: Listener) {
    synchronized(listeners) { listeners.remove(listener) }
  }
}
