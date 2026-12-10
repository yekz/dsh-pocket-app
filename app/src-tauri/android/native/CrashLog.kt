package com.yekz.dshpocket.native

import android.content.Context
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 崩溃记录：和诊断日志分开放。
 *
 * 为什么单独一份：诊断日志是「运行过程」，几百行桥调用会把崩溃那几行顶掉，
 * 而且它写盘要经 JNI 桥——进程正要死的时候，那条异步调用可能永远发不出去。
 * 这里只用最朴素的 `File.appendText`：不碰桥、不碰协程，异常处理里能跑。
 *
 * 两台机器写同一个文件：Kotlin 的未捕获异常、Rust 的 panic 钩子都追加到
 * `files/crash.txt`（Rust 侧 `native_log.rs::install_panic_hook`）。
 */
object CrashLog {
  /** 单条堆栈最多留这么多字，够看崩在哪一行，又不至于把文件撑爆。 */
  private const val STACK_LIMIT = 8000

  /** 文件超过这个大小就砍掉前半段：崩溃记录只留最近的才有用。 */
  private const val CAP_BYTES = 256L * 1024

  private var file: File? = null

  /** 必须在任何线程崩之前调用：拿不到 filesDir 就只能记在内存里，重启即丢。 */
  fun init(context: Context) {
    file = File(context.filesDir, "crash.txt")
  }

  /** 记录一次未捕获异常。第一条路径必须是同步写文件，之后才轮到诊断日志。 */
  fun record(threadName: String, error: Throwable) {
    val text = buildString {
      append(stamp())
      append("  未捕获异常  ")
      append(threadName)
      append(" : ")
      append(error.javaClass.name)
      append(" : ")
      append(error.message ?: "(no message)")
      append('\n')
      append(error.stackTraceToString().take(STACK_LIMIT))
      append("\n\n")
    }
    append(text)
  }

  /** 追加一段已经拼好的文本（Rust 侧 panic 也走这里，见 NativeShell 的桥兜底）。 */
  fun append(text: String) {
    val path = file ?: return
    try {
      if (path.length() > CAP_BYTES) {
        val tail = path.readText().takeLast((CAP_BYTES / 2).toInt())
        path.writeText(tail)
      }
      path.appendText(text)
    } catch (_: Throwable) {
      // 崩溃路径上不能再抛：写不进去就算了，外面还有系统 tombstone。
    }
  }

  fun read(): String = try {
    file?.takeIf { it.exists() }?.readText().orEmpty()
  } catch (_: Throwable) {
    ""
  }

  fun clear(): String {
    val path = file ?: return GeneratedStrings.t("没有可清的文件")
    return try {
      val size = path.length()
      if (size == 0L) GeneratedStrings.t("本来就没有记录") else {
        path.writeText("")
        GeneratedStrings.t("已清空 {size} KB", mapOf("size" to (size / 1024).toString()))
      }
    } catch (_: Throwable) {
      GeneratedStrings.t("清空失败")
    }
  }

  /** 设置页那一行显示的文字：有几条、多大。 */
  fun summary(): String {
    val path = file ?: return GeneratedStrings.t("不可用")
    val size = path.length()
    if (size == 0L) return GeneratedStrings.t("无")
    val count = try {
      path.readText().lines().count { it.contains("未捕获异常") || it.startsWith("20") && it.contains("PANIC") }
    } catch (_: Throwable) {
      0
    }
    return GeneratedStrings.t("{count} 条 · {size} KB", mapOf("count" to count.toString(), "size" to (size / 1024).toString()))
  }

  private fun stamp(): String =
    SimpleDateFormat("MM-dd HH:mm:ss", Locale.US).format(Date())
}
