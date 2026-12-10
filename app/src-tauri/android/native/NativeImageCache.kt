package com.yekz.dshpocket.native

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest

/**
 * 会话图片字节的落盘缓存。
 *
 * 内存里的 `sessionThumbs` 只活一次会话：换会话就清，切回去又要按引用现取一遍字节。
 * 这里把宿主返回的原始图片字节落到 app 的 cacheDir，键只取 attachmentId。
 * 附件 id 内容寻址、字节不可变，所以命中不需要 TTL，也不需要回源校验。
 * 跨会话、跨线路、甚至断网后切回有图会话，都能直接命中本地字节。
 *
 * 单文件自带 magic 与长度：写到一半被杀进程留下的残文件、老版本格式的条目，
 * 一律按未命中删掉重下，不能让坏字节流进解码器。
 */
object NativeImageCache {

  private const val DIR_NAME = "native-image-cache"

  /** 机器归属写在旁车文件里，单条图片格式与 SHA-256 键都不动。 */
  private const val OWNER_SUFFIX = ".machine"

  /** 格式版本写在文件头里；改了落盘方式就换 magic，旧条目自动作废。 */
  private const val MAGIC = "DSHPIMG1"

  private const val HEADER_BYTES = 8 + 4

  /** 与 Node 侧 MAX_IMAGE_BASE64_CHARS 同口径，解码后的字节只会更少。 */
  private const val MAX_ENTRY_BYTES = 4 * 1024 * 1024

  /** 用户确认的总上限；按最后使用时间淘汰最旧的。 */
  private const val MAX_TOTAL_BYTES = 256L * 1024 * 1024

  private val lock = Any()
  private var root: File? = null

  @Volatile private var hits = 0
  @Volatile private var misses = 0
  @Volatile private var servedBytes = 0L

  fun init(context: Context) {
    val dir = File(context.cacheDir, DIR_NAME)
    dir.mkdirs()
    root = dir
  }

  /** 未初始化、坏条目、超限都回 null；调用方照旧走网络。 */
  fun get(attachmentId: String): ByteArray? {
    val dir = root ?: return null
    if (attachmentId.isEmpty()) return null
    val name = key(attachmentId)
    val entry = File(dir, name)
    if (!entry.isFile) {
      misses += 1
      return null
    }
    val bytes = try {
      val raw = entry.readBytes()
      if (raw.size < HEADER_BYTES || String(raw, 0, MAGIC.length, Charsets.US_ASCII) != MAGIC) {
        File(entry.absolutePath + OWNER_SUFFIX).delete()
      entry.delete()
        return null
      }
      val len = ByteBuffer.wrap(raw, MAGIC.length, 4).order(ByteOrder.BIG_ENDIAN).getInt()
      if (len <= 0 || len > MAX_ENTRY_BYTES || len != raw.size - HEADER_BYTES) {
        File(entry.absolutePath + OWNER_SUFFIX).delete()
      entry.delete()
        return null
      }
      raw.copyOfRange(HEADER_BYTES, raw.size)
    } catch (_: Throwable) {
      File(entry.absolutePath + OWNER_SUFFIX).delete()
      entry.delete()
      misses += 1
      return null
    }
    entry.setLastModified(System.currentTimeMillis())
    hits += 1
    servedBytes += bytes.size
    return bytes
  }

  /** 旧调用方不传机器时写入空归属；读取路径不依赖旁车。 */
  fun put(attachmentId: String, bytes: ByteArray) = put(attachmentId, bytes, "")

