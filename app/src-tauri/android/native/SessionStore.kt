package com.yekz.dshpocket.native

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.ArrayDeque
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * 原生聊天页的设备侧会话副本。
 *
 * 电脑上的 DSH 宿主已经有一份 append-only 会话日志。这里再存一份，是为了手机离线也能
 * 打开会话，以及冷启动不用等网络往返。正文只写 App 私有 filesDir，不写外部存储。
 *
 * 三种写法的分工：
 * - 历史整页来自 /native/history，原样写进 pages/，View 拿到的形状与网络回包一致；
 * - SSE 里的 session/event 带宿主 seq，按 seq 追加到 events.jsonl，逐字分片不落盘；
 * - 索引记水位与格式版本。水位用宿主 seq，不用 SSE id，后者在插件重启后会归零。
 *
 * 所有文件改动都在单写线程或后台请求线程完成；主线程只读内存里的小对象。
 */
object SessionStore {
  /** 改落盘方式就换版本。老条目一律当没命中，不猜。 */
  const val FORMAT = "v1"

  /** 与 lib/native/history.mjs 的 DURATION_VERSION 同值，跨语言由守卫比对。 */
  const val DURATION_VERSION = 3

  private const val DIR_NAME = "native-session-cache"
  private const val PAGES_DIR = "pages"
  private const val INDEX_NAME = "index.json"
  private const val EVENTS_NAME = "events.jsonl"
  private const val MAX_SESSION_BYTES = 24L * 1024 * 1024
  private const val MAX_TOTAL_BYTES = 256L * 1024 * 1024
  private const val FLUSH_MS = 250L
  private const val BATCH_BYTES = 32 * 1024
  private const val MAX_BATCH = 128

  private data class Queued(val dir: File, val key: String, val seq: Long, val line: String)

  @Volatile private var root: File? = null
  @Volatile private var server: String = ""
  private val queueLock = Any()
  private val ioLock = Any()
  private val queue = ArrayDeque<Queued>()
  private var drainScheduled = false
  private val watermarks = ConcurrentHashMap<String, Long>()
  private val writer = Executors.newSingleThreadExecutor { r ->
    Thread(r, "session-store").apply { isDaemon = true }
  }

  fun init(context: Context) {
    root = File(context.filesDir, DIR_NAME).apply { mkdirs() }
  }

  /** 机器维度必须跟着会话走：同名会话在两台电脑上不是同一条。 */
  fun bindServer(id: String) {
    server = id
  }

  /** 图片与文件缓存没有自己的机器管线时，用会话当前绑定的机器作归属。 */
  fun currentMachine(): String = server

  /** 机器目录名是安全化后的 id；弹窗用它把会话副本对回地址簿里的电脑。 */
  fun dirNameOf(machine: String): String = safe(machine)

  /** 按机器目录汇总会话副本占用。键是 [dirNameOf] 的结果，不是原始 id。 */
  fun bytesByMachine(): Map<String, Long> {
    val r = root ?: return emptyMap()
    val out = HashMap<String, Long>()
    for (dir in r.listFiles { f -> f.isDirectory } ?: emptyArray()) {
      val bytes = dir.walkTopDown().filter { it.isFile }.sumOf { it.length() }
      out[dir.name] = (out[dir.name] ?: 0L) + bytes
    }
    return out
  }

  /** 按目录名清一台电脑的会话副本；水印也一起撤掉。 */
  fun clearDir(dirName: String): String {
    if (dirName.isBlank()) return GeneratedStrings.t("没有机器标识，未清空")
    synchronized(ioLock) {
      root?.let { File(it, dirName).deleteRecursively() }
      watermarks.keys.toList()
        .filter { safe(it.substringBefore('/')) == dirName }
        .forEach { watermarks.remove(it) }
    }
    LineRelay.note("cache cleared $dirName")
    return GeneratedStrings.t("已清空「{name}」的会话数据", mapOf("name" to dirName.toString()))
  }

