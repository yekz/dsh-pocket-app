package com.yekz.dshpocket.native

import android.app.Activity
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Shader
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray

/**
 * 覆盖式原生抽屉：机器 → 工作区 → 会话，底部版本号与两颗工具。
 *
 * 版式与 0.3.85 的 `#__pocket_drawer` 对齐：工作区行 12.5sp 小字带 6dp 方角箭头、
 * 会话行左侧 28dp 缩进、状态点空闲是空心圈、跑起来是实心绿、当前那条整行浅底且
 * 文字转 clay；模型标签不带底框，只在前面放一颗 12dp 的品牌色小方块。
 *
 * 交互比 0.3.85 多两处偏离，都是壳的约束逼出来的：抽屉覆盖而不是推正文
 * （DSH 正文在 fixed/portal 里推不动）、折叠态存 SharedPreferences
 * （0.3.85 存 sessionStorage，进程一退就没了）。
 *
 * 列表按数据签名跳过重画：Rust 每几秒推一次快照，签名不变时一个子 View 都不动。
 */
class DrawerView(private val activity: Activity, private val shell: ShellActions) : FrameLayout(activity) {

  /** 与 MainActivity 同一个偏好文件；折叠键沿用旧本地页的名字，语义照抄。 */
  private val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** 折叠起来的工作区，键是 [WorkspaceRow.foldKey]。构造时读一次，之后只在内存里改。 */
  private val folded: MutableSet<String> = loadFolded()
  /** 折叠起来的电脑，键是机器 id 加前缀。与工作区分开存，避免一个 key 同时管两件事。 */
  private val foldedServers: MutableSet<String> = loadFoldedServers()

  private val root = LinearLayout(activity)
  private val list = LinearLayout(activity)
  private val foot = LinearLayout(activity)

  /**
   * 已画出来的心跳条，按机器 id 登记。
   *
   * 状态推送比会话快照勤（看门狗几秒一轮，快照要等列表变化），只在渲染时绑一次
   * 会让条停在上一次重画那一刻。这里只回填条本身，不动列表结构。
   */

  private val slots = ArrayList<LineSlot>()

  /**
   * 「进行中」区：跑着的会话单独拎一列，钉在版本行上方。
   *
   * 为什么要有：抽屉里按工作区分组，正在跑的那条可能在任何一组里，
   * 得滚着找。这一列把 running 的全捞出来排在最上面，一眼能看到还有几件事在跑。
   * 没有 running 时整块 GONE，不留一条空标题占位置。
   */
  private val activeBox = LinearLayout(activity)
  private val activeList = LinearLayout(activity)
  /** 进行中列的外壳：条目多到吃紧时它自己滚，不把下面的会话列表压没。 */
  private val activeScroll = ScrollView(activity)
  /** 进行中区内容层：上下留白给在这里，两条描边贴在它外侧。 */
  private val activePad = LinearLayout(activity)
  /**
   * 影子条发布用的真实行框。这里在布局完成后量屏幕坐标，
   * 而不是把 activeHeight 的公式再算一遍——子树撑高与自滚偏移只有量了才知道。
   */
  private val activeGeometry = ArrayList<ActiveRowGeometry>()
  /** 当前进行中列表：滚动回调重发几何时要用同一份集合，不能从快照再算一遍。 */
  private var activeListed: List<Triple<String, String, SessionRow>> = emptyList()
  /** 目标属于哪条会话：靶心画在那条会话的进行中行统计区，和底栏那颗同一信号。 */
  private var goalActive = false
  private var goalSessionId = ""
  /** 靶心旁的 n/max，与底栏同一份文案；空串表示宿主没给轮次上限。 */
  private var goalRounds = ""
  /** 最近一次画的会话快照：目标态变化时重算进行中区要用，避免再向壳要一份。 */
  private var lastSnapshot: SessionSnapshot? = null
  /** 底栏上方那条线：进行中区自己带下描边时它让位，免得两条线叠在一起。 */
  private var footLine: View? = null
  private var version: TextView? = null

  /** 「进行中」行右侧的已进行时间：每秒重写一次文本，不重画整棵树。 */
  /**
   * 每秒要重算的一格时间：值是起点时刻。
   *
   * 行尾那格从「最后一次提问」算，树上那几格从「那个子代理自己开始跑」算——
   * 两种起点，同一个算式，所以这里只存起点，不存会话。
   */
  private val activeTicks = ArrayList<Pair<TextView, Long>>()
  private val ticker = object : Runnable {
    override fun run() {
      if (activeTicks.isEmpty()) return
      val now = System.currentTimeMillis()
      activeTicks.forEach { (view, startAt) -> view.text = elapsedSince(startAt, now) }
      postDelayed(this, TICK_MS)
    }
  }

  /** 下拉刷新忙态转在反馈图标上；清缓存已经搬到设置页弹窗。 */
  private var spinAnim: android.animation.ObjectAnimator? = null
  /** 日夜按钮的图标：画成「点下去会变成哪样」，切换后跟着翻面。 */
  private var themeGlyph: Glyphs.ThemeToggle? = null

  /** 模式按钮的图标：画当前模式；点击乐观翻面，render 时按 bootstrap 校正。 */
  private var modeGlyph: Glyphs.ViewMode? = null

  /** 长按武装的那一行：只控制归档图标的露出。 */
  private var armedRow: View? = null

  /** 右滑武装的那一行：按下就认，不再要求长按。 */
  private var swipeRow: View? = null

  /**
   * 乐观隐藏的会话：右滑后先把行移出列表，归档交给后台。
   *
   * 快照重画时按这个集合继续挡住，否则宿主还没确认归档，那一行会立刻回来。
   * 宿主确认后快照里不再有它，集合自动清掉；8 秒还没生效就恢复并提示。
   */
  private val archiving = HashSet<String>()

  /** 下拉刷新的顶部反馈条：位置在抽屉最上层，不随列表滚走。 */
  private lateinit var pullGlyph: Glyphs.Refresh
  private lateinit var pullLabel: TextView
  private lateinit var pullHeader: LinearLayout
  private var pullBusy = false

  /** 上一次画出来的数据签名，见 [signature]。 */
  private var lastSig: String? = null
  /** 身份快路径要同时比对的壳状态：这些字段参与画面，却不在快照对象里。 */
  private var lastShellSig: String? = null

  /** 这一轮是否已经给过「为什么这里没有会话」的说明，决定要不要补全局空态。 */
  private var noteShown = false

  private var insetTop = -1
  private var insetBottom = -1

  /** 列表滚动容器。下拉手势由抽屉顶层认，这里只负责滚。 */
  private lateinit var scroll: DrawerScrollView

  /** 空快照时的机器骨架行：TextView 与机器 id 配对，每秒按各自进度改文字。 */
  private val pendingNotes = ArrayList<Pair<TextView, String>>()
  private val noteTicker = object : Runnable {
    override fun run() {
      if (pendingNotes.isEmpty()) return
      fun text(id: String) = shell.sessionsNoteFor(id).ifBlank { GeneratedStrings.t("正在读取会话…") }
      pendingNotes.forEach { (view, id) -> view.text = text(id) }
      postDelayed(this, NOTE_TICK_MS)
    }
  }

  private var dragStartX = 0f
  private var downY = 0f
  private var dragStartTx = 0f
  /** 按下那一刻抽屉是不是开着：决定松手时走「拉开」还是「收起」的判据。 */
  private var dragStartOpen = false
  private var dragging = false
  /** 下拉刷新跟手状态。与 dragging 互斥：一次拖动只认一个方向。 */
  private var pulling = false
  private var pullDistance = 0f
  /** 会话行右滑归档已接管：此时才放行子 View 关掉抽屉的触摸拦截。 */
  private var rowSwiping = false
  private var tracker: VelocityTracker? = null

  /**
   * 滚动容器一开始滚动就会要求父层别再拦截。整栏下拉必须在这一层裁决，
   * 否则手指在列表里刚过竖滑阈值，ScrollView 就掐断了抽屉的拦截，下拉永远认不到。
   * 右滑归档是唯一例外：那一行已经自己接管横向位移，必须让它说完。
   */
  override fun requestDisallowInterceptTouchEvent(disallowIntercept: Boolean) {
    if (disallowIntercept && !rowSwiping && !dragging) return
    super.requestDisallowInterceptTouchEvent(disallowIntercept)
  }

  init {
    val p = Theme.palette(activity)

    root.orientation = LinearLayout.VERTICAL
    // 抽屉自己保持直角：它贴着屏幕左缘，圆了只会把屏幕边缘切出一条缝。
    // 要圆的是拉开后露出来的正文视窗（靠抽屉那一侧的左上 / 左下两个角），
    // 具体由下面挂的两枚角楔负责。
    root.setBackgroundColor(p.paper)
    setBackgroundColor(p.paper)

    // 视窗圆角的角楔：抽屉右缘外侧挂两枚 18dp 方块，抠掉贴视窗那侧的四分之一圆，
    // 剩下的那点面积涂成抽屉底色。它们跟着抽屉一起平移，于是正文在圆内、
    // 角楔在圆外，看上去就是正文视窗被切了角。
    // 角楔画在抽屉右缘外侧，所以这一层不能裁子元素。
    clipChildren = false
    listOf(
      CornerWedge(activity, p.paper, atTop = true) to Gravity.TOP,
      CornerWedge(activity, p.paper, atTop = false) to Gravity.BOTTOM,
    ).forEach { (wedge, gravity) ->
      addView(
        wedge,
        FrameLayout.LayoutParams(dp(WEDGE_DP), dp(WEDGE_DP), gravity or Gravity.END).apply {
          rightMargin = -dp(WEDGE_DP)
        },
      )
    }

    list.orientation = LinearLayout.VERTICAL
    // 顶部只留一点点：0.3.85 的抽屉没有把手，第一行机器名直接顶着状态栏下面。
    list.setPadding(0, dp(TOP_DP), 0, dp(8f))

    pullGlyph = Glyphs.Refresh(activity, p.muted, 15f)
    pullLabel = Theme.text(activity, 12f, p.muted).apply { text = GeneratedStrings.t("下拉刷新会话") }
    pullHeader = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      visibility = View.GONE
      setPadding(dp(10f), dp(5f), dp(10f), dp(5f))
      background = Theme.rounded(p.hover, dp(8f).toFloat())
      addView(pullGlyph, wrap().apply { rightMargin = dp(6f) })
      addView(pullLabel, wrap())
    }

