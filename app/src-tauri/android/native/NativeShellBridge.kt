package com.yekz.dshpocket.native

import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors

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

  /** 单线程足够：请求本来就该串行，多线程只会把同一台电脑探三遍。 */
  private val worker = Executors.newSingleThreadExecutor { r ->
    Thread(r, "native-shell-bridge").apply { isDaemon = true }
  }

  fun submit(method: String, paramsJson: String = "{}"): CompletableFuture<String> =
    CompletableFuture.supplyAsync({ call(method, paramsJson) }, worker)

  fun callSync(method: String, paramsJson: String = "{}"): String =
    try {
      call(method, paramsJson)
    } catch (e: Throwable) {
      "{\"error\":\"bridge failed: " + (e.message ?: e.javaClass.simpleName) + "\"}"
    }
}