  /** 命中就返回与网络同形状的回包；读坏即删，交给调用方走网络。 */
  fun page(sessionId: String, before: Int, limit: Int, beforeSeq: Int = 0): JSONObject? {
    val base = baseOf(sessionId) ?: return null
    val file = File(File(base, PAGES_DIR), pageName(before, limit, beforeSeq))
    if (!file.isFile) return null
    val body = try {
      val parsed = JSONObject(file.readText(Charsets.UTF_8))
      if (!parsed.optBoolean("ok", false)) throw IllegalArgumentException("not ok")
      parsed
    } catch (_: Throwable) {
      file.delete()
      return null
    }
    // 旧时长口径的页没有版本标记。删掉重拉一次，之后缓存页就带正确耗时。
    if (body.optInt("durationVersion", 0) != DURATION_VERSION) {
      file.delete()
      LineRelay.note("cache old duration ${short(server)} ${short(sessionId)}")
      return null
    }
    // 页面停在旧水位就别给 View。新事件已经进了 events.jsonl，但整页正文还没重拉。
    val key = keyOf(server, sessionId)
    if (watermarkOf(base, key) > body.optLong("latestSeq", 0L)) {
      file.delete()
      LineRelay.note("cache stale ${short(server)} ${short(sessionId)}")
      return null
    }
    file.setLastModified(System.currentTimeMillis())
    LineRelay.note("cache hit ${short(server)} ${short(sessionId)} before=$before limit=$limit")
    return body
  }

  /** 网络回包先落盘再由调用方渲染。宿主 seq 回退说明会话被压缩或重建，整份作废。 */
  fun storePage(sessionId: String, before: Int, limit: Int, body: JSONObject, beforeSeq: Int = 0) {
    var base = baseOf(sessionId) ?: return
    if (!body.optBoolean("ok", false)) return
    val latest = body.optLong("latestSeq", 0L)
    val key = keyOf(server, sessionId)
    val prev = watermarkOf(base, key)
    if (latest > 0 && latest < prev) {
      LineRelay.note("cache reset ${short(server)} ${short(sessionId)} $prev→$latest")
      clearSession(server, sessionId)
      watermarks.remove(key)
      base = baseOf(sessionId) ?: return
    }
    synchronized(ioLock) {
      val pages = File(base, PAGES_DIR).apply { mkdirs() }
      atomicWrite(File(pages, pageName(before, limit, beforeSeq)), body.toString())
      if (latest > 0) {
        watermarks[key] = maxOf(prev, latest)
        writeIndex(base, watermarks[key] ?: latest)
      }
      pruneLocked()
    }
    LineRelay.note("cache store ${short(server)} ${short(sessionId)} before=$before")
  }

  /**
   * 增量入队。seq 从帧内宿主事件取，不用 SSE id。
   * 去重在入队与落盘各做一次：前者挡重复帧，后者挡写队列里积压的旧帧。
   */
  fun appendEvent(sessionId: String, hostSeq: Long, frame: JSONObject) {
    val base = baseOf(sessionId) ?: return
    if (hostSeq <= 0) return
    val key = keyOf(server, sessionId)
    synchronized(queueLock) {
      if (hostSeq <= (watermarks[key] ?: 0L)) return
      queue.addLast(Queued(base, key, hostSeq, frame.toString()))
      if (!drainScheduled) {
        drainScheduled = true
        writer.execute { drain() }
      }
    }
  }

  /** 删电脑时连正文一起清。这里只按机器键删，不碰其它电脑的副本。 */
  fun clearServer(id: String): String {
    if (id.isEmpty()) return GeneratedStrings.t("没有机器标识，未清空")
    synchronized(ioLock) {
      root?.let { File(it, safe(id)).deleteRecursively() }
      watermarks.keys.toList().filter { it.startsWith(id + "/") }.forEach { watermarks.remove(it) }
    }
    LineRelay.note("cache cleared ${short(id)}")
    return GeneratedStrings.t("已清空「{id}」的会话数据", mapOf("id" to id.toString()))
  }

  private fun clearSession(machine: String, sessionId: String) {
    synchronized(ioLock) {
      root?.let { File(File(it, safe(machine)), safe(sessionId)).deleteRecursively() }
      watermarks.remove(keyOf(machine, sessionId))
    }
  }

  private fun drain() {
    while (true) {
      try {
        Thread.sleep(FLUSH_MS)
      } catch (_: InterruptedException) {
        return
      }
      val batch = synchronized(queueLock) {
        if (queue.isEmpty()) {
          drainScheduled = false
          emptyList<Queued>()
        } else {
          val out = ArrayList<Queued>(MAX_BATCH)
          var bytes = 0
          while (queue.isNotEmpty() && out.size < MAX_BATCH) {
            val item = queue.removeFirst()
            bytes += item.line.length + 1
            out.add(item)
            if (bytes >= BATCH_BYTES) break
          }
          out
        }
      }
      if (batch.isEmpty()) return
      writeBatch(batch)
    }
  }