    scroll = DrawerScrollView(activity).apply {
      // 滚动条永久不显示：手机上它只是一条灰线，内容照样能滚（用户明确要求）。
      isVerticalScrollBarEnabled = false
      isHorizontalScrollBarEnabled = false
      addView(
        list,
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }

    foot.orientation = LinearLayout.HORIZONTAL
    foot.gravity = Gravity.CENTER_VERTICAL
    foot.setPadding(dp(14f), 0, dp(14f), 0)
    version = Theme.text(activity, 10.5f, p.muted, Theme.Face.MONO).apply {
      text = ""
      // 版本号兼作抽屉里的反馈面：shell.flash 弹在底部、被抽屉盖住，用户点了什么都看不到。
      // 这一行常驻可见，临时改写它 2.6 秒再说回版本号，反馈才落得下眼。
      setOnClickListener { checkUpdate() }
    }
    foot.addView(version, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    // 清缓存不放在底栏：入口已经收进设置页弹窗，按电脑分开显示与清理。
    // 底栏只留主题、设置，下拉手势仍负责重拉会话。
    // 日夜切换只切原生壳，不碰 WebView 里的 DSH 页面。
    // 手动选择只活在当前进程：系统 uiMode 一变，MainActivity 清掉覆盖重新跟随系统。
    themeGlyph = Glyphs.ThemeToggle(activity, p.muted, Theme.isDark(activity), 19f)
    val theme = themeGlyph!!
    foot.addView(
      FootButton(activity, theme, GeneratedStrings.t("切换日夜主题")) { toggleTheme() },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)).apply { leftMargin = dp(2f) },
    )
    // 模式切换紧跟日夜键：顶栏那颗在网页模式会被 DSH 自己的顶栏盖住，抽屉是稳定入口。
    // 权威在 Rust settings.json，这里只读 bootstrap 画图标，点击走壳已有的 toggleViewMode。
    modeGlyph = Glyphs.ViewMode(activity, p.muted, shell.bootstrap.viewMode == "native", 19f)
    val mode = modeGlyph!!
    foot.addView(
      FootButton(activity, mode, GeneratedStrings.t("切换网页/原生模式")) {
        // 桥是异步的：先按目标翻面，写失败时下一次 render 会按权威状态校正回来。
        mode.setMode(shell.bootstrap.viewMode != "native")
        shell.toggleViewMode()
      },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)).apply { leftMargin = dp(2f) },
    )
    // 选色入口：和设置页那条主题色行同一个弹窗，点一下直接弹，不用先翻设置页。
    foot.addView(
      FootButton(activity, Glyphs.Palette(activity, p.muted, 19f), GeneratedStrings.t("选择主题色")) {
        ThemeColorDialog(activity!!, shell).show()
      },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)).apply { leftMargin = dp(2f) },
    )
    foot.addView(
      FootButton(activity, Glyphs.Sliders(activity, p.muted, 19f), GeneratedStrings.t("设置")) { shell.openSettings() },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)).apply { leftMargin = dp(2f) },
    )

    // 「进行中」区固定在滚动区之下、版本行之上：不随列表滚走，
    // 正在跑的东西始终在视野里。有几件列几件，不截断。
    activeBox.orientation = LinearLayout.VERTICAL
    // 只上下各一条 1dp 主题色线：足够把这一列从列表里圈出来，又不加整圈框的沉重。
    activeBox.addView(separator(p.clay), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f)))
    activeBox.visibility = View.GONE
    // 上下各留 10dp：几行钉在列表底与底栏线之间，贴太死读起来像被挤扁。
    // 松紧要给在容器上，不给行高：行高和列表一致，整列节奏才对得上。
    activePad.orientation = LinearLayout.VERTICAL
    activePad.setPadding(0, dp(ACTIVE_GAP_DP), 0, dp(ACTIVE_GAP_DP))
    // 不写「进行中」三个字：这一区靠两条线、靠呼吸点、靠它在滚动区之外的固定位置
    // 已经能认出来，再加一行标题就是把本来就不宽的地方又切一刀。目标靶心属于具体会话，
    // 画在那条会话行里，不在这里单挂一枚。
    activeList.orientation = LinearLayout.VERTICAL
    activeScroll.isVerticalScrollBarEnabled = false
    // 进行中区超过屏高上限会自己滚；行 y 随滚动变，影子条必须重发几何才继续对齐。
    activeScroll.setOnScrollChangeListener { _, _, _, _, _ -> publishActiveGeometry(activeListed) }
    // 行高由任务条与子代理树撑出，只有布局完成后才量得到真实高度。
    // post{} 会在布局前就跑，量到的是 0（真机 2026-12-07 实测），必须等 layout 回调。
    activeList.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
      // 布局回调里 View 树还没整体定位，post 到下一帧再量才拿得到屏幕坐标。
      activeList.post { publishActiveGeometry(activeListed) }
    }
    activeScroll.addView(
      activeList,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    activePad.addView(activeScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    activeBox.addView(activePad, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    activeBox.addView(separator(p.clay), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f)))
    root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    root.addView(activeBox, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    footLine = separator(p.line)
    root.addView(footLine, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f)))
    root.addView(foot, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(FOOT_DP)))

    addView(root, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    addView(
      pullHeader,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.TOP or Gravity.CENTER_HORIZONTAL,
      ).apply { topMargin = dp(6f) },
    )
    addView(separator(p.line), FrameLayout.LayoutParams(dp(1f), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END))

    // 安全区加在 root 的 padding 上：底部系统手势区不能压住两颗工具键。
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
   * 记住目标属于哪条会话与轮次，重画进行中区让靶心落到那一行。
   *
   * 与底栏同一信号，由壳从 liveSnapshot 判定后推过来。目标所属会话不在进行中列表里
   * 就不画：底栏胶囊与浮窗仍带着目标信号，抽屉里不凭空造一行。轮次单独变化也要重画，
   * 否则快照不变时数字会停在上一次读数。
   */
  fun renderGoal(active: Boolean, sessionId: String, rounds: String = "") {
    if (goalActive == active && goalSessionId == sessionId && goalRounds == rounds) return
    goalActive = active
    goalSessionId = sessionId
    goalRounds = rounds
    lastSnapshot?.let { renderActive(it, Theme.palette(context)) }
  }

  /**
   * 数据变了才重画；同一份数据重复进来什么都不做。
   * 折叠状态不参与签名——折叠是本地视图状态，不该让它触发重画。
   */
  fun render(snapshot: SessionSnapshot) {
    // 模式可以从顶栏或桥回调改；抽屉即使命中签名短路也要把图标校正到权威状态。
    modeGlyph?.setMode(shell.bootstrap.viewMode == "native")
    // 同一份快照对象且壳派生状态没变就跳过：切会话时三处入口各调一次 render，
    // 每次都重算签名与重建 View。只看对象身份不够——currentSessionId / sessionsNote
    // 决定高亮与等待文案，乐观归档集合与空快照的地址簿也参与画面，变了必须重画。
    val shellSig = listOf(
      shell.currentSessionId, shell.sessionsNote, goalActive.toString(), goalSessionId, goalRounds,
      archiving.sorted().joinToString(","),
      if (snapshot.servers.isEmpty()) shell.servers().joinToString("|") { it.id + ":" + it.name } else "",
    ).joinToString("|")
    if (snapshot === lastSnapshot && shellSig == lastShellSig && list.childCount > 0) return
    lastSnapshot = snapshot
    lastShellSig = shellSig
    // 等待文案的旧引用全部作废；下面若还画骨架行，会重新登记并重启秒级刷新。
    removeCallbacks(noteTicker)
    pendingNotes.clear()
    // 宿主已经删掉的会话不必再挡；还在的就继续乐观隐藏，等它从快照里消失。
    // 空快照是读取失败或还没回来，不能当成「会话都没了」——那会把隐藏集合一次清空，
    // 下一次成功的快照就把刚归档的行又画回来。
    if (snapshot.servers.isNotEmpty()) {
      val present = HashSet<String>()
      for (server in snapshot.servers) {
        for (ws in server.workspaces) {
          for (session in ws.sessions) present.add(session.id)
        }
      }
      archiving.retainAll(present)
    }
    val sig = signature(snapshot) + "|archiving=" + archiving.sorted().joinToString(",")
    if (sig == lastSig && list.childCount > 0) return
    lastSig = sig
    noteShown = false
    list.removeAllViews()
    slots.clear()

    val p = Theme.palette(context)
    // 有临时提示时不许覆盖它；没有就一律重画成版本号。
    // 原来按「当前文本是不是以 v 开头」判断，一旦文本是空的（首次渲染时版本还没到），
    // 条件恒假，于是整页重绘也永远画不出版本号——用户看到的就是「版本号不见了」。
    if (!hinting) paintVersion()

    if (snapshot.servers.isEmpty()) {
      // 会话快照还没回来（Rust 正在逐台拉），但地址簿里已经有机器了。
      // 这时写「还没有添加电脑」是假消息：用户明明刚在设置页看到两台。
      val machines = shell.servers()
      if (machines.isEmpty()) {
        list.addView(note(GeneratedStrings.t("还没有添加电脑"), p), wrap())
        return
      }
      machines.forEach { machine ->
        list.addView(pendingServer(machine.id, machine.name.ifBlank { machine.id }, p), wrap())
      }
      if (pendingNotes.isNotEmpty()) postDelayed(noteTicker, NOTE_TICK_MS)
      return
    }

    renderActive(snapshot, p)

    var rendered = 0
    snapshot.servers.forEach { server ->
      rendered += addServer(server, p, snapshot.pending)
    }
    if (rendered == 0 && !noteShown) {
      list.addView(note(GeneratedStrings.t("还没有可显示的会话（已归档的不在这里）"), p), wrap())
    }
  }

  /** 抽屉自己吃掉空白处的触摸：不接的话点空白会穿到下面的正文，顺手把抽屉关了。 */
  override fun onTouchEvent(ev: MotionEvent): Boolean = true

  // ---- 列表 ----

  /** 画一台机器，返回画出来的会话行数。 */
  private fun addServer(server: ServerSessions, p: Theme.Palette, pending: Boolean): Int {
    val tone = if (server.online) p.ink else p.faint
    val group = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    // 机器下面所有内容（离线横幅 + 工作区）挂同一个容器：点机器头一次全收起/展开。
    val bodyHost = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    val serverKey = foldedServerKey(server.id)

    val head = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(12f), 0, dp(14f), 0)
      isClickable = true
      isFocusable = true
      contentDescription = foldLabel(server.name.takeIf { it.isNotEmpty() } ?: server.id, foldedServers.contains(serverKey))
      setOnClickListener {
        val nowFolded = !foldedServers.contains(serverKey)
        if (nowFolded) foldedServers.add(serverKey) else foldedServers.remove(serverKey)
        bodyHost.visibility = if (nowFolded) View.GONE else View.VISIBLE
        contentDescription = foldLabel(server.name.takeIf { it.isNotEmpty() } ?: server.id, nowFolded)
        saveFoldedServers()
      }
    }
    val glyph = Glyphs.Platform(context, tone, topKind(server.platform), 15f)
    head.addView(glyph, LinearLayout.LayoutParams(dp(15f), dp(15f)).apply { rightMargin = dp(7f) })

    val nameView = Theme.text(context, 15f, tone, Theme.Face.SERIF_BOLD).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      text = server.name.takeIf { it.isNotEmpty() } ?: server.id
    }
    head.addView(nameView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

    // 机器行右侧给一组 内/公 读数：0.3.85 的抽屉里有，切机器前先看哪条线通。
    val line = shell.statuses.firstOrNull { it.id == server.id }
    // 读数并排挂在机器名右边：机器名吃掉剩余宽度，读数自然被顶到行尾，
    // 所以它自己 wrap、靠外层行尾对齐，不会贴着机器名读成名字的一部分。
    head.addView(lineNote(server, line, p), wrap())
    group.addView(head, match().apply { height = dp(HEAD_DP) })

    if (!server.online && !pending) {
      // 中间快照里还没轮到的机器不是「连不上」。等最终快照再写故障横幅，
      // 否则每台机器每推一次就闪一次「连不上这台电脑」。
      // 离线不等于没会话：上一轮读到的项目与会话继续画，故障只写在机器下方这条横幅里。
      // 隐藏整块会让用户以为会话被删了，也失去离线时翻看上次内容的能力。
      bodyHost.addView(
        offlineBanner(server.error.takeIf { it.isNotEmpty() } ?: GeneratedStrings.t("连不上这台电脑"), p),
        match().apply {
          leftMargin = dp(14f)
          rightMargin = dp(14f)
          topMargin = dp(2f)
          bottomMargin = dp(2f)
        },
      )
      noteShown = true
    }

    var rendered = 0
    var wsIndex = 0
    for (ws in server.workspaces) {
      // 空会话（开过、一句话没发）除了当前那条都藏起来：一屏全是没内容的行，
      // 找会话只能靠滑。当前那条要留——用户点回来就是为了接着看它。
      val sessions = ws.sessions.filter {
        (!it.blank || it.id == shell.currentSessionId) && !archiving.contains(it.id)
      }
      if (sessions.isEmpty()) continue

      val key = ws.foldKey(server.id)
      val isFolded = folded.contains(key)

      val wsName = Theme.text(context, 11.5f, p.muted).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        text = ws.title.takeIf { it.isNotEmpty() }
          ?: ws.path.takeIf { it.isNotEmpty() }
          ?: GeneratedStrings.t("工作区")
      }
      val body = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        visibility = if (isFolded) View.GONE else View.VISIBLE
      }
      val wsRow = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        // 0.3.85 的 `.pd-g .pd-ws{padding-left:20px}` 也是缩进分档，不再靠箭头图标分档。
        // 点整行仍然折叠/展开，只是没有视觉标记。
        // 工作区抬头挂到 34dp 那条竖线上：比会话标题靠左 20dp，是「一组的抬头」，
        // 不是又一条会话。层级只靠缩进和字号，不加箭头不加底色。
        setPadding(dp(34f), 0, dp(14f), 0)
        isClickable = true
        isFocusable = true
      }
      // 名字吃满剩余宽度（0.3.85 的 `.pd-ws .name{flex:1 1 auto}`），
      // 右侧挂新建会话加号：weight=1 的名字把按钮顶到行尾。
      wsRow.addView(wsName, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      // Orca 调度是虚拟分组，不是工作区：不提供新建会话加号。
      if (ws.id != "__orca_orchestrated__") {
        // 加号自绘，独立点击处理：只新建会话，不能顺着冒泡把工作区折叠起来。
        // 点非当前机器的加号时由壳先切到那台机器，再新建（见 newSession）。
        val plus = Glyphs.Plus(context, p.muted, 14f).apply {
          contentDescription = GeneratedStrings.t("在此工作区新建会话")
          isClickable = true
          isFocusable = true
        }
        // 点加号直接建会话；模式在聊天页里像权限一样再选。
        // 它是 wsRow 的子 View，消费掉点击就不会冒泡触发整行折叠。
        plus.setOnClickListener { shell.newSession(server.id, ws.id) }
        wsRow.addView(plus, wrap().apply { leftMargin = dp(8f) })
      }
      wsRow.contentDescription = foldLabel(wsName.text.toString(), isFolded)
      wsRow.setOnClickListener {
        // 只切子容器的可见性，不重建列表：重建会卡一下，还会把滚动位置弹回顶部。
        val nowFolded = !folded.contains(key)
        if (nowFolded) folded.add(key) else folded.remove(key)
        body.visibility = if (nowFolded) View.GONE else View.VISIBLE
        wsRow.contentDescription = foldLabel(wsName.text.toString(), nowFolded)
        saveFolded()
      }

      // 离线回填的内容压暗：还在、还能点，但不是当前状态（与网页端 .stale 一致）。
      if (server.stale) {
        wsRow.alpha = STALE_ALPHA
        body.alpha = STALE_ALPHA
      }
      bodyHost.addView(
        wsRow,
        match().apply {
          height = dp(WS_ROW_DP)
          // 抬头离自己第一行 4dp、离上一组末行 9dp：组内紧、组外松，分组才读得出来。
          topMargin = dp(if (wsIndex == 0) 4f else 9f)
        },
      )
      for (session in sessions) {
        body.addView(sessionRow(server.id, session, p), match().apply { height = dp(ROW_DP) })
      }
      bodyHost.addView(body, match())
      wsIndex++
      rendered += sessions.size
    }

    if (!server.online && rendered == 0) {
      bodyHost.addView(note(GeneratedStrings.t("上次也没有读到会话"), p), wrap())
    }

    bodyHost.visibility = if (foldedServers.contains(serverKey)) View.GONE else View.VISIBLE
    group.addView(bodyHost, match())
    addGroup(group, p)
    return rendered
  }

  /**
   * 画「进行中」那一列：所有 running 的会话，跨机器、跨工作区。
   *
   * 有几件列几件：条目多到吃紧时这一列自己滚，不挤列表。
   * 点条目仍然是 [openSession] 那条路，和列表里的行没有分叉。
   */
  private fun renderActive(snapshot: SessionSnapshot, p: Theme.Palette) {
    activeList.removeAllViews()
    activeTicks.clear()
    removeCallbacks(ticker)
    // 收哪些由 shell.activeSessions() 说了算（底栏那个数字读的也是它）：
    // 判定写两遍，两处迟早对不上——一处改了另一处忘改，就是「抽屉里有 3 条、
    // 底栏写 2」这种没法解释的错。
    val listed = shell.activeSessions()
    activeListed = listed
    if (listed.isEmpty()) {
      activeBox.visibility = View.GONE
      footLine?.visibility = View.VISIBLE
      activeGeometry.clear()
      shell.publishActiveRowGeometry(emptyList())
      return
    }
    activeBox.visibility = View.VISIBLE
    // 这一区自己带了下描边，底栏那条线让位，否则两条线叠成一条粗线。
    footLine?.visibility = View.GONE
    // 全部列出来，不截断：截断后剩下的只能靠「还有 N 条」猜，猜不到是哪件。
    listed.forEach { (serverId, platform, session) ->
      activeList.addView(
        activeRow(serverId, platform, session, p),
        match().apply { height = dp(activeHeight(session)) },
      )
    }
    // 先同步发一次让空区及时收起；真实高度由 OnLayoutChangeListener 量完再重发。
    // 影子条照抄这份几何，两处逐行水平对齐，不各算一遍公式。
    publishActiveGeometry(listed)
    // 条目多到吃掉列表时，这一列自己滚；否则按内容撑高。
    val rowsPx = listed.sumOf { dp(activeHeight(it.third)) }
    val capPx = (resources.displayMetrics.heightPixels * ACTIVE_CAP_RATIO).toInt()
    (activeScroll.layoutParams as LinearLayout.LayoutParams).height =
      if (rowsPx > capPx) capPx else ViewGroup.LayoutParams.WRAP_CONTENT
    activeScroll.requestLayout()
    // 有时间可显示才起表：全是没有起点的会话（比如只跑了没提过问）就别每秒钟空转一次。
    if (activeTicks.isNotEmpty()) postDelayed(ticker, TICK_MS)
  }

  /**
   * 「进行中」行右侧的时间：从最后一次人工提问算到现在。
   *
   * 宿主没有「本轮开始时间」这种东西，`promptAt`（sessionListMetadata.lastPromptAt）
   * 是唯一能当起点的时刻——它就是你按下回车的那一刻。取不到就退回 `updatedAt`，
   * 再取不到写空串（宁可少一行信息，也别写出「已进行 56 年」）。
   */
  private fun elapsedOf(session: SessionRow, now: Long): String = sessionElapsedText(session, now)

  /**
   * 量进行中每行的屏幕 y 与真实高度并发布给影子条。
   * 布局完成后与进行中区滚动时都调这一处，滚动后行 y 变了才不会对错位。
   */
  private fun publishActiveGeometry(listed: List<Triple<String, String, SessionRow>>) {
    // 布局回调可能滞后于下一次 render，抓到的旧列表不能覆盖新集合。
    if (listed !== activeListed) return
    val measured = ArrayList<ActiveRowGeometry>()
    val loc = IntArray(2)
    for (i in listed.indices) {
      val child = activeList.getChildAt(i) ?: continue
      child.getLocationOnScreen(loc)
      // 影子条段高减 3dp 留缝，但 top 仍是行顶：段起点与抽屉行对齐，不把段推开。
      val gapPx = dp(3f)
      measured.add(ActiveRowGeometry(listed[i].third.id, loc[1], (child.height - gapPx).coerceAtLeast(1)))
    }
    // 抽屉 GONE 时量到的是 (0,0)/0 高度的垃圾坐标，不发布，
    // 让影子条冻结上一份真实几何或退回自身排段。
    // INVISIBLE（收起）也发布：View 仍参与布局，行 y 是真实值。只有 GONE 才是垃圾坐标。
    if (visibility == View.GONE || measured.isEmpty() || measured.any { it.height <= 1 }) return
    activeGeometry.clear()
    activeGeometry.addAll(measured)
    shell.publishActiveRowGeometry(measured)
  }

  /**
   * 「进行中」里的一行：和会话行同一套左轨与字号。
   *
   * 正在看的那条也要在这里认出来：这一区按紧急程度排序，当前会话常常排在中间，
   * 不标出来就分不清「我手上这条」和「别的机器在等我」。底衬与标题色跟下面
   * 会话列表用同一对（`p.inset` / `p.clayText`），两处不许各画一套。
   */
  private fun activeRow(serverId: String, platform: String, session: SessionRow, p: Theme.Palette): View {
    val isCurrent = session.id == shell.currentSessionId
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      // 平台图标吃最左那段留白：状态点仍落在 34dp、标题仍落在 54dp，
      // 和下面列表逐列对齐，两处的标题不会差出半格。
      setPadding(dp(12f), 0, dp(14f), 0)
      isClickable = true
      isFocusable = true
      if (isCurrent) setBackgroundDrawable(Theme.rounded(p.inset))
    }
    // 行首先是这台电脑的平台图标，再是会话状态：这一区把不同机器的会话混在一起排，
    // 不带机器标记的话，一眼分不出这条是在哪台机器上跑的。
    val kind = topKind(platform)
    row.addView(
      Glyphs.Platform(context, p.muted, kind, 12f),
      LinearLayout.LayoutParams(dp(12f), dp(12f)).apply { rightMargin = dp(10f) },
    )
    // 和下面会话列表用的是同一个状态图标，两处的颜色/形状不能各画一套。
    row.addView(
      stateIcon(session, serverId, p),
      LinearLayout.LayoutParams(dp(12f), dp(12f)).apply { rightMargin = dp(8f) },
    )
    // 与会话列表同一口径：非当前会话用主文字色，不再整片压灰。
    val label = Theme.text(context, 13.5f, if (isCurrent) p.clayText else p.ink).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      text = displayTitle(session)
    }
    row.addView(label, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

    // 目标属于这条会话：靶心挂在统计簇前，和任务/子代理徽标一起读。
    // 目标所属会话不在进行中列表时不画——底栏胶囊与浮窗仍带着目标信号。
    // 轮次跟靶心合成一枚徽标：宿主没给轮次上限时只画靶心，不空出数字位。
    if (goalActive && session.id == goalSessionId) {
      val goalBadge = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
      }
      goalBadge.addView(
        Glyphs.Target(context, p.lan, COUNT_ICON_DP).apply {
          contentDescription = if (goalRounds.isEmpty()) GeneratedStrings.t("目标进行中") else GeneratedStrings.t("目标进行中 第 {rounds} 轮", mapOf("rounds" to goalRounds.toString()))
          importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        },
        LinearLayout.LayoutParams(dp(COUNT_ICON_DP), dp(COUNT_ICON_DP)).apply {
          rightMargin = if (goalRounds.isNotEmpty()) dp(3f) else 0
        },
      )
      if (goalRounds.isNotEmpty()) {
        val goalRoundsLabel = Theme.text(context, 10.5f, p.lan, Theme.Face.MONO).apply {
          text = goalRounds
          includeFontPadding = false
        }
        goalBadge.addView(goalRoundsLabel)
      }
      row.addView(goalBadge, wrap().apply { rightMargin = dp(8f) })
    }

    // 子代理：一共几个、现在几个在干活。徽标排在任务计数左边，两枚图标同一套笔画，
    // 读起来是「任务 2/5 · 子代理 1/5」一句话。没有子代理的会话这里什么都不加。
    session.agents?.takeIf { it.total > 0 }?.let { agents ->
      row.addView(agentBadge(agents, p), wrap().apply { rightMargin = dp(8f) })
    }

    // 任务进度：完成的件数 / 总件数。进度条已经画出形状，这个数字给的是准确值，
    // 两条信息不重复——格数多到看不出差一件时，只有数字说得清。
    session.tasks?.takeIf { it.total > 0 }?.let { tasks ->
      // 数字前的图标不是装饰：两枚计数挨在一起时，只有图标能立刻分开「哪两个是任务、
      // 哪两个是子代理」。颜色跟着数字走，完成过几件就转绿。
      val badge = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
      }
      // 数字用 lan 而不是调色板的 done：那颗绿压在浅色纸上只有 2.02:1，
      // 当色块够用、当文字读不清。进度条的格块仍用 done，形状一个像素不动。
      val tone = if (tasks.completed > 0) p.lan else p.muted
      badge.addView(
        Glyphs.TaskList(context, tone, COUNT_ICON_DP),
        LinearLayout.LayoutParams(dp(COUNT_ICON_DP), dp(COUNT_ICON_DP)).apply { rightMargin = dp(3f) },
      )
      badge.addView(
        Theme.text(context, 10.5f, tone, Theme.Face.MONO).apply {
          // 两种来源都画「n/m」：来源由图标与面板区分，计数前不再加「线」字。
          text = "${tasks.completed}/${tasks.total}"
          includeFontPadding = false
        },
      )
      row.addView(badge, wrap().apply { rightMargin = dp(8f) })
    }

    // 已进行时间：等宽数字，每行右侧一条直线；由 ticker 每秒刷新文本。
    val clock = Theme.text(context, 10.5f, p.muted, Theme.Face.MONO).apply {
      text = elapsedOf(session, System.currentTimeMillis())
      gravity = Gravity.END
      includeFontPadding = false
    }
    row.addView(clock, wrap())
    activeTicks.add(clock to sessionStartOf(session))

    // 模型只画品牌图标、不写名字，排在时钟之后：行尾只留这一枚不说话的徽标，
    // 标题右边界才整齐；品牌名与倍率留给会话列表和模型面板。
    // 有子代理徽标时品牌图标让位：行尾同时塞徽标、任务计数、时钟时标题只剩四五字，
    // 而品牌是装饰信息、徽标是状态信息——该让的是前者。
    val hasAgents = (session.agents?.total ?: 0) > 0
    if (!hasAgents && (session.model.model.isNotEmpty() || session.model.brand.isNotEmpty())) {
      row.addView(modelMark(session.model, p), LinearLayout.LayoutParams(dp(12f), dp(12f)).apply {
        leftMargin = dp(10f)
      })
    }

    row.contentDescription = label.text.toString()
    row.setOnClickListener {
      // 点过这一次才算处理完：失败/待查看的终态会话一直留在「进行中」里，
      // 直到用户点开它一下才移出。记的是 updatedAt，新一轮任务更新时间一变、
      // 旧的那次点击就作废，重新算没点过。
      shell.markActioned(session.id, session.updatedAt)
      closeDrawerIfConfigured()
      shell.openSessionInMode(serverId, session.id)
    }
    return withExtras(row, session, serverId, p)
  }

  /** 徽标：人形图标 + `在跑/总数`。有人干活时用 lan，全闲下来就灰掉。 */
  private fun agentBadge(agents: AgentProgress, p: Theme.Palette): View {
    // 有人在跑时图标用陶土色、数字用墨色：绿（lan）已经归任务徽标表示「完成过几件」，
    // 两枚徽标都用绿就分不清哪一个在说任务、哪一个在说人。陶土是壳里表示「正在活动」的那一色。
    val running = agents.working > 0
    val iconTone = if (running) p.clayText else p.muted
    val textTone = if (running) p.ink2 else p.muted
    return LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      contentDescription = GeneratedStrings.t("子代理 {working}/{total}", mapOf("working" to agents.working.toString(), "total" to agents.total.toString()))
      // 这一颗不是按钮，只是把行尾那串数字念清楚。
      importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
      addView(
        Glyphs.Team(context, iconTone, COUNT_ICON_DP),
        LinearLayout.LayoutParams(dp(COUNT_ICON_DP), dp(COUNT_ICON_DP)).apply { rightMargin = dp(3f) },
      )
      addView(
        Theme.text(context, 10.5f, textTone, Theme.Face.MONO).apply {
          text = "${agents.working}/${agents.total}"
          includeFontPadding = false
        },
      )
    }
  }

  /**
   * 这一行该多高：标题按下 28dp 起算，有进度条加一层，有树再加几层。
   *
   * 高度必须在这里算一次、由 [renderActive] 原样设给行，别让容器自己 wrap——
   * 抽屉的滚动区域按累加的行高定高，两处各算一遍迟早差出几像素。
   */
  private fun activeHeight(session: SessionRow): Float = activeRowDp(session)


  /** 树只列「现在在跑」的人：有几个就列几个，不按条数截断（用户 2026-11-20 要求）。
   *  等你回答的人排最前——他卡着整条链，最该被先看见；同组里保持插件给的顺序。 */
  private fun treePlanOf(session: SessionRow): TreePlan {
    val agents = session.agents ?: return TreePlan(emptyList())
    if (agents.total <= 0) return TreePlan(emptyList())
    return TreePlan(agents.rows.sortedByDescending { it.waiting.isNotEmpty() })
  }

  private fun treeHeightOf(session: SessionRow): Float {
    val plan = treePlanOf(session)
    if (plan.listed.isEmpty()) return 0f
    return ACTIVE_TREE_GAP_DP + plan.listed.size * ACTIVE_TREE_DP
  }

  /**
   * 把标题行和它下面的分格进度条摞成一块。
   *
   * 有任务清单的行比别的行高（28dp → 38dp），多出来的是进度条那一层。
   * 条左边与标题对齐（12 内边距 + 12 图标 + 10 间距 = 34dp），右边与行内边距对齐：
   * 这样它读起来是标题的下一行，而不是横跨整块牌面的一条装饰线。
   */
  private fun withExtras(line: View, session: SessionRow, serverId: String, p: Theme.Palette): View {
    val tasks = session.tasks?.takeIf { it.total > 0 }
    val plan = treePlanOf(session)
    // 没有进度条也没有树：把标题行原样交给调用方，多包一层容器白多一次测量。
    if (tasks == null && plan.listed.isEmpty()) return line
    val col = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      // 进度条与树也在点击区里：块高了之后，点在条上没反应会很像坏掉。
      // 动作只有一份，转发给标题行，不复制第二处 openSession。
      isClickable = true
      isFocusable = true
      contentDescription = line.contentDescription
      setOnClickListener { line.performClick() }
    }
    col.addView(line, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(ACTIVE_DP)))
    if (tasks != null) {
      val bar = SegmentBar(context).apply {
        // 四种状态各占一色：完成绿、进行中陶土、受阻红、未到灰轨。
        // 受阻不传第 4 个参数会退回进行中色，聚合看就是「卡住」和「在做」同色。
        colors(p.done, p.clay, p.lineStrong, p.blocked)
        if (tasks.segments.isNotEmpty()) setSegments(tasks.segments)
        else setCounts(tasks.total, tasks.completed, tasks.inProgress)
        // 画出来的进度对读屏没有意义，数字已经在行尾念过一遍了。
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
      }
      col.addView(
        bar,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(ACTIVE_BAR_DP)).apply {
          leftMargin = dp(TREE_INDENT_DP)
          rightMargin = dp(14f)
          topMargin = dp(2f)
        },
      )
    }
    if (plan.listed.isNotEmpty()) {
      val gap = dp(ACTIVE_TREE_GAP_DP)
      col.addView(View(context), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, gap))
      plan.listed.forEachIndexed { index, agent ->
        col.addView(
          treeRow(agent, serverId, index == plan.listed.size - 1, p),
          LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(ACTIVE_TREE_DP)),
        )
      }
    }
    return col
  }

  /**
   * 树上的一行：主干竖线 + 肘形拐角 + 名字 + 已经干了多久。
   *
   * 竖线走在 34dp（和标题左沿同一条线），横段走 10dp 接到名字；
   * 最后一行只画上半段，树才有个收口而不是一直垂到屏幕外。
   */
  private fun treeRow(agent: AgentRow, serverId: String, last: Boolean, p: Theme.Palette): View {
    val waiting = agent.waiting
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      isClickable = true
      isFocusable = true
      // 点这一行直接下钻到子会话。不这么做的话，「等你回答」只能看不能点，
      // 用户还得回到主列表里翻那台机器的会话——那棵树上明明就有这个孩子。
      setOnClickListener { shell.openSessionInMode(serverId, agent.id) }
    }
    row.addView(
      TreeElbow(context, p.lineStrong, last, dp(TREE_INDENT_DP), dp(10f)),
      LinearLayout.LayoutParams(dp(TREE_INDENT_DP + 10f), ViewGroup.LayoutParams.MATCH_PARENT),
    )
    // 等你回答：换成红问号，读屏念出问题本身，一眼能认出是它卡住了。
    row.addView(
      if (waiting.isNotEmpty()) Glyphs.Ask(context, p.off, 12f) else Glyphs.Pulse(context, p.lan, 5f, true),
      LinearLayout.LayoutParams(dp(if (waiting.isNotEmpty()) 12f else 5f), dp(if (waiting.isNotEmpty()) 12f else 5f)).apply {
        rightMargin = dp(7f)
      },
    )
    row.addView(
      Theme.text(context, 11.5f, p.ink2).apply {
        text = agent.label
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
      },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    // 从它自己开始的那一刻算，不是从父会话提问算：树上每一行说的是「这个人干了多久」。
    if (agent.startAt > 0) {
      val clock = Theme.text(context, 10.5f, p.muted, Theme.Face.MONO).apply {
        text = elapsedSince(agent.startAt, System.currentTimeMillis())
        includeFontPadding = false
        gravity = Gravity.END
      }
      row.addView(clock, wrap().apply { rightMargin = dp(14f) })
      activeTicks.add(clock to agent.startAt)
    }
    row.contentDescription = if (waiting.isNotEmpty()) GeneratedStrings.t("{agent} 等你回答：{waiting}", mapOf("agent" to agent.label.toString(), "waiting" to waiting)) else agent.label
    return row
  }

  /**
   * 会话在列表里的名字。
   *
   * DSH 在会话有第一条消息之前不给标题，这时候原生列表拿到的 title 是空串。
   * 直接把 id 画出来等于把 `session-8e20…` 这种内部标识泄给用户，所以空标题
   * 统一显示「新会话」；标题万一就是那个 id（老插件会这么填），也当没标题。
   */
  private fun displayTitle(session: SessionRow): String {
    val title = session.title.trim()
    if (title.isEmpty()) return GeneratedStrings.t("新会话")
    if (title == session.id) return GeneratedStrings.t("新会话")
    if (title.startsWith("session-") && title.length >= 40) return GeneratedStrings.t("新会话")
    return title
  }

  /**
   * 会话状态图标：四种状态一套画法，「进行中」区和下面的会话列表共用。
   *
   * 尺寸统一 12dp（圆点本身 8dp，问号占满 12dp），这样两处行首的图标
   * 在一条竖线上对齐，不会因为一种是圆点一种是字而错开。
   */
  private fun stateIcon(session: SessionRow, serverId: String, p: Theme.Palette): View {
    val state = shell.stateOf(session, serverId)
    // 各画法统一 10dp 外径（问号是字，占满 12dp 才不显小）：同一个位置上
    // 谁都不该比谁大一圈。之前空心圈铺满 12dp 槽、实心点只有 8dp，
    // 一列扫下去像是两种尺寸的图标混排。失败红叉同为字宽，也取 12dp。
    val glyphSize = if (state == SessionState.ASK || state == SessionState.ERROR) 12f else 10f
    val glyph: View = when (state) {
      SessionState.RUNNING -> Glyphs.Pulse(context, p.clay, 10f, true)
      SessionState.ASK -> Glyphs.Ask(context, p.off, 12f)
      SessionState.REVIEW -> Glyphs.Dot(context, p.blue, 10f)
      SessionState.ERROR -> Glyphs.Error(context, p.off, 12f)
      SessionState.IDLE -> View(context).apply {
        setBackgroundDrawable(Theme.ring(context, p.muted, 1.5f))
      }
    }
    // 外层仍是 12dp 槽，标题左边界靠它固定；视觉尺寸交给里面的 glyph。
    val slot = FrameLayout(context)
    slot.addView(glyph, FrameLayout.LayoutParams(dp(glyphSize), dp(glyphSize), Gravity.CENTER))
    return slot
  }

  /**
   * 把一台电脑整个加进列表，并在它**上面**补一条分割线（第一台不加）。
   *
   * 0.3.85 的 `.pd-g{border-bottom:1px solid var(--bar-line)}` 是画在分组下方的；
   * 这里改成「除第一台外先插一条线」，视觉一样，但最后那台不会在列表底部多出一根
   * 悬空的线——抽屉底部本来就有一条给脚注用的分隔。
   */
  private fun addGroup(group: View, p: Theme.Palette) {
    if (list.childCount > 0) {
      // 机器与机器之间：12dp 空 + 1dp 线 + 6dp 空。线用 lineStrong，
      // 用 line 在浅色主题里几乎看不见，读起来像「间距变大了」而不是「换机器了」。
      list.addView(
        separator(p.lineStrong),
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f)).apply {
          topMargin = dp(12f)
          bottomMargin = dp(6f)
        },
      )
    }
    list.addView(group, match())
  }

  private fun sessionRow(serverId: String, session: SessionRow, p: Theme.Palette): View {
    val isCurrent = session.id == shell.currentSessionId
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      // 状态点中心落在 40dp、标题落在 54dp：工作区抬头挂在 34dp 上，缩进只差一层。
      // 行高在调用方定死 30dp，带 emoji 的行也就不会再比别的行高出一截。
      setPadding(dp(34f), 0, dp(14f), 0)
      isClickable = true
      isFocusable = true
      if (isCurrent) setBackgroundDrawable(Theme.rounded(p.inset))
    }

    // 状态点：空闲是空心圈、跑起来是主题色实心点并呼吸、跑完没看过是蓝点、
    // 卡在等人回答是红色问号。四种状态一套画法，见 [stateIcon]。
    // 呼吸用 Glyphs.Pulse 而不是给 View 换背景：它自己管动画的启停，
    // 抽屉里几十行会话全开着动画会一直占绘制回路，空闲时必须停。
    row.addView(stateIcon(session, serverId, p), LinearLayout.LayoutParams(dp(12f), dp(12f)).apply { rightMargin = dp(8f) })

    val label = displayTitle(session)
    // 会话标题走主文字色：DESIGN_SPEC §2.2 左抽屉「会话标题 --text」。
    // 从 ink2 换回 ink，离线机器下不再一片灰；当前会话仍是 clayText。
    val title = Theme.text(context, 13.5f, if (isCurrent) p.clayText else p.ink).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      text = label
    }
    row.addView(title, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

    if (session.model.model.isNotEmpty() || session.model.brand.isNotEmpty()) {
      // 图标和名字当作一整块贴右：右缘由行尾统一，行内不再撕出空洞。
      val chip = modelChip(session.model, p)
      row.addView(chip, wrap().apply { leftMargin = dp(10f) })
    }

    // 归档按钮：running 会话不给图标（宿主会拒绝归档活动会话）。
    // 初始 GONE，长按会话行才露出；点图标独立消费事件，不冒泡去开会话。
    val archiveIcon: View = if (!session.running && !session.readOnly) {
      Glyphs.Archive(context, p.muted, 15f).apply {
        visibility = View.GONE
        isClickable = true
        setOnClickListener { shell.archiveSession(serverId, session.id) }
      }
    } else {
      View(context).apply { visibility = View.GONE }
    }
    row.addView(archiveIcon, wrap().apply { leftMargin = dp(8f) })

    row.contentDescription = label
    row.setOnLongClickListener {
      if (!session.running && !session.readOnly) {
        // 长按只负责露出归档图标；右滑不再需要等它。
        armedRow?.let { old ->
          if (old !== row) {
            old.animate().cancel()
            old.translationX = 0f
          }
        }
        armedRow = row
        archiveIcon.visibility = View.VISIBLE
        true
      } else {
        false
      }
    }
    // 右滑归档：按下就武装，过阈值松手立刻把行从列表撤掉。
    // 归档桥丢到后台做，行既不等待宿主回执，也不等滑出动画。
    var swipeStartX = 0f
    var swipeStartY = 0f
    var swipeDx = 0f
    var swiping = false
    row.setOnTouchListener { v, ev ->
      when (ev.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          swipeStartX = ev.rawX
          swipeStartY = ev.rawY
          swipeDx = 0f
          swiping = false
          swipeRow = if (!session.running && !session.readOnly) v else null
          // 不消费 DOWN：长按露图标、图标点击与轻点开会话都保留。
          false
        }
        MotionEvent.ACTION_MOVE -> {
          val dxRaw = ev.rawX - swipeStartX
          val dyRaw = ev.rawY - swipeStartY
          if (!swiping && swipeRow === v &&
            dxRaw > dp(SWIPE_SLOP_DP).toFloat() && dxRaw > kotlin.math.abs(dyRaw)
          ) {
            swiping = true
            rowSwiping = true
            v.parent?.requestDisallowInterceptTouchEvent(true)
          }
          if (swiping) {
            swipeDx = dxRaw.coerceIn(0f, dp(SWIPE_MAX_DP).toFloat())
            v.translationX = swipeDx
            true
          } else {
            false
          }
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          rowSwiping = false
          if (!swiping) {
            false
          } else {
            swiping = false
            val archive = ev.actionMasked == MotionEvent.ACTION_UP && swipeDx >= dp(SWIPE_FIRE_DP).toFloat()
            swipeDx = 0f
            swipeRow = null
            armedRow = null
            archiveIcon.visibility = View.GONE
            if (archive) {
              // 乐观退场：先摘 View，列表立刻合拢；归档与回执都在后台。
              archiving.add(session.id)
              (v.parent as? ViewGroup)?.removeView(v)
              shell.archiveSession(serverId, session.id)
              hint(GeneratedStrings.t("已归档"))
              postDelayed({
                if (archiving.remove(session.id)) {
                  lastSig = null
                  lastSnapshot?.let(::render)
                  hint(GeneratedStrings.t("归档未生效，会话已恢复"))
                }
              }, ARCHIVE_ROLLBACK_MS)
            } else {
              v.animate().translationX(0f).setDuration(SETTLE_MS).start()
            }
            true
          }
        }
        else -> false
      }
    }
    row.setOnClickListener {
      // 点会话就是真导航：原生壳收起来，Rust 那条 `open_session_inner` 与页面点
      // 走的是同一份逻辑，不会出现「原生点没反应、页面点正常」这种分叉。
      closeDrawerIfConfigured()
      shell.openSessionInMode(serverId, session.id)
    }
    return row
  }

  /**
   * 模型标签：一颗 12dp 品牌色小方块 + 去掉品牌前缀的模型名。
   *
   * 0.3.85 不给它加底框——抽屉里每行都带一个浅色小胶囊，整列看起来像被切碎的表格。
   */
  /**
   * 「进行中」行右侧只画品牌图标，不带模型名。
   *
   * 和 [modelChip] 用同一份品牌数据（BrandMarks.kt），只是省掉名字那半截——
   * 那一行的右边要留给已进行时间。认不出的品牌仍退回首字母方块。
   */
  private fun modelMark(model: ModelTag, p: Theme.Palette): View {
    val mark = BrandMark(context, model.brand.ifEmpty { model.model }, p.ink, 12f)
    if (mark.hasMark()) return mark
    return Theme.text(context, 10f, p.clayDeep, Theme.Face.MONO).apply {
      text = brandLetter(model)
      gravity = Gravity.CENTER
      includeFontPadding = false
      setBackgroundDrawable(Theme.rounded(p.hover, dp(3f).toFloat()))
    }
  }

  private fun modelChip(model: ModelTag, p: Theme.Palette): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      // 图标 12 + 5dp + 名字是一整块，靠行尾贴右：中间不留弹性空隙。
      gravity = Gravity.CENTER_VERTICAL
    }
    // 品牌图形来自 app/src/brand-marks.json（claude-style 那份数据的同一个源），
    // 由 tools/android-brand-marks.mjs 在打包时生成成 BrandMarks.kt。认不出的品牌退回
    // 首字母方块——留个空位比画错一个别家的 logo 好。
    val mark = BrandMark(context, model.brand.ifEmpty { model.model }, p.ink, 12f)
    if (mark.hasMark()) {
      row.addView(mark, LinearLayout.LayoutParams(dp(12f), dp(12f)).apply { rightMargin = dp(5f) })
    } else {
      val letter = Theme.text(context, 10f, p.clayDeep, Theme.Face.MONO).apply {
        text = brandLetter(model)
        gravity = Gravity.CENTER
        includeFontPadding = false
        setBackgroundDrawable(Theme.rounded(p.hover, dp(3f).toFloat()))
      }
      row.addView(letter, LinearLayout.LayoutParams(dp(12f), dp(12f)).apply { rightMargin = dp(5f) })
    }
    val name = Theme.text(context, 10.5f, p.muted, Theme.Face.MONO).apply {
      text = shortModel(model.model)
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    row.addView(name, wrap())
    return row
  }

  /** 品牌首字母：取不到就用模型名首字母，别留个空方块。 */
  private fun brandLetter(model: ModelTag): String {
    val brand = model.brand.trim()
    if (brand.isEmpty()) {
      return model.model.trim().take(1).uppercase().ifEmpty { "?" }
    }
    return when {
      brand.startsWith("anthropic", true) || brand.startsWith("claude", true) -> "A"
      brand.startsWith("openai", true) || brand.startsWith("gpt", true) -> "O"
      brand.startsWith("google", true) || brand.startsWith("gemini", true) -> "G"
      brand.startsWith("deepseek", true) -> "D"
      brand.startsWith("qwen", true) || brand.startsWith("aliyun", true) -> "Q"
      brand.startsWith("zhipu", true) || brand.startsWith("glm", true) -> "Z"
      brand.startsWith("moonshot", true) || brand.startsWith("kimi", true) -> "K"
      brand.startsWith("xai", true) || brand.startsWith("grok", true) -> "X"
      brand.startsWith("tencent", true) || brand.startsWith("hunyuan", true) -> "T"
      brand.startsWith("baidu", true) || brand.startsWith("ernie", true) -> "B"
      brand.startsWith("minimax", true) -> "M"
      brand.startsWith("bytedance", true) || brand.startsWith("doubao", true) || brand.startsWith("volcengine", true) -> "V"
      brand.startsWith("stepfun", true) -> "S"
      brand.startsWith("sensenova", true) -> "N"
      else -> brand.take(1).uppercase()
    }
  }

  /**
   * 去掉品牌前缀：`deepseek-v4.1-flash` → `v4.1-flash`。
   *
   * 品牌已经在左边那颗小方块里了，标签里再写一遍就是「D deepseek-v4.1-flash」，
   * 一行放不下还会把模型名截掉最关键的后半段。
   */
  private fun shortModel(raw: String): String {
    val v = raw.trim()
    if (v.isEmpty()) return ""
    val cut = v.indexOfFirst { it == '/' || it == ':' }
    val body = if (cut in 0 until v.length - 1) v.substring(cut + 1) else v
    val prefixes = listOf(
      "deepseek-", "deepseek/", "anthropic-", "anthropic/", "claude-", "openai-", "openai/",
      "google-", "google/", "gemini-", "qwen-", "qwen/", "aliyun-", "aliyun/", "zhipu-", "zhipu/",
      "glm-", "moonshot-", "moonshot/", "kimi-", "kimi/", "xai-", "xai/", "grok-",
      "tencent-", "tencent/", "hunyuan-", "baidu-", "baidu/", "ernie-", "minimax-", "minimax/",
      "bytedance-", "bytedance/", "doubao-", "volcengine-", "volcengine/", "stepfun-", "sensenova-",
    )
    for (prefix in prefixes) {
      if (body.startsWith(prefix, ignoreCase = true)) {
        return tidyModel(body.substring(prefix.length).ifEmpty { body })
      }
    }
    return tidyModel(body)
  }

  /**
   * 版本号、连接符、词间空格、`flash` 后缀都可以省：`v4.1-flash` 读作 `4.1f`。
   *
   * 这一列只有 10.5sp 等宽，每省一个字符就多留一点给真正的型号。
   * 只削「v 紧跟数字」的那一个 v：`vibe` 这种真以 v 开头的名字不能被削掉首字母。
   */
  private fun tidyModel(raw: String): String {
    var text = raw.replace("-", "").replace(Regex("\\s+"), "")
    if (text.length > 1 && (text[0] == 'v' || text[0] == 'V') && text[1].isDigit()) {
      text = text.substring(1)
    }
    return Regex("flash", RegexOption.IGNORE_CASE).replace(text, "f")
  }

  /** 机器行右侧那组线路读数：`● 内 17ms ● 公 125ms`，不通的那半段写 `—`。 */
  /**
   * 机器行右侧那一块：一行 内/公 读数，下面挂一条心跳。
   *
   * 条挂在读数正下方、右缘对齐：它是这一行走过的时间，贴整块右缘比贴某一列
   * 下面更站得住——两台机器的条才能在抽屉里上下对齐成一条竖线。
   * 整块可点，点开就是这台机器的诊断面板。
   */
  private fun lineNote(server: ServerSessions, line: LineStatus?, p: Theme.Palette): View {
    val dot = Glyphs.Dot(context, p.off, 5f)
    val labelView = Theme.text(context, 10.5f, p.muted, Theme.Face.MONO).apply { maxLines = 1 }
    val valueView = Theme.text(context, 10.5f, p.off, Theme.Face.MONO).apply { maxLines = 1 }

    // 只显示**当前正在走**那条线：三条线各画一格时，用户得自己在读数里猜
    // 「现在走哪条」，切网那几秒里还全是上一张网的旧数字。
    // 读数取 status.ms（当前线路的纯链路耗时），和顶栏、设置页、诊断面板同一个来源；
    // 各挑一套完整请求字段时，同一时刻同一台机器会显示几个不同的数（真机出现过 890 与 23）。
    fun apply(next: LineStatus?) {
      val label = when (next?.channel) {
        "lan" -> GeneratedStrings.t("内网")
        "tailcat" -> "Tailcat"
        "relay", "wan" -> GeneratedStrings.t("中转")
        else -> GeneratedStrings.t("线路")
      }
      val ok = when (next?.channel) {
        "lan" -> next.lanOk
        "tailcat" -> next.tailcatOk
        "relay", "wan" -> next.wanOk
        else -> false
      }
      val switching = next?.switching == true
      val known = ok && (next?.ms ?: 0L) > 0 && !switching
      // 读数圆点与心跳格同色：通着是绿，不通与切换中都是 off。线路由名字说明，不靠颜色。
      dot.setColor(if (known) p.pulse else p.off)
      labelView.text = label
      // 前后各留一点：等宽字挤在一起，「内网17ms」读起来像一串编号。
      // 换网中写「切换中」：此刻真实发生的是换网，旧数字留着会骗人。
      valueView.text = when {
        switching -> GeneratedStrings.t(" 切换中")
        known -> " ${next?.ms}ms"
        else -> " —"
      }
      valueView.setTextColor(if (known) p.muted else p.off)
    }
    apply(line)

    val cline = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      addView(dot, LinearLayout.LayoutParams(dp(5f), dp(5f)).apply { rightMargin = dp(3f) })
      addView(labelView)
      addView(valueView)
    }
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      addView(
        cline,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }

    val strip = BeatStrip(context) { openHeartbeat(server) }.apply {
      // 机器离线时把历史绿格降级：关机了还看到窗口里残留的绿点不合理。
      // 在线时原样保留历史，退避期间仍能看出「刚才抖了一下」。
      val beat = line?.beat ?: emptyList()
      val shown = if (server.online) beat else beat.map { it.copy(level = Beat.DOWN, ms = null) }
      bind(shown, line?.channel ?: "offline")
    }
    slots.add(LineSlot(server.id, strip, ::apply))

    return LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.END
      addView(row, wrap())
      addView(
        strip,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          topMargin = dp(1.5f)
          gravity = Gravity.END
        },
      )
      isClickable = true
      setOnClickListener { openHeartbeat(server) }
    }
  }

  /** 状态推送回来了就回填条，不重画列表。机器离线时把历史绿格降级，不点亮缓存值。 */
  fun refreshLines() {
    if (slots.isEmpty()) return
    for (slot in slots) {
      val line = shell.statuses.firstOrNull { it.id == slot.id } ?: continue
      // 读数和条一起更新：只重绑条会让文字停在最后一次整页渲染的值。
      slot.apply(line)
      // 与 lineNote 首绘同一口径：离线机器不能把缓存的绿格重新点亮。
      val beat = if (line.online) line.beat else line.beat.map { it.copy(level = Beat.DOWN, ms = null) }
      slot.strip.bind(beat, line.channel)
    }
  }

  private fun openHeartbeat(server: ServerSessions) {
    val line = shell.statuses.firstOrNull { it.id == server.id } ?: return
    shell.showHeartbeat(
      server.id,
      server.name.takeIf { it.isNotEmpty() } ?: server.id,
      server.platform,
      line,
    )
  }

  private fun topKind(platform: String): String {
    val v = platform.lowercase()
    return when {
      v.contains("mac") || v.contains("darwin") || v.contains("apple") || v.contains("ios") -> "mac"
      v.contains("win") -> "win"
      v.contains("linux") || v.contains("android") -> "linux"
      else -> "unknown"
    }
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

  /** 机器折叠 key 加前缀：机器 id 可能和工作区 key 撞，分开存免得一处折叠影响另一处。 */
  private fun foldedServerKey(serverId: String): String = "server:$serverId"

  private fun loadFoldedServers(): MutableSet<String> {
    val out = HashSet<String>()
    val raw = prefs.getString(KEY_FOLDED_SERVER, null) ?: return out
    try {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val key = arr.optString(i)
        if (key.isNotEmpty()) out.add(key)
      }
    } catch (ignored: Throwable) {
      out.clear()
    }
    return out
  }

  private fun saveFoldedServers() {
    prefs.edit().putString(KEY_FOLDED_SERVER, JSONArray(foldedServers.toList()).toString()).apply()
  }

  private fun foldLabel(name: String, foldedNow: Boolean): String =
    if (foldedNow) GeneratedStrings.t("展开 {name}", mapOf("name" to name)) else GeneratedStrings.t("收起 {name}", mapOf("name" to name))

  /**
   * 列表签名：只取会改变像素的字段。
   * `snapshot.at` 是抓取时间，每轮都变——算进来「变了才画」就恒真，等于每轮全量重画
   * （PITFALLS 记过这个坑）。当前会话与等待文案也要进签名，否则换了会话、
   * 或从「正在读取」变成「读取还没回来」时会被早返回挡住。
   */
  private fun signature(snapshot: SessionSnapshot): String {
    val sb = StringBuilder()
    sb.append(shell.currentSessionId).append('|').append(shell.sessionsNote).append('|')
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
            .append(session.readOnly).append(session.orchestrated)
            .append(session.running).append(session.blank).append(session.model.model)
            // 状态图标还依赖这两样：待答正文变了要重画问号、更新时间变了要重算待查看。
            // promptAt 是「进行中」那行计时的起点，它变了要重新挂时钟。
            .append(session.waiting).append(session.updatedAt).append(session.promptAt)
            // 进行中那一列的徽标/树/进度条都来自投影读数，它们变化不改 updatedAt：
            // 签名漏掉它们，子代理起来或任务勾掉之后抽屉会一直停在旧数字上。
            .append(session.tasks?.let {
              "${it.source}:${it.completed}/${it.total}/${it.inProgress}:" +
                it.segments.joinToString(",") { s -> "${s.state}@${s.progress}" }
            } ?: '-')
            .append(
              session.agents?.let { a ->
                "${a.working}/${a.total}:" + a.rows.joinToString(",") {
                  it.id + '@' + it.startAt + ':' + it.waiting + ':' + it.label
                }
              } ?: '-',
            )
        }
      }
    }
    return sb.toString()
  }

  // ---- 拖动 ----

  /**
   * 拖动只从列表区左边缘接手势？不需要：抽屉是自己的一块面板，任意位置按下都应该
   * 能往右甩出去关掉。列表本身的滚动由 ScrollView 处理，这里只认横向位移。
   */
  /**
   * 横向滑动的接管判定。
   *
   * 方向是分状态的：关着时只有往右拖才是「拉开」，开着时只有往左拖才是「收起」。
   * 早先只认往右（`dx > slop`），于是抽屉打开后往左怎么推都不动，只能点遮罩关。
   * 判定放在拦截里而不是派发里：一旦接管，列表会收到 ACTION_CANCEL，
   * 不会出现「抽屉跟着手指走、列表同时在滚」这种双份位移。
   */
  override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        dragStartX = ev.rawX
        downY = ev.rawY
        dragStartTx = translationX
        dragStartOpen = shell.isDrawerOpen()
        dragging = false
        pulling = false
        pullDistance = 0f
        tracker?.recycle()
        tracker = VelocityTracker.obtain().also { it.addMovement(ev) }
      }
      MotionEvent.ACTION_MOVE -> {
        tracker?.addMovement(ev)
        val dx = ev.rawX - dragStartX
        val dy = ev.rawY - downY
        val slop = Theme.dp(context, TOUCH_SLOP_DP)
        val wants = if (shell.isDrawerOpen()) dx < -slop else dx > slop
        if (!dragging && wants && kotlin.math.abs(dx) > kotlin.math.abs(dy)) {
          dragging = true
          animate().cancel()
        } else if (!dragging && !pulling && shell.isDrawerOpen() &&
          dy > slop && dy > kotlin.math.abs(dx) &&
          scroll.scrollY <= 0 && activeScroll.scrollY <= 0
        ) {
          // 整条抽屉都能下拉：列表、进行中、底栏落在同一层拦截里。
          pulling = true
          animate().cancel()
        }
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (!dragging && !pulling) {
          tracker?.recycle()
          tracker = null
        }
      }
    }
    return dragging || pulling
  }

  override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
    if (pulling) {
      when (ev.actionMasked) {
        MotionEvent.ACTION_MOVE -> {
          val slop = Theme.dp(context, TOUCH_SLOP_DP)
          pullDistance = ((ev.rawY - downY - slop) * PULL_RATIO).coerceIn(0f, dp(PULL_MAX_DP).toFloat())
          showPull(pullDistance)
          return true
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          val finalDistance = if (ev.actionMasked == MotionEvent.ACTION_UP) pullDistance else 0f
          pulling = false
          pullDistance = 0f
          finishPull(finalDistance)
          return true
        }
      }
      return true
    }
    if (dragging) {
      when (ev.actionMasked) {
        MotionEvent.ACTION_MOVE -> {
          tracker?.addMovement(ev)
          val dx = ev.rawX - dragStartX
          val width = drawerWidth()
          val tx = (dragStartTx + dx).coerceIn(-width, 0f)
          translationX = tx
          // 正文跟手：抽屉露出多少，正文就被推开多少。
          shell.pushDrawer(tx + width, 0L)
          return true
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          tracker?.addMovement(ev)
          dragging = false
          tracker?.computeCurrentVelocity(1000)
          val velocityX = tracker?.xVelocity ?: 0f
          tracker?.recycle()
          tracker = null
          val settleOpen = if (ev.actionMasked == MotionEvent.ACTION_CANCEL) {
            shell.isDrawerOpen()
          } else if (dragStartOpen) {
            // 开着时往左拖过就会进到这里（拦截条件只认左拖）。松手即收，不再要求
            // 划够 OPEN_RATIO —— 用户短划一下会弹回，得反复划几次才关得掉。
            // 只有拖回原位（等于没动）才保持开着。
            translationX >= -CLOSE_PX
          } else {
            when {
              velocityX < -FLING_PX_PER_S -> false
              velocityX > FLING_PX_PER_S -> true
              else -> (translationX + drawerWidth()) > drawerWidth() * OPEN_RATIO
            }
          }
          settle(settleOpen)
          return true
        }
      }
      return true
    }
    return super.dispatchTouchEvent(ev)
  }

  private fun settle(open: Boolean) {
    animate().cancel()
    val width = drawerWidth()
    if (open) {
      shell.openDrawer()
      animate().translationX(0f).setDuration(SETTLE_MS).start()
      shell.pushDrawer(width.toFloat(), 0L)
      return
    }
    if (shell.isDrawerOpen()) {
      // 交给宿主从当前位置收回去：面板滑回、正文回到原位，都由它一处负责。
      shell.closeDrawer()
    } else {
      animate().translationX(-width).setDuration(SETTLE_MS).withEndAction {
        visibility = View.GONE
      }.start()
      shell.pushDrawer(0f, 0L)
    }
  }

  // ---- 小工具 ----

  /**
   * 抽屉收起时停表。
   *
   * 计时器只负责把几行 TextView 的文字改掉，但抽屉看不见时每秒重排一次纯属白烧电，
   * 而且它自己会一直 `postDelayed` 续命，不停就永远醒着。
   */
  fun stopTicker() {
    removeCallbacks(ticker)
    // noteTicker 同样自我续命（骨架行每秒改一次文字），只摘 ticker 会留下它一直醒着。
    removeCallbacks(noteTicker)
  }

  /**
   * 抽屉展开时重新起表。
   *
   * 单独开这个入口是因为 [render] 会按签名早返回：重新打开抽屉时数据没变，
   * 它一个子 View 都不重建，也就不会走到 [renderActive] 里那行起表代码。
   */
  fun resumeTicker() {
    if (activeTicks.isEmpty()) return
    removeCallbacks(ticker)
    postDelayed(ticker, TICK_MS)
  }

  private fun applyInsets(top: Int, bottom: Int) {
    if (top == insetTop && bottom == insetBottom) return
    insetTop = top
    insetBottom = bottom
    root.setPadding(0, top, 0, bottom)
    // 下拉提示条不是 root 的子 View，root 的 padding 管不到它。固定 6dp 会压在状态栏上，
    // 跟着安全区走才能避开刘海与状态栏。
    (pullHeader.layoutParams as? FrameLayout.LayoutParams)?.let {
      it.topMargin = top + dp(6f)
      pullHeader.layoutParams = it
    }
  }

  private fun drawerWidth(): Float = Theme.drawerWidth(context).toFloat()

  /** 点会话后是否收起抽屉由配置决定：phone=true，宽屏/桌面=false。 */
  private fun closeDrawerIfConfigured() {
    if (ChromeConfig.closeOnSessionPick(ChromeProfile.current(), "leftDrawer")) shell.closeDrawer()
  }

  private fun separator(color: Int): View =
    View(context).apply { setBackgroundDrawable(Theme.rounded(color)) }

  /** 机器已收录、会话还没拉回来时占的那一行。 */
  private fun pendingServer(id: String, name: String, p: Theme.Palette): View =
    LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(12f), dp(8f), dp(14f), dp(8f))
      addView(Theme.text(context, 14f, p.ink, Theme.Face.SERIF_BOLD).apply { text = name })
      addView(Theme.text(context, 12.5f, p.faint).apply {
        // 正在读就写这台机器自己的进度；读失败就把原因写出来。
        text = shell.sessionsNoteFor(id).ifBlank { GeneratedStrings.t("正在读取会话…") }
        setPadding(0, dp(3f), 0, 0)
        pendingNotes.add(this to id)
      })
    }

  /**
   * 临时把版本号位置写成一句话，2.6 秒后说回版本号。
   *
   * 抽屉盖住了 shell.flash 的底部提示条，所以抽屉自己的动作必须在这里给反馈，
   * 否则用户只会觉得「点了没反应」而连点。
   */
  fun hint(text: String) {
    val view = version ?: return
    view.removeCallbacks(restoreVersion)
    hinting = true
    view.text = text
    view.postDelayed(restoreVersion, 2600L)
  }

  private var hinting = false

  private val restoreVersion = Runnable {
    hinting = false
    paintVersion()
  }

  private fun paintVersion() {
    version?.text = shell.bootstrap.version.takeIf { it.isNotEmpty() }?.let { "v$it" } ?: ""
  }

  /** 点版本号＝检查更新。有新版直接弹更新框，没有就把结论写在这一行。 */
  private fun checkUpdate() {
    hint(GeneratedStrings.t("检查中…"))
    shell.checkUpdate { result ->
      when {
        !result.ok -> hint(GeneratedStrings.t("检查失败：{error}", mapOf("error" to result.error.ifEmpty { "请稍后再试" })))
        result.info == null -> hint(GeneratedStrings.t("已是最新"))
        else -> {
          paintVersion()
          UpdateDialog(activity!!, shell, result.info).show()
        }
      }
    }
  }

  private fun note(message: String, p: Theme.Palette): TextView =
    Theme.text(context, 12.5f, p.faint).apply {
      text = message
      setPadding(dp(14f), dp(8f), dp(14f), dp(6f))
    }

  /**
   * 离线横幅：次级灰字配中性淡底，挂在机器行下方。
   *
   * 列表继续画缓存内容，横幅只回答「为什么现在是旧的」。故障原文和无障碍描述都保留，
   * 但不再用红色告警块：那会让一条暂时读不到的机器比会话本身更抢视线。
   */
  private fun offlineBanner(message: String, p: Theme.Palette): TextView {
    return Theme.text(context, 12f, p.muted).apply {
      text = message
      contentDescription = GeneratedStrings.t("连接故障：{message}", mapOf("message" to message))
      setPadding(dp(9f), dp(5f), dp(9f), dp(5f))
      maxLines = 3
      ellipsize = TextUtils.TruncateAt.END
      background = Theme.rounded(p.hover, dp(7f).toFloat())
    }
  }


  /**
   * 下拉刷新反馈：图标转起来 + 变主题色。
   *
   * 清缓存搬去设置页后，忙态跟着下拉反馈图标走。用 ObjectAnimator 转 rotation
   * 而不是换图：一次拖动请求就能让系统拿到新矩阵，不必每帧重画 path。
   * 停下时把角度复位，避免下一轮从歪掉的角度继续。
   */
  fun spinRefresh() {
    val glyph = pullGlyph
    glyph.setColor(Theme.palette(context).clay)
    spinAnim?.cancel()
    spinAnim = android.animation.ObjectAnimator.ofFloat(glyph, "rotation", 0f, 360f).apply {
      duration = 900L
      repeatCount = android.animation.ValueAnimator.INFINITE
      interpolator = android.view.animation.LinearInterpolator()
      start()
    }
  }

  fun stopRefresh() {
    spinAnim?.cancel()
    spinAnim = null
    pullGlyph.rotation = 0f
    pullGlyph.setColor(Theme.palette(context).muted)
  }

  /**
   * 手动翻面日夜主题。
   *
   * 写进程内覆盖 + 让壳重挂；不落偏好、不改系统 uiMode，也不碰 WebView 页面。
   * 下次系统主题变化时 MainActivity 会清掉覆盖，重新跟随系统。
   */
  fun toggleTheme() {
    val next = !Theme.isDark(context)
    Theme.setOverride(next)
    themeGlyph?.setMode(next)
    shell.applyTheme()
  }

  /** 下拉跟手：整条抽屉下移，顶部反馈条按进度变实，箭头跟着手指转。 */
  private fun showPull(distance: Float) {
    if (pullBusy) return
    root.translationY = distance
    pullHeader.visibility = View.VISIBLE
    pullHeader.alpha = (distance / dp(PULL_FIRE_DP).toFloat()).coerceIn(0.15f, 1f)
    pullLabel.text = if (distance >= dp(PULL_FIRE_DP).toFloat()) GeneratedStrings.t("松开刷新会话") else GeneratedStrings.t("下拉刷新会话")
    pullGlyph.rotation = distance * 2f
  }

  /** 松手判定：过阈值才重拉会话，否则整条抽屉弹回原位。 */
  private fun finishPull(distance: Float) {
    if (distance >= dp(PULL_FIRE_DP).toFloat()) startPullRefresh() else hidePull()
  }

  /** 松手复位：没过阈值或刷新结束，收条子并把整栏推回原位。 */
  private fun hidePull() {
    root.animate().translationY(0f).setDuration(SETTLE_MS).start()
    pullHeader.animate().alpha(0f).setDuration(SETTLE_MS).withEndAction {
      pullHeader.visibility = View.GONE
      pullHeader.alpha = 1f
    }.start()
  }

  /**
   * 下拉刷新只重拉会话，不清插件缓存——底栏那颗刷新键才做那件事。
   * 下拉是高频手势，每次都清缓存会让下一次打开会话白等一次 bundle 重下。
   */
  private fun startPullRefresh() {
    if (pullBusy) {
      hidePull()
      return
    }
    pullBusy = true
    pullHeader.alpha = 1f
    root.translationY = dp(PULL_FIRE_DP).toFloat()
    pullLabel.text = GeneratedStrings.t("正在刷新…")
    pullGlyph.rotation = 0f
    val spin = android.animation.ObjectAnimator.ofFloat(pullGlyph, "rotation", 0f, 360f).apply {
      duration = 900L
      repeatCount = android.animation.ValueAnimator.INFINITE
      interpolator = android.view.animation.LinearInterpolator()
      start()
    }
    spinRefresh()
    shell.refreshSessions {
      stopRefresh()
      spin.cancel()
      pullGlyph.rotation = 0f
      pullLabel.text = GeneratedStrings.t("已重新加载")
      postDelayed({
        pullBusy = false
        hidePull()
      }, 900L)
    }
  }

  private fun wrap(): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)

  /** 撑满抽屉宽度：分组行与它的子块都要铺满，靠右的计数/延时才有「右」可对齐。 */
  private fun match(): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)

  private fun dp(value: Float): Int = Theme.dp(context, value)


  internal companion object {
    const val PREFS = "dsh_pocket"
    const val KEY_FOLDED = "pocket.drawer.foldedWs"
    /** 机器折叠态单独一个 key，不和工作区共用。 */
    const val KEY_FOLDED_SERVER = "pocket.drawer.foldedServer"
    /** 抽屉顶部留白：0.3.85 没有把手，只留一点点呼吸。 */
    const val TOP_DP = 2f
    /** 四档行高：机器头 / 工作区抬头 / 会话行 / 进行中行。行高定死，内容撑不动它。 */
    const val HEAD_DP = 30f
    const val WS_ROW_DP = 24f
    const val ROW_DP = 30f
    /** 离线回填的列表压暗到这个透明度：还在、可点，但不是当前状态（与网页端 CSS 一致）。 */
    const val STALE_ALPHA = 0.55f
    /** 带任务进度的行高：28dp 标题行 + 10dp 进度条那一层。 */
    /** 分格进度条的条高。 */
    const val ACTIVE_BAR_DP = 3f
    /** 树上每一行的高度（名字 11.5sp 放得下）。 */
    /** 标题行与树之间的空隙：紧一点才读得出「这几行属于上面那条会话」。 */
    /** 树的左沿：与标题左边界同一条线（12 内边距 + 12 图标 + 10 间距）。 */
    const val TREE_INDENT_DP = 34f
    /** 计数徽标前那枚图标的边长：和行尾 12dp 的平台/模型图标同一档，略小一圈不抢戏。 */
    const val COUNT_ICON_DP = 11f
    /** 脚注栏 39dp + 上面那条 1dp 线 = 底栏的 40dp：两条线同高，不会差一丝。 */
    const val FOOT_DP = 39f
    const val HIT_DP = 38f
    /** 位移超过这个比例就算「要开」，比一半低一点：松手时更愿意停在开着的状态。 */
    const val OPEN_RATIO = 0.35f
    const val FLING_PX_PER_S = 800f
    const val SETTLE_MS = 160L
    /** 判定为横甩的最小位移；太小会把列表里的轻微横向抖动当成关门。 */
    const val TOUCH_SLOP_DP = 24f
    /** 正文视窗圆角的外接方块边长，与远程页 CSS 的 18px 对齐。 */
    const val WEDGE_DP = 18f
    /** 开着时「真往左拖了」的像素容差：小于它算没动，松手保持开着。 */
    const val CLOSE_PX = 0.5f
    /** 右滑归档：超过 10dp 才算滑，24dp 松手就退场，最多跟手 96dp。 */
    const val SWIPE_SLOP_DP = 10f
    const val SWIPE_FIRE_DP = 24f
    const val SWIPE_MAX_DP = 96f
    /** 乐观隐藏后宿主 8 秒没确认归档，就把会话放回列表并说明原因。 */
    const val ARCHIVE_ROLLBACK_MS = 8000L
    /** 下拉刷新：顶部拉过 56dp 松手才重拉会话，位移阻尼 0.5 让手感沉一点。 */
    const val PULL_FIRE_DP = 56f
    const val PULL_MAX_DP = 96f
    /** 手指拉 2 像素、整栏跟 1 像素；比 1:1 沉一点，不容易误触刷新。 */
    const val PULL_RATIO = 0.5f
    /** 等待文案的秒数刷新间隔：只改文字，不重画列表。 */
    const val NOTE_TICK_MS = 1000L
    /** 「进行中」右侧的计时器刷新间隔：秒级足够，再密就白烧电。 */
    const val TICK_MS = 1000L
    /** 「进行中」区的上下留白：松紧要给在容器上，不给行高。 */
    const val ACTIVE_GAP_DP = 10f
    /** 这一列最多占屏高的多少：再多就自己滚，别把下面的会话列表挤没。 */
    const val ACTIVE_CAP_RATIO = 0.45f
  }
}


