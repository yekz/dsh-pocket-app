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
 * 2. **键 = 机器 id + 去掉 `rev` 的路径**。这是「强制缓存」：`rev` 一变（开发期重装插件、
 *    复制插件目录）URL 就变，但那不代表内容真的变了。用户宁可看旧一版，也不想每次都重下
 *    7.5 MB——要新内容时点「清空重下」。
 * 3. **机器 id 而不是 Host**。同一台电脑三条线路的 Host 各不相同（内网 IP / 中转域名 /
 *    tc 地址），用 Host 等于换线就丢缓存；`server.id` 才是不随线路变的那一个。
 * 4. **命中就完全不碰线路**。字节直接从磁盘写到页面，换线、弱网、中转断流都与它无关。
 *
 * 代价是磁盘：默认上限 256 MB，超了按最后使用时间淘汰最旧的。手动「清空并重新下载」删光
 * 所有条目——需要这条路，是因为 `rev` 只看文件元数据，插件重装可能让内容变了而 rev 没变。
 */
object PluginCache {

  /**
   * 一次查缓存的结果。
   *
   * STALE 的意思是「本地有旧版」：页面立刻拿旧包开起来，后台再去把新版抓下来替换。
   * 插件更新因此不需要用户点任何按钮，也不会让人对着转圈等十几秒。
   */
  enum class Hit { MISS, FRESH, STALE }

  private const val DIR_NAME = "plugin-cache"

  /** 总上限。一次首屏约 7.5 MB，256 MB 够放十几套电脑 × 版本的组合。 */
  private const val MAX_TOTAL_BYTES = 256L * 1024 * 1024

  /** 单个响应上限。超过这个数只能是异常响应，别往内存里搬。 */
  /** 条目格式版本：落盘方式改过就换这里，旧条目一律当没命中，不猜。 */
  private const val FORMAT = "v2"

  const val MAX_ENTRY_BYTES = 24 * 1024 * 1024

  private val lock = Any()
  private var root: File? = null

  @Volatile private var hits = 0
  @Volatile private var misses = 0
  @Volatile private var servedBytes = 0L
  @Volatile private var fetchedBytes = 0L

  /** 上一次命中回给页面多少字节。只给日志用，省得为一行日志再查一次盘。 */
  @Volatile private var lastServed = 0L

  fun lastServedBytes(): Long = lastServed

  fun init(context: Context) {
    val dir = File(context.cacheDir, DIR_NAME)
    dir.mkdirs()
    root = dir
  }

  /** 只认插件包：`/plugins/` 下的 GET。页面、RPC、SSE 一律不缓存——它们随时变。 */
  fun wants(method: String, path: String): Boolean =
    method == "GET" && path.startsWith("/plugins/")

