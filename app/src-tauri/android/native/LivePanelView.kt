package com.yekz.dshpocket.native

import android.app.Activity
import android.graphics.Paint
import android.graphics.drawable.LayerDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.content.res.Configuration
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/**
 * 底栏计数胶囊点开的浮窗：任务、目标、智能体团队、共享任务四张卡。
 *
 * 读的是同一份宿主投影（/__dsh-pocket/live）：底栏那颗胶囊报数，这里报明细。
 * 四段挤成一段会变成一锅斜字，所以每段一张卡、卡头一行「标题 + 计数」。
 *
 * 版式照 design/app-design/archive/live-panel 的 A-卡片堆叠：悬在底栏上方 8dp、四周圆角带抓手、点遮罩收起。
 * 层级比底栏低一级：加在底栏之前、被底栏盖住。开是从底栏背后向上抽出——起点整块藏在
 * 底栏之下，滑出过程被底栏挡住，看着像「从底栏下面长出来」；收是原路落回去。两段共用一个位移量。
 * 遮罩只铺到底栏上沿，底栏那颗胶囊永远点得到——它同时是开和关。
 */
class LivePanelView(private val activity: Activity, private val shell: ShellActions) : FrameLayout(activity) {

  // 现读不缓存：manifest 把 uiMode 写进了 configChanges，日夜切换不重建 Activity，
  // 一旦把调色板存成 val，浮窗会一直停在切换前那套色上。
  private val p: Theme.Palette get() = Theme.palette(activity)

  // 外壳交给公共容器：样式与开合动画只写一份，这里只留卡片区与宿主读数。
  private val container = SheetContainer(activity)
  private val cards = LinearLayout(activity)

  private var bound: LiveSnapshot? = null

  /** 时间线卡当前页签：0 任务 / 1 时间脉络 / 2 树列表。默认任务，另外两档要点开。 */
  private var timelineSection = 0

  /** 时间脉络的筛选：0 全部 / 1 周期报告 / 2 任务演进 / 3 讨论。切页签只换这一张卡。 */
  private var chronicleFilter = 0

  /** 当前在树列表里查看哪棵树；空表示跟着宿主活动树。存在视图外扛住 3 秒重建。 */
  private var timelineSelectedTree: String = ""

  /** 折叠起来的组 id：与选树一样存在视图外，3 秒重画不把用户展开的层级收回去。 */
  private val timelineCollapsed = HashSet<String>()

  /** 时间线卡的外壳：切页签只重建这一张卡，不整屏重画、不把滚动位置弹回顶部。 */
  private var timelineHost: LinearLayout? = null

  /** 目标正文展开态、团队卡全员态：存在视图外，扛得住 3 秒一拍的卡片重建。 */
  private var goalExpanded = false
  private var teamShowAll = false

  /** 记住开浮窗时的版式，展开/收起后按同一版式重算高度，口径与 open 一致。 */
  private var layLandscape = false
  private var layFootHeight = 0
  private var layTopHeight = 0

  init {
    visibility = View.GONE
    container.scrim.setOnClickListener { shell.closeLivePanel() }
    // 底栏浮窗的卡片区不画回弹：内容封顶后滚动到底就是底，不给「还能拉」的错觉。
    container.scroller.overScrollMode = View.OVER_SCROLL_NEVER
    // 上滑到顶再往下拉收起：内容没到顶时外壳把手势让回 scroller。
    container.enableSwipeClose { shell.closeLivePanel() }
    cards.orientation = LinearLayout.VERTICAL
    cards.setPadding(dp(8f), 0, dp(8f), dp(8f))
    container.scroller.addView(
      cards,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
  }

  /**
   * 系统日夜切换：重铺底色，并让四张卡按新色重建。
   * 收起状态下只作废已绑定的读数，下次打开自然按新色画。
   */
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    container.paint()
    val snapshot = bound
    bound = null
    if (snapshot != null && visibility == View.VISIBLE) bind(snapshot)
  }

