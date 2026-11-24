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
        entry.delete()
        return null
      }
      val len = ByteBuffer.wrap(raw, MAGIC.length, 4).order(ByteOrder.BIG_ENDIAN).getInt()
      if (len <= 0 || len > MAX_ENTRY_BYTES || len != raw.size - HEADER_BYTES) {
        entry.delete()
        return null
      }
      raw.copyOfRange(HEADER_BYTES, raw.size)
    } catch (_: Throwable) {
      entry.delete()
      misses += 1
      return null
    }
    entry.setLastModified(System.currentTimeMillis())
    hits += 1
    servedBytes += bytes.size
    return bytes
  }

  /** 写失败不能影响取图：临时文件删掉，正式条目保持原样。 */
  fun put(attachmentId: String, bytes: ByteArray) {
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
        entry.setLastModified(System.currentTimeMillis())
        prune(dir)
      }
    } catch (_: Throwable) {
      tmp.delete()
    }
  }

  /** 只给日志用，避免为一行读数再查一次盘。 */
  fun describe(): String =
    "图片缓存 命中=$hits 未命中=$misses 已服务=${servedBytes / 1024}KB 目录=${root?.path ?: "未初始化"}"

  /** 定长十六进制，既避免路径穿越，也避免非法 id 拼出超长文件名。 */
  private fun key(attachmentId: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(attachmentId.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it.toInt() and 0xff) }
  }

  /** 淘汰只针对正式条目；半写的 .tmp 由下一次写入自己覆盖。 */
  private fun prune(dir: File) {
    val files = dir.listFiles { f -> f.isFile && !f.name.endsWith(".tmp") } ?: return
    var total = files.sumOf { it.length() }
    if (total <= MAX_TOTAL_BYTES) return
    for (file in files.sortedBy { it.lastModified() }) {
      if (total <= MAX_TOTAL_BYTES) break
      val size = file.length()
      if (file.delete()) total -= size
    }
  }
}
