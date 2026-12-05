package com.yekz.dshpocket.native

import org.json.JSONObject
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors

/**
 * 桥回包的代次与身份信封。Rust 在 native_bridge::dispatch 里统一加，
 * 老插件 / 冷启动早帧没有信封时 gen=0、identity 空，走兼容路径。
 */
internal data class BridgeReply(val gen: Long, val identity: SessionKey, val body: String, val eventSeq: Long = 0L) {
  val hasEnvelope: Boolean get() = gen > 0L || !identity.isEmpty

  companion object {
    fun parse(raw: String): BridgeReply {
      val obj = try {
        JSONObject(raw)
      } catch (_: Throwable) {
        null
      } ?: return BridgeReply(0L, SessionKey(), raw)
      val gen = obj.optLong("gen", 0L)
      val eventSeq = obj.optLong("eventSeq", 0L)
      val id = obj.optJSONObject("identity")
      val identity = if (id == null) {
        SessionKey()
      } else {
        SessionKey(id.optString("serverId", ""), id.optString("sessionId", ""))
      }
      if (gen == 0L && id == null && eventSeq == 0L) return BridgeReply(0L, SessionKey(), raw)
      obj.remove("gen")
      obj.remove("identity")
      obj.remove("eventSeq")
      return BridgeReply(gen, identity, obj.toString(), eventSeq)
    }
  }
}

/**
 * Kotlin → Rust 的数据桥。
 *
 * **所有方法都异步**：Rust 侧会真去连每台电脑（同步 HTTP，最坏几秒）。
 * 在主线程序列化这些调用，界面直接冻住——这正是这一轮要消灭的现象。
 * 需要结果的调用方拿 [CompletableFuture]：`whenComplete` / `thenAccept` 都在它上面，
 * 普通的 `Future` 没有 `whenComplete`，别换回 `submit` 的返回类型。
 */
object NativeShellBridge {

  init {
    System.loadLibrary("dsh_pocket_app_lib")
  }

  /** 由 Rust 实现。参数与返回都是 JSON 字符串。 */
  @JvmStatic
  private external fun call(method: String, paramsJson: String): String

  /**
   * 一次调用一个线程，不排队。
   *
   * 起先这里是单线程：请求「本来就该串行」，还能避免同一台电脑被探三遍。
   * 真机上这条路会死人——一条 `connect` 卡在不可达的上游时，后面所有调用
   * （抽屉的 sessions、设置页保存、点头打开会话）全排在它后面，界面表现是
   * 「抽屉永远空着 / 点了没反应」，而卡住的其实只是一个请求。
   * Rust 侧状态本来就有锁，并发调用安全；重复探测的代价远小于整条桥堵死。
   */
  private val worker = Executors.newCachedThreadPool { r ->
    Thread(r, "native-shell-bridge").apply { isDaemon = true }
  }

  /**
   * 最近几次桥调用的形状：方法、耗时、返回的前一小段。
   *
   * 真机上「点了没反应」光靠猜没用，也没有 adb：把这条记录挂在设置页最下面，
   * 截一张图就能看出到底是没调用到、超时了，还是返回了 error。
   */
  private val recent = Collections.synchronizedList(ArrayList<String>())

  fun recentCalls(): List<String> = synchronized(recent) { ArrayList(recent) }

  private fun record(method: String, startedAt: Long, result: String) {
    val head = result.replace('\n', ' ').trim().take(120)
    synchronized(recent) {
      recent.add("$method · ${System.currentTimeMillis() - startedAt}ms · $head")
      while (recent.size > 6) recent.removeAt(0)
    }
  }

  /**
   * 回包门控：代次落后或身份不符时返回 null，调用方不得用它改状态。
   * B0 只提供这一处统一判据；B1-B3 把各调用点逐步迁到它上面，
   * 在那之前 [submit] 仍返回裸 body，保证每批可独立回退。
   */
  internal fun guarded(reply: BridgeReply, store: NativeStateStore): BridgeReply? {
    if (reply.gen > 0L && reply.gen <= store.appliedGen) return null
    val mine = store.current.identity
    if (!reply.identity.isEmpty && !mine.isEmpty &&
      (reply.identity.serverId != mine.serverId || reply.identity.sessionId != mine.sessionId)
    ) return null
    return reply
  }

  /** 带信封的桥调用。需要代次与身份判据的调用点用这一条。 */
  internal fun submitReply(method: String, paramsJson: String = "{}"): CompletableFuture<BridgeReply> =
    CompletableFuture.supplyAsync({
      val startedAt = System.currentTimeMillis()
      val out = try {
        call(method, paramsJson)
      } catch (e: Throwable) {
        "{\"error\":\"bridge: " + (e.message ?: e.javaClass.simpleName) + "\"}"
      }
      record(method, startedAt, out)
      BridgeReply.parse(out)
    }, worker)

  fun submit(method: String, paramsJson: String = "{}"): CompletableFuture<String> =
    CompletableFuture.supplyAsync({
      val startedAt = System.currentTimeMillis()
      val out = try {
        call(method, paramsJson)
      } catch (e: Throwable) {
        "{\"error\":\"bridge: " + (e.message ?: e.javaClass.simpleName) + "\"}"
      }
      record(method, startedAt, out)
      // 拆掉信封再交给调用方：现有 33 处 whenComplete 不需要改。
      BridgeReply.parse(out).body
    }, worker)

  fun callSync(method: String, paramsJson: String = "{}"): String =
    try {
      call(method, paramsJson)
    } catch (e: Throwable) {
      "{\"error\":\"bridge failed: " + (e.message ?: e.javaClass.simpleName) + "\"}"
    }
}