/**
 * 一台机器右侧的「当前线路读数 + 心跳条」。
 *
 * 读数要能就地重写：整行重建会闪，也会把条目重建一遍。只重绑心跳条是不够的——
 * 那样文字会永远停在最后一次整页渲染时的值（真机上出现过「抽屉写中转 890ms、
 * 诊断面板写 23ms」，两个数一个是陈旧的旧探测值、一个是当下的真值）。
 */
private class LineSlot(
  val id: String,
  val strip: BeatStrip,
  val apply: (LineStatus?) -> Unit,
)

/**
 * 树的分层：在跑的几个就列几行。
 *
 * 树只回答「现在谁在干」。已经跑完的人一条都不上树，也不报数：徽标的分母
 * 已经写清了总数，再补一行跑完多少是把账单塞进答案里，读起来像还有活没干完。
 */
/** 进行中行的几何常量：抽屉与影子条共用。 */
internal const val ACTIVE_DP = 28f
internal const val ACTIVE_TASK_DP = 38f
internal const val ACTIVE_TREE_DP = 20f
internal const val ACTIVE_TREE_GAP_DP = 2f

/** 一条进行中会话在影子条里该占多高，抽屉与影子条共用这一份算法。 */
internal fun activeRowDp(session: SessionRow): Float {
  var height = ACTIVE_DP
  if ((session.tasks?.total ?: 0) > 0) height += ACTIVE_TASK_DP - ACTIVE_DP
  val agents = session.agents
  if (agents != null && agents.total > 0) {
    val listed = agents.rows.sortedByDescending { it.waiting.isNotEmpty() }
    if (listed.isNotEmpty()) height += ACTIVE_TREE_GAP_DP + listed.size * ACTIVE_TREE_DP
  }
  return height
}