  /** 摊开：先按内容算高，再压到底栏上沿，超出部分留给滚动。 */
  fun open(snapshot: LiveSnapshot, landscape: Boolean, footHeight: Int, topHeight: Int, animate: Boolean = true) {
    container.paint()
    bind(snapshot)

    // 记住开浮窗时的版式，展开/收起后按同一版式重算高度。
    layLandscape = landscape
    layFootHeight = footHeight
    layTopHeight = topHeight

    val panelWidth = if (width > 0) width else resources.displayMetrics.widthPixels
    val panelHeight = if (height > 0) height else resources.displayMetrics.heightPixels
    // 横屏底栏收成右侧竖轨：浮窗让开竖轨的宽度，底部退 8dp 不贴屏幕边。
    val rail = if (landscape) dp(FootBarView.RAIL_DP) else 0
    val foot = if (landscape) dp(8f) else footHeight
    // 与底栏留一道缝：贴死了就像底栏长出的一截，分不出哪块是浮窗哪块是底栏。
    val gap = dp(8f)

    // 容器只造 View 不挂载：首次打开时挂到本浮窗，层级仍低于底栏。
    if (container.scrim.parent == null) {
      addView(container.scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }
    if (container.sheet.parent == null) {
      addView(container.sheet, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
    }

    val scrimLp = container.scrim.layoutParams as FrameLayout.LayoutParams
    scrimLp.bottomMargin = foot
    scrimLp.rightMargin = rail
    container.scrim.layoutParams = scrimLp

    val sheetLp = container.sheet.layoutParams as FrameLayout.LayoutParams
    sheetLp.leftMargin = dp(8f)
    sheetLp.rightMargin = dp(8f) + rail
    sheetLp.bottomMargin = foot + gap
    val sheetHeight = measureSheet(panelWidth, panelHeight)
    container.setSheetHeight(sheetHeight)
    sheetLp.height = sheetHeight
    container.sheet.layoutParams = sheetLp

    visibility = View.VISIBLE
    // 读数刷新沿用同一套版式，但不重播开启动画：每 3 秒抖一下会让人以为点错了。
    // 起点由公共容器按 Origin.FOOT 算：整块先藏到底栏背后，再向上抽出。
    container.playOpen(SheetContainer.Origin.FOOT, animate)
  }

  /**
   * 按当前卡片内容算浮窗高度，口径与 open 一致：内容矮就贴着内容收边，
   * 内容高才封顶到「顶栏下沿再退 16dp」。展开/收起后重调用它，让全文立刻可见或收回去。
   */
  private fun measureSheet(panelWidth: Int, panelHeight: Int): Int {
    val rail = if (layLandscape) dp(FootBarView.RAIL_DP) else 0
    val foot = if (layLandscape) dp(8f) else layFootHeight
    val gap = dp(8f)
    val sheetWidth = (panelWidth - dp(8f) - dp(8f) - rail).coerceAtLeast(dp(160f))
    cards.measure(
      View.MeasureSpec.makeMeasureSpec(sheetWidth, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
    )
    val grabHeight = dp(7f) + dp(3f) + dp(3f)
    val maxHeight = (panelHeight - layTopHeight - foot - gap - dp(16f)).coerceAtLeast(dp(120f))
    return (cards.measuredHeight + grabHeight).coerceAtMost(maxHeight)
  }

  /** 展开/收起后强制重建卡片，并按同一版式重算高度。清 bound 是为了跨过去重守卫。 */
  private fun refreshCards(snapshot: LiveSnapshot) {
    bound = null
    bind(snapshot)
    if (visibility == View.VISIBLE && width > 0 && height > 0) {
      val panelWidth = width
      val panelHeight = height
      val newHeight = measureSheet(panelWidth, panelHeight)
      val currentHeight = (container.sheet.layoutParams as? FrameLayout.LayoutParams)?.height ?: 0
      if (newHeight != currentHeight) {
        container.setSheetHeight(newHeight)
        val lp = container.sheet.layoutParams as FrameLayout.LayoutParams
        lp.height = newHeight
        container.sheet.layoutParams = lp
      }
    }
  }

  fun close() {
    if (visibility != View.VISIBLE) return
    // 与抽出同一个位移量回落，末段加速；重开会作废旧回调。
    container.playClose { visibility = View.GONE }
  }

  /** 重画四张卡。同一份读数重复推过来时不重建视图——3 秒一拍，没人想每拍删建几十行。 */
  fun bind(snapshot: LiveSnapshot) {
    if (snapshot == bound && cards.childCount > 0) return
    bound = snapshot
    cards.removeAllViews()
    timelineHost = null
    // 空的那段整块不出现：五张空卡叠在一起，等于让人逐个确认「这里也没有」。
    // 目标在前、时间线贴在目标下面：先说「为什么做」，再看「做到哪一步」。
    if (snapshot.goal != null) addCard(goalCard(snapshot))
    if (snapshot.timeline.total > 0 || snapshot.timeline.reports.isNotEmpty() || snapshot.timeline.chronicle.all.entries.isNotEmpty()) {
      val host = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
      timelineHost = host
      addCard(host)
      renderTimeline(host, snapshot)
    }
    if (snapshot.todoTotal > 0) addCard(tasksCard(snapshot))
    if (snapshot.agentTotal > 0) addCard(teamCard(snapshot))
    if (snapshot.team.enabled && snapshot.team.total > 0) addCard(teamTasksCard(snapshot))
    if (cards.childCount == 0) addCard(blankCard())
  }

  /** 五段都空时只剩这一张卡：给一句话，不留一块空底。 */
  private fun blankCard(): View {
    val card = card(GeneratedStrings.t("这一刻没有清单"), "")
    card.body.addView(empty(GeneratedStrings.t("时间线、任务、目标、子代理、共享任务都还没有")))
    return card.root
  }

  private fun addCard(card: View) {
    cards.addView(
      card,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        if (cards.childCount > 0) topMargin = dp(8f)
      },
    )
  }

  // ---- 六张卡 ----

  /**
   * 时间线卡三档共用一个卡位：任务 / 报告 / 树。
   * 默认任务；报告与树列表要点开才出。只有多棵树时才给「树」这一档，单棵树不占位置。
   */
  private fun renderTimeline(host: LinearLayout, snapshot: LiveSnapshot) {
    host.removeAllViews()
    val section = if (timelineSection == 2 && snapshot.timeline.trees.size <= 1) 0 else timelineSection
    host.addView(when (section) {
      1 -> chronicleCard(snapshot)
      2 -> treeListCard(snapshot)
      else -> timelineCard(snapshot)
    })
  }

  /**
   * 当前查看的树：没选就用宿主活动树；选了就用那棵树的完整读数（随 /live 一起下发）。
   * 树被删掉或读不到时退回活动树，不让浮窗停在空数据上。
   */
  private fun viewedTimeline(snapshot: LiveSnapshot): LiveTimeline {
    val id = timelineSelectedTree
    if (id.isEmpty()) return snapshot.timeline
    val tree = snapshot.timeline.trees.firstOrNull { it.activeTreeId == id } ?: return snapshot.timeline
    return LiveTimeline(
      enabled = tree.enabled,
      activeTreeId = tree.activeTreeId,
      activeTreeTitle = tree.activeTreeTitle,
      total = tree.total,
      completed = tree.completed,
      inProgress = tree.inProgress,
      reportCount = snapshot.timeline.reportCount,
      items = tree.items,
      nodes = tree.nodes,
      segments = tree.segments,
      reports = snapshot.timeline.reports,
      trees = snapshot.timeline.trees,
      chronicle = snapshot.timeline.chronicle,
    )
  }

  /** 卡头的三档切换：标签自带数量（任务 3/6、报告 7、树 5），点另一档只换这一张卡。 */
  private fun timelineSwitcher(): View {
    val tl = bound?.timeline ?: LiveTimeline()
    val viewed = bound?.let { viewedTimeline(it) } ?: tl
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      background = Theme.rounded(p.inset, dp(8f).toFloat())
      // 上下都留 1dp：三档字面在胶囊里居中，底边仍与左侧 12.5 标题字面近似齐平。
      setPadding(dp(2f), dp(1f), dp(2f), dp(1f))
    }
    fun tab(label: String, section: Int) {
      box.addView(
        Theme.text(activity, 10f, if (timelineSection == section) p.clay else p.faint, Theme.Face.MONO).apply {
          text = label
          // Theme.text 默认 1.15 行距；单行标签留着它会把字面顶离胶囊中心。
          setLineSpacing(0f, 1f)
          setPadding(dp(5f), 0, dp(5f), 0)
          setOnClickListener {
            if (timelineSection == section) return@setOnClickListener
            timelineSection = section
            val host = timelineHost
            val current = bound
            if (host != null && current != null) renderTimeline(host, current)
          }
        },
      )
    }
    tab(GeneratedStrings.t("任务 {completed}/{total}", mapOf("completed" to viewed.completed.toString(), "total" to viewed.total.toString())), 0)
    tab(GeneratedStrings.t("全部脉络 {count}", mapOf("count" to tl.chronicle.all.allCount.toString())), 1)
    if (tl.trees.size > 1) tab(GeneratedStrings.t("树 {count}", mapOf("count" to tl.trees.size.toString())), 2)
    return box
  }

  /**
   * 时间线卡：DSH 的 Timeline 工具代替 Todo 时，这里才是「现在在做什么」的真相。
   * 卡头计数仍只算叶子；下面按 nodes 画父子层级，组行只是可折叠的标题、不额外计数。
   * 没有 nodes 的老读数退回平铺叶子。P0/P1 在行尾标出，P0 填陶土底。
   */
  private fun timelineCard(snapshot: LiveSnapshot): View {
    val tl = viewedTimeline(snapshot)
    // 数量已经在页签上，卡头只留树名：切到非活动树时也能看出在看哪一组。
    val note = tl.activeTreeTitle
    val card = card(GeneratedStrings.t("时间线"), note, headExtra = timelineSwitcher())
    val bar = SegmentBar(activity).colors(p.done, p.clay, p.lineStrong, p.blocked)
    if (tl.segments.isNotEmpty()) bar.setSegments(tl.segments)
    else bar.setCounts(tl.total, tl.completed, tl.inProgress)
    card.body.addView(
      bar,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3f)).apply {
        topMargin = dp(8f)
        bottomMargin = dp(4f)
      },
    )
    if (tl.items.isEmpty() && tl.nodes.isEmpty()) {
      card.body.addView(empty(GeneratedStrings.t("活动树还没有叶子任务")))
      return card.root
    }
    if (tl.nodes.isNotEmpty()) {
      renderTimelineNodes(card.body, tl.nodes, "", 0)
    } else {
      // 老数据没有层级字段：有多少条叶子就列多少条，条数由滚动区承接。
      for (item in tl.items) {
        card.body.addView(timelineRow(item))
      }
    }
    return card.root
  }

  /**
   * 按 parent 逐层展开：每层只取挂在 parent 下的节点，组的子节点跟在组行后面。
   * 用投影顺序，不在这里排序；折叠的组只跳过子树，组行本身仍可见。
   */
  private fun renderTimelineNodes(host: LinearLayout, nodes: List<LiveTimelineTask>, parent: String, depth: Int) {
    for (node in nodes) {
      if (node.parent != parent) continue
      if (node.group) {
        host.addView(timelineGroupRow(node, depth))
        if (!timelineCollapsed.contains(node.id)) renderTimelineNodes(host, nodes, node.id, depth + 1)
      } else {
        host.addView(timelineTreeRow(node, depth))
      }
    }
  }

  /** 子行按层级缩进并画竖向连接线；正文仍走 timelineRow，不另写一套行版式。 */
  private fun timelineTreeRow(item: LiveTimelineTask, depth: Int): View {
    val levels = Math.min(depth, 4)
    val wrap = FrameLayout(activity)
    for (level in 1..levels) {
      wrap.addView(
        View(activity).apply { setBackgroundColor(p.lineStrong) },
        FrameLayout.LayoutParams(dp(1f), ViewGroup.LayoutParams.MATCH_PARENT).apply {
          leftMargin = dp(14f) * level - dp(7f)
        },
      )
    }
    wrap.addView(
      timelineRow(item),
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = dp(14f) * levels + dp(6f)
      },
    )
    return wrap
  }

  /** 组行：折角 + 派生状态点 + 标题 + 行尾百分比；点一下只折这棵子树。 */
  private fun timelineGroupRow(node: LiveTimelineTask, depth: Int): View {
    val collapsed = timelineCollapsed.contains(node.id)
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.TOP
      setPadding(dp(14f) * Math.min(depth, 4), dp(6f), 0, dp(6f))
      isClickable = true
      isFocusable = true
      setOnClickListener {
        if (timelineCollapsed.contains(node.id)) timelineCollapsed.remove(node.id)
        else timelineCollapsed.add(node.id)
        bound?.let { refreshCards(it) }
      }
    }
    row.addView(
      Theme.text(activity, 10f, p.faint, Theme.Face.MONO).apply {
        text = if (collapsed) "▸" else "▾"
        setPadding(0, dp(2f), dp(6f), 0)
      },
      LinearLayout.LayoutParams(dp(16f), ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    val status = when (node.status) {
      "done" -> "completed"
      "active" -> "in_progress"
      "blocked" -> "blocked"
      else -> "ready"
    }
    row.addView(dot(status), LinearLayout.LayoutParams(dp(11f), dp(11f)).apply {
      topMargin = dp(2f)
      rightMargin = dp(8f)
    })
    row.addView(
      Theme.text(activity, 12.5f, p.ink, bold = true).apply {
        text = node.title
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
      },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    row.addView(statusSide(node.status, statusLabel(node.status)), sideLp())
    row.addView(side(rowPercentOf(node.status, node.doneX, node.doneTotal), hot = false), sideLp())
    return row
  }

  private fun timelineRow(item: LiveTimelineTask): View {
    val status = when (item.status) {
      "done" -> "completed"
      "active" -> "in_progress"
      "blocked" -> "blocked"
      else -> "ready"
    }
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.TOP
      setPadding(0, dp(6f), 0, dp(6f))
    }
    row.addView(dot(status), LinearLayout.LayoutParams(dp(11f), dp(11f)).apply {
      topMargin = dp(2f)
      rightMargin = dp(8f)
    })
    val done = item.status == "done"
    val textCol = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    val tx = Theme.text(activity, 12.5f, if (done) p.faint else p.ink2).apply {
      text = item.title
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
      if (done) paintFlags = paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
    }
    textCol.addView(tx, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    // 详情是任务真正「做了什么」，不是装饰：有就画在标题下面，小字灰底，折叠两行。
    if (item.details.isNotEmpty()) {
      textCol.addView(
        Theme.text(activity, 10.5f, p.faint).apply {
          text = item.details
          maxLines = 2
          ellipsize = TextUtils.TruncateAt.END
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          topMargin = dp(2f)
        },
      )
    } else if (item.note.isNotEmpty()) {
      textCol.addView(
        Theme.text(activity, 10.5f, p.faint).apply {
          text = item.note
          maxLines = 2
          ellipsize = TextUtils.TruncateAt.END
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          topMargin = dp(2f)
        },
      )
    }
    row.addView(textCol, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    // 行尾读数：完成态的「已完成」不写——绿点 + 删除线已足够，只剩百分比读数。
    if (item.status != "done" && item.status != "completed") {
      row.addView(statusSide(item.status, statusLabel(item.status)), sideLp())
    }
    row.addView(side(rowPercentOf(item.status, item.doneX, item.doneTotal), hot = false), sideLp())
    if (item.priority == "P0" || item.priority == "P1") {
      row.addView(side(item.priority, hot = item.priority == "P0"), sideLp())
    }
    return row
  }

  /**
   * 树页签：列出这次会话的全部任务树，点一棵就在本卡位切到它的任务明细。
   * 纯查看，不改宿主的活动树——切活动树是宿主 timeline_tree 工具的事，插件没有写接口。
   * 选中的树记为 timelineSelectedTree，3 秒一拍重建时仍在；再点「树」页签回到列表。
   */
  private fun treeListCard(snapshot: LiveSnapshot): View {
    val trees = snapshot.timeline.trees
    val card = card(GeneratedStrings.t("时间线"), GeneratedStrings.t("切换查看"), headExtra = timelineSwitcher())
    for (tree in trees) {
      val row = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, dp(7f), 0, dp(7f))
        isClickable = true
        isFocusable = true
      }
      val marker = if (tree.active) "◉" else "○"
      row.addView(
        Theme.text(activity, 11f, if (tree.active) p.clay else p.faint, Theme.Face.MONO).apply {
          text = marker
        },
        LinearLayout.LayoutParams(dp(20f), ViewGroup.LayoutParams.WRAP_CONTENT),
      )
      val selected = timelineSelectedTree == tree.activeTreeId
      val label = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
      label.addView(
        Theme.text(activity, 12.5f, if (selected) p.ink else p.ink2, bold = selected).apply {
          text = tree.activeTreeTitle.ifEmpty { tree.activeTreeId }
          maxLines = 1
          ellipsize = TextUtils.TruncateAt.END
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
      label.addView(
        Theme.text(activity, 10f, p.faint, Theme.Face.MONO).apply {
          text = "${tree.completed}/${tree.total}" + if (tree.active) GeneratedStrings.t(" · 活动") else ""
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          topMargin = dp(2f)
        },
      )
      row.addView(label, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      row.setOnClickListener {
        // 再点已选中的树就清掉选择，回到宿主活动树；从别的树切过来则记住这一棵。
        timelineSelectedTree = if (timelineSelectedTree == tree.activeTreeId) "" else tree.activeTreeId
        val host = timelineHost
        val current = bound
        if (host != null && current != null) {
          timelineSection = 0
          renderTimeline(host, current)
        }
      }
      card.body.addView(row)
    }
    return card.root
  }

  /**
   * 报告页签：Timeline 的分层定时小结。L0 每 15 分钟、L1 每小时、L2 每 4 小时，
   * 上层汇总下层已存的报告。与任务页签共用一个卡位，标题仍是「时间线」。
   */
  /**
   * 时间脉络页签：插件已把报告/任务演进/讨论合并去重并预计算四种筛选，这里只画。
   * 四个筛选 chip 自带数量；相邻条目间隔 >=30min 时插件给 gapAfterMs，这里画「休止」。
   */
  private fun chronicleCard(snapshot: LiveSnapshot): View {
    val views = snapshot.timeline.chronicle
    val (chronicle, note) = when (chronicleFilter) {
      1 -> views.reports to GeneratedStrings.t("周期报告 {count}", mapOf("count" to views.reports.reportsCount.toString()))
      2 -> views.milestones to GeneratedStrings.t("任务演进 {count}", mapOf("count" to views.milestones.milestonesCount.toString()))
      3 -> views.discussions to GeneratedStrings.t("讨论 {count}", mapOf("count" to views.discussions.discussionsCount.toString()))
      else -> views.all to GeneratedStrings.t("全部脉络 {count}", mapOf("count" to views.all.allCount.toString()))
    }
    val card = card(GeneratedStrings.t("时间脉络"), note, headExtra = timelineSwitcher())
    // 筛选 chip 单独一行，点一下只重建这一张卡。
    val chips = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      setPadding(0, 0, 0, dp(6f))
    }
    val filters = listOf(
      GeneratedStrings.t("全部脉络 {count}", mapOf("count" to views.all.allCount.toString())) to 0,
      GeneratedStrings.t("周期报告 {count}", mapOf("count" to views.reports.reportsCount.toString())) to 1,
      GeneratedStrings.t("任务演进 {count}", mapOf("count" to views.milestones.milestonesCount.toString())) to 2,
      GeneratedStrings.t("讨论 {count}", mapOf("count" to views.discussions.discussionsCount.toString())) to 3,
    )
    for ((label, idx) in filters) {
      chips.addView(
        Theme.text(activity, 10f, if (chronicleFilter == idx) p.clay else p.faint, Theme.Face.MONO).apply {
          text = label
          setPadding(0, 0, dp(10f), 0)
          setOnClickListener {
            if (chronicleFilter == idx) return@setOnClickListener
            chronicleFilter = idx
            bound?.let { refreshCards(it) }
          }
        },
      )
    }
    card.body.addView(chips)
    if (chronicle.entries.isEmpty()) {
      card.body.addView(empty(GeneratedStrings.t("这段时间还没有报告")))
      return card.root
    }
    for (entry in chronicle.entries) {
      if (entry.gapAfterMs > 0) {
        card.body.addView(
          Theme.text(activity, 10f, p.faint, Theme.Face.MONO).apply {
            text = GeneratedStrings.t("休止 {duration}", mapOf("duration" to durationText(entry.gapAfterMs)))
            setPadding(0, dp(6f), 0, dp(2f))
          },
        )
      }
      card.body.addView(chronicleRow(entry))
    }
    return card.root
  }

  /** 一条脉络：报告画层级/时间/三段摘要，里程碑画推进数，讨论画正文。 */
  private fun chronicleRow(entry: LiveChronicleEntry): View {
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.TOP
      setPadding(0, dp(6f), 0, dp(6f))
    }
    val mark = when (entry.kind) {
      "report" -> "L${entry.level}"
      "milestone" -> "↑"
      "discussion" -> "?"
      else -> "·"
    }
    row.addView(
      Theme.text(activity, 10f, p.clay, Theme.Face.MONO).apply { text = mark },
      LinearLayout.LayoutParams(dp(22f), ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    val body = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    when (entry.kind) {
      "report" -> {
        val span = if (entry.windowStart > 0 && entry.windowEnd > entry.windowStart) {
          "${hhmm(entry.windowStart)}–${hhmm(entry.windowEnd)}"
        } else hhmm(entry.windowEnd)
        val source = if (entry.source == "no-activity") GeneratedStrings.t("空闲")
          else GeneratedStrings.t("工具 {count}", mapOf("count" to entry.toolCount.toString())) + " · " + durationText(if (entry.workMs > 0) entry.workMs else (entry.windowEnd - entry.windowStart).coerceAtLeast(0))
        body.addView(Theme.text(activity, 10f, p.faint, Theme.Face.MONO).apply { text = "$span · $source" })
        for (line in entry.progress.take(2)) body.addView(chronicleTextLine(line))
        if (entry.userActions.isNotEmpty()) body.addView(chronicleTagLine(GeneratedStrings.t("待操作"), entry.userActions[0], p.clay))
        if (entry.uncertainties.isNotEmpty()) body.addView(chronicleTagLine(GeneratedStrings.t("待定"), entry.uncertainties[0], p.faint))
      }
      "milestone" -> {
        body.addView(Theme.text(activity, 12f, p.ink2).apply {
          text = GeneratedStrings.t("推进 {count} 项任务", mapOf("count" to entry.eventCount.toString()))
        })
        val from = entry.fromProgress?.let { (it * 100).toInt() }
        val detail = if (from != null) "$from% → ${(entry.toProgress * 100).toInt()}%" else entry.taskStatus
        body.addView(Theme.text(activity, 10.5f, p.faint).apply { text = "${entry.taskTitle} · $detail" })
      }
      "discussion" -> {
        body.addView(Theme.text(activity, 11.5f, p.ink2).apply {
          text = entry.discussionText
          maxLines = 2
          ellipsize = TextUtils.TruncateAt.END
        })
        if (!entry.answered) body.addView(
          Theme.text(activity, 10f, p.clay, Theme.Face.MONO).apply { text = GeneratedStrings.t("待操作") },
        )
      }
    }
    row.addView(body, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    return row
  }

  private fun chronicleTextLine(text: String): View = Theme.text(activity, 12f, p.ink2).apply {
    this.text = text
    maxLines = 2
    ellipsize = TextUtils.TruncateAt.END
  }

  private fun chronicleTagLine(tag: String, text: String, color: Int): View =
    Theme.text(activity, 10.5f, color).apply { this.text = "$tag · $text" }

  /** 休止/耗时的人读文字：不足 1 分钟按分钟取整，与 elapsed() 同口径。 */
  private fun durationText(ms: Long): String {
    val mins = Math.max(1L, ms / 60_000L)
    val hours = mins / 60
    val rest = mins % 60
    return if (hours > 0) {
      if (rest > 0) GeneratedStrings.t("{hours} 小时 {minutes} 分钟", mapOf("hours" to hours.toString(), "minutes" to rest.toString()))
      else GeneratedStrings.t("{hours} 小时", mapOf("hours" to hours.toString()))
    } else GeneratedStrings.t("{minutes} 分钟", mapOf("minutes" to mins.toString()))
  }

  private fun tasksCard(snapshot: LiveSnapshot): View {
    val pending = (snapshot.todoTotal - snapshot.todoCompleted - snapshot.todoInProgress).coerceAtLeast(0)
    val note = if (snapshot.todoTotal <= 0) "" else buildString {
      if (snapshot.todoCompleted > 0) append(GeneratedStrings.t("{count} 完成", mapOf("count" to snapshot.todoCompleted.toString())))
      if (snapshot.todoInProgress > 0) {
        if (isNotEmpty()) append(" · ")
        append(GeneratedStrings.t("{count} 进行", mapOf("count" to snapshot.todoInProgress.toString())))
      }
      if (pending > 0) {
        if (isNotEmpty()) append(" · ")
        append(GeneratedStrings.t("{count} 待", mapOf("count" to pending.toString())))
      }
    }
    val card = card(GeneratedStrings.t("任务"), note)
    if (snapshot.todoTotal > 0) {
      // 与底栏上沿同一个画法：完成格绿、进行中陶土、其余留轨。
      val bar = SegmentBar(activity).colors(p.done, p.clay, p.lineStrong, p.blocked)
      if (snapshot.todoSegments.isNotEmpty()) bar.setSegments(snapshot.todoSegments)
      else bar.setCounts(snapshot.todoTotal, snapshot.todoCompleted, snapshot.todoInProgress)
      card.body.addView(
        bar,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3f)).apply {
          topMargin = dp(8f)
          bottomMargin = dp(4f)
        },
      )
    }
    if (snapshot.todos.isEmpty()) {
      card.body.addView(empty(GeneratedStrings.t("没有任务")))
      return card.root
    }
    for (item in snapshot.todos) {
      card.body.addView(taskRow(item.status, item.content))
    }
    return card.root
  }

  private fun taskRow(status: String, content: String): View {
    val done = status == "completed"
    val now = status == "in_progress"
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.TOP
      setPadding(0, dp(6f), 0, dp(6f))
    }
    row.addView(dot(status), LinearLayout.LayoutParams(dp(11f), dp(11f)).apply {
      topMargin = dp(2f)
      rightMargin = dp(8f)
    })
    val tx = Theme.text(activity, 12.5f, if (done) p.faint else if (now) p.ink else p.ink2).apply {
      text = content
      maxLines = 3
      ellipsize = TextUtils.TruncateAt.END
      if (done) paintFlags = paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
    }
    row.addView(tx, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    if (now) row.addView(side(GeneratedStrings.t("进行中"), hot = true), sideLp())
    return row
  }

  private fun goalCard(snapshot: LiveSnapshot): View {
    val goal = snapshot.goal
    if (goal == null) {
      val card = card(GeneratedStrings.t("进行中的目标"), "")
      card.body.addView(empty(GeneratedStrings.t("没有进行中的目标")))
      return card.root
    }
    val title = when (goal.phase) {
      "paused" -> GeneratedStrings.t("已暂停的目标")
      "blocked" -> GeneratedStrings.t("受阻的目标")
      "complete" -> GeneratedStrings.t("已完成的目标")
      else -> GeneratedStrings.t("进行中的目标")
    }
    // 卡头一行塞下「状态 · 更新于 · 轮次」。窄屏先让轮次缩，标题与状态绝不截。
    val updated = if (goal.updatedAt > 0) GeneratedStrings.t("更新于 {time}", mapOf("time" to hhmm(goal.updatedAt))) else GeneratedStrings.t("更新时间未上报")
    val rounds = if (goal.maxRounds > 0) GeneratedStrings.t("第 {current}/{max} 轮", mapOf("current" to goal.roundsStarted.toString(), "max" to goal.maxRounds.toString())) else GeneratedStrings.t("{current} 轮", mapOf("current" to goal.roundsStarted.toString()))
    val note = "${phaseText(goal.phase)} · $updated · $rounds"
    val card = card(title, note, noteTight = true)
    // 正文默认 3 行折叠，点一下展开全文，再点收回。展开态存字段，3 秒重建不丢。
    val objective = Theme.text(activity, 12.5f, p.ink2).apply {
      text = goal.objective
      setLineSpacing(0f, 1.2f)
      maxLines = if (goalExpanded) Int.MAX_VALUE else GOAL_LINES
      ellipsize = if (goalExpanded) null else TextUtils.TruncateAt.END
      setOnClickListener { goalExpanded = !goalExpanded; refreshCards(snapshot) }
    }
    card.body.addView(
      objective,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(2f)
        bottomMargin = dp(if (goal.blockedReason.isNotEmpty()) 2f else 6f)
      },
    )
    // 受阻原因单独一行：它比状态更需要读完，不能挤在卡头被截掉。
    if (goal.blockedReason.isNotEmpty()) {
      card.body.addView(
        Theme.text(activity, 10f, p.clay, Theme.Face.MONO).apply {
          text = GeneratedStrings.t("等：{reason}", mapOf("reason" to goal.blockedReason.take(60).toString()))
          maxLines = 1
          ellipsize = TextUtils.TruncateAt.END
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          bottomMargin = dp(6f)
        },
      )
    }
    return card.root
  }

  private fun teamCard(snapshot: LiveSnapshot): View {
    val note = GeneratedStrings.t("{total} 位 · {running} 在跑", mapOf("total" to snapshot.agentTotal.toString(), "running" to snapshot.agentRunning.toString()))
    val card = card(GeneratedStrings.t("智能体团队"), note)
    val members = snapshot.agents
    if (members.isEmpty()) {
      card.body.addView(empty(GeneratedStrings.t("没有子代理")))
      return card.root
    }
    // 默认只画在跑的；没有在跑的取列表前 4 位。点卡身切全员/回默认。
    val running = members.filter { it.running }
    val defaultShown = if (running.isNotEmpty()) running else members.take(DEFAULT_MEMBER_LIMIT)
    val shown = if (teamShowAll) members else defaultShown
    card.root.setOnClickListener { teamShowAll = !teamShowAll; refreshCards(snapshot) }
    // 与时间线卡同一套行版式：一行一个成员，名字、时长、token 读数一眼扫完。
    // 两列格子把名字挤成两行，token 数再占一行，一列排下来比时间线还长。
    for (member in shown) card.body.addView(agentRow(member))
    if (shown.isEmpty()) {
      card.body.addView(empty(GeneratedStrings.t("当前没有在跑的子代理")))
    }
    if (members.size > shown.size) {
      card.body.addView(empty(if (teamShowAll) GeneratedStrings.t("点卡片收起") else GeneratedStrings.t("还有 {count} 位 · 点卡片看全部", mapOf("count" to (members.size - shown.size).toString()))))
    }
    return card.root
  }

  /** 团队卡的一行：状态点 + 名字 + 时长 + token，全在同一行，不再拆副行。 */
  private fun agentRow(member: LiveAgent): View {
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, dp(6f), 0, dp(6f))
    }
    row.addView(
      dot(if (member.running) "in_progress" else "ready"),
      LinearLayout.LayoutParams(dp(11f), dp(11f)).apply {
        rightMargin = dp(8f)
      },
    )
    row.addView(
      Theme.text(activity, 12.5f, p.ink2).apply {
        text = agentLabel(member.label)
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
      },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    // 时长与状态无关：无论是否收工，都只报跑了多久。
    // 在跑与否由行首那颗点表示，文字不重复说一遍。
    row.addView(side(elapsed(member.activeMs), hot = member.running), sideLp())
    // 读不到 token 就空着这一格：0 是「测到零」，null 是「没有这个数」，不能混。
    val tokenText = formatWan(member.tokens)
    if (tokenText.isNotEmpty()) row.addView(side(tokenText, hot = member.running), sideLp())
    return row
  }

  /** 消耗 token 按万显示，保留一位小数：42 万就是 42万，不是 420000 tok。 */
  private fun formatWan(tokens: Long?): String {
    if (tokens == null) return ""
    val wan = Math.round(tokens / 10_000.0 * 10) / 10.0
    val shown = if (wan % 1.0 == 0.0) wan.toLong().toString() else wan.toString()
    return shown + GeneratedStrings.t("万")
  }

  private fun teamTasksCard(snapshot: LiveSnapshot): View {
    val team = snapshot.team
    val note = GeneratedStrings.t("{total} 条 · {open} 未完成", mapOf("total" to team.total.toString(), "open" to team.open.toString()))
    val card = card(GeneratedStrings.t("共享任务"), note)
    if (team.tasks.isEmpty()) {
      card.body.addView(empty(GeneratedStrings.t("没有共享任务")))
      return card.root
    }
    for (task in team.tasks) {
      card.body.addView(teamTaskRow(task))
    }
    return card.root
  }

  private fun teamTaskRow(task: LiveTask): View {
    val done = task.status == "completed"
    val now = task.status == "in_progress"
    val blocked = task.status == "pending" && task.blockedBy > 0
    val status = when {
      done -> "completed"
      now -> "in_progress"
      blocked -> "blocked"
      task.ready -> "ready"
      else -> "pending"
    }
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.TOP
      setPadding(0, dp(6f), 0, dp(6f))
    }
    row.addView(dot(status), LinearLayout.LayoutParams(dp(11f), dp(11f)).apply {
      topMargin = dp(2f)
      rightMargin = dp(8f)
    })
    val tx = Theme.text(activity, 12.5f, if (done) p.faint else if (now) p.ink else p.ink2).apply {
      text = if (task.subject.isEmpty()) task.id else task.subject
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
      if (done) paintFlags = paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
    }
    row.addView(tx, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    // 已完成不再写行尾状态：绿点 + 删除线已经一眼可辨，重复文字是噪音。
    val label = when {
      done -> ""
      now -> task.ownerName.ifEmpty { GeneratedStrings.t("进行中") }
      blocked -> GeneratedStrings.t("等 {count} 个前置", mapOf("count" to task.blockedBy.toString()))
      task.ready -> GeneratedStrings.t("就绪")
      else -> GeneratedStrings.t("待处理")
    }
    if (label.isNotEmpty()) row.addView(side(label, hot = now), sideLp())
    return row
  }

  // ---- 零件 ----

  private class Card(val root: LinearLayout, val body: LinearLayout, val note: TextView)

  /**
   * 卡头：默认标题占左、切换器居中、副标题贴右。
   *
   * noteFirst=true 用于时间线卡：活动树标题（当前在做什么）放左，
   * 「时间线 + 计数」放右，与时间线浮窗的阅读顺序一致。
   */
  private fun card(
    title: String, note: String, noteTight: Boolean = false,
    headExtra: View? = null, noteFirst: Boolean = false,
  ): Card {
    val root = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      background = Theme.rounded(p.paper, dp(10f).toFloat(), p.line, 1f)
      setPadding(dp(11f), dp(10f), dp(11f), dp(8f))
    }
    val head = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      // 标题 12.5、计数 10 等宽：两个字面底边对齐才像同一行，用中心对齐会错开半行。
      gravity = Gravity.BOTTOM
    }
    val tight = noteTight || headExtra != null
    val titleView = Theme.text(activity, 12.5f, p.ink, bold = true).apply {
      text = title
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    head.addView(
      titleView,
      // tight：标题按内容占宽（有上限），剩下的给切换器与 note。窄屏先保标题完整。
      LinearLayout.LayoutParams(
        if (tight) ViewGroup.LayoutParams.WRAP_CONTENT else 0,
        ViewGroup.LayoutParams.WRAP_CONTENT,
        if (tight) 0f else 1f,
      ),
    )
    if (headExtra != null) {
      head.addView(
        headExtra,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          leftMargin = dp(6f)
        },
      )
    }
    val noteView = Theme.text(activity, if (tight) 10f else 11f, p.faint, Theme.Face.MONO).apply {
      text = note
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      gravity = if (noteFirst) Gravity.START else Gravity.END
    }
    if (noteFirst) {
      // 副标题在左占余宽，「时间线 + 计数」整体贴右。
      head.removeAllViews()
      head.addView(
        noteView,
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
          rightMargin = dp(8f)
        },
      )
      head.addView(titleView, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
      if (headExtra != null) {
        head.addView(headExtra, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { leftMargin = dp(6f) })
      }
    } else {
      head.addView(
        noteView,
        LinearLayout.LayoutParams(if (tight) 0 else ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
          leftMargin = dp(8f)
        },
      )
    }
    root.addView(head, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    val body = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(2f)
      }
    }
    root.addView(body)
    return Card(root, body, noteView)
  }

  private fun empty(label: String): TextView = Theme.text(activity, 12f, p.faint).apply {
    text = label
    setPadding(0, dp(6f), 0, dp(2f))
  }

  private fun side(label: String, hot: Boolean): TextView =
    Theme.text(activity, 10f, if (hot) p.clay else p.faint, Theme.Face.MONO).apply {
      text = label
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }

  /** 状态文案：受阻用独立红色，完成用淡字，其余走进行中陶土色。 */
  private fun statusSide(status: String, label: String): TextView =
    Theme.text(activity, 10f, when (status) {
      "blocked" -> p.blocked
      "done", "completed" -> p.faint
      else -> p.clay
    }, Theme.Face.MONO).apply {
      text = label
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }

  private fun sideLp(): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
      leftMargin = dp(6f)
      topMargin = dp(2f)
    }

  /**
   * 行首那颗状态点。
   *
   * 四种形状对应四种处境：实心绿＝做完、陶土带芯＝正在做、蓝圈＝就绪、虚线＝等前置。
   * 只靠文字颜色区分的话，一屏几十行扫下来分不出「在跑」和「没轮到」。
   */
  private fun dot(status: String): View {
    val view = View(activity)
    val size = dp(5.5f).toFloat()
    view.background = when (status) {
      "completed" -> Theme.rounded(p.done, size)
      "in_progress" -> LayerDrawable(
        arrayOf(Theme.rounded(p.clay, size), Theme.rounded(p.paper, size)),
      ).apply { setLayerInset(1, dp(3f), dp(3f), dp(3f), dp(3f)) }
      "ready" -> Theme.ring(activity, p.blue)
      "blocked" -> Theme.ring(activity, p.blocked).apply {
        setStroke(dp(1.5f), p.blocked, dp(2f).toFloat(), dp(2f).toFloat())
      }
      // 暂停画双竖线：一眼与空心圈的待办、实心点的进行中分开。
      "paused" -> android.graphics.drawable.LayerDrawable(
        arrayOf(
          Theme.rounded(p.faint, 1f),
          Theme.rounded(p.faint, 1f),
        ),
      ).apply {
        setLayerInset(0, 0, 0, dp(4f), 0)
        setLayerInset(1, dp(4f), 0, 0, 0)
      }
      else -> Theme.ring(activity, p.faint)
    }
    return view
  }

  private fun phaseText(phase: String): String = when (phase) {
    "paused" -> GeneratedStrings.t("已暂停")
    "blocked" -> GeneratedStrings.t("受阻")
    "complete" -> GeneratedStrings.t("已完成")
    else -> GeneratedStrings.t("进行中")
  }

  private fun hhmm(at: Long): String {
    if (at <= 0) return "—"
    val c = Calendar.getInstance().apply { timeInMillis = at }
    return "%02d:%02d".format(c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE))
  }

  /**
   * 智能体的活跃时长。宿主 subagentTiming 给的是已结束 turn 累计 + 当前 turn 区间，
   * 不再用 catalog.createdAt 冒充——同一批 fork 的创建时刻相同，会画出一排一样的数。
   * 读不到就写「时长未知」，不拿存在时长假充运行时长。
   */
  private fun elapsed(activeMs: Long?): String {
    if (activeMs == null || activeMs < 0) return GeneratedStrings.t("时长未知")
    val mins = activeMs / 60_000L
    val hours = mins / 60
    val rest = mins % 60
    return when {
      hours > 0 -> if (rest > 0) GeneratedStrings.t("{hours} 小时 {minutes} 分钟", mapOf("hours" to hours.toString(), "minutes" to rest.toString())) else GeneratedStrings.t("{hours} 小时", mapOf("hours" to hours.toString()))
      else -> GeneratedStrings.t("{minutes} 分钟", mapOf("minutes" to mins.toString()))
    }
  }

  private fun withAlpha(color: Int, alpha: Int): Int = (color and 0x00FFFFFF) or (alpha shl 24)

  private fun dp(value: Float): Int = Theme.dp(activity, value)

  companion object {
    /** 目标正文默认只画 3 行：点一下展开全文，再点收起。 */
    private const val GOAL_LINES = 3

    /** 没有在跑的子代理时，团队卡兜底画前 4 位。 */
    private const val DEFAULT_MEMBER_LIMIT = 4
  }
}

