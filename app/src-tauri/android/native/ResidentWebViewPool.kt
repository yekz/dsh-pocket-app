package com.yekz.dshpocket.native

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout

/**
 * 给任意 WebView 做与主页同等的初始化（UA、viewport、三座桥、insets）。
 *
 * 三座桥的类是 MainActivity 的 inner class，池子够不着，所以从宿主拿一个回调。
 * 契约：实现里必须对传入的 view 调 addJavascriptInterface，注入
 * PocketOrientation / PocketNotify / PocketUI —— 少一座， resident 页里的
 * window.PocketUI 调用就直接失效。
 */
fun interface WebViewConfigurator {
  fun configure(view: WebView)
}

/**
 * 每台电脑一个常驻 WebView 的池。
 *
 * 槽位 A（127.0.0.1:47821）复用 Tauri 的主 WebView；槽位 B（127.0.0.2:47822）
 * 是本池自建的 WebView。两个 IP + 两个端口 ⇒ 两个 origin ⇒ cookie 与缓存天然隔离
 * （cookie 按域名存、不按端口存，只换端口会串味）。
 *
 * 为什么 B 才自建：Android 上 Tauri 的 add_child 带 cfg(desktop, unstable)，
 * 不能建第二个 WebViewWindow；而第二个页面用 Kotlin new WebView 就够，
 * 只要把三座桥与主页初始化照做一遍。
 *
 * 台数上限 2。第三台来了按 LRU 淘汰最久未用的 B 槽机器：loadUrl(about:blank)
 * 断 SSE/WS → destroy → 关它的中继，再把新机器指过去（这一台走整页重载降级路径）。
 */
