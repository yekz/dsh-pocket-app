package com.yekz.dshpocket.native

import android.app.Activity
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * 吸底的底栏：抽屉 / 侧边栏 ｜ 任务与子代理计数 ｜ 右侧栏。
 *
 * 版式与 0.3.85 的 `#__pocket_bar` 对齐：条高 40dp（安全区整段吃进高度），左右 8dp，
 * 工具键 38×38 圆角 10dp、图标 19dp；中间那串计数**绝对居中**、不占布局位置——
 * 它是读出来的状态，不是按钮，用占位布局会挤压两侧键位。
 */
class FootBarView(activity: Activity, private val shell: ShellActions) : FrameLayout(activity) {

  private val left: LinearLayout
  private val right: LinearLayout
  private val row: LinearLayout
  private val capsule: LinearLayout
  private val activeCount: TextView
  private val todoLabel: TextView
  private val agentLabel: TextView
  /** 胶囊第一行：时间线活动树标题。没有 Timeline 时整行收起。 */
  private val timelineTitleLabel: TextView
  private val divider: View
  /** 上沿的分格进度条：顶替那条 1dp 分隔线，把「还剩几件」画在最显眼的一条线上。 */
  private val progress: SegmentBar

  /** 横屏时这条栏收成右侧一条竖轨；竖屏是底部一条横栏。 */
  private var landscape = false
  /** 原生模式：两端抽屉键与横竖屏键都不画，切换布局也不能把它们放回来。 */
  private var nativeChromeHidden = false

  /**
   * 原生模式隐藏底栏两端的操作键（工作区抽屉 / 侧边栏 / 右侧栏 / 横竖屏），
   * 只留中间的进度胶囊。原生聊天页有自己的手势与布局，这些键会重复且干扰。
   */
  fun setNativeChrome(hidden: Boolean) {
    nativeChromeHidden = hidden
    applyChromeVisibility()
  }

  /** 可见性的唯一收口：横屏本来就收左端，原生模式两端都收。 */
  private fun applyChromeVisibility() {
    left.visibility = if (nativeChromeHidden || landscape) View.GONE else View.VISIBLE
    right.visibility = if (nativeChromeHidden) View.GONE else View.VISIBLE
    applyTitleMaxWidth()
  }

  /**
   * 第一行标题按底栏形状限宽：原生模式两端键收起，标题可用接近满宽；
   * 网页模式两侧工具键还在，沿用旧上限，不让标题盖住键。
   * 限宽只决定省略号何时出现，标题始终只画一排。
   */
  private fun applyTitleMaxWidth() {
    val screen = context.resources.displayMetrics.widthPixels
    timelineTitleLabel.maxWidth = if (nativeChromeHidden) {
      (screen - dp(PAD_H_DP) * 2).coerceAtLeast(dp(80f))
    } else {
      dp(CAPSULE_MAX_TITLE_DP.toFloat())
    }
  }

  /**
   * 胶囊可见性的唯一收口。
   *
   * 横屏收成右侧竖轨后没有胶囊的位置；回竖屏时按当前读数恢复，不能只收不放。
   * 只有时间线标题也算「有内容」：那一行写的是「现在在做什么」。
   */
  private fun applyCapsuleVisibility() {
    val hasContent = lastTodoText.isNotEmpty() || lastAgentText.isNotEmpty()
      || lastTitleText.isNotEmpty() || goalActive
    capsule.visibility = if (landscape || !hasContent) View.GONE else View.VISIBLE
  }

  /** 底栏那颗横竖屏键的图标。要按当前方向换形状，所以要留住引用。 */
  private val orientGlyph: Glyphs.Orient

  private var insetBottom = -1

  /** 浮窗是否摊开。胶囊的打开态配色与「点一下是开还是关」都由它决定。 */
  private var panelOpen = false

  /** 有进行中目标时胶囊旁挂一枚靶心。目标是最需要被看见的状态，不能只在浮窗里看。 */
  private val goalGlyph: Glyphs.Target
  /** 靶心旁的 n/max：宿主给了轮次上限才画，空串时不占胶囊宽度。 */
  private val goalRoundsLabel: TextView
  private lateinit var goalGlyphLp: LinearLayout.LayoutParams
  private var goalActive = false

  /** 上一拍读数。主题重绘时照着它们上色，否则文字会退回灰色、把「正在动」的信号丢掉。 */
  private var lastTodo: LiveCount? = null
  private var lastAgent: LiveCount? = null
  private var lastTodoText = ""
  private var lastAgentText = ""
  /** 胶囊第一行的上一拍标题。只有时间线标题时也该露出胶囊，目标态变化要认它。 */
  private var lastTitleText = ""