/** 一次读数的完整快照：底栏只用计数，浮窗要全部。 */
data class LiveSnapshot(
  val todos: List<LiveTodo> = emptyList(),
  val todoSegments: List<BarSegment> = emptyList(),
  val todoTotal: Int = 0,
  val todoCompleted: Int = 0,
  val todoInProgress: Int = 0,
  val agents: List<LiveAgent> = emptyList(),
  val agentTotal: Int = 0,
  val agentRunning: Int = 0,
  val goal: LiveGoal? = null,
  val team: LiveTeam = LiveTeam(),
  val timeline: LiveTimeline = LiveTimeline(),
)

data class LiveTodo(val content: String, val status: String)

/** 团队卡的一员：startAt 算「已运行 N 分钟」，tokens 是子会话累计消耗（null = 没读到）。 */
data class LiveAgent(
  val label: String,
  val startAt: Long,
  val running: Boolean,
  val tokens: Long? = null,
  /** 活跃时长（毫秒）：取自宿主 subagentTiming，null = 读不到，不回退到创建时刻。 */
  val activeMs: Long? = null,
)

data class LiveGoal(
  val objective: String,
  val phase: String,
  val roundsStarted: Int,
  val maxRounds: Int,
  val updatedAt: Long,
  val blockedReason: String = "",
)