class ResidentWebViewPool(
  private val activity: Activity,
  private val configurator: WebViewConfigurator,
  private val shell: NativeShell,
  private val onSlotsChanged: (List<Pair<String, Int>>) -> Unit,
) {
  companion object {
    const val MAX_RESIDENT_WEBVIEWS = 2
    const val RESIDENT_IDLE_MS = 10 * 60 * 1000L
  }

  /** 一台机器的常驻记录。slot 0 = 主 WebView（A），slot 1 = 自建（B）。 */
  private class Entry(
    val machine: String,
    var slot: Int,
    var lastUsedAt: Long,
    var view: WebView?,
  )

  private val entries = LinkedHashMap<String, Entry>()
  private val mainHandler = Handler(Looper.getMainLooper())
  private val idle = Runnable { sweepIdle() }

  /** 当前显示的是哪台。切走时要 pauseTimers，切回要 resumeTimers。 */
  private var currentMachine: String = ""

  /** 本池自建的 WebView（B 槽），最多一个。 */
  private var secondaryView: WebView? = null

  /**
   * Tauri 的主 WebView（A 槽）。attachWebView 会把壳的 currentWebView 指向当前显示的那一页，
   * 所以切到 B 之后不能用 currentWebView() 找回主页面——这里在建池时留一份稳定引用。
   */
  private val mainWebView: WebView? = shell.currentWebView()

  @Volatile
  private var closed = false

  init {
    scheduleIdle()
  }

  /**
   * 这台机器现在真的停在它自己的回环页上吗。
   *
   * entries 登记只说明「分过槽位」，不等于页面还活着：槽位 A 复用 Tauri 主 WebView，
   * 而主 WebView 同时被本地会话页、原生聊天页借用。切原生模式时它被导航到本地页，
   * 切回网页若只看 hasResident，就会把那张本地页当成常驻页 activate 出来——
   * 真机现象就是右上角写着「原生」（当前是网页模式）却显示本地聊天的骨架屏「正在打开会话…」。
   *
   * 判据用「WebView 当前 url 是否以这台机器自己的回环地址开头」，按机器取实例：
   * A/B 两个槽位地址不同，写死 A 的端口会让 B 槽永远判不在自己页上。
   */
  fun isOnMachine(machine: String): Boolean {
    val slot = synchronized(this) { entries[machine]?.slot ?: return false }
    val instance = LineRelay.forMachine(machine)
    val prefix = "http://${instance.ip}:${instance.port()}/"
    val view = if (slot == 1) secondaryView else mainWebView
    val url = view?.url ?: return false
    return url.startsWith(prefix)
  }

  /** 这台机器是不是已经常驻（可以直接切过去，不必导航）。 */
  fun hasResident(machine: String): Boolean = synchronized(this) { entries.containsKey(machine) }

  /** 这台机器该用的槽位（0=A/主 WebView，1=B/自建）。没有就 -1。 */
  fun slotOf(machine: String): Int = synchronized(this) { entries[machine]?.slot ?: -1 }

  /** 现有常驻机器 → 槽位，报给 Rust 让它按机器拼页面地址。 */
  fun slots(): List<Pair<String, Int>> = synchronized(this) { entries.map { it.key to it.value.slot } }

  /**
   * 登记一台机器并更新最近使用时刻，返回它分到的槽位（0=A/主，1=B/自建）。
   *
   * 只分槽位、起中继，不 loadUrl——回环地址由 Rust 的 residentTarget 算（要带上
   * 刚选好的端口），拿到后用 [loadIntoSlot] 再加载。分成两步是为了避开竞态：
   * relaySlots 异步上报晚于 residentTarget，靠 port 提示先让 Rust 认对槽位。
   */
  fun ensure(machine: String): Int {
    val slot: Int
    synchronized(this) {
      val now = System.currentTimeMillis()
      var entry = entries[machine]
      if (entry == null) {
        // 满两台先淘汰最久未用的（不能是当前这台）
        if (entries.size >= MAX_RESIDENT_WEBVIEWS) evictOldestLocked(currentMachine)
        // 选一个空闲槽位：A 没人用就 A，否则 B
        val used = entries.values.map { it.slot }
        slot = if (0 !in used) 0 else 1
        entry = Entry(machine, slot, now, if (slot == 1) ensureSecondaryLocked() else null)
        entries[machine] = entry
      } else {
        slot = entry.slot
        entry.lastUsedAt = now
      }
      LineRelay.assignSlot(machine, slot)
    }
    // 中继必须先起：页面第一个请求会打这个机器自己的回环口，没起就是连接拒绝（白屏）。
    val instance = LineRelay.forMachine(machine)
    if (instance.port() <= 0) instance.start()
    reportSlots()
    return slot
  }

  /** 把 Rust 算出的回环地址加载进这台机器的页面。只在该机器首次登记时调。 */
  fun loadIntoSlot(machine: String, url: String) {
    val slot = synchronized(this) { entries[machine]?.slot ?: -1 }
    if (url.isEmpty()) return
    mainHandler.post {
      when (slot) {
        1 -> { if (secondaryView?.url != url) secondaryView?.loadUrl(url) }
        else -> { if (mainWebView?.url != url) mainWebView?.loadUrl(url) }
      }
    }
  }

  /** 切到这台机器：显示它的 WebView，隐藏别的；同机重复切是幂等的。 */
  fun activate(machine: String) {
    val slot = synchronized(this) {
      val e = entries[machine] ?: return
      e.lastUsedAt = System.currentTimeMillis()
      e.slot
    }
    mainHandler.post {
      if (slot == 1) {
        // B 槽是自建 WebView：显示它，把主 WebView 藏掉（原生壳那层仍在最上面）。
        secondaryView?.visibility = View.VISIBLE
        mainWebView?.visibility = View.INVISIBLE
        secondaryView?.let { shell.attachWebView(it) }
      } else {
        // A 槽是主 WebView：自建的退下去。用建池时留的稳定引用，不用 currentWebView()
        // （它已被切到 B 时 repoint 过），否则切回来会把隐藏的 B 显示出来。
        secondaryView?.visibility = View.INVISIBLE
        mainWebView?.visibility = View.VISIBLE
        mainWebView?.let { shell.attachWebView(it) }
      }
      // WebView.pauseTimers()/resumeTimers() 是进程级全局请求，不针对单个 WebView。
      // 对「切走的那页」调 pauseTimers 会把刚显示的这页一起冻住；而且后台页要继续
      // 收 SSE 才叫常驻。所以这里只做一次全局 resume，绝不逐页 pause。
      (if (slot == 1) secondaryView else mainWebView)?.resumeTimers()
    }
    currentMachine = machine
    reportSlots()
  }

  /** 在这台机器的页面上执行一段 JS（点开会话的钩子）。 */
  fun evaluate(machine: String, js: String) {
    // A 槽的 Entry.view 是 null（主 WebView 不由本池创建），用建池时留的稳定引用；
    // B 槽用自建的那个。都不靠会被 repoint 的 currentWebView()。
    val slot = synchronized(this) { entries[machine]?.slot ?: -1 }
    val view = if (slot == 1) secondaryView else mainWebView
    view?.let { v -> mainHandler.post { v.evaluateJavascript(js, null) } }
  }

  /** 这台机器是不是当前显示的。 */
  fun isCurrent(machine: String): Boolean = machine == currentMachine

  /** 内存告警：回收除当前外的全部常驻页。 */
  fun releaseAllButCurrent() {
    synchronized(this) {
      val victims = entries.keys.filter { it != currentMachine }
      for (m in victims) evictMachineLocked(m)
    }
    reportSlots()
  }

  /** 进程退出/视图重建：全部回收。 */
  fun close() {
    closed = true
    mainHandler.removeCallbacks(idle)
    synchronized(this) {
      for (m in entries.keys.toList()) evictMachineLocked(m)
    }
    reportSlots()
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  private fun scheduleIdle() {
    mainHandler.postDelayed(idle, 60_000L)
  }

  private fun sweepIdle() {
    if (closed) return
    val now = System.currentTimeMillis()
    synchronized(this) {
      val victims = entries.values
        .filter { it.machine != currentMachine && now - it.lastUsedAt > RESIDENT_IDLE_MS }
        .map { it.machine }
      for (m in victims) evictMachineLocked(m)
    }
    reportSlots()
    scheduleIdle()
  }

  /** 对外可测的淘汰入口：淘汰最久未用的机器（排除 keep）。 */
  fun evict(keep: String = "") {
    synchronized(this) { evictOldestLocked(keep) }
    reportSlots()
  }

  /** 淘汰最久未用的机器（排除 keep）。 */
  private fun evictOldestLocked(keep: String) {
    val victim = entries.values
      .filter { it.machine != keep }
      .minByOrNull { it.lastUsedAt }
      ?.machine ?: return
    evictMachineLocked(victim)
  }

  /** 真正回收一台：断 SSE、destroy、关中继、清映射。 */
  private fun evictMachineLocked(machine: String) {
    val entry = entries.remove(machine) ?: return
    entry.view?.let { v ->
      mainHandler.post {
        v.loadUrl("about:blank")
        (v.parent as? ViewGroup)?.removeView(v)
        v.destroy()
      }
      if (v === secondaryView) secondaryView = null
    }
    LineRelay.release(machine)
  }

  /** 建/复用 B 槽的 WebView。只能在 synchronized(this) 里调。 */
  private fun ensureSecondaryLocked(): WebView {
    secondaryView?.let { return it }
    val view = WebView(activity)
    configurator.configure(view)
    view.settings.javaScriptEnabled = true
    view.settings.domStorageEnabled = true
    (activity.window.decorView as? ViewGroup)?.addView(
      view,
      0, // 放在原生壳那层下面：壳的 host 是后 add 的，必须在上面
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      ),
    )
    secondaryView = view
    return view
  }

  private fun reportSlots() {
    val slots = slots()
    onSlotsChanged(slots)
  }
}