  /** 写失败不能影响取图：临时文件删掉，正式条目保持原样。 */
  fun put(attachmentId: String, bytes: ByteArray, machine: String) {
    val dir = root ?: return
    if (attachmentId.isEmpty() || bytes.isEmpty() || bytes.size > MAX_ENTRY_BYTES) return
    val name = key(attachmentId)
    val entry = File(dir, name)
    val tmp = File(dir, name + ".tmp")
    try {
      synchronized(lock) {
        dir.mkdirs()
        FileOutputStream(tmp, false).use { out ->
          out.write(MAGIC.toByteArray(Charsets.US_ASCII))
          out.write(ByteBuffer.allocate(4).order(ByteOrder.BIG_ENDIAN).putInt(bytes.size).array())
          out.write(bytes)
          out.flush()
          out.fd.sync()
        }
        if (!tmp.renameTo(entry)) return
        if (machine.isNotEmpty()) {
          File(entry.absolutePath + OWNER_SUFFIX).writeText(machine, Charsets.UTF_8)
        }
        entry.setLastModified(System.currentTimeMillis())
        prune(dir)
      }
    } catch (_: Throwable) {
      tmp.delete()
    }
  }

  /** 按机器汇总占用。没有旁车的旧条目按用户选择归到当前电脑。 */
  fun bytesByMachine(current: String): Map<String, Long> {
    val dir = root ?: return emptyMap()
    val out = HashMap<String, Long>()
    for (entry in entryFiles()) {
      val owner = ownerOf(entry, current)
      out[owner] = (out[owner] ?: 0L) + entry.length()
    }
    return out
  }

  /** 只清指定电脑的图片字节，旁车一起删。 */
  fun clear(machine: String, current: String): String {
    if (machine.isBlank()) return GeneratedStrings.t("没有机器标识，未清空")
    return clearWhere(current, GeneratedStrings.t("已清空「{machine}」的图片缓存", mapOf("machine" to machine.toString()))) { it == machine }
  }

  /** 清掉不属于地址簿里任何一台电脑的残留条目。 */
  fun clearUnknown(known: Set<String>, current: String): String =
    clearWhere(current, GeneratedStrings.t("已清空未归属的图片缓存")) { it !in known }

  private fun clearWhere(current: String, done: String, match: (String) -> Boolean): String {
    var bytes = 0L
    var count = 0
    for (entry in entryFiles()) {
      if (!match(ownerOf(entry, current))) continue
      bytes += entry.length()
      File(entry.absolutePath + OWNER_SUFFIX).delete()
      if (entry.delete()) count += 1
    }
    return if (count == 0) GeneratedStrings.t("没有可清理的图片缓存") else GeneratedStrings.t("{done} {count} 张（{bytes}）", mapOf("done" to done.toString(), "count" to count.toString(), "bytes" to PluginCache.mb(bytes)))
  }

  private fun entryFiles(): List<File> {
    val dir = root ?: return emptyList()
    return (dir.listFiles { f ->
      f.isFile && !f.name.endsWith(".tmp") && !f.name.endsWith(OWNER_SUFFIX)
    } ?: emptyArray()).toList()
  }

  private fun ownerOf(entry: File, current: String): String =
    File(entry.absolutePath + OWNER_SUFFIX).takeIf { it.isFile }
      ?.readText()?.trim()?.ifEmpty { current }
      ?: current

  /** 只给日志用，避免为一行读数再查一次盘。 */
  fun describe(): String =
    GeneratedStrings.t("图片缓存 命中=$hits 未命中=$misses 已服务=${servedBytes / 1024}KB 目录=${root?.path ?: "未初始化"}")

  /** 定长十六进制，既避免路径穿越，也避免非法 id 拼出超长文件名。 */
  private fun key(attachmentId: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(attachmentId.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it.toInt() and 0xff) }
  }

  /** 淘汰只针对正式条目；半写的 .tmp 由下一次写入自己覆盖。 */
  private fun prune(dir: File) {
    val files = dir.listFiles { f ->
      f.isFile && !f.name.endsWith(".tmp") && !f.name.endsWith(OWNER_SUFFIX)
    } ?: return
    var total = files.sumOf { it.length() }
    if (total <= MAX_TOTAL_BYTES) return
    for (file in files.sortedBy { it.lastModified() }) {
      if (total <= MAX_TOTAL_BYTES) break
      val size = file.length()
      if (file.delete()) total -= size
    }
  }
}