data class LiveTeam(
  val enabled: Boolean = false,
  val total: Int = 0,
  val open: Int = 0,
  val tasks: List<LiveTask> = emptyList(),
)

/** 共享任务一条：ready 只对 pending 有意义，blockedBy 是前置条数。 */
data class LiveTask(
  val id: String,
  val subject: String,
  val status: String,
  val ownerName: String,
  val ready: Boolean,
  val blockedBy: Int,
)

/**
 * Timeline 工具的活动树读数。数据层只数叶子、不数派生组，这里照搬：
 * `total` 是叶子总数（不含 retired），`completed/inProgress/pending` 是叶子分档。
 * `items` 是平铺叶子；`nodes` 是带 id/parent 的父子层级，浮窗优先按它画。
 * `enabled=false` 表示这条会话没用 Timeline。
 */
data class LiveTimeline(
  val enabled: Boolean = false,
  val activeTreeId: String = "",
  val activeTreeTitle: String = "",
  val total: Int = 0,
  val completed: Int = 0,
  val inProgress: Int = 0,
  val reportCount: Int = 0,
  val items: List<LiveTimelineTask> = emptyList(),
  val nodes: List<LiveTimelineTask> = emptyList(),
  val segments: List<BarSegment> = emptyList(),
  val reports: List<LiveReport> = emptyList(),
  val trees: List<LiveTree> = emptyList(),
  val chronicle: LiveChronicleViews = LiveChronicleViews(),
)