private class TreePlan(val listed: List<AgentRow>)

/**
 * 抽屉底栏的一颗工具键：38×38、按下垫一层 wash。
 *
 * 与底栏的 [FootBarView] 不是同一个类（那个在 native 包的另一个文件里，
 * 且只服务屏幕底部那条），这里只要形状对得上。
 */
private class FootButton(
  context: Context,
  private val glyph: View,
  label: String,
  private val onClick: () -> Unit,
) : FrameLayout(context) {

  init {
    isClickable = true
    isFocusable = true
    addView(glyph, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT).apply {
      gravity = Gravity.CENTER
    })
    contentDescription = label
    setOnClickListener { onClick() }
  }
}

/**
 * 正文视窗的一枚圆角角楔：一个 18dp 方块，抠掉贴视窗那端半径为 18dp 的四分之一圆，
 * 剩下的那点面积涂成抽屉底色。
 *
 * 为什么会在这里：正文是 WebView，它在原生层里位于抽屉之下；给 WebView 加
 * clipToOutline 只能裁出直角，圆角缺口露出的是 WebView 自己的底色而不是抽屉。
 * 所以改成在抽屉右缘外侧压一块「反向圆角」——圆内透明（看到正文）、圆外是抽屉色，
 * 视觉上就是正文视窗被切掉了这个角。角楔随抽屉一起平移，拖动时不会脱位。
 */
