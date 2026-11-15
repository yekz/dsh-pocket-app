package com.yekz.dshpocket.native

import android.app.Activity
import android.content.Context
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Space
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray

/**
 * 覆盖式原生抽屉：机器 → 工作区 → 会话，底部刷新与设置。
 *
 * 视觉与交互对齐旧本地页的 `renderDrawer()`（app/src/main.js:495-680），
 * 换掉的是实现：层级由 View 树表达，折叠只切子容器的 visibility，
 * 不再每点一次重建整张表（方案 §4.1 的判据就是「折叠不重建整表」）。
 *
 * 列表按数据签名跳过重画：Rust 每几秒推一次快照，签名不变时一个子 View 都不动。
 */
class DrawerView(activity: Activity, private val shell: NativeShell) : FrameLayout(activity) {

  /** 与 MainActivity 同一个偏好文件；折叠键沿用旧本地页的名字，语义照抄。 */
  private val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** 折叠起来的工作区，键是 [WorkspaceRow.foldKey]。构造时读一次，之后只在内存里改。 */
  private val folded: MutableSet<String> = loadFolded()

  private val root = LinearLayout(activity)
  private val list = LinearLayout(activity)
  private val foot = LinearLayout(activity)

  /** 上一次画出来的数据签名，见 [signature]。 */
  private var lastSig: String? = null

  /** 这一轮是否已经给过「为什么这里没有会话」的说明，决定要不要补全局空态。 */
  private var noteShown = false

  private var insetTop = -1
  private var insetBottom = -1

  private var dragStartX = 0f
  private var dragStartTx = 0f
  private var dragging = false
  private var tracker: VelocityTracker? = null

  /** 遮罩是宿主里的兄弟 View，按需找一次；找不到就只动抽屉自己（拖动仍然可用）。 */
  private var scrim: View? = null

  /** 把手只负责拖动。它单独吃掉手势，下面的列表照旧滚动，两者不抢事件。 */
  private val handle = object : FrameLayout(activity) {
    override fun onTouchEvent(ev: MotionEvent): Boolean = dragTouch(ev)
  }