/** 会话里的一组任务树：带自己的计数与明细，浮窗切树时直接渲染，不再取数。 */
data class LiveTree(
  val enabled: Boolean = false,
  val activeTreeId: String = "",
  val activeTreeTitle: String = "",
  val total: Int = 0,
  val completed: Int = 0,
  val inProgress: Int = 0,
  val active: Boolean = false,
  val items: List<LiveTimelineTask> = emptyList(),
  val nodes: List<LiveTimelineTask> = emptyList(),
  val segments: List<BarSegment> = emptyList(),
)

/**
 * 时间线一条：status 原样透传（done/active/pending/blocked/paused），P0/P1 标在行尾。
 * items 里 id/parent/group 留空；nodes 里带层级，组的 status/progress 由子任务派生。
 */
data class LiveTimelineTask(
  val title: String,
  val status: String,
  val priority: String,
  val details: String = "",
  val note: String = "",
  /** done=[已步,总步]：行尾百分比与分格条读同一份进度。 */
  val doneX: Int = 0,
  val doneTotal: Int = 0,
  val id: String = "",
  val parent: String = "",
  val group: Boolean = false,
  val progress: Float = 0f,
)

/** 一份定时报告：level 0/1/2，start/end 是它覆盖的时间窗，progress 是摘要首段。 */
data class LiveReport(
  val level: Int = 0,
  val start: Long = 0L,
  val end: Long = 0L,
  val source: String = "",
  val toolCount: Int = 0,
  val progress: List<String> = emptyList(),
)