private class CornerWedge(context: Context, private val color: Int, private val atTop: Boolean) :
  View(context) {

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

  init {
    // 角楔是纯装饰：不接事件，免得挡住底下正文的点击。
    isClickable = false
    isFocusable = false
  }

  override fun onDraw(canvas: Canvas) {
    val r = minOf(width, height).toFloat()
    if (r <= 0f) return
    // 圆心取方块贴抽屉那一侧的内角：左上是「右下」，左下是「右上」。
    // 圆内透明＝看到正文，圆外涂抽屉色＝正文视窗被切掉的那个角。
    val cy = if (atTop) height.toFloat() else 0f
    paint.shader = RadialGradient(
      width.toFloat(), cy, r,
      intArrayOf(Color.TRANSPARENT, color),
      floatArrayOf(0.972f, 1f),
      Shader.TileMode.CLAMP,
    )
    canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), paint)
  }
}

/**
 * 会话列表的滚动容器。
 *
 * 下拉刷新已收归抽屉顶层：这里只滚列表。若在这里再认一次下拉，手指在列表顶部
 * 会同时触发列表与整栏两份位移，真机上表现是「一拽闪一下、松手不刷新」。
 */
private class DrawerScrollView(context: Context) : ScrollView(context)

/**
 * 树上的一段连线：主干竖线 + 到名字那一段的肘形横线。
 *
 * 竖线走在 [trunkX]（与标题左沿同一条线），横线从那里走到 `trunkX + elbowLen`，
 * 交点在该行中线。最后一行只画上半段竖线，树才有收口。
 *
 * 线宽固定 1dp：树是背景结构，不该和文字抢注意力。
 */