  init {
    val p = Theme.palette(activity)

    root.orientation = LinearLayout.VERTICAL
    root.setBackgroundDrawable(Theme.rounded(p.surface))

    // 把手：一道短横线是「这里能拖」的唯一提示，别再加文字。
    handle.contentDescription = "抽屉把手"
    val grip = View(activity).apply {
      setBackgroundDrawable(Theme.rounded(p.lineStrong, dp(2f).toFloat()))
    }
    handle.addView(grip, FrameLayout.LayoutParams(dp(36f), dp(4f), Gravity.CENTER))

    list.orientation = LinearLayout.VERTICAL

    val scroll = ScrollView(activity).apply {
      addView(
        list,
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }

    foot.orientation = LinearLayout.HORIZONTAL
    foot.gravity = Gravity.CENTER_VERTICAL
    foot.setPadding(dp(12f), dp(6f), dp(8f), dp(6f))
    foot.addView(Space(activity), LinearLayout.LayoutParams(0, dp(1f), 1f))
    foot.addView(iconButton("↻", "刷新会话") { shell.refreshSessions() }, wrap())
    foot.addView(iconButton("⚙", "设置") { shell.openSettings() }, wrap())
    foot.addView(iconButton("!", "日志") { shell.openLog() }, wrap())

    root.addView(handle, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(HANDLE_DP)))
    root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    root.addView(separator(p.line), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f)))
    root.addView(foot, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    addView(root, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    addView(separator(p.line), FrameLayout.LayoutParams(dp(1f), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END))

    // 上下安全区一起加在 root 的 padding 上：底部系统手势区不能压住刷新与设置。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      applyInsets(
        insets.getInsets(WindowInsetsCompat.Type.statusBars()).top,
        insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom,
      )
      insets
    }
    ViewCompat.requestApplyInsets(this)
  }

  /**
   * 数据变了才重画；同一份数据重复进来什么都不做。
   * 折叠状态不参与签名——折叠是本地视图状态，不该让它触发重画。
   */
  fun render(snapshot: SessionSnapshot) {
    val sig = signature(snapshot)
    if (sig == lastSig && list.childCount > 0) return
    lastSig = sig
    noteShown = false
    list.removeAllViews()

    val p = Theme.palette(context)
    if (snapshot.servers.isEmpty()) {
      // 会话快照还没回来（Rust 正在逐台拉），但地址簿里已经有机器了。
      // 这时写「还没有添加电脑」是假消息：用户明明刚在设置页看到两台。
      val machines = shell.servers()
      if (machines.isEmpty()) {
        list.addView(note("还没有添加电脑", p), wrap())
        return
      }
      machines.forEachIndexed { index, machine ->
        if (index > 0) {
          list.addView(separator(p.line), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f)))
        }
        list.addView(pendingServer(machine.name.ifBlank { machine.id }, p))
      }
      return
    }

    var rendered = 0
    snapshot.servers.forEachIndexed { index, server ->
      // 机器之间一条线，最后一条不画（与旧页 `.drawer-group:last-child` 一致）。
      if (index > 0) {
        list.addView(separator(p.line), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f)))
      }
      rendered += addServer(server, p)
    }
    if (rendered == 0 && !noteShown) {
      list.addView(note("还没有可显示的会话（已归档的不在这里）", p), wrap())
    }
  }

  /** 抽屉自己吃掉空白处的触摸：不接的话点空白会穿到下面的 scrim，顺手把抽屉关了。 */
  override fun onTouchEvent(ev: MotionEvent): Boolean = true

  // ---- 列表 ----

  /** 画一台机器，返回画出来的会话行数。 */
  private fun addServer(server: ServerSessions, p: Theme.Palette): Int {
    val tone = if (server.online) p.ink else p.faint
    val group = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }

    val head = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(10f), dp(10f), dp(10f), dp(4f))
    }
    val nameView = Theme.text(context, 14.5f, tone, bold = true).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      text = server.name.takeIf { it.isNotEmpty() } ?: server.id
    }
    head.addView(nameView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    group.addView(head, wrap())

    if (!server.online) {
      // 离线组的会话是上一轮缓存，画出来只会让人点进一条连不上的会话。
      // 留一句原因，比一屏全灰的行有用。
      group.addView(
        note(server.error.takeIf { it.isNotEmpty() } ?: "连不上这台电脑", p),
        wrap(),
      )
      noteShown = true
      list.addView(group, wrap())
      return 0
    }

    var rendered = 0
    for (ws in server.workspaces) {
      // 空会话（开过、一句话没发）一律不画：原生侧还没有「当前会话」这个概念，
      // 无从判断哪一条该留。TODO(P1)：接 shell.openSession 后按当前会话放行那一条。
      val sessions = ws.sessions.filter { !it.blank }
      if (sessions.isEmpty()) continue

      val key = ws.foldKey(server.id)
      val isFolded = folded.contains(key)

      val caret = Theme.text(context, 14f, p.muted).apply {
        text = "›"
        gravity = Gravity.CENTER
        // 展开时箭头朝下（90°），收起时朝右（0°）。
        rotation = if (isFolded) 0f else 90f
      }
      val wsName = Theme.text(context, 13.5f, p.ink2).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        text = ws.title.takeIf { it.isNotEmpty() }
          ?: ws.path.takeIf { it.isNotEmpty() }
          ?: "工作区"
      }
      val count = Theme.text(context, 11.5f, p.faint).apply { text = sessions.size.toString() }

      val body = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        visibility = if (isFolded) View.GONE else View.VISIBLE
      }
      val wsRow = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(20f), dp(6f), dp(10f), dp(6f))
        isClickable = true
        isFocusable = true
      }
      wsRow.addView(caret, LinearLayout.LayoutParams(dp(18f), dp(24f)))
      wsRow.addView(wsName, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      wsRow.addView(count, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      wsRow.contentDescription = foldLabel(wsName.text.toString(), isFolded)
      wsRow.setOnClickListener {
        // 只切子容器的可见性与箭头，不重建列表：重建会卡一下，还会把滚动位置弹回顶部。
        val nowFolded = !folded.contains(key)
        if (nowFolded) folded.add(key) else folded.remove(key)
        body.visibility = if (nowFolded) View.GONE else View.VISIBLE
        caret.animate().rotation(if (nowFolded) 0f else 90f).setDuration(FOLD_MS).start()
        wsRow.contentDescription = foldLabel(wsName.text.toString(), nowFolded)
        saveFolded()
      }

      group.addView(wsRow, wrap())
      for (session in sessions) body.addView(sessionRow(server.id, session, p), wrap())
      group.addView(body, wrap())
      rendered += sessions.size
    }

    list.addView(group, wrap())
    return rendered
  }

  private fun sessionRow(serverId: String, session: SessionRow, p: Theme.Palette): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(26f), dp(8f), dp(10f), dp(8f))
      isClickable = true
      isFocusable = true
    }

    val dot = View(context).apply {
      setBackgroundDrawable(
        Theme.rounded(if (session.running) p.clay else p.faint, dp(4f).toFloat()),
      )
    }
    row.addView(dot, LinearLayout.LayoutParams(dp(8f), dp(8f)).apply { rightMargin = dp(8f) })

    val label = session.title.takeIf { it.isNotEmpty() } ?: session.id
    val title = Theme.text(context, 13.5f, p.ink2).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      text = label
    }
    row.addView(title, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

    if (session.model.model.isNotEmpty()) {
      val badge = Theme.text(context, 10.5f, p.clayDeep).apply {
        text = session.model.model
        maxLines = 1
        maxWidth = dp(96f)
        ellipsize = TextUtils.TruncateAt.END
        setPadding(dp(5f), dp(1f), dp(5f), dp(1f))
        setBackgroundDrawable(Theme.rounded(p.clayWash, dp(4f).toFloat()))
      }
      row.addView(badge, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = dp(6f)
      })
    }

    row.contentDescription = label
    row.setOnClickListener {
      // 点会话就是真导航：原生壳收起来，Rust 那条 `open_session_inner` 与页面点
      // 走的是同一份逻辑，不会出现「原生点没反应、页面点正常」这种分叉。
      shell.closeDrawer()
      shell.openSession(serverId, session.id)
    }
    return row
  }

  // ---- 折叠态 ----

  private fun loadFolded(): MutableSet<String> {
    val out = HashSet<String>()
    val raw = prefs.getString(KEY_FOLDED, null) ?: return out
    try {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val key = arr.optString(i)
        if (key.isNotEmpty()) out.add(key)
      }
    } catch (ignored: Throwable) {
      // 旧数据坏了不该让抽屉白屏，当作「全部展开」。
      out.clear()
    }
    return out
  }

  private fun saveFolded() {
    // apply() 异步落盘：commit() 在主线程做同步 IO，连点折叠会卡一下。
    prefs.edit().putString(KEY_FOLDED, JSONArray(folded.toList()).toString()).apply()
  }

  private fun foldLabel(name: String, foldedNow: Boolean): String =
    if (foldedNow) "展开 $name" else "收起 $name"

  /**
   * 列表签名：只取会改变像素的字段。
   * `snapshot.at` 是抓取时间，每轮都变——算进来「变了才画」就恒真，等于每轮全量重画
   * （PITFALLS 记过这个坑）。
   */
  private fun signature(snapshot: SessionSnapshot): String {
    val sb = StringBuilder()
    // 空快照时画的是地址簿里的机器名：名字变了也要重画，否则一直停在旧骨架里。
    if (snapshot.servers.isEmpty()) {
      for (machine in shell.servers()) sb.append('~').append(machine.id).append(machine.name)
      return sb.toString()
    }
    for (server in snapshot.servers) {
      sb.append('|').append(server.id).append(server.online).append(server.name).append(server.error)
      for (ws in server.workspaces) {
        sb.append('>').append(ws.id).append(ws.path).append(ws.title)
        for (session in ws.sessions) {
          sb.append(',').append(session.id).append(session.title)
            .append(session.running).append(session.blank).append(session.model.model)
        }
      }
    }
    return sb.toString()
  }

  // ---- 拖动 ----

  private fun dragTouch(ev: MotionEvent): Boolean {
    val width = drawerWidth()
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        dragging = true
        // 宿主的开合动画可能还在跑，先抢过位移控制权，否则两股动画互相拽。
        animate().cancel()
        scrimView()?.animate()?.cancel()
        dragStartX = ev.rawX
        dragStartTx = translationX
        tracker?.recycle()
        tracker = VelocityTracker.obtain().also { it.addMovement(ev) }
        return true
      }
      MotionEvent.ACTION_MOVE -> {
        if (!dragging) return true
        tracker?.addMovement(ev)
        val tx = (dragStartTx + (ev.rawX - dragStartX)).coerceIn(-width, 0f)
        translationX = tx
        applyScrim(tx, width)
        return true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (!dragging) return true
        dragging = false
        tracker?.addMovement(ev)
        tracker?.computeCurrentVelocity(1000)
        val velocityX = tracker?.xVelocity ?: 0f
        tracker?.recycle()
        tracker = null
        // 半路被系统取消时恢复到宿主当前状态，别把抽屉甩到一个「半开」的姿势。
        val settleOpen = if (ev.actionMasked == MotionEvent.ACTION_CANCEL) {
          shell.isDrawerOpen()
        } else {
          // 快甩优先于位移：从几乎全开的位置往回甩，手指的意图是关，不是「还没过半」。
          when {
            velocityX > FLING_PX_PER_S -> true
            velocityX < -FLING_PX_PER_S -> false
            else -> (translationX + width) > width * OPEN_RATIO
          }
        }
        settle(settleOpen)
        return true
      }
    }
    return false
  }

  private fun settle(open: Boolean) {
    animate().cancel()
    if (open) {
      // 宿主已开时 openDrawer 是空操作，位移得在这里自己补回去，否则松手就停在半开。
      shell.openDrawer()
      animate().translationX(0f).setDuration(SETTLE_MS).start()
      scrimView()?.let { panel ->
        panel.visibility = View.VISIBLE
        panel.animate().alpha(1f).setDuration(SETTLE_MS).start()
      }
      return
    }
    if (shell.isDrawerOpen()) {
      // 交给宿主从当前位置收回去，隐藏与遮罩渐隐都由它负责。
      shell.closeDrawer()
    } else {
      animate().translationX(-drawerWidth()).setDuration(SETTLE_MS).withEndAction {
        visibility = View.GONE
      }.start()
    }
  }

  /** 跟手改遮罩深浅：全开是 1，全关是 0。找不到遮罩就跳过，不影响拖动。 */
  private fun applyScrim(translation: Float, width: Float) {
    if (width <= 0f) return
    val panel = scrimView() ?: return
    panel.visibility = View.VISIBLE
    panel.alpha = ((translation + width) / width).coerceIn(0f, 1f)
  }

  /**
   * 宿主把遮罩作为兄弟 View 铺满整块，画在最底层；这里按「纯 View + 铺满」认它。
   * 认不出来就返回 null——拖动只动抽屉自己，是明确允许的降级。
   */
  private fun scrimView(): View? {
    scrim?.let { if (it.parent != null) return it }
    val host = parent as? ViewGroup ?: return null
    for (i in 0 until host.childCount) {
      val child = host.getChildAt(i)
      if (child === this) continue
      val lp = child.layoutParams ?: continue
      if (child.javaClass == View::class.java &&
        lp.width == ViewGroup.LayoutParams.MATCH_PARENT &&
        lp.height == ViewGroup.LayoutParams.MATCH_PARENT
      ) {
        scrim = child
        return child
      }
    }
    return null
  }

  // ---- 小工具 ----

  private fun applyInsets(top: Int, bottom: Int) {
    if (top == insetTop && bottom == insetBottom) return
    insetTop = top
    insetBottom = bottom
    root.setPadding(0, top, 0, bottom)
  }

  private fun drawerWidth(): Float = Theme.drawerWidth(context).toFloat()

  private fun separator(color: Int): View =
    View(context).apply { setBackgroundDrawable(Theme.rounded(color)) }

  /** 机器已收录、会话还没拉回来时占的那一行。 */
  private fun pendingServer(name: String, p: Theme.Palette): View =
    LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(10f), dp(10f), dp(10f), dp(10f))
      addView(Theme.text(context, 13.5f, p.ink, bold = true).apply { text = name })
      addView(Theme.text(context, 12.5f, p.faint).apply {
        // 正在读就写正在读；读失败/超时就把原因写出来，别让人对着同一句话等。
        text = shell.sessionsNote.ifBlank { "正在读取会话…" }
        setPadding(0, dp(3f), 0, 0)
      })
    }

  private fun note(message: String, p: Theme.Palette): TextView =
    Theme.text(context, 12.5f, p.faint).apply {
      text = message
      setPadding(dp(14f), dp(8f), dp(14f), dp(6f))
    }

  private fun iconButton(glyph: String, label: String, onClick: () -> Unit): TextView {
    val p = Theme.palette(context)
    val tv = Theme.text(context, 18f, p.muted).apply {
      text = glyph
      gravity = Gravity.CENTER
      includeFontPadding = false
      setPadding(dp(10f), dp(6f), dp(10f), dp(6f))
      isClickable = true
      isFocusable = true
      setOnClickListener { onClick() }
    }
    Theme.tag(tv, label)
    return tv
  }

  private fun wrap(): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)

  private fun dp(value: Float): Int = Theme.dp(context, value)

  private companion object {
    const val PREFS = "dsh_pocket"
    const val KEY_FOLDED = "pocket.drawer.foldedWs"
    const val HANDLE_DP = 56f
    /** 位移超过这个比例就算「要开」，比一半低一点：松手时更愿意停在开着的状态。 */
    const val OPEN_RATIO = 0.35f
    const val FLING_PX_PER_S = 800f
    const val SETTLE_MS = 160L
    const val FOLD_MS = 120L
  }
}