/** 时间脉络一条：插件已算好合并/去重/聚簇，这里只按 kind 画，不重算业务。 */
data class LiveChronicleEntry(
  val kind: String,
  val at: Long = 0L,
  val gapAfterMs: Long = 0L,
  val level: Int = 0,
  val windowStart: Long = 0L,
  val windowEnd: Long = 0L,
  val isBurstWindow: Boolean = false,
  val source: String = "",
  val toolCount: Int = 0,
  val workMs: Long = 0L,
  val progress: List<String> = emptyList(),
  val uncertainties: List<String> = emptyList(),
  val userActions: List<String> = emptyList(),
  val taskTitle: String = "",
  val taskStatus: String = "",
  val fromProgress: Float? = null,
  val toProgress: Float = 0f,
  val eventCount: Int = 0,
  val discussionText: String = "",
  val answered: Boolean = false,
)

data class LiveChronicle(
  val entries: List<LiveChronicleEntry> = emptyList(),
  val allCount: Int = 0,
  val reportsCount: Int = 0,
  val milestonesCount: Int = 0,
  val discussionsCount: Int = 0,
)

data class LiveChronicleViews(
  val all: LiveChronicle = LiveChronicle(),
  val reports: LiveChronicle = LiveChronicle(),
  val milestones: LiveChronicle = LiveChronicle(),
  val discussions: LiveChronicle = LiveChronicle(),
)