private class TreeElbow(
  context: Context,
  color: Int,
  private val last: Boolean,
  private val trunkX: Int,
  private val elbowLen: Int,
) : View(context) {

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = color
    strokeWidth = TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      1f,
      context.resources.displayMetrics,
    )
  }

  override fun onDraw(canvas: Canvas) {
    val x = trunkX.toFloat()
    val mid = height / 2f
    canvas.drawLine(x, 0f, x, if (last) mid else height.toFloat(), paint)
    canvas.drawLine(x, mid, x + elbowLen, mid, paint)
  }
}

/**
 * 会话进行时长：抽屉「进行中」行与聊天页总结条共用这一份口径。
 *
 * 起点优先 `turnAt`——插件在宿主的 `turn/start` 上记下的本轮开始时刻，与网页端计时同一口径。
 * 中途插话只刷新 `promptAt`（`sessionListMetadata.lastPromptAt`），不刷新 `turnAt`，
 * 所以不会再出现「网页 9 分钟、app 1 分钟」的分叉。
 * 插件没观测到这一轮（重启后进到一半的会话）才回退 `promptAt`，再没有就 `updatedAt`。
 * 三者都没有就写空串，不拿「打开页面」的时刻充数。
 */
internal fun sessionStartOf(session: SessionRow): Long = when {
  session.turnAt > 0 -> session.turnAt
  session.promptAt > 0 -> session.promptAt
  else -> session.updatedAt
}

/** 起点 → `m:ss`（过一小时写 `h:mm:ss`）。起点取不到或还没到，写空串。 */
internal fun elapsedSince(start: Long, now: Long): String {
  if (start <= 0 || now <= start) return ""
  val total = (now - start) / 1000
  val h = total / 3600
  val m = (total % 3600) / 60
  val s = total % 60
  return when {
    h > 0 -> "%d:%02d:%02d".format(h, m, s)
    else -> "%d:%02d".format(m, s)
  }
}

/** 一条会话当前该显示的进行时长；非进行中的会话由调用方自己决定要不要画。 */
internal fun sessionElapsedText(session: SessionRow, now: Long): String =
  elapsedSince(sessionStartOf(session), now)
