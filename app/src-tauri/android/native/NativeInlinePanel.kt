package com.yekz.dshpocket.native

import android.app.Activity
import android.graphics.Color
import android.text.TextWatcher
import android.widget.EditText
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView

/**
 * 锚在输入框上方的内联面板。
 *
 * 供原生聊天页的模型 / 权限 / 加号 / 模式面板共用。与 [PanelController] 那类
 * 铺满屏幕 + 底部遮罩的二级页不同：本组件只是一个浮在 anchor 上方的小卡片，
 * 不盖住聊天正文，也不加全屏黑遮罩。面板内容由 [PanelConfig] 描述，组件
 * 只负责渲染与回调，过滤交给调用方（保持纯组件）。
 */
internal class NativeInlinePanel(
  private val activity: Activity,
  private val palette: Theme.Palette,
  /** 面板开合回调：调用方据此同步回到底部按钮等浮层，关闭路径统一从这里收口。 */
  private val onVisibilityChanged: ((Boolean) -> Unit)? = null,
) {
  /** 视口最多显示几项：再多就滚动，面板不占满整屏。 */
  private companion object {
    const val MAX_VISIBLE_ITEMS = 8
    /** 大窗与小窗之间四边共用的留白：小窗不贴外壳，四边等距。 */
    const val DOCK_PAD_DP = 8f
    /** 内容卡片左右内边距。量行高时必须扣掉，否则把卡片外框当成文字宽度。 */
    const val CARD_PAD_H_DP = 11f
  }

  /** 与底栏浮窗共用的双层外壳：遮罩 + 面板壳配色统一，定位仍按锚点走。 */
  private val container = SheetContainer(activity)
  /** 一行配置。label 必填，其余可选；picked 决定高亮与勾选标记。 */
  data class Row(
    val label: String,
    val sub: String? = null,
    val badge: String? = null,
    val picked: Boolean = false,
    /** 紧跟在模型名右侧的促销/状态标签（免费 / 限时免费 等），与右侧倍率 badge 分开。 */
    val inlineTag: String? = null,
    /**
     * 模型品牌图标：brand 是 BrandMarks 的键（models.list 由 brandOf 给出），
     * mark 是认不出品牌时的首字母。两者都为空的行（权限、加号面板）不画图标。
     */
    val brand: String? = null,
    val mark: String? = null,
    /** 关键词高亮组号 1..4（dsh-connect-credits 的 keywords.json）；0=没规则/没命中，走默认无色。 */
    val kwGroup: Int = 0,
    /** 开关状态：非空时行尾画一个开关（智能体团队），点击仍走整行；null 的行不画。 */
    val toggle: Boolean? = null,
    val onClick: () -> Unit,
  )

  /** 一个分组，name 是分组标题；tint 为 true 时标题用主题色（模型供应商分组）。 */
  data class Group(
    val name: String,
    val rows: List<Row>,
    val tint: Boolean = false,
    /** 分组标题右侧的附注（如供应商积分余额）。 */
    val trailing: String? = null,
    /** 这一组是否收起：true 时只画表头，模型行不画。默认展开，保持旧面板观感。 */
    val collapsed: Boolean = false,
    /** 点表头切换后的回调，参数是新的收起状态；null 的表头不可折。 */
    val onToggle: ((Boolean) -> Unit)? = null,
  )

  /** 顶部动作：等宽大按钮，icon 取 Glyphs 的三枚 24 网格图标键。 */
  data class TopAction(
    val label: String,
    val icon: String,
    val onClick: () -> Unit,
  )

  /** 面板的完整描述。searchHint 为空时不显示搜索框。 */
  data class PanelConfig(
    val title: String,
    val header: String? = null,
    val searchHint: String? = null,
    /** 顶部等宽动作行：加号面板的图片 / 拍照 / 文件。 */
    val topActions: List<TopAction> = emptyList(),
    val groups: List<Group>,
    val onQueryChanged: ((String) -> Unit)? = null,
    /** 搜索框下的快捷词，点击填入搜索框并触发过滤。 */
    val quickSearches: List<String> = emptyList(),
    /** 置顶行：画在搜索框之上、不跟着列表滚（智能体团队开关用它）。 */
    val pinnedRow: Row? = null,
    /** 打开时搜索框里的初始词：重开面板要保住用户刚敲的关键词。 */
    val initialQuery: String = "",
    /** 面板身份：命令搜索与异步目录只认 attach，不劫持同时开着的模型/权限面板。 */
    val tag: String = "",
  )

  private var card: LinearLayout? = null
  /** 当前面板配置：外部注入搜索词时要复用它自己的 onQueryChanged。 */
  private var panelConfig: PanelConfig? = null
  /** 当前面板身份，由 PanelConfig.tag 在 show 时写入。 */
  private var panelTag = ""
  /** 面板背后的透明拦截层：点面板以外的任何位置都关面板。 */
  private var scrim: View? = null
  private var listHost: LinearLayout? = null
  private var searchBox: EditText? = null
  private var opened = false
  /** 收起动画期间 View 还在父容器里，状态位不能只看 opened。 */
  private var closing = false
  private var contentPanel: LinearLayout? = null
  /** 底部固定动作区：不随 scroller 滚动，关面板时清掉。 */
  private var footer: View? = null
  /* show 时记下的锚点几何：内容变化后按同一份几何重算高度与位置。 */
  private var mountTopPx = 0
  private var refTopPx = 0
  private var available = 0
  private var sheetWidth = 0
  private var gapPx = 0
  private var minTopPx = 0


  fun isOpen(): Boolean = opened

  /** 按身份判断：调用方只写回自己那块面板，避免搜索词串到模型/权限面板。 */
  fun isOpen(tag: String): Boolean = opened && panelTag == tag

  /**
   * 关掉面板：与底栏浮窗走同一套收起动画，原路回落后才移除 View。
   * 状态立刻翻成关闭，期间点别的按钮可以直接开新面板；新面板走 [show] 的即时清理。
   */
  fun dismiss() {
    if (closing || !opened) return
    closing = true
    opened = false
    // 状态先翻：关闭动画期间用户点别的按钮能直接开新面板。
    onVisibilityChanged?.invoke(false)
    // 遮罩在动画期间还在视图树里；立刻不吞点击，用户再点权限键能直接重开。
    scrim?.isClickable = false
    container.playClose { finishDismiss() }
  }

  /** 真正移除并清状态；收起动画结束回调与换面板的即时清理共用这一处。 */
  private fun finishDismiss() {
    if (!closing) return
    closing = false
    val view = card ?: return
    view.parent?.let { (it as? ViewGroup)?.removeView(view) }
    scrim?.let { s -> s.parent?.let { (it as? ViewGroup)?.removeView(s) } }
    // 只清滚动容器里的内容卡片；sheet 里的抓手与滚动容器本身保留，下次 show 复用。
    // 滚动偏移也在清卡时归零：共享 scroller 留着上一块面板的位置会把新面板顶行切掉。
    container.scroller.removeAllViews()
    container.scroller.scrollTo(0, 0)
    // 底部动作区在 show 里挂到外壳 sheet 上，也要一起摘掉，否则下次开面板会叠一层。
    footer?.let { container.sheet.removeView(it) }
    scrim = null
    card = null
    contentPanel = null
    footer = null
    searchBox = null
    panelConfig = null
    panelTag = ""
    opened = false
  }

  /** 换面板时不能等收起动画：旧 View 还在，直接清掉再挂新的。 */
  private fun dismissNow() {
    closing = true
    container.cancelAnimations()
    finishDismiss()
  }

  /**
   * 外部注入搜索词（输入框敲 `/` 时把命令前缀同步进面板）。
   * 文本相同也主动回调一次：调用方可能刚补完异步行，需要按当前词重过滤。
   */
  fun setQuery(query: String) {
    val box = searchBox ?: return
    if (box.text.toString() == query) panelConfig?.onQueryChanged?.invoke(query)
    else box.setText(query)
  }

  /**
   * 把面板挂到输入区上方。
   *
   * 挂载点是从 anchor 向上找的最近 FrameLayout（输入栏按钮要跨好几层 LinearLayout）。
   * 这里只记锚点几何，高度交给 [layoutSheet]：指令组是异步补进来的，show 时按当时的
   * 行数定死高度，后到的行就只能在视口底边被切一半。
   */
  fun show(anchor: View, config: PanelConfig) {
    dismissNow()
    // dismissNow 可能先关掉另一块面板：回调把回到底部按钮收起，show 末尾再通知展开。
    // 输入栏按钮往上好几层才是 NativeChatView（FrameLayout）：bar→box→composer→root→chat。
    // 不写死 parent.parent，向上找最近的「能挂两个子 View」的 FrameLayout。
    // ScrollView 继承 FrameLayout，但只能有一个直接子 View；抽屉加号在 PullScrollView 里，
    // 停在它上面会让下面的 scrim + sheet 两次 addView 抛 single-direct-child 闪退。
    var parent = anchor.parent
    while (parent != null && (parent !is FrameLayout || parent is ScrollView)) parent = parent.parent
    val root = parent as? FrameLayout ?: return
    mountTopPx = IntArray(2).also { root.getLocationOnScreen(it) }[1]

    // 锚点取输入区容器（按钮 → bar → box）上沿，面板底边停在输入框上方，不压正文与输入框。
    val refView = (anchor.parent?.parent as? View) ?: anchor
    refTopPx = IntArray(2).also { refView.getLocationOnScreen(it) }[1]
    gapPx = Theme.dp(activity, 4f)
    minTopPx = Theme.dp(activity, 24f)
    available = refTopPx - mountTopPx - gapPx - minTopPx

    // 设计稿口径：面板左右各留 8dp，贴着输入区上沿铺满可用宽度（app.css .model-panel
    // `left:8px; right:8px`）。按锚点宽度算会让模型面板只有一颗 chip 那么宽，看不到简介与倍率。
    val side = Theme.dp(activity, 8f)
    sheetWidth = (root.width - side * 2).coerceAtLeast(Theme.dp(activity, 240f))
    panelConfig = config
    panelTag = config.tag
    val panel = buildCard(config)
    contentPanel = panel

    // 统一外壳：遮罩、面板壳、抓手、滚动区与配色都来自公共容器，样式与底栏浮窗一致。
    // 内联面板贴输入区上方，不走容器默认的贴底定位；浮起起点也和底栏不同。
    container.paint()
    container.scrim.setOnClickListener { dismiss() }
    // 上一轮收起曾把遮罩设为不吃点击；重开时要恢复，否则点外面关不掉。
    container.scrim.isClickable = true
    // 大框套小框：左右与底部各留 8dp，顶部由共享抓手占位，小窗不再自带边距。
    container.sheet.setPadding(
      Theme.dp(activity, DOCK_PAD_DP), 0,
      Theme.dp(activity, DOCK_PAD_DP), Theme.dp(activity, DOCK_PAD_DP),
    )
    container.scroller.removeAllViews()
    container.scroller.addView(panel, FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
    ))
    // 三按钮是外壳底部固定区，不塞进滚动卡片；列表滚动时它一直可见。
    if (config.topActions.isNotEmpty()) {
      val actions = buildTopActions(config)
      footer = actions
      container.sheet.addView(actions, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
      ))
    }
    root.addView(container.scrim, FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT,
    ))
    root.addView(container.sheet, FrameLayout.LayoutParams(sheetWidth, 0).apply {
      gravity = Gravity.TOP
      leftMargin = side
    })
    scrim = container.scrim
    card = container.sheet
    opened = true
    layoutSheet()
    onVisibilityChanged?.invoke(true)
    // 与底栏浮窗同一套浮入动画，只换起点：从输入框上方 16dp 浮上来。
    container.playOpen(SheetContainer.Origin.ABOVE_INPUT)
  }

  /**
   * 按当前内容定高与定位：视口只落在完整项上，最多 [MAX_VISIBLE_ITEMS] 项。
   *
   * 先按真实宽度逐项量出「收下几行」，再把多出的行临时隐藏，量一次最终卡片。
   * 最终高度以这张卡片的实测高度为准：逐项高度相加会漏掉卡片内边距与分组标题的
   * 外边距，相加出来的值偏小，视口底边就会切在文字中间。
   * show 与 [updateGroups] 共用这一处。
   */
  private fun layoutSheet() {
    val panel = contentPanel ?: return
    val sheet = card ?: return
    // 小窗在大窗里四边各留 DOCK_PAD_DP，卡片自己再左右各留 11dp 内边距。
    // 按 sheetWidth 减掉左右留白量，长文案才不会少换一行、把最后一行切一半。
    val cardWidth = (sheetWidth - Theme.dp(activity, DOCK_PAD_DP * 2f))
      .coerceAtLeast(Theme.dp(activity, 80f))
    val textWidth = (cardWidth - Theme.dp(activity, CARD_PAD_H_DP * 2f)).coerceAtLeast(Theme.dp(activity, 80f))
    val exact = View.MeasureSpec.makeMeasureSpec(textWidth, View.MeasureSpec.EXACTLY)
    val wrap = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
    // 底部动作区固定占高，列表只能用剩下的空间。
    footer?.measure(View.MeasureSpec.makeMeasureSpec(cardWidth, View.MeasureSpec.EXACTLY), wrap)
    val footerH = footer?.measuredHeight ?: 0
    val list = listHost

    // 非列表部分：卡片内边距 + 标题 / 搜索框 / 快捷词。列表单独逐项量，加权 ScrollView
    // 在 UNSPECIFIED 高度下量出来是 0。
    var chrome = panel.paddingTop + panel.paddingBottom
    for (i in 0 until panel.childCount) {
      val child = panel.getChildAt(i)
      if (child === list) continue
      child.measure(exact, wrap)
      val lp = child.layoutParams as? ViewGroup.MarginLayoutParams
      chrome += child.measuredHeight + (lp?.topMargin ?: 0) + (lp?.bottomMargin ?: 0)
    }

    // 共享外壳保留抓手：抓手高度要从可用空间里扣掉，否则列表被压矮、最后一行被切。
    val grab = container.grabHeight()
    var listH = 0
    var shown = 0
    if (list != null) {
      for (i in 0 until list.childCount) {
        if (shown >= MAX_VISIBLE_ITEMS) break
        val item = list.getChildAt(i)
        // 折叠组的行容器是 GONE：量高要当 0，否则收起后面板高度不变，底边留一大截空白。
        if (item.visibility == View.GONE) continue
        item.measure(exact, wrap)
        val lp = item.layoutParams as? ViewGroup.MarginLayoutParams
        val h = item.measuredHeight + (lp?.topMargin ?: 0) + (lp?.bottomMargin ?: 0)
        // 第一项总是收下：面板再矮也得有内容，否则只剩一个空壳。
        if (chrome + listH + h + grab > available - footerH && shown > 0) break
        listH += h
        shown += 1
      }
    }

    // 只留视口内的行，按卡片真实宽度量一次；多出的行恢复可见后仍可在 scroller 里滚到。
    // 记下原可见性：折叠组的行容器本来就是 GONE，量完不能被这里恢复成 VISIBLE。
    val hidden = mutableListOf<Pair<View, Int>>()
    if (list != null) {
      for (i in shown until list.childCount) {
        val item = list.getChildAt(i)
        if (item.visibility != View.GONE) {
          hidden.add(item to item.visibility)
          item.visibility = View.GONE
        }
      }
    }
    panel.measure(
      View.MeasureSpec.makeMeasureSpec(cardWidth, View.MeasureSpec.EXACTLY),
      wrap,
    )
    val cardHeight = panel.measuredHeight
    hidden.forEach { (view, visibility) -> view.visibility = visibility }

    // 命令面板只列文字行，96dp 时一屏只露两三行，几乎看不清选项。
    // 按可用高度取 60% 作底，小屏也有足够行，大屏更宽松；再与固定下限取大值，
    // 极端矮屏仍保住一个完整搜索框加若干行。超过视口的卡片在 scroller 里滚动。
    val floor = maxOf(Theme.dp(activity, 96f), (available * 0.60f).toInt())
    // 量最终卡片时把多出的行临时收成 GONE，实测高度里不含它们的下边距。
    // 量完恢复可见后，最后一条完整行下面会多出卡片 paddingBottom 这段空白。
    // 溢出视口时扣掉这段空白，底边才压在完整行边界上，不露出下一行的一条边。
    val overflow = list != null && shown < list.childCount
    val viewportHeight = if (overflow) {
      cardHeight - panel.paddingBottom
    } else {
      cardHeight
    }
    // 大窗高度 = 视口 + 底部固定动作区 + 共享抓手 + 外壳底部 8dp 留白。
    val panelHeight = (viewportHeight + footerH + grab + Theme.dp(activity, DOCK_PAD_DP))
      .coerceAtLeast(floor).coerceAtMost(maxOf(available, floor))
    val params = sheet.layoutParams as? FrameLayout.LayoutParams ?: return
    params.height = panelHeight
    params.topMargin = maxOf(minTopPx, refTopPx - mountTopPx - panelHeight - gapPx)
    sheet.layoutParams = params
  }

  /** 构造面板卡片：标题 + 可选搜索框 + 分组列表，整体是可滚动的 LinearLayout。 */
  private fun buildCard(config: PanelConfig): LinearLayout {
    // 内层卡片与底栏浮窗的 card() 同一套：10dp 圆角、11/10/11/8 内边距、line 描边。
    val radius = Theme.dp(activity, 10f).toFloat()
    return LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      // 内层卡片用 paper：外层 sheet 已是 inset，两层拉开层次（与底栏浮窗一致）。
      background = Theme.rounded(palette.paper, radius, palette.line, 1f)
      setPadding(
        Theme.dp(activity, CARD_PAD_H_DP), Theme.dp(activity, 10f),
        Theme.dp(activity, CARD_PAD_H_DP), Theme.dp(activity, 8f),
      )
      // 点击面板外部由调用方处理；这里只吞掉面板自身的点击，不铺全屏遮罩。
      setOnClickListener { /* 面板内点击不关闭 */ }

      // 标题留空就不画标题行（附件面板不需要标题，省一整行高度）。
      if (config.title.isNotEmpty()) {
        addView(Theme.text(activity, 13f, palette.muted, bold = true).apply {
          text = config.title
          val h = Theme.dp(activity, 34f)
          layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, h,
          ).apply { setMargins(Theme.dp(activity, 10f), 0, Theme.dp(activity, 10f), 0) }
          gravity = Gravity.CENTER_VERTICAL
        })
      }

      if (!config.header.isNullOrEmpty()) {
        addView(Theme.text(activity, 11.5f, palette.muted).apply {
          text = config.header
          layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
          ).apply { setMargins(Theme.dp(activity, 14f), 0, Theme.dp(activity, 14f), Theme.dp(activity, 4f)) }
        })
      }

      // 置顶行：智能体团队开关压在搜索框上方，不跟模型列表滚。
      // buildRow 自带 14dp 内边距，margin 归零后文字左沿正好落在供应商行的 14dp 上；
      // 下方留 10dp，把开关与搜索区分成两块。
      config.pinnedRow?.let { pinned ->
        addView(buildRow(pinned), LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply {
          setMargins(Theme.dp(activity, 0f), 0, Theme.dp(activity, 0f), Theme.dp(activity, 10f))
        })
      }

      if (config.searchHint != null) {
        addView(buildSearch(config))
      }
      if (config.quickSearches.isNotEmpty()) {
        addView(buildQuickSearches(config))
      }

      val list = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        config.groups.forEach { group -> addGroup(this, group) }
      }
      listHost = list
      // 列表直接挂内容卡片；滚动容器在外层 sheet 上，滚动条贴外框右缘。
      addView(list, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
    }
  }

  /** 只刷新分组列表，不重建搜索框，保住输入焦点与已输入文本。 */
  fun updateGroups(groups: List<Group>) {
    val host = listHost ?: return
    host.removeAllViews()
    groups.forEach { group -> addGroup(host, group) }
    // 行数变了，高度必须跟着重算：指令组后到时沿用旧高度会把最后一行切在视口底边。
    layoutSheet()
  }

  /**
   * 顶部动作行：三颗等宽大按钮占满卡片宽度，图标在上、文字在下。
   * 图标走 Glyphs 的 24 网格自绘 View，与聊天页其它图标同一支笔画。
   */
  private fun buildTopActions(config: PanelConfig): LinearLayout = LinearLayout(activity).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = Theme.dp(activity, 4f) }
    for (action in config.topActions) {
      val cell = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        minimumHeight = Theme.dp(activity, 72f)
        background = Theme.rounded(palette.panel, Theme.dp(activity, 10f).toFloat())
        setPadding(Theme.dp(activity, 4f), Theme.dp(activity, 8f), Theme.dp(activity, 4f), Theme.dp(activity, 8f))
        setOnClickListener { action.onClick() }
        val mark: View = when (action.icon) {
          "photo" -> Glyphs.Photo(activity, palette.ink)
          "camera" -> Glyphs.Camera(activity, palette.ink)
          "file" -> Glyphs.AttachFile(activity, palette.ink)
          else -> Glyphs.AttachFile(activity, palette.ink)
        }
        addView(mark)
        addView(Theme.text(activity, 12f, palette.ink, bold = true).apply {
          text = action.label
          gravity = Gravity.CENTER
        }, LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = Theme.dp(activity, 5f) })
      }
      addView(cell, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
        marginEnd = Theme.dp(activity, if (action === config.topActions.last()) 0f else 6f)
      })
    }
  }

  /** 搜索框：纯 EditText，不画图标；文本变化只回调，不自行过滤。 */
  private fun buildSearch(config: PanelConfig): EditText {
    val h = Theme.dp(activity, 38f)
    return EditText(activity).apply {
      searchBox = this
      hint = config.searchHint
      // 先填词再加 watcher：重开面板时不能把自己的初始词当成一次用户输入。
      if (config.initialQuery.isNotEmpty()) {
        setText(config.initialQuery)
        setSelection(length())
      }
      setTextColor(palette.ink)
      setHintTextColor(palette.faint)
      background = Theme.rounded(searchFill(), Theme.dp(activity, 8f).toFloat())
      isSingleLine = true
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, h,
      ).apply { setMargins(Theme.dp(activity, 2f), 0, Theme.dp(activity, 2f), Theme.dp(activity, 2f)) }
      // 不画图标后左右各 12dp 内边距：2dp margin + 12dp = 14dp，文字仍与供应商行同轨。
      setPadding(Theme.dp(activity, 12f), 0, Theme.dp(activity, 12f), 0)
      addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
          config.onQueryChanged?.invoke(s?.toString().orEmpty())
        }
        override fun afterTextChanged(s: android.text.Editable?) = Unit
      })
    }
  }

  /** 搜索框底色：比 current 再淡一档，大片灰底在浅色纸面上太重。 */
  private fun searchFill(): Int = (palette.ink and 0x00FFFFFF) or (0x08 shl 24)

  /** 搜索框下的快捷词：点击填入搜索框，由 TextWatcher 触发 onQueryChanged。 */
  private fun buildQuickSearches(config: PanelConfig): LinearLayout {
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { setMargins(Theme.dp(activity, 4f), Theme.dp(activity, 2f), Theme.dp(activity, 4f), Theme.dp(activity, 6f)) }
    }
    // 4dp margin + 10dp chip 内边距 = 14dp，让快捷词文字也落在供应商行那条线上。
    // 底部 6dp 加分组标题自带 4dp topMargin，胶囊与供应商行之间留 10dp。
    for (word in config.quickSearches) {
      row.addView(Theme.text(activity, 11f, palette.clayText).apply {
        text = word
        background = Theme.rounded(palette.hover, Theme.dp(activity, 12f).toFloat())
        setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 3f), Theme.dp(activity, 10f), Theme.dp(activity, 3f))
        setOnClickListener {
          searchBox?.setText(word)
        }
      }, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { marginEnd = Theme.dp(activity, 6f) })
    }
    return row
  }

  /** 分组标题 + 行。行高按有无描述分档：无描述更紧凑。 */
  private fun addGroup(host: LinearLayout, group: Group) {
    // 分组名为空（如附件面板）就不画标题行，省一整行高度。
    if (group.name.isEmpty()) {
      group.rows.forEach { row -> host.addView(buildRow(row)) }
      return
    }
    val h = Theme.dp(activity, 26f)
    var collapsed = group.collapsed
    // 只有模型供应商这类传了回调的组才画箭头、才吃表头点击；权限 / 命令面板保持原样。
    val caret = if (group.onToggle != null) {
      Glyphs.Caret(activity, if (group.tint) palette.clayText else palette.faint).apply {
        setExpanded(!collapsed)
      }
    } else null
    val header = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      // 分组标题铺一层淡底：供应商的模型行连着排时，靠这条底色才分得清组界。
      // 供应商组用主题色淡底（clayWash 上 clayText 仍过 4.5:1），其它分组用中性淡底。
      background = Theme.rounded(
        if (group.tint) palette.clayWash else palette.hover,
        Theme.dp(activity, 7f).toFloat(),
      )
      setPadding(Theme.dp(activity, 8f), 0, Theme.dp(activity, 8f), 0)
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, h,
      ).apply {
        // 相邻分组的底色之间留出间距，否则两块淡底会连成一条。
        topMargin = Theme.dp(activity, 4f)
        bottomMargin = Theme.dp(activity, 2f)
        marginStart = Theme.dp(activity, 6f)
        marginEnd = Theme.dp(activity, 6f)
      }
    }
    if (caret != null) {
      header.addView(caret, LinearLayout.LayoutParams(
        Theme.dp(activity, 9f), Theme.dp(activity, 9f),
      ).apply { marginEnd = Theme.dp(activity, 6f) })
    }
    header.addView(Theme.text(activity, 11f, if (group.tint) palette.clayText else palette.faint, bold = group.tint).apply {
      text = group.name
      // 标题与积分各占一行：长积分换行会把 26dp 的表头撑开，压到下面的模型行。
      maxLines = 1
      ellipsize = android.text.TextUtils.TruncateAt.END
      // 固定表头行高并让文字在这行里居中，箭头才和标题走同一条中线。
      gravity = Gravity.CENTER_VERTICAL
      layoutParams = LinearLayout.LayoutParams(0, h, 1f)
    })
    if (!group.trailing.isNullOrEmpty()) {
      header.addView(Theme.text(activity, 10f, palette.clayText).apply {
        text = group.trailing
        gravity = Gravity.END or Gravity.CENTER_VERTICAL
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
        // 限宽，否则 WRAP_CONTENT 的长积分会先量走整行，左侧渠道名塌成零宽看不见。
        layoutParams = LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.WRAP_CONTENT, h,
        ).apply { maxWidth = (activity.resources.displayMetrics.widthPixels * 0.45f).toInt() }
      })
    }
    host.addView(header)
    if (caret == null) {
      group.rows.forEach { row -> host.addView(buildRow(row)) }
      return
    }
    // 行收进一个容器：折叠时整组 GONE，量高与滚动都按收起后的真实内容走。
    val rowsHost = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      visibility = if (collapsed) View.GONE else View.VISIBLE
      group.rows.forEach { row -> addView(buildRow(row)) }
    }
    host.addView(rowsHost)
    header.setOnClickListener {
      collapsed = !collapsed
      rowsHost.visibility = if (collapsed) View.GONE else View.VISIBLE
      caret.setExpanded(!collapsed)
      group.onToggle?.invoke(collapsed)
      layoutSheet()
    }
  }

  /** 单行：picked 用 palette.hover 背景 + palette.clayText 文字 + 右侧勾；badge 右对齐；sub 一行省略。 */
  private fun buildRow(row: Row): LinearLayout {
    val pad = Theme.dp(activity, 3f)
    // 没有描述的模型不占双行高度：无 sub 时行高贴近单行文字，有 sub 才给 40dp。
    val minH = if (row.sub.isNullOrEmpty()) Theme.dp(activity, 30f) else Theme.dp(activity, 40f)
    val icon = if (row.picked) palette.clayText else palette.ink
    // 命中关键词才上色；颜色沿用 dsh-connect-credits 的四组（蓝/绿/橙/紫），没命中走默认 icon。
    // 组号由模型行在 buildModelGroups 里显式算出；命令行等其它行不查模型高亮规则，走 0 无色。
    val group = row.kwGroup
    val nameColor = when (group) {
      1 -> Color.parseColor("#5686FE")
      2 -> Color.parseColor("#009273")
      3 -> Color.parseColor("#E08A00")
      4 -> Color.parseColor("#9E56FE")
      else -> icon
    }
    return LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = minH
      background = Theme.rounded(
        if (row.picked) palette.hover else Color.TRANSPARENT,
        Theme.dp(activity, 10f).toFloat(),
      )
      setPadding(Theme.dp(activity, 14f), pad, Theme.dp(activity, 14f), pad)
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
      )
      setOnClickListener { row.onClick() }

      // 模型品牌图标：与抽屉会话行的模型 chip 同一份数据（brandOf → BrandMarks）。
      // 认得出品牌画真 logo；models.list 给得出首字母就画方块；两样都没有的面板行
      // （权限 / 加号）不占位，也不拿标签首字硬凑一个方块。
      // 品牌数据必须先于 hint 判断：hint 回退到 label 后，canonical 会按子串把
      // /claude-handoff、/coherence-auditor 这类技能名误判成模型品牌。
      val hasBrandData = row.brand != null || row.mark != null
      val hint = row.brand?.takeIf { it.isNotEmpty() && it != "other" } ?: row.label
      val brandMark = if (hasBrandData) BrandMark(activity, hint, icon, 14f) else null
      val letter = (row.mark?.takeIf { it.isNotEmpty() }
        ?: BrandMarks.canonical(hint).take(1).uppercase()
          .ifEmpty { row.label.trim().take(1).uppercase() })
        .takeIf { hasBrandData }
      val markView = brandMark?.takeIf { it.hasMark() }
      if (markView != null || letter != null) {
        val side = Theme.dp(activity, 14f)
        val iconView: View = markView ?:
          Theme.text(activity, 9.5f, palette.clayDeep, Theme.Face.MONO).apply {
            text = letter ?: "?"
            gravity = Gravity.CENTER
            includeFontPadding = false
            background = Theme.rounded(palette.hover, Theme.dp(activity, 3f).toFloat())
          }
        addView(iconView, LinearLayout.LayoutParams(side, side).apply {
          marginEnd = Theme.dp(activity, 7f)
        })
      }

      val texts = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        // 第一行：模型名 + 紧跟其后的促销标签（标签是带底色的 chip，不是纯文字）。
        val titleRow = LinearLayout(activity).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
          addView(Theme.text(activity, 14f, nameColor, bold = true).apply { text = row.label })
          if (!row.inlineTag.isNullOrEmpty()) {
            addView(Theme.text(activity, 9.5f, palette.clayText).apply {
              text = row.inlineTag
              background = Theme.rounded(palette.hover, Theme.dp(activity, 6f).toFloat(), palette.clayText, 1f)
              setPadding(Theme.dp(activity, 5f), Theme.dp(activity, 1f), Theme.dp(activity, 5f), Theme.dp(activity, 1f))
            }, LinearLayout.LayoutParams(
              LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = Theme.dp(activity, 6f) })
          }
        }
        addView(titleRow)
        if (!row.sub.isNullOrEmpty()) {
          addView(Theme.text(activity, 11f, palette.muted).apply {
            text = row.sub
            // 说明文字完整显示，不截断成一行：模式说明要读全才知道每个模式做什么。
            // 行高随内容增长，长说明换行，不再省略。
          })
        }
      }
      addView(texts)

      if (row.badge != null) {
        addView(Theme.text(activity, 11f, palette.muted).apply {
          text = row.badge
          gravity = Gravity.END or Gravity.CENTER_VERTICAL
          layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT,
          ).apply { setMargins(Theme.dp(activity, 8f), 0, 0, 0) }
        })
      }

      // 开关行（智能体团队）：整行点击转开关，开关本身只显示状态，不消费触摸。
      if (row.toggle != null) {
        addView(buildToggle(row.toggle == true), LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { marginStart = Theme.dp(activity, 8f) })
      }

      // Glyphs.Check 不存在，用通用 Path24 画一条对勾，不硬造图标类。
      if (row.picked) {
        addView(Glyphs.Path24(
          activity, palette.clayText, 14f, 2f,
          "M5 12l4 4 10-10",
        ).apply {
          layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT,
          ).apply { setMargins(Theme.dp(activity, 8f), 0, 0, 0) }
        })
      }
    }
  }

  /**
   * 行尾开关：框架 Switch + 主题色 tint，不另造一套控件。
   * 只负责显示状态：点击交给整行（[Row.onClick]），开关本身不消费触摸。
   */
  private fun buildToggle(checked: Boolean): android.widget.Switch =
    android.widget.Switch(activity).apply {
      isChecked = checked
      // 不画 ON/OFF 字样：状态由滑块与轨道色表达，行里已有标题。
      isClickable = false
      isFocusable = false
      scaleX = 0.82f
      scaleY = 0.82f
      thumbTintList = android.content.res.ColorStateList.valueOf(
        if (checked) palette.clay else palette.faint,
      )
      trackTintList = android.content.res.ColorStateList.valueOf(
        if (checked) clayTrack() else palette.lineStrong,
      )
    }

  /** 轨道用 40% alpha 陶土色：clayWash 只有 14% alpha，浅色纸面上几乎看不见。 */
  private fun clayTrack(): Int = (palette.clay and 0x00FFFFFF) or (0x66 shl 24)

}