  private fun writeBatch(batch: List<Queued>) {
    synchronized(ioLock) {
      for (group in batch.groupBy { it.dir.absolutePath }.values) {
        val first = group.first()
        val file = File(first.dir, EVENTS_NAME)
        try {
          FileOutputStream(file, true).use { out ->
            for (item in group) {
              if (item.seq <= (watermarks[item.key] ?: 0L)) continue
              out.write((item.line + "\n").toByteArray(Charsets.UTF_8))
              watermarks[item.key] = item.seq
            }
          }
          writeIndex(first.dir, watermarks[first.key] ?: 0L)
          // 新事件推进了水位，按轮次下标切出来的旧页不再对应同一段正文。整组作废。
          val pages = File(first.dir, PAGES_DIR)
          if (pages.isDirectory) pages.listFiles()?.forEach { it.delete() }
          LineRelay.note("cache stale pages ${short(first.key)}")
          pruneEvents(file)
          pruneLocked()
        } catch (_: Throwable) {
          LineRelay.note("cache write failed ${short(first.key)}")
        }
      }
    }
  }

  private fun baseOf(sessionId: String): File? {
    val r = root ?: return null
    val machine = server.ifEmpty { return null }
    if (sessionId.isEmpty()) return null
    return File(File(r, safe(machine)), safe(sessionId)).apply { mkdirs() }
  }

  private fun watermarkOf(base: File, key: String): Long {
    watermarks[key]?.let { return it }
    val raw = try {
      JSONObject(File(base, INDEX_NAME).readText(Charsets.UTF_8))
    } catch (_: Throwable) {
      return 0L
    }
    if (raw.optString("format", "") != FORMAT) return 0L
    val value = raw.optLong("latestSeq", 0L).coerceAtLeast(0L)
    if (value > 0L) watermarks[key] = value
    return value
  }

  private fun writeIndex(base: File, latest: Long) {
    val body = JSONObject()
      .put("format", FORMAT)
      .put("machine", server)
      .put("latestSeq", latest)
      .put("updatedAt", System.currentTimeMillis())
    atomicWrite(File(base, INDEX_NAME), body.toString())
  }

  private fun atomicWrite(target: File, text: String) {
    val tmp = File(target.absolutePath + ".tmp")
    try {
      tmp.writeText(text, Charsets.UTF_8)
      if (!tmp.renameTo(target)) {
        target.delete()
        tmp.renameTo(target)
      }
    } catch (_: Throwable) {
      tmp.delete()
    }
  }

  private fun pruneEvents(file: File) {
    if (!file.isFile || file.length() <= MAX_SESSION_BYTES) return
    val lines = try {
      file.readLines(Charsets.UTF_8)
    } catch (_: Throwable) {
      return
    }
    val keep = lines.takeLast(lines.size / 2)
    atomicWrite(file, keep.joinToString("\n") + if (keep.isEmpty()) "" else "\n")
  }

  private fun pruneLocked() {
    val r = root ?: return
    val dirs = (r.listFiles { f -> f.isDirectory } ?: return).toMutableList()
    fun total(): Long = dirs.sumOf { dir -> dir.walkTopDown().filter { it.isFile }.sumOf { it.length() } }
    while (total() > MAX_TOTAL_BYTES && dirs.isNotEmpty()) {
      val oldest = dirs.minByOrNull { it.lastModified() } ?: break
      oldest.deleteRecursively()
      dirs.remove(oldest)
      LineRelay.note("cache evicted ${short(oldest.name)}")
    }
  }

  private fun pageName(before: Int, limit: Int, beforeSeq: Int): String = "p_${before}_${limit}_s$beforeSeq.json"

  private fun keyOf(machine: String, sessionId: String): String = "$machine/$sessionId"

  private fun safe(raw: String): String =
    raw.replace(Regex("[^A-Za-z0-9._-]"), "_").take(120).ifEmpty { "_" }

  private fun short(raw: String): String = if (raw.length <= 12) raw else raw.take(8) + "…"
}