/**
 * 桥回来的 JSON → 快照。
 *
 * 解析失败一律回 null：宁可这一拍不更新，也不要把半份读数画成「没有任务」——
 * 那会让用户以为清单被清空了。
 */
/** JSON 里的 null 经 optString 会变成字符串 "null"（会原样画到屏幕上），统一当空看。 */
private fun str(o: JSONObject, key: String): String {
  val v = o.optString(key, "")
  return if (v == "null" || v == "NULL") "" else v
}

/** JSON 的 null 经 optString 会变成字符串 "null"，统一当空看。 */
private fun segmentsOf(arr: JSONArray?): List<BarSegment> {
  if (arr == null) return emptyList()
  val out = ArrayList<BarSegment>(arr.length())
  for (i in 0 until arr.length()) {
    val o = arr.optJSONObject(i) ?: continue
    out.add(
      BarSegment(
        state = str(o, "state").ifEmpty { "pending" },
        progress = o.optDouble("progress", 0.0).coerceIn(0.0, 1.0).toFloat(),
      ),
    )
  }
  return out
}

private fun reportsOf(arr: JSONArray?): List<LiveReport> {
  if (arr == null) return emptyList()
  val out = ArrayList<LiveReport>(arr.length())
  for (i in 0 until arr.length()) {
    val r = arr.optJSONObject(i) ?: continue
    val progress = ArrayList<String>()
    val pa = r.optJSONArray("progress")
    if (pa != null) {
      for (j in 0 until pa.length()) {
        val line = pa.optString(j, "")
        if (line.isNotEmpty() && line != "null") progress.add(line)
      }
    }
    out.add(
      LiveReport(
        level = r.optInt("level", 0),
        start = r.optLong("start", 0L),
        end = r.optLong("end", 0L),
        source = str(r, "source"),
        toolCount = r.optInt("toolCount", 0),
        progress = progress,
      ),
    )
  }
  return out
}

/** JSON 字符串数组；null 与非字符串忽略，与插件下发保持一致。 */
private fun linesOf(obj: JSONObject, key: String): List<String> {
  val arr = obj.optJSONArray(key) ?: return emptyList()
  val out = ArrayList<String>(arr.length())
  for (i in 0 until arr.length()) {
    val line = arr.optString(i, "")
    if (line.isNotEmpty() && line != "null") out.add(line)
  }
  return out
}

/** 插件预计算的四类脉络视图；解析失败给空，页面画空态而不是半份数据。 */
private fun chronicleOf(obj: JSONObject?): LiveChronicle {
  if (obj == null) return LiveChronicle()
  val entries = ArrayList<LiveChronicleEntry>()
  val arr = obj.optJSONArray("entries") ?: return LiveChronicle()
  for (i in 0 until arr.length()) {
    val e = arr.optJSONObject(i) ?: continue
    val rep = e.optJSONObject("report")
    val events = e.optJSONArray("events")
    val first = events?.optJSONObject(0)
    val ann = e.optJSONObject("annotation")
    val reply = ann?.optJSONObject("reply")
    entries.add(
      LiveChronicleEntry(
        kind = str(e, "kind"),
        at = e.optLong("at", 0L),
        gapAfterMs = e.optLong("gapAfterMs", 0L),
        level = rep?.optInt("level", 0) ?: e.optInt("level", 0),
        windowStart = e.optLong("windowStart", 0L),
        windowEnd = e.optLong("windowEnd", 0L),
        isBurstWindow = e.optBoolean("isBurstWindow", false),
        source = rep?.let { str(it, "source") }.orEmpty(),
        toolCount = rep?.optInt("toolCount", 0) ?: 0,
        workMs = rep?.optLong("workMs", 0L) ?: 0L,
        progress = rep?.let { linesOf(it, "progress") } ?: emptyList(),
        uncertainties = rep?.let { linesOf(it, "uncertainties") } ?: emptyList(),
        userActions = rep?.let { linesOf(it, "userActions") } ?: emptyList(),
        taskTitle = first?.let { str(it, "taskTitle") }.orEmpty(),
        taskStatus = first?.let { str(it, "status") }.orEmpty(),
        fromProgress = first?.opt("fromProgress")?.let { if (it is Number) it.toFloat() else null },
        toProgress = first?.optDouble("toProgress", 0.0)?.toFloat() ?: 0f,
        eventCount = events?.length() ?: 0,
        discussionText = ann?.let { str(it, "text") }.orEmpty(),
        answered = reply != null || ann?.has("outcome") == true,
      ),
    )
  }
  val counts = obj.optJSONObject("counts")
  return LiveChronicle(
    entries = entries,
    allCount = counts?.optInt("all", 0) ?: 0,
    reportsCount = counts?.optInt("reports", 0) ?: 0,
    milestonesCount = counts?.optInt("milestones", 0) ?: 0,
    discussionsCount = counts?.optInt("discussions", 0) ?: 0,
  )
}