  /**
   * 命中就写完整个响应并返回 true，调用方不要再碰上游。
   *
   * 这里不处理 `If-None-Match`：字节本来就在本地，回 200 比回 304 更省事，也少一次往返的
   * 状态判断；页面拿到的内容完全一样。
   */
  fun serve(machine: String, path: String, out: OutputStream): Hit {
    val base = entry(machine, path) ?: return Hit.MISS
    val body = File(base, "body")
    val head = File(base, "head")
    if (!body.isFile || !head.isFile) return Hit.MISS
    // 条目格式与长度都要对得上：老版本写下的条目、或写到一半被中断的条目一旦被当成
    // 命中，页面拿到的是一段坏 JS——白屏，而且看不出原因。宁可删掉重下。
    if (File(base, "format").takeIf { it.isFile }?.readText()?.trim() != FORMAT) {
      base.deleteRecursively()
      return Hit.MISS
    }
    val recorded = File(base, "size").takeIf { it.isFile }?.readText()?.trim()?.toLongOrNull()
    if (recorded == null || recorded != body.length()) {
      base.deleteRecursively()
      return Hit.MISS
    }
    val lines = try {
      head.readLines(Charsets.ISO_8859_1)
    } catch (_: Throwable) {
      return Hit.MISS
    }
    if (lines.isEmpty()) return Hit.MISS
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
      lastServed = size
      val cached = File(base, "rev").takeIf { it.isFile }?.readText()?.trim()
      val wanted = revOf(path)
      if (cached != null && wanted != null && cached != wanted) Hit.STALE else Hit.FRESH
    } catch (_: Throwable) {
      Hit.MISS
    }
  }

  /** 落盘一份刚转发过的响应。只在完整读完、且不是分块之外的特殊响应时调。 */
  fun store(machine: String, path: String, statusLine: String, headers: List<String>, body: ByteArray) {
    if (body.isEmpty() || body.size > MAX_ENTRY_BYTES) return
    val base = entry(machine, path) ?: return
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
      File(base, "machine").writeText(machine)
      File(base, "format").writeText(FORMAT)
      File(base, "size").writeText(body.size.toString())
      revOf(path)?.let { File(base, "rev").writeText(it) }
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
  /** 缓存里最新一条写入的时间，给「多久没更新」的提示用。 */
  fun newestAge(): String {
    val bodies = entries().filter { it.name == "body" }
    val newest = bodies.maxOfOrNull { it.lastModified() } ?: 0L
    if (newest <= 0L) return GeneratedStrings.t("空")
    val days = (System.currentTimeMillis() - newest) / (24L * 60 * 60 * 1000)
    return when {
      days <= 0 -> GeneratedStrings.t("今天更新")
      days == 1L -> GeneratedStrings.t("昨天更新")
      else -> GeneratedStrings.t("{days} 天前更新", mapOf("days" to days.toString()))
    }
  }

  fun summary(): String {
    val total = hits + misses
    if (total == 0) return GeneratedStrings.t("插件包全来自本地缓存")
    if (misses == 0) return GeneratedStrings.t("插件包 {hits} 次全命中缓存", mapOf("hits" to hits.toString()))
    return GeneratedStrings.t("插件包 下载 {size}，命中 {hits} 次", mapOf("size" to mb(fetchedBytes), "hits" to hits.toString()))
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
    return GeneratedStrings.t("{count} 个 · {bytes}", mapOf("count" to (all.size / 2).toString(), "bytes" to mb(bytes)))
  }

  /**
   * 只清某一台电脑的缓存。
   *
   * 电脑端在探测响应里带回插件集合的版本哈希，变了就说明那台机器的插件包换代了——
   * 这台机器旧包必须作废，另一台机器的不该跟着清。条目目录里存了 `machine` 才能反查。
   */
  fun clear(machine: String): String {
    if (machine.isBlank()) return GeneratedStrings.t("没有机器标识，未清空")
    synchronized(lock) {
      val dir = root ?: return GeneratedStrings.t("缓存目录未就绪")
      var count = 0
      var bytes = 0L
      for (d in dir.listFiles() ?: emptyArray()) {
        if (!d.isDirectory) continue
        val owner = File(d, "machine").takeIf { it.isFile }?.readText()?.trim()
        if (owner != machine) continue
        for (f in d.listFiles() ?: emptyArray()) bytes += f.length()
        d.deleteRecursively()
        count += 1
      }
      if (count > 0) {
        resetStats()
        return GeneratedStrings.t("已清掉「{machine}」的插件包 {count} 个（{bytes}）", mapOf("machine" to machine.toString(), "count" to count.toString(), "bytes" to mb(bytes)))
      }
      return GeneratedStrings.t("「{machine}」没有插件缓存", mapOf("machine" to machine.toString()))
    }
  }

  /** 按机器汇总占用，给设置页弹窗逐台显示。旁车 `machine` 是唯一归属来源。 */
  fun bytesByMachine(): Map<String, Long> {
    val out = HashMap<String, Long>()
    for ((owner, dir) in entriesWithOwner()) {
      var bytes = 0L
      for (file in dir.listFiles() ?: emptyArray()) bytes += file.length()
      out[owner] = (out[owner] ?: 0L) + bytes
    }
    return out
  }

  /** 清掉不属于地址簿里任何一台电脑的残留条目（删机器后可能剩下的）。 */
  fun clearUnknown(known: Set<String>): String {
    synchronized(lock) {
      val dir = root ?: return GeneratedStrings.t("缓存目录未就绪")
      var bytes = 0L
      var count = 0
      for ((owner, entry) in entriesWithOwner()) {
        if (owner in known) continue
        for (f in entry.listFiles() ?: emptyArray()) bytes += f.length()
        entry.deleteRecursively()
        count += 1
      }
      dir.mkdirs()
      resetStats()
      return if (count == 0) GeneratedStrings.t("没有未归属的插件缓存") else GeneratedStrings.t("已清空 {count} 个未归属条目（{bytes}）", mapOf("count" to count.toString(), "bytes" to mb(bytes)))
    }
  }

  private fun entriesWithOwner(): List<Pair<String, File>> {
    val dir = root ?: return emptyList()
    val out = ArrayList<Pair<String, File>>()
    for (d in dir.listFiles() ?: emptyArray()) {
      if (!d.isDirectory) continue
      val owner = File(d, "machine").takeIf { it.isFile }?.readText()?.trim().orEmpty()
      out.add(owner to d)
    }
    return out
  }

  /** 清空并让下一次打开重新下载。返回清掉了什么，给提示用。 */
  fun clear(): String {
    synchronized(lock) {
      val dir = root ?: return GeneratedStrings.t("缓存目录未就绪")
      val all = dir.listFiles() ?: return GeneratedStrings.t("缓存目录未就绪")
      var bytes = 0L
      var count = 0
      for (d in all) {
        for (f in d.listFiles() ?: emptyArray()) bytes += f.length()
        if (d.isDirectory) count += 1
        d.deleteRecursively()
      }
      dir.mkdirs()
      resetStats()
      return GeneratedStrings.t("已清空 {count} 个条目（{bytes}）", mapOf("count" to count.toString(), "bytes" to mb(bytes)))
    }
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  /** 一个条目 = 目录（head + body）。键 = 机器 + 去掉 rev 的路径（强制缓存）。 */
  private fun entry(machine: String, path: String): File? {
    val dir = root ?: return null
    return File(dir, sha1("$machine\n${stablePath(path)}"))
  }

  /**
   * 去掉查询串里的 `token=`，保留 `rev=`。
   *
   * `rev` 必须进 key：DSH 给插件包下的是 `immutable` 且**不发 ETag / Last-Modified**，
   * 没有条件请求可做；插件目录被重建（重装、复制、换构建）时内容真的会变，而 rev 是唯一
   * 能反映这件事的信号。曾按「强制缓存」把 rev 从 key 里去掉，结果是换机器后拿到上一版
   * 的 client-modules，页面报 `HTML did not preload @deepseek-ai/dsh-client-modules`。
   * `token=` 要去掉：同一台电脑换条线（内网/中转/Tailcat）token 会变，内容不变。
   */
  private fun stablePath(path: String): String {
    val q = path.indexOf('?')
    if (q < 0) return path
    val base = path.substring(0, q)
    val kept = path.substring(q + 1)
      .split('&')
      .filter { it.isNotEmpty() && !it.startsWith("token=") }
    return if (kept.isEmpty()) base else "$base?" + kept.joinToString("&")
  }

  /** 从请求路径里取出 `rev=` 的值；没有就返回 null（这条请求不带版本信息）。 */
  fun revOf(path: String): String? {
    val q = path.indexOf('?')
    if (q < 0) return null
    for (part in path.substring(q + 1).split('&')) {
      if (part.startsWith("rev=")) return part.removePrefix("rev=")
    }
    return null
  }

  /**
   * 同一份包多久才允许后台重抓一次。
   *
   * 开发期 rev 每次构建都变，不设节流就会变成「每打开一次就偷偷下 7.5 MB」。
   * 五分钟足够跟上真正的插件升级，也不至于把中转带宽吃掉。
   */
  private const val REFRESH_MIN_GAP_MS = 5L * 60 * 1000

  private val refreshedAt = java.util.concurrent.ConcurrentHashMap<String, Long>()

  /** 键刚被后台刷新过就返回 false，避免同一个包反复重抓。 */
  fun mayRefresh(machine: String, path: String): Boolean {
    val key = "$machine\n${stablePath(path)}"
    val now = System.currentTimeMillis()
    val last = refreshedAt[key] ?: 0L
    if (now - last < REFRESH_MIN_GAP_MS) return false
    refreshedAt[key] = now
    return true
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

  fun mb(bytes: Long): String = String.format(java.util.Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))

  private fun sha1(text: String): String {
    val md = MessageDigest.getInstance("SHA-1")
    val raw = md.digest(text.toByteArray(Charsets.UTF_8))
    val sb = StringBuilder(raw.size * 2)
    for (b in raw) sb.append(String.format(java.util.Locale.US, "%02x", b))
    return sb.toString()
  }
}
