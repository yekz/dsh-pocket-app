package com.yekz.dshpocket.native

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.security.MessageDigest

/**
 * 插件包的本地缓存。
 *
 * 为什么在网络层做：DSH 首屏要拉 55 个插件的 client bundle（未压缩 23.9 MB，gzip 后约
 * 7.5 MB），它们被合成少数几个 `/plugins/??a/client.js,b/client.js&rev=…` 请求。WebView
 * 自己的缓存按 origin 分区，而这里的 origin 是 `127.0.0.1:<port>`，一次冷启动、一次端口
 * 被占、一次换电脑，缓存就整片作废；走中转时那 7.5 MB 要几十秒。中继是唯一每字节都经过
 * 且知道「这是哪台电脑」的地方，所以缓存放这里。
 *
 * 三条规则：
 *
 * 1. **只缓存 `/plugins/` 的 GET**。URL 里带着由产物 mtime/ctime/size 算出的 `rev`，内容
 *    永远不会变，所以命中就是命中，不需要过期判断，也不需要向电脑侧确认。
 * 2. **键就是整条路径**。路径里已经带了 `rev`，而 `rev` 是从那台电脑上产物算出来的，所以
 *    机器的身份已经含在里面了。不能再把 Host 拼进键：同一台电脑三条线路的 Host 各不相同
 *    （内网 IP / 中转域名 / tc 地址），拼进去等于换线就丢缓存——而换线恰恰是最需要它的时候。
 * 3. **只认带 `rev=` 的请求**。没有 rev 的 `/plugins/` 路径内容可能变，缓存了就永远拿旧的。
 * 4. **命中就完全不碰线路**。字节直接从磁盘写到页面，换线、弱网、中转断流都与它无关。
 *
 * 代价是磁盘：默认上限 256 MB，超了按最后使用时间淘汰最旧的。手动「清空并重新下载」删光
 * 所有条目——需要这条路，是因为 `rev` 只看文件元数据，插件重装可能让内容变了而 rev 没变。
 */
object PluginCache {

  private const val DIR_NAME = "plugin-cache"

  /** 总上限。一次首屏约 7.5 MB，256 MB 够放十几套电脑 × 版本的组合。 */
  private const val MAX_TOTAL_BYTES = 256L * 1024 * 1024

  /** 单个响应上限。超过这个数只能是异常响应，别往内存里搬。 */
  const val MAX_ENTRY_BYTES = 24 * 1024 * 1024

  private val lock = Any()
  private var root: File? = null

  @Volatile private var hits = 0
  @Volatile private var misses = 0
  @Volatile private var servedBytes = 0L
  @Volatile private var fetchedBytes = 0L

  fun init(context: Context) {
    val dir = File(context.cacheDir, DIR_NAME)
    dir.mkdirs()
    root = dir
  }

  /**
   * 只认插件包：`/plugins/` 下、带 `rev=` 的 GET。
   *
   * 页面、RPC、SSE 一律不缓存——它们随时变。没有 rev 的插件路径也不缓存：URL 不变而内容
   * 可能变，缓存了就再也刷不掉。
   */
  fun wants(method: String, path: String): Boolean =
    method == "GET" && path.startsWith("/plugins/") && path.contains("rev=")

  /**
   * 命中就写完整个响应并返回 true，调用方不要再碰上游。
   *
   * 这里不处理 `If-None-Match`：字节本来就在本地，回 200 比回 304 更省事，也少一次往返的
   * 状态判断；页面拿到的内容完全一样。
   */
  fun serve(path: String, out: OutputStream): Boolean {
    val base = entry(path) ?: return false
    val body = File(base, "body")
    val head = File(base, "head")
    if (!body.isFile || !head.isFile) return false
    val lines = try {
      head.readLines(Charsets.ISO_8859_1)
    } catch (_: Throwable) {
      return false
    }
    if (lines.isEmpty()) return false
    return try {
      val size = body.length()
      val sb = StringBuilder()
      sb.append(lines.first()).append("\r\n")
      for (line in lines.drop(1)) {
        if (line.isNotEmpty()) sb.append(line).append("\r\n")
      }
      sb.append("Content-Length: ").append(size).append("\r\n\r\n")
      out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
      body.inputStream().use { it.copyTo(out, 16 * 1024) }
      out.flush()
      // 记一次使用，淘汰时才知道谁最冷。
      body.setLastModified(System.currentTimeMillis())
      hits += 1
      servedBytes += size
      true
    } catch (_: Throwable) {
      false
    }
  }