  init {
    val p = Theme.palette(activity)
    setBackgroundDrawable(Theme.rounded(p.paper))

    left = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    right = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }

    left.addView(
      Gear(activity, Glyphs.Menu(activity, p.muted, 15f), GeneratedStrings.t("工作区")) {
        // 开关同一颗键：抽屉开着时再点是收起。早先只有 openDrawer，
        // 抽屉打开后想收起来只能点面板外那一条，很容易点空。
        if (shell.isDrawerOpen()) shell.closeDrawer() else shell.openDrawer()
      },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)),
    )
    // 进行中的会话数：只要数字，紧挨抽屉键。作用是「不用拉开抽屉也知道有几条在等你」。
    // 高度取整颗键高、文字自己居中：交给 layout gravity 居中时，字号小、行距 1.25，
    // 数字会贴着格子顶边，看着像页面上飘着一颗杂字。
    activeCount = Theme.text(activity, 11f, p.muted, Theme.Face.MONO).apply {
      visibility = View.GONE
      includeFontPadding = false
      maxLines = 1
      gravity = Gravity.CENTER
    }
    left.addView(
      activeCount,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(HIT_DP)).apply {
        gravity = Gravity.CENTER_VERTICAL
        leftMargin = dp(2f)
        rightMargin = dp(2f)
      },
    )
    left.addView(
      Gear(activity, Glyphs.Panel(activity, p.muted, right = false, sizeDp = 15f), GeneratedStrings.t("侧边栏")) {
        shell.toggleSidebar()
      },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)).apply { leftMargin = dp(GAP_LEFT_DP) },
    )

    right.addView(
      Gear(activity, Glyphs.Panel(activity, p.muted, right = true, sizeDp = 15f), GeneratedStrings.t("右侧栏")) {
        shell.toggleRightbar()
      },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)),
    )
    // 横竖屏切换：0.3.85 的 ORIENT_JS 把这颗插在右侧栏键右边，这里就是那个位置。
    // 它换的是 Activity 的方向 + 桌面 UA + ?dsh-layout=，三样都由 MainActivity 负责。
    orientGlyph = Glyphs.Orient(activity, p.muted, 15f).apply { setLandscape(shell.isLandscape()) }
    right.addView(
      Gear(activity, orientGlyph, GeneratedStrings.t("切换横竖屏")) { shell.setLandscape(!shell.isLandscape()) },
      LinearLayout.LayoutParams(dp(HIT_DP), dp(HIT_DP)),
    )

    // 两行同字号、同行距：行距不一致会让两行文字基线错位，看着像间距忽大忽小。
    todoLabel = Theme.text(activity, 11f, p.ink, Theme.Face.MONO).apply { setLineSpacing(0f, 1f) }
    agentLabel = Theme.text(activity, 11f, p.ink, Theme.Face.MONO).apply { setLineSpacing(0f, 1f) }
    timelineTitleLabel = Theme.text(activity, 11f, p.ink, Theme.Face.SERIF).apply {
      setLineSpacing(0f, 1f)
      // 第一行只占一排：长标题按可用宽度省略，不把胶囊撑成两行顶出 40dp 底栏。
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    goalGlyph = Glyphs.Target(activity, p.lan, 13f)
    goalRoundsLabel = Theme.text(activity, 10.5f, p.lan, Theme.Face.MONO).apply {
      includeFontPadding = false
      visibility = View.GONE
    }
    goalGlyphLp = LinearLayout.LayoutParams(dp(13f), dp(13f)).apply { rightMargin = dp(CAPSULE_GAP_DP) }
    // 胶囊两行：第一行时间线标题（有 Timeline 时才出现），第二行任务/子代理计数。
    // 标题在上：它是「现在在做什么」，计数是补充；没有 Timeline 时仍是一行计数。
    val countsRow = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      addView(goalGlyph, goalGlyphLp)
      goalGlyph.visibility = View.GONE
      addView(
        goalRoundsLabel,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          rightMargin = dp(CAPSULE_GAP_DP)
        },
      )
      addView(todoLabel, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      addView(
        agentLabel,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          leftMargin = dp(CAPSULE_GAP_DP)
        },
      )
    }
    capsule = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      // 点一下 = 摊开原生浮窗（任务 / 目标 / 智能体团队 / 共享任务），再点收起。
      // 为了看一眼进度先开抽屉、再滑回对话，是这颗胶囊最没道理的地方。
      // 左右 10dp 把点击区撑到手指够得着；上下只能留 3dp——两行标题加计数按 1.0 行距
      // 已经接近 40dp 底栏，再按单行时代的 6dp 就会溢出、下缘被屏幕裁掉。
      isClickable = true
      isFocusable = true
      setPadding(dp(10f), dp(3f), dp(10f), dp(3f))
      visibility = GONE
      setOnClickListener { shell.toggleLivePanel() }
      // maxWidth 是 TextView 的属性，不是 LayoutParams 的。写进参数里 Kotlin 编译不过。
      applyTitleMaxWidth()
      addView(
        timelineTitleLabel,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
      timelineTitleLabel.visibility = View.GONE
      addView(
        countsRow,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }

    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(PAD_H_DP), 0, dp(PAD_H_DP), 0)
      // 两个子组的 LayoutParams 在下面显式建：本类继承 FrameLayout，裸写
      // LayoutParams 会被解析成 FrameLayout 的那一份，addView 重载就对不上。
    }
    this.row = row
    val leftLp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    val rightLp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
    row.addView(left, leftLp)
    row.addView(right, rightLp)
    addView(row, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(BAR_DP)))

    addView(
      capsule,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        gravity = Gravity.CENTER
      },
    )

    divider = View(activity).apply { setBackgroundDrawable(Theme.rounded(p.line)) }
    addView(divider, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f), Gravity.TOP))
    // 有任务清单时这条进度条顶掉上面那条线：两条线叠着会看成一条 4dp 的粗边。
    progress = SegmentBar(activity).apply { visibility = GONE }
    addView(
      progress,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(PROGRESS_DP), Gravity.TOP),
    )

    // 底栏高度 = 40dp + 手势条高度。安全区在这里是「整段吃进去」而不是像顶栏那样
    // 减掉一截：手势条压着的地方不能放可点的键。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      val bottom = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
      if (bottom != insetBottom) {
        insetBottom = bottom
        applyLayout()
      }
      insets
    }
    ViewCompat.requestApplyInsets(this)
  }

  /**
   * 竖屏是一条吸底的横栏，横屏收成右侧一条竖轨。
   *
   * 横屏下底部横栏会把本来就矮的可视高度再切掉 40dp，而右侧一条细竖轨只占宽度：
   * 横屏最不值钱的就是横向空间。0.3.85 横屏也是把底栏拆成左右两条 56 CSS px 的
   * 竖轨（`--bar-rail`），这里合成右边一条；宽度换算见 `RAIL_DP` 的注释。
   */
  fun setLandscape(on: Boolean) {
    if (landscape == on) return
    landscape = on
    applyLayout()
  }

  private fun applyLayout() {
    applyChromeVisibility()
    val barHeight = dp(BAR_DP) + (if (insetBottom > 0) insetBottom else 0)
    if (landscape) {
      row.orientation = LinearLayout.VERTICAL
      row.gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
      // 关键:左右各 3dp + 26dp 的键 = 32dp,正好等于竖轨宽度。
      // 早先 RAIL_DP 是 56 时这里写 3dp 无所谓,收窄到 32 之后多留 1dp 就会把键挤出去。
      row.setPadding(dp(3f), dp(10f), dp(3f), dp(12f))
      // 横屏是电脑版：工作区抽屉与 DSH 自带的左侧栏重复，收起来；
      // 竖轨只留「右侧栏」和「横竖屏」——后者必须留着，否则没法切回竖屏。
      right.orientation = LinearLayout.VERTICAL
      (right.layoutParams as? LinearLayout.LayoutParams)?.apply {
        width = ViewGroup.LayoutParams.MATCH_PARENT
        height = ViewGroup.LayoutParams.WRAP_CONTENT
        weight = 0f
      }
      // 竖轨上的键放大到 44dp：横屏时手指落点比竖屏更不准。
      sizeGears(right, GEAR_LAND_DP, vertical = true)
      row.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      applyCapsuleVisibility()
      divider.layoutParams = FrameLayout.LayoutParams(dp(1f), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.START)
      setPadding(0, 0, 0, 0)
      layoutParams = FrameLayout.LayoutParams(dp(RAIL_DP), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END or Gravity.CENTER_VERTICAL)
    } else {
      row.orientation = LinearLayout.HORIZONTAL
      row.gravity = Gravity.CENTER_VERTICAL
      row.setPadding(dp(PAD_H_DP), 0, dp(PAD_H_DP), 0)
      left.orientation = LinearLayout.HORIZONTAL
      right.orientation = LinearLayout.HORIZONTAL
      (left.layoutParams as? LinearLayout.LayoutParams)?.apply {
        width = 0
        height = ViewGroup.LayoutParams.WRAP_CONTENT
        weight = 1f
      }
      (right.layoutParams as? LinearLayout.LayoutParams)?.apply {
        width = ViewGroup.LayoutParams.WRAP_CONTENT
        height = ViewGroup.LayoutParams.WRAP_CONTENT
        weight = 0f
      }
      sizeGears(left, HIT_DP, vertical = false)
      sizeGears(right, HIT_DP, vertical = false)
      row.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, barHeight)
      divider.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f), Gravity.TOP)
      setPadding(0, 0, 0, if (insetBottom > 0) insetBottom else 0)
      layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM)
      // 从横屏竖轨回来：胶囊要按上一拍读数重新露出，否则只剩一条空底栏。
      applyCapsuleVisibility()
    }
    requestLayout()
  }

  private fun sizeGears(group: LinearLayout, sizeDp: Float, vertical: Boolean) {
    for (i in 0 until group.childCount) {
      // 只有键才按 38dp 的方格子撑。进行中数字也挂在这一组里，跟着撑就会被拉成
      // 一个 38dp 的空格子，数字贴在格子左上角。
      val child = group.getChildAt(i)
      if (child !is Gear) continue
      val lp = child.layoutParams as? LinearLayout.LayoutParams ?: continue
      lp.width = dp(sizeDp)
      lp.height = dp(sizeDp)
      // 竖轨里用上间距拉开：横排时用 leftMargin，两套不能共用同一个字段。
      lp.leftMargin = if (vertical) 0 else if (i == 0) 0 else dp(GAP_LEFT_DP)
      lp.topMargin = if (vertical && i > 0) dp(GAP_LEFT_DP) else 0
      child.layoutParams = lp
    }
  }

  /** 主题切换或重绘时重上一次颜色。子 View 复用，不重建。 */
  fun render() {
    val p = Theme.palette(context)
    setBackgroundDrawable(Theme.rounded(p.paper))
    divider.setBackgroundDrawable(Theme.rounded(p.line))
    applyColors(left, p)
    applyColors(right, p)
    activeCount.setTextColor(p.muted)
    applyCapsuleColors()
    // 方向可能在别处被改（设置页的「屏幕方向」），每次重绘都对一次形状。
    orientGlyph.setLandscape(shell.isLandscape())
    setLandscape(shell.isLandscape())
  }

  /**
   * 底栏计数胶囊。
   *
   * 文案与 0.3.85 一致：「任务 完成/总数」，未完成时只写总数；「子代理 运行中/总数」。
   * 两者都空就整颗隐藏——没有会话时留一颗「任务 0」是噪音。
   */
  /**
   * 底栏那颗「进行中」数字。
   *
   * 条数由壳算好后推过来（`NativeShell.activeSessions().size`），底栏不自己判：
   * 抽屉那一列和这个数字必须是同一份清单，否则拉开来数一数就对不上。
   * 0 条时整颗收起来，不留一个「0」在那占位。
   */
  fun renderActive(count: Int) {
    activeCount.text = count.toString()
    activeCount.visibility = if (count > 0) View.VISIBLE else View.GONE
  }

  /**
   * `timeline` 非空表示宿主用 Timeline 代替了 Todo：这时它就是任务的真相，
   * 胶囊第一行写活动树标题、第二行写计数，顶部分格条也用它的计数。壳保证 timeline 与 todo 不同时给值，
   * 底栏不做二选一，避免两处各报一个数。
   */
  fun renderLive(todo: LiveCount?, agent: LiveCount?, timeline: LiveCount? = null, timelineTitle: String = "") {
    val p = Theme.palette(context)
    val task = timeline ?: todo
    val todoText = task?.let { count ->
      if (count.total <= 0) "" else if (timeline != null) {
        if (count.completed > 0) GeneratedStrings.t("时间线 {completed}/{total}", mapOf("completed" to count.completed.toString(), "total" to count.total.toString())) else GeneratedStrings.t("时间线 {total}", mapOf("total" to count.total.toString()))
      } else {
        if (count.completed > 0) GeneratedStrings.t("任务 {completed}/{total}", mapOf("completed" to count.completed.toString(), "total" to count.total.toString())) else GeneratedStrings.t("任务 {total}", mapOf("total" to count.total.toString()))
      }
    } ?: ""
    val agentText = agent?.let { count ->
      if (count.total <= 0) "" else if (count.running > 0) GeneratedStrings.t("子代理 {running}/{total}", mapOf("running" to count.running.toString(), "total" to count.total.toString())) else GeneratedStrings.t("子代理 {total}", mapOf("total" to count.total.toString()))
    } ?: ""

    val total = task?.total ?: 0
    if (total > 0) {
      progress.colors(p.done, p.clay, p.lineStrong, p.blocked)
      // 段位里有逐条任务的状态与百分比就按位置画；老页面没带段位才退回计数画法。
      if (task?.segments?.isNotEmpty() == true) progress.setSegments(task.segments)
      else progress.setCounts(total, task?.completed ?: 0, task?.inProgress ?: 0)
      progress.visibility = VISIBLE
      divider.visibility = GONE
    } else {
      progress.visibility = GONE
      divider.visibility = VISIBLE
    }

    lastTodo = task
    lastAgent = agent
    lastTodoText = todoText
    lastAgentText = agentText
    todoLabel.text = todoText
    agentLabel.text = agentText
    todoLabel.visibility = if (todoText.isEmpty()) GONE else VISIBLE
    agentLabel.visibility = if (agentText.isEmpty()) GONE else VISIBLE
    // 第一行是活动树标题：有 Timeline 且标题非空才出现，占一排；没有就退回单行胶囊。
    val title = if (timeline != null) timelineTitle else ""
    lastTitleText = title
    timelineTitleLabel.text = title
    timelineTitleLabel.visibility = if (title.isEmpty()) GONE else VISIBLE
    applyCapsuleColors()
    // 计数、标题、靶心任意一项有内容就露出胶囊，判定只在 applyCapsuleVisibility 一处。
    applyCapsuleVisibility()
  }

  /**
   * 有进行中目标时点亮胶囊旁的靶心，并把轮次贴在靶心右边。
   *
   * 目标有无与轮次文案都由壳从 liveSnapshot 判定后推过来：底栏不自己解析目标，
   * 判定只写一处，免得底栏与抽屉各画一套。有轮次时靶心与数字贴紧，
   * 没轮次时靶心沿用原来的间距，不让计数贴上来。
   */
  fun renderGoal(active: Boolean, rounds: String = "") {
    goalActive = active
    goalGlyph.visibility = if (active) VISIBLE else GONE
    goalRoundsLabel.text = rounds
    goalRoundsLabel.visibility = if (active && rounds.isNotEmpty()) VISIBLE else GONE
    goalGlyphLp.rightMargin = dp(if (active && rounds.isNotEmpty()) 3f else CAPSULE_GAP_DP)
    goalGlyph.layoutParams = goalGlyphLp
    val p = Theme.palette(context)
    goalGlyph.setColor(if (panelOpen) p.clayDeep else p.lan)
    applyCapsuleVisibility()
  }

  /** 浮窗开合时改胶囊的样子：摊开时整颗换成陶土淡底，提示「再点一下收起」。 */
  fun setPanelOpen(open: Boolean) {
    if (panelOpen == open) return
    panelOpen = open
    applyCapsuleColors()
  }

  /**
   * 胶囊配色只有两种状态。
   *
   * 收起时按读数上色：有在跑的才用亮色，颜色是「正在动」的信号，静态数字不该抢眼。
   * 摊开时两颗字都压成深陶土——底换成了陶土淡底，亮色在浅底上读不清。
   */
  private fun applyCapsuleColors() {
    val p = Theme.palette(context)
    if (panelOpen) {
      capsule.background = Theme.rounded(p.clayWash, dp(10f).toFloat())
      timelineTitleLabel.setTextColor(p.clayDeep)
      todoLabel.setTextColor(p.clayDeep)
      agentLabel.setTextColor(p.clayDeep)
      goalGlyph.setColor(p.clayDeep)
      goalRoundsLabel.setTextColor(p.clayDeep)
      return
    }
    capsule.background = null
    // 两行默认都用主文字色（深色主题是白），颜色只用来标「正在动」。
    timelineTitleLabel.setTextColor(p.ink)
    todoLabel.setTextColor(if ((lastTodo?.inProgress ?: 0) > 0) p.lan else p.ink)
    agentLabel.setTextColor(if ((lastAgent?.running ?: 0) > 0) p.lan else p.ink)
    goalGlyph.setColor(p.lan)
    goalRoundsLabel.setTextColor(p.lan)
  }

  private fun applyColors(group: LinearLayout, p: Theme.Palette) {
    for (i in 0 until group.childCount) {
      val gear = group.getChildAt(i) as? Gear ?: continue
      gear.tint(p.muted, p.clay, p.clayWash)
    }
  }

  private fun dp(value: Float): Int = Theme.dp(context, value)

  /**
   * 一颗工具键：38×38 的透明方块，按下去垫一层 wash、图标转 clay。
   *
   * 尺寸写死 38dp 是因为 0.3.85 的 `--bar-hit` 就是它；用 wrap_content 会让
   * 图标自己的视觉边界变成点击区，手指按不准。
   */
  private class Gear(
    context: android.content.Context,
    private val glyph: View,
    label: String,
    private val onClick: () -> Unit,
  ) : FrameLayout(context) {

    init {
      isClickable = true
      isFocusable = true
      addView(glyph, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { gravity = Gravity.CENTER })
      contentDescription = label
      setOnClickListener { onClick() }
    }

    /**
     * 重上颜色。只换图标的画笔与按下态的底，**不要重设点击监听**——
     * 重设会把构造时绑的处理函数冲掉，键位看着正常但点不动。
     */
    fun tint(normal: Int, active: Int, wash: Int) {
      when (glyph) {
        is Glyphs.Menu -> glyph.setColor(normal)
        is Glyphs.Panel -> glyph.setColor(normal)
        is Glyphs.Orient -> glyph.setColor(normal)
        else -> Unit
      }
      // 按下态用 selector 会多一个 drawable 文件；这里用状态列表的最小等价物：
      // 触摸时临时换底，抬手还原，重启进程不需要额外资源。
      setOnTouchListener { _, event ->
        when (event.actionMasked) {
          android.view.MotionEvent.ACTION_DOWN -> {
            background = Theme.rounded(wash, Theme.dp(context, 10f).toFloat())
            tintGlyph(active)
            true
          }
          android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> {
            background = null
            tintGlyph(normal)
            if (event.actionMasked == android.view.MotionEvent.ACTION_UP) performClick()
            true
          }
          else -> false
        }
      }
      background = null
      tintGlyph(normal)
    }

    private fun tintGlyph(color: Int) {
      when (glyph) {
        is Glyphs.Menu -> glyph.setColor(color)
        is Glyphs.Panel -> glyph.setColor(color)
        is Glyphs.Orient -> glyph.setColor(color)
        else -> Unit
      }
    }
  }

  companion object {
    const val BAR_DP = 40f
    const val HIT_DP = 38f
    /** 网页模式第一行标题的上限：两端工具键还在，标题不能盖住键；原生模式按屏幕实宽放宽。 */
    const val CAPSULE_MAX_TITLE_DP = 200
    /**
     * 横屏右侧竖轨的宽度。
     *
     * 0.3.85 的 `--bar-rail:56px` 是**页面里的 CSS px**，不是 dp：那个版本横屏靠
     * `width=1280` + initial-scale 缩放，屏幕上 1 CSS px ≈ 0.48dp，56 CSS px 只有
     * 27dp 左右。早先这里照抄数字写成 56dp（336 物理像素），视觉上直接粗了一倍。
     * 现在横屏靠物理收窄 WebView（见 NativeShell.applyLandscapeFrame），竖轨固定 32dp。
     * 网页版那颗键只有 44 CSS px ≈ 21dp，手指够不着，所以竖轨比原版略宽一档取
     * 32dp，换 26dp 的可点面积。
     */
    const val RAIL_DP = 32f
    /** 竖轨上的键：26dp + 左右各 3dp 内边距 = 32dp，正好填满竖轨。 */
    private const val GEAR_LAND_DP = 26f
    private const val PAD_H_DP = 8f
    private const val GAP_LEFT_DP = 6f
    private const val CAPSULE_GAP_DP = 9f
    /** 上沿进度条的条高：比 1dp 分隔线厚一点才看得见格子，又不至于占掉底栏的高度。 */
    private const val PROGRESS_DP = 3f
  }
}

/** 底栏计数：`total` 为 0 表示这一类根本没有。 */
data class LiveCount(
  val total: Int = 0,
  val completed: Int = 0,
  val inProgress: Int = 0,
  val running: Int = 0,
  /** 一格一条任务的状态与百分比；空表示老页面没带，底栏退回前 N 格的画法。 */
  val segments: List<BarSegment> = emptyList(),
)