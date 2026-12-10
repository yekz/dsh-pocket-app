package com.yekz.dshpocket.native

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.webkit.WebViewClient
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
 * 两个槽位都由本池自建：槽位 0 打 127.0.0.1:47821，槽位 1 打 127.0.0.2:47822。
 * 两个 IP + 两个端口 ⇒ 两个 origin ⇒ cookie 与缓存天然隔离（cookie 按域名存、
 * 不按端口存，只换端口会串味）。
 *
 * **为什么主 WebView 不参与**：早先让槽位 0 借用 Tauri 的主 WebView，省一个实例，
 * 但主 WebView 同时被本地会话页、原生聊天页借用。于是「这台机器已常驻」和
 * 「这个 WebView 现在停在哪一页」变成两件事，切模式、切机器都会踩：
 * 网页模式显示本地骨架屏、注入脚本打进错页面、点 A 的会话打开 B。
 * 现在槽位与视图一一对应、恒定不变，这类错乱整类消失；代价是多一个 WebView 实例。
 *
 * 台数上限 2。第三台来了按 LRU 淘汰最久未用的一台：loadUrl(about:blank) 断 SSE/WS
 * → destroy → 关它的中继，再把新机器指过去。
 */
class ResidentWebViewPool(
  private val activity: Activity,
  private val configurator: WebViewConfigurator,
  private val shell: ShellActions,
  private val onSlotsChanged: (List<Pair<String, Int>>) -> Unit,
) {
  companion object {
    const val MAX_RESIDENT_WEBVIEWS = 2
    const val RESIDENT_IDLE_MS = 10 * 60 * 1000L
  }

  /** 一台机器的常驻记录。slot 0 打 127.0.0.1，slot 1 打 127.0.0.2。 */
  private class Entry(
    val machine: String,
    var slot: Int,
    var lastUsedAt: Long,
  )

  private val entries = LinkedHashMap<String, Entry>()
  private val mainHandler = Handler(Looper.getMainLooper())
  private val idle = Runnable { sweepIdle() }

  /** 槽位 → 本池自建的 WebView。两个槽位各自独立，互不复用。 */
  private val slotViews = arrayOfNulls<WebView>(2)

  /** 当前显示的是哪台。 */
  private var currentMachine: String = ""

  /**
   * Tauri 的主 WebView，只用于「显示池页时让它退到后面、回到本地页时还原」。
   * 它不再承载任何一台电脑的页面。attachWebView 会把壳的 currentWebView 指向当前页，
   * 所以这里建池时留一份稳定引用。
   */
  private val mainWebView: WebView? = shell.currentWebView()

  @Volatile
  private var closed = false

  init {
    scheduleIdle()
  }

  /** 这台机器的页面现在真的停在它自己的回环页上吗。 */
  fun isOnMachine(machine: String): Boolean {
    val slot = synchronized(this) { entries[machine]?.slot ?: return false }
    val instance = LineRelay.forMachine(machine)
    val prefix = "http://${instance.ip}:${instance.port()}/"
    val url = synchronized(this) { slotViews.getOrNull(slot) }?.url ?: return false
    return url.startsWith(prefix)
  }

  /** 这台机器是不是已经常驻（可以直接切过去，不必重载）。 */
  fun hasResident(machine: String): Boolean = synchronized(this) { entries.containsKey(machine) }

  /** 这台机器该用的槽位（0 或 1）。没有就 -1。 */
  fun slotOf(machine: String): Int = synchronized(this) { entries[machine]?.slot ?: -1 }

  /** 现有常驻机器 → 槽位，报给 Rust 让它按机器拼页面地址。 */
  fun slots(): List<Pair<String, Int>> = synchronized(this) { entries.map { it.key to it.value.slot } }

  /**
   * 登记一台机器并更新最近使用时刻，返回它分到的槽位。
   *
   * 只分槽位、建视图、起中继，不 loadUrl——回环地址由 Rust 的 residentTarget 算
   * （要带上刚选好的端口），拿到后用 [loadIntoSlot] 再加载。分成两步是为了避开竞态：
   * relaySlots 异步上报晚于 residentTarget，靠 port 提示先让 Rust 认对槽位。
   */
  fun ensure(machine: String): Int {
    val slot: Int
    synchronized(this) {
      val now = System.currentTimeMillis()
      var entry = entries[machine]
      if (entry == null) {
        if (entries.size >= MAX_RESIDENT_WEBVIEWS) evictOldestLocked(currentMachine)
        val used = entries.values.map { it.slot }
        slot = if (0 !in used) 0 else 1
        entries[machine] = Entry(machine, slot, now)
      } else {
        slot = entry.slot
        entry.lastUsedAt = now
      }
      ensureSlotViewLocked(slot)
      LineRelay.assignSlot(machine, slot)
    }
    // 中继必须先起：页面第一个请求会打这个机器自己的回环口，没起就是连接拒绝（白屏）。
    val instance = LineRelay.forMachine(machine)
    if (instance.port() <= 0) instance.start()
    reportSlots()
    return slot
  }

  /** 把 Rust 算出的回环地址加载进这台机器的页面。 */
  fun loadIntoSlot(machine: String, url: String) {
    if (url.isEmpty()) return
    mainHandler.post {
      val view = synchronized(this) {
        val slot = entries[machine]?.slot ?: return@synchronized null
        slotViews.getOrNull(slot)
      } ?: return@post
      if (view.url != url) view.loadUrl(url)
    }
  }

  /** 切到这台机器：显示它的 WebView，藏起其余；同机重复切是幂等的。 */
  fun activate(machine: String) {
    val slot = synchronized(this) {
      val e = entries[machine] ?: return
      e.lastUsedAt = System.currentTimeMillis()
      currentMachine = machine
      e.slot
    }
    mainHandler.post {
      synchronized(this) {
        for (i in slotViews.indices) {
          val v = slotViews[i] ?: continue
          v.visibility = if (i == slot) View.VISIBLE else View.INVISIBLE
        }
        slotViews.getOrNull(slot)?.let { chosen ->
          chosen.bringToFront()
          shell.attachWebView(chosen)
          // 池页在上面时把主 WebView 藏掉：两层页面同时跑，内存与渲染进程都吃不消。
          mainWebView?.visibility = View.INVISIBLE
          // WebView.pauseTimers()/resumeTimers() 是进程级全局请求，不针对单个 WebView：
          // 对「切走的那页」调 pauseTimers 会把刚显示的这页一起冻住；后台页还要继续收 SSE
          // 才叫常驻。所以只做一次全局 resume，绝不逐页 pause。
          chosen.resumeTimers()
        }
        reportSlots()
      }
    }
  }

  /**
   * 回到本地页（原生模式 / 会话列表）：池页全部退场，主 WebView 还原。
   *
   * 已经在主线程时就地执行，不排队列：调用方紧接着就要用 shell.webView 指向主 WebView
   * 去加载本地页，排队会让它拿到还在显示中的池页。
   */
  fun hide() {
    val work = Runnable {
      synchronized(this) {
        currentMachine = ""
        for (v in slotViews) v?.visibility = View.INVISIBLE
        mainWebView?.visibility = View.VISIBLE
        mainWebView?.let { shell.attachWebView(it) }
        mainWebView?.resumeTimers()
        reportSlots()
      }
    }
    if (Looper.myLooper() == Looper.getMainLooper()) work.run() else mainHandler.post(work)
  }

  /** 在这台机器的页面上执行一段 JS（点开会话的钩子）。取不到视图就放弃，绝不猜。 */
  fun evaluate(machine: String, js: String) {
    val view = synchronized(this) {
      val slot = entries[machine]?.slot ?: return
      slotViews.getOrNull(slot)
    } ?: return
    mainHandler.post { view.evaluateJavascript(js, null) }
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
    val slot = entry.slot
    val view = slotViews.getOrNull(slot)
    slotViews[slot] = null
    mainHandler.post {
      if (view == null) return@post
      view.loadUrl("about:blank")
      (view.parent as? ViewGroup)?.removeView(view)
      view.destroy()
    }
    LineRelay.release(machine)
  }

  /** 建/复用某个槽位的 WebView。只能在 synchronized(this) 里调。 */
  private fun ensureSlotViewLocked(slot: Int): WebView {
    slotViews.getOrNull(slot)?.let { return it }
    val view = WebView(activity)
    configurator.configure(view)
    view.settings.javaScriptEnabled = true
    view.settings.domStorageEnabled = true
    view.visibility = View.GONE
    view.webViewClient = object : WebViewClient() {
      /**
       * 渲染进程被系统回收（低内存时 Android 会直接杀掉页面进程）。
       *
       * 默认行为是**把整个 App 一起杀掉**：真机上表现为切过去卡几秒、然后闪退。
       * 返回 true 表示「我接住了」，App 继续活着；这里把这一槽标记作废，
       * 下次切到它时按「不在自己页上」重载，用户看到的是重载而不是消失。
       */
      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail?): Boolean {
        val crashed = detail?.didCrash() == true
        LineRelay.note(
          GeneratedStrings.t("renderer 进程被回收（crash=$crashed），这一槽已作废，下次切到会重载"),
        )
        synchronized(this@ResidentWebViewPool) {
          for (i in slotViews.indices) {
            if (slotViews[i] === view) slotViews[i] = null
          }
          val dead = entries.values.filter { e -> e.machine == currentMachine }.map { it.machine }
          for (m in dead) {
            // 只清视图，保留槽位与中继：下次切过来 isOnMachine 为 false 会自动重载。
            entries[m]?.lastUsedAt = 0L
          }
        }
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
        return true
      }
    }
    (activity.window.decorView as? ViewGroup)?.addView(
      view,
      0, // 放在原生壳那层下面：壳的 host 是后 add 的，必须在上面
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      ),
    )
    slotViews[slot] = view
    return view
  }

  private fun reportSlots() {
    val slots = slots()
    onSlotsChanged(slots)
  }
}