  /** 落盘一份刚转发过的响应。只在完整读完、且不是分块之外的特殊响应时调。 */
  fun store(path: String, statusLine: String, headers: List<String>, body: ByteArray) {
    if (body.isEmpty() || body.size > MAX_ENTRY_BYTES) return
    val base = entry(path) ?: return
    try {
      base.mkdirs()
      val kept = headers.filter { line ->
        when (nameOf(line)) {
          "content-length", "transfer-encoding", "connection", "keep-alive", "set-cookie" -> false
          else -> line.isNotEmpty()
        }
      }
      val sb = StringBuilder()
      sb.append(statusLine).append('\n')
      for (line in kept) sb.append(line).append('\n')
      File(base, "head").writeText(sb.toString(), Charsets.ISO_8859_1)
      File(base, "body").writeBytes(body)
      File(base, "body").setLastModified(System.currentTimeMillis())
      misses += 1
      fetchedBytes += body.size
      prune()
    } catch (_: Throwable) {
      // 缓存写不进去不能影响这次访问：调用方已经把字节转给页面了。
    }
  }

  /**
   * 这次打开会话消耗/节省了多少插件流量，写给进度层看。
   *
   * 用户要分辨的是「重下」还是「解析」：命中为 0 次且下载为 0 字节，说明字节来自本地，
   * 那几秒是 JS 解析与插件激活；下载量接近 7.5 MB 才是真的重下。
   */
  fun summary(): String {
    val total = hits + misses
    if (total == 0) return "插件包全来自本地缓存"
    if (misses == 0) return "插件包 ${hits} 次全命中缓存"
    return "插件包 下载 ${mb(fetchedBytes)}，命中 ${hits} 次"
  }

  fun resetStats() {
    hits = 0
    misses = 0
    servedBytes = 0L
    fetchedBytes = 0L
  }

  /** 给诊断面板读：条目数、占用、本次命中与下载。 */
  fun statusJson(): JSONObject {
    val all = entries()
    var bytes = 0L
    for (e in all) bytes += e.length()
    return JSONObject()
      .put("entries", all.size / 2)
      .put("bytes", bytes)
      .put("hits", hits)
      .put("misses", misses)
      .put("served", servedBytes)
      .put("fetched", fetchedBytes)
  }

  fun describe(): String {
    val all = entries()
    var bytes = 0L
    for (e in all) bytes += e.length()
    return "${all.size / 2} 个 · ${mb(bytes)}"
  }

  /** 清空并让下一次打开重新下载。返回清掉了什么，给提示用。 */
  fun clear(): String {
    synchronized(lock) {
      val dir = root ?: return "缓存目录未就绪"
      val all = dir.listFiles() ?: return "缓存目录未就绪"
      var bytes = 0L
      var count = 0
      for (d in all) {
        for (f in d.listFiles() ?: emptyArray()) bytes += f.length()
        if (d.isDirectory) count += 1
        d.deleteRecursively()
      }
      dir.mkdirs()
      resetStats()
      return "已清空 $count 个条目（${mb(bytes)}）"
    }
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  /** 一个条目 = 目录（head + body）。键就是整条路径：里面的 rev 已经绑死了内容与出处。 */
  private fun entry(path: String): File? {
    val dir = root ?: return null
    return File(dir, sha1(path))
  }

  private fun entries(): List<File> {
    val dir = root ?: return emptyList()
    val out = ArrayList<File>()
    for (d in dir.listFiles() ?: emptyArray()) {
      if (!d.isDirectory) continue
      File(d, "head").takeIf { it.isFile }?.let { out.add(it) }
      File(d, "body").takeIf { it.isFile }?.let { out.add(it) }
    }
    return out
  }

  /** 超过上限就按最后使用时间淘汰最旧的条目，直到回到上限之内。 */
  private fun prune() {
    val dir = root ?: return
    val bodies = (dir.listFiles() ?: emptyArray())
      .filter { it.isDirectory }
      .mapNotNull { File(it, "body").takeIf { f -> f.isFile } }
    var total = bodies.sumOf { it.length() }
    if (total <= MAX_TOTAL_BYTES) return
    for (f in bodies.sortedBy { it.lastModified() }) {
      if (total <= MAX_TOTAL_BYTES) break
      total -= f.length()
      f.parentFile?.deleteRecursively()
    }
  }

  private fun nameOf(header: String): String = header.substringBefore(':').trim().lowercase()

  private fun mb(bytes: Long): String = String.format(java.util.Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))

  private fun sha1(text: String): String {
    val md = MessageDigest.getInstance("SHA-1")
    val raw = md.digest(text.toByteArray(Charsets.UTF_8))
    val sb = StringBuilder(raw.size * 2)
    for (b in raw) sb.append(String.format(java.util.Locale.US, "%02x", b))
    return sb.toString()
  }
}
