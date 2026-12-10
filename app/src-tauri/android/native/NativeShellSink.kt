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
  /** 单会话权威补丁：Rust 从插件 SSE 解析后推来，Kotlin 按 id 合并到快照。 */
  const val KIND_SESSIONS_PATCH = "sessionsPatch"
  /** 逐台机器逐线拉取时的进度：抽屉等快照期间显示真实等待，不再写死失败文案。 */
  const val KIND_SESSIONS_PROGRESS = "sessionsProgress"
  /** 会话产物快照：Rust 聚合完推过来，右抽屉画在积分面板上方。 */
  const val KIND_ARTIFACTS = "artifacts"
  /** 机器积分快照：Rust 按机器聚合完推过来，右抽屉按当前机器选一行画。 */
  const val KIND_CREDITS = "credits"
  /** App 内 debug 通道：启动端点（scope=channel）与 UI 动作（scope=ui）。 */
  const val KIND_DEBUG = "debug"
  const val KIND_UPDATE = "update"
  const val KIND_VIEW = "view"
  /** Rust 全自动配对成功、tc 地址已写回地址簿，壳据此重拉触发自动建隧道。 */
  const val KIND_TAILCAT_ENROLLED = "tailcatEnrolled"

  /**
   * 「当前打开哪台电脑的哪个会话」的唯一权威下发了。
   *
   * Rust 一次把 NavTarget（含 seq、机器、线路、回环端口、完整入口地址）原子推来。
   * Kotlin 收到后必须**先**把中继目标落地并 navAck，Rust 才继续导航——消除
   * 「active 写了但转发目标还是上一台」导致的白屏 / 503 / 点 A 打开 B。
   */
  const val KIND_NAV = "nav"

  /**
   * 打开会话的进度：点击之后每一步走到了哪里。
   *
   * 走事件而不是让壳自己推：后半程（导航、页面启动、点开会话）只有 Rust 知道。
   */
  const val KIND_OPEN_PROGRESS = "openProgress"

  /**
   * Rust 侧桥上下文注册完成。
   *
   * 壳挂载在 `setup` 之前，冷启动时第一批 bootstrap/status 会拿到 `shell not installed`；
   * 光靠 Kotlin 轮询要么白等要么错过窗口。Rust 注册完就发这一条，壳收到立刻重拉。
   */
  const val KIND_READY = "ready"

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
