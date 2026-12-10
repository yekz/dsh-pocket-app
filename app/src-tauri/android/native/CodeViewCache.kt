package com.yekz.dshpocket.native

import android.content.Context
import java.io.File

/**
 * 原生代码查看器的文件副本。
 *
 * 工作区文件由 [NativeShell.fetchFile] 经 Rust 桥按机器 id 拉取。正文只写 App 私有
 * filesDir，不写外部存储。键仍是完整路径展平后的名字，保证同名文件在不同目录不互相覆盖。
 *
 * 机器归属放在旁车 `<key>.machine` 里，不改正文格式：
 * 旧版本落下的文件没有旁车，按用户选择归到当前电脑。清除时只删本地副本，
 * 电脑上的原文件不动，下次点开会重新拉一份。
 */
object CodeViewCache {

  private const val DIR_NAME = "code-view"
  private const val OWNER_SUFFIX = ".machine"

  private var root: File? = null

  fun init(context: Context) {
    root = File(context.filesDir, DIR_NAME).apply { mkdirs() }
  }

  /** 写入端与读取端都经过这里，避免两处各拼一遍路径。 */
  fun fileFor(path: String): File =
    File(root ?: error("CodeViewCache 未初始化"), keyOf(path))

  /** 写正文与机器标记。写失败只影响缓存，不影响回给查看器的内容。 */
  fun store(machine: String, path: String, text: String) {
    val file = try {
      fileFor(path)
    } catch (_: Throwable) {
      return
    }
    try {
      file.parentFile?.mkdirs()
      file.writeText(text, Charsets.UTF_8)
      if (machine.isNotEmpty()) {
        File(file.absolutePath + OWNER_SUFFIX).writeText(machine, Charsets.UTF_8)
      }
    } catch (_: Throwable) {
      // 缓存写不进去不能把拉取结果变成失败。
    }
  }

  fun read(path: String): String? = try {
    fileFor(path).takeIf { it.isFile }?.readText(Charsets.UTF_8)
  } catch (_: Throwable) {
    null
  }

  /** 按机器汇总占用；没有旁车的旧条目算在当前电脑上。 */
  fun bytesByMachine(current: String): Map<String, Long> {
    val dir = root ?: return emptyMap()
    val out = HashMap<String, Long>()
    for (file in dir.listFiles() ?: emptyArray()) {
      if (!file.isFile || file.name.endsWith(OWNER_SUFFIX)) continue
      val owner = ownerOf(file, current)
      out[owner] = (out[owner] ?: 0L) + file.length()
    }
    return out
  }

  /** 只清指定电脑的本地副本，旁车一起删。 */
  fun clear(machine: String, current: String): String {
    if (machine.isBlank()) return GeneratedStrings.t("没有机器标识，未清空")
    return clearWhere(current, GeneratedStrings.t("已清空「{machine}」的文件缓存", mapOf("machine" to machine.toString()))) { it == machine }
  }

  /** 清掉不属于地址簿里任何一台电脑的残留副本。 */
  fun clearUnknown(known: Set<String>, current: String): String =
    clearWhere(current, GeneratedStrings.t("已清空未归属的文件缓存")) { it !in known }

  private fun clearWhere(current: String, done: String, match: (String) -> Boolean): String {
    val dir = root ?: return GeneratedStrings.t("缓存目录未就绪")
    var bytes = 0L
    var count = 0
    for (file in dir.listFiles() ?: emptyArray()) {
      if (!file.isFile || file.name.endsWith(OWNER_SUFFIX)) continue
      if (!match(ownerOf(file, current))) continue
      bytes += file.length()
      File(file.absolutePath + OWNER_SUFFIX).delete()
      if (file.delete()) count += 1
    }
    return if (count == 0) GeneratedStrings.t("没有可清理的文件缓存") else GeneratedStrings.t("{done} {count} 个（{bytes}）", mapOf("done" to done.toString(), "count" to count.toString(), "bytes" to PluginCache.mb(bytes)))
  }

  private fun ownerOf(file: File, current: String): String =
    File(file.absolutePath + OWNER_SUFFIX).takeIf { it.isFile }
      ?.readText()?.trim()?.ifEmpty { current }
      ?: current

  private fun keyOf(path: String): String =
    path.replace(Regex("[\\\\/:*?\"<>|]"), "_")
}