private fun chronicleViewsOf(obj: JSONObject?): LiveChronicleViews {
  if (obj == null) return LiveChronicleViews()
  return LiveChronicleViews(
    all = chronicleOf(obj.optJSONObject("all")),
    reports = chronicleOf(obj.optJSONObject("reports")),
    milestones = chronicleOf(obj.optJSONObject("milestones")),
    discussions = chronicleOf(obj.optJSONObject("discussions")),
  )
}

/** timeline 的一棵树 / 活动视图 → 明细与段位。两处共用，切树不必另取数。 */
private fun timelineTasksOf(obj: JSONObject): List<LiveTimelineTask> {
  val out = ArrayList<LiveTimelineTask>()
  val arr = obj.optJSONArray("items") ?: return out
  for (i in 0 until arr.length()) {
    val item = arr.optJSONObject(i) ?: continue
    val done = item.optJSONArray("done")
    out.add(
      LiveTimelineTask(
        title = str(item, "title"),
        status = str(item, "status").ifEmpty { "pending" },
        priority = str(item, "priority"),
        details = str(item, "details"),
        note = str(item, "note"),
        doneX = if (done != null && done.length() >= 2) done.optInt(0, 0) else 0,
        doneTotal = if (done != null && done.length() >= 2) done.optInt(1, 0) else 0,
      ),
    )
  }
  return out
}

/** 层级明细：与 items 同字段，多带 id / parent / group / 派生进度；老读数没有 nodes 时给空。 */
private fun timelineNodesOf(obj: JSONObject): List<LiveTimelineTask> {
  val out = ArrayList<LiveTimelineTask>()
  val arr = obj.optJSONArray("nodes") ?: return out
  for (i in 0 until arr.length()) {
    val item = arr.optJSONObject(i) ?: continue
    val done = item.optJSONArray("done")
    out.add(
      LiveTimelineTask(
        title = str(item, "title"),
        status = str(item, "status").ifEmpty { "pending" },
        priority = str(item, "priority"),
        details = str(item, "details"),
        note = str(item, "note"),
        doneX = if (done != null && done.length() >= 2) done.optInt(0, 0) else 0,
        doneTotal = if (done != null && done.length() >= 2) done.optInt(1, 0) else 0,
        id = str(item, "id"),
        parent = str(item, "parent"),
        group = item.optBoolean("group", false),
        progress = item.optDouble("progress", 0.0).coerceIn(0.0, 1.0).toFloat(),
      ),
    )
  }
  return out
}

private fun treesOf(arr: JSONArray?): List<LiveTree> {
  if (arr == null) return emptyList()
  val out = ArrayList<LiveTree>(arr.length())
  for (i in 0 until arr.length()) {
    val t = arr.optJSONObject(i) ?: continue
    out.add(
      LiveTree(
        enabled = t.optBoolean("enabled", false),
        activeTreeId = str(t, "activeTreeId"),
        activeTreeTitle = str(t, "activeTreeTitle"),
        total = t.optInt("total", 0),
        completed = t.optInt("completed", 0),
        inProgress = t.optInt("inProgress", 0),
        active = t.optBoolean("active", false),
        items = timelineTasksOf(t),
        nodes = timelineNodesOf(t),
        segments = segmentsOf(t.optJSONArray("segments")),
      ),
    )
  }
  return out
}

fun parseLiveSnapshot(raw: String?): LiveSnapshot? {
  val text = raw?.trim().orEmpty()
  if (!text.startsWith("{")) return null
  val root = try {
    JSONObject(text)
  } catch (e: Throwable) {
    return null
  }
  if (root.optString("error", "").isNotEmpty()) return null
  val todos = root.optJSONObject("todos")
  val agents = root.optJSONObject("agents")

  val items = ArrayList<LiveTodo>()
  val todoArray = todos?.optJSONArray("items")
  if (todoArray != null) {
    for (i in 0 until todoArray.length()) {
      val item = todoArray.optJSONObject(i) ?: continue
      items.add(LiveTodo(item.optString("content", ""), item.optString("status", "pending")))
    }
  }

  val members = ArrayList<LiveAgent>()
  val memberArray = agents?.optJSONArray("members")
  if (memberArray != null) {
    for (i in 0 until memberArray.length()) {
      val member = memberArray.optJSONObject(i) ?: continue
      val tokenValue = member.optLong("tokens", -1L)
      val activeValue = member.optLong("activeMs", -1L)
      members.add(
        LiveAgent(
          label = member.optString("label", member.optString("id", "")),
          startAt = member.optLong("startAt", 0L),
          running = member.optBoolean("running", false),
          tokens = if (tokenValue >= 0) tokenValue else null,
          activeMs = if (activeValue >= 0) activeValue else null,
        ),
      )
    }
  }

  val goalValue = root.optJSONObject("goal")
  val goal = if (goalValue != null && goalValue.has("objective")) {
    LiveGoal(
      objective = goalValue.optString("objective", ""),
      phase = goalValue.optString("phase", "active"),
      roundsStarted = goalValue.optInt("roundsStarted", 0),
      maxRounds = goalValue.optInt("maxRounds", 0),
      updatedAt = goalValue.optLong("updatedAt", 0L),
      blockedReason = str(goalValue, "blockedReason"),
    )
  } else {
    null
  }

  val teamValue = root.optJSONObject("team")
  val tasks = ArrayList<LiveTask>()
  val taskArray = teamValue?.optJSONArray("tasks")
  if (taskArray != null) {
    for (i in 0 until taskArray.length()) {
      val task = taskArray.optJSONObject(i) ?: continue
      tasks.add(
        LiveTask(
          id = task.optString("id", ""),
          subject = task.optString("subject", ""),
          status = task.optString("status", "pending"),
          ownerName = task.optString("ownerName", ""),
          ready = task.optBoolean("ready", false),
          blockedBy = task.optInt("blockedBy", 0),
        ),
      )
    }
  }

  // 缺键给空对象：str() 收的是非空 JSONObject，null 直接用会编译不过。
  val timeline = root.optJSONObject("timeline") ?: JSONObject()
  val timelineItems = timelineTasksOf(timeline)
  val timelineNodes = timelineNodesOf(timeline)

  return LiveSnapshot(
    timeline = LiveTimeline(
      enabled = timeline.optBoolean("enabled", false),
      activeTreeId = str(timeline, "activeTreeId"),
      activeTreeTitle = str(timeline, "activeTreeTitle"),
      total = timeline.optInt("total", 0),
      completed = timeline.optInt("completed", 0),
      inProgress = timeline.optInt("inProgress", 0),
      reportCount = timeline.optInt("reportCount", 0),
      items = timelineItems,
      nodes = timelineNodes,
      segments = segmentsOf(timeline.optJSONArray("segments")),
      reports = reportsOf(timeline.optJSONArray("reports")),
      trees = treesOf(timeline.optJSONArray("trees")),
      chronicle = chronicleViewsOf(timeline.optJSONObject("chronicle")),
    ),
    todos = items,
    todoSegments = segmentsOf(todos?.optJSONArray("segments")),
    todoTotal = todos?.optInt("total", 0) ?: 0,
    todoCompleted = todos?.optInt("completed", 0) ?: 0,
    todoInProgress = todos?.optInt("inProgress", 0) ?: 0,
    agents = members,
    agentTotal = agents?.optInt("total", 0) ?: 0,
    agentRunning = agents?.optInt("running", 0) ?: 0,
    goal = goal,
    team = LiveTeam(
      enabled = teamValue?.optBoolean("enabled", false) ?: false,
      total = teamValue?.optInt("total", 0) ?: 0,
      open = teamValue?.optInt("open", 0) ?: 0,
      tasks = tasks,
    ),
  )
}
