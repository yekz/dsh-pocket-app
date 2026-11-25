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
) {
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
    val onClick: () -> Unit,
  )

  /** 一个分组，name 是分组标题；tint 为 true 时标题用主题色（模型供应商分组）。 */
  data class Group(
    val name: String,
    val rows: List<Row>,
    val tint: Boolean = false,
    /** 分组标题右侧的附注（如供应商积分余额）。 */
    val trailing: String? = null,
  )

  /** 面板的完整描述。searchHint 为空时不显示搜索框。 */
  data class PanelConfig(
    val title: String,
    val header: String? = null,
    val searchHint: String? = null,
    val groups: List<Group>,
    val onQueryChanged: ((String) -> Unit)? = null,
    /** 搜索框下的快捷词，点击填入搜索框并触发过滤。 */
    val quickSearches: List<String> = emptyList(),
  )

  private var card: LinearLayout? = null
  /** 面板背后的透明拦截层：点面板以外的任何位置都关面板。 */
  private var scrim: View? = null
  private var listHost: LinearLayout? = null
  private var searchBox: EditText? = null
  private var opened = false


  fun isOpen(): Boolean = opened

  /** 关掉面板并从父容器移除；未打开时是空操作。 */
  fun dismiss() {
    val view = card ?: return
    view.parent?.let { (it as? ViewGroup)?.removeView(view) }
    scrim?.let { s -> s.parent?.let { (it as? ViewGroup)?.removeView(s) } }
    // 只清滚动容器里的内容卡片；sheet 里的抓手与滚动容器本身保留，下次 show 复用。
    container.scroller.removeAllViews()
    scrim = null
    card = null
    searchBox = null
    opened = false
  }

  /**
   * 把面板挂到输入区上方。
   *
   * 挂载点是从 anchor 向上找的最近 FrameLayout（输入栏按钮要跨好几层 LinearLayout）。
   * 面板高度取「内容实际高度」与「输入区上方可用空间」的较小值，写死为固定高度，
   * 不靠 WRAP_CONTENT + 加权 ScrollView 的 measure（那种组合在高板上会漂移，压住输入框）。
   * topMargin = refTop - mountTop - panelHeight - gap，保证面板底边停在输入区上方。
   */
  fun show(anchor: View, config: PanelConfig) {
    dismiss()
    // 输入栏按钮往上好几层才是 NativeChatView（FrameLayout）：bar→box→composer→root→chat。
    // 不写死 parent.parent，向上找最近的 FrameLayout 作为挂载点。
    var parent = anchor.parent
    while (parent != null && parent !is FrameLayout) parent = parent.parent
    val root = parent as? FrameLayout ?: return
    val mountTop = IntArray(2).also { root.getLocationOnScreen(it) }[1]

    // 锚点取输入区容器（按钮 → bar → box）上沿，面板底边停在输入框上方，不压正文与输入框。
    val refView = (anchor.parent?.parent as? View) ?: anchor
    val refTop = IntArray(2).also { refView.getLocationOnScreen(it) }[1]
    val gap = Theme.dp(activity, 4f)
    val minTop = Theme.dp(activity, 24f)
    val available = refTop - mountTop - gap - minTop

    // 设计稿口径：面板左右各留 8dp，贴着输入区上沿铺满可用宽度（app.css .model-panel
    // `left:8px; right:8px`）。按锚点宽度算会让模型面板只有一颗 chip 那么宽，看不到简介与倍率。
    val side = Theme.dp(activity, 8f)
    val width = (root.width - side * 2).coerceAtLeast(Theme.dp(activity, 240f))
    val panel = buildCard(config)

    // 内容自然高度 = 卡片内边距 + 非列表子视图实测高度 + 列表实测高度。
    // 固定 66dp 开销会坑到没有标题与搜索框的权限面板：内容只有四行，底部却空一大块。
    // 列表仍单独 measure：加权 ScrollView 在 UNSPECIFIED 高度下量出来是 0。
    var contentH = panel.paddingTop + panel.paddingBottom
    for (i in 0 until panel.childCount) {
      val child = panel.getChildAt(i)
      if (child is ScrollView) continue
      // 左右各留 8dp 包围，子视图按收窄后的宽度测量，否则文字按更宽布局。
      child.measure(
        View.MeasureSpec.makeMeasureSpec(width - Theme.dp(activity, 16f), View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
      )
      val lp = child.layoutParams as? ViewGroup.MarginLayoutParams
      contentH += child.measuredHeight + (lp?.topMargin ?: 0) + (lp?.bottomMargin ?: 0)
    }
    // 列表已在上面的循环里按内容卡片子 View 测过一次，不再单独测——
    // 重复测量会把内容高度算大，面板底部空出一大截。
    // sheet 里还有抓手与下方包围，总高要算进去，否则内容区被压矮触发滚动。
    val panelHeight = (minOf(contentH, available).coerceAtLeast(Theme.dp(activity, 96f)) +
      container.grabHeight() + Theme.dp(activity, 8f))
      .coerceAtMost(available)

    val topMargin = maxOf(minTop, refTop - mountTop - panelHeight - gap)
    // 统一外壳：遮罩与面板两层都用共用容器，配色与底栏浮窗一致。
    // 内联面板贴输入区上方，不走容器默认的贴底定位，只复用它的两层 View 与配色。
    container.paint()
    container.scrim.setOnClickListener { dismiss() }
    // 内容卡片（paper 底）挂进外壳的滚动容器，滚动条贴外框右缘；
    // 左右下各留 8dp 包围，与底栏浮窗的 cards 内边距一致。
    container.scroller.removeAllViews()
    container.scroller.addView(panel, FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
    ).apply {
      leftMargin = Theme.dp(activity, 8f)
      rightMargin = Theme.dp(activity, 8f)
      bottomMargin = Theme.dp(activity, 8f)
    })
    root.addView(container.scrim, FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT,
    ))
    root.addView(container.sheet, FrameLayout.LayoutParams(width, panelHeight).apply {
      gravity = Gravity.TOP
      this.topMargin = topMargin
      leftMargin = side
    })
    scrim = container.scrim
    card = container.sheet
    opened = true
  }

  /** 构造面板卡片：标题 + 可选搜索框 + 分组列表，整体是可滚动的 LinearLayout。 */
  private fun buildCard(config: PanelConfig): LinearLayout {
    // 内层卡片与底栏浮窗的 card() 同一套：10dp 圆角、11/10/11/8 内边距、line 描边。
    val radius = Theme.dp(activity, 10f).toFloat()
    return LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      // 内层卡片用 paper：外层 sheet 已是 surface2，两层拉开层次（与底栏浮窗一致）。
      background = Theme.rounded(palette.paper, radius, palette.line, 1f)
      elevation = Theme.dp(activity, 14f).toFloat()
      setPadding(Theme.dp(activity, 11f), Theme.dp(activity, 10f), Theme.dp(activity, 11f), Theme.dp(activity, 8f))
      // 点击面板外部由调用方处理；这里只吞掉面板自身的点击，不铺全屏遮罩。
      setOnClickListener { /* 面板内点击不关闭 */ }

      // 标题留空就不画标题行（附件面板不需要标题，省一整行高度）。
      if (config.title.isNotEmpty()) {
        addView(Theme.text(activity, 13f, palette.muted, bold = true).apply {
          text = config.title
          val h = Theme.dp(activity, 34f)
          layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, h,
          ).apply { setMargins(Theme.dp(activity, 14f), 0, Theme.dp(activity, 14f), 0) }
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

  }

  /** 搜索框：纯 EditText，不硬造 Glyphs.Search；文本变化只回调，不自行过滤。 */
  private fun buildSearch(config: PanelConfig): EditText {
    val h = Theme.dp(activity, 40f)
    return EditText(activity).apply {
      searchBox = this
      hint = config.searchHint
      setTextColor(palette.ink)
      setHintTextColor(palette.faint)
      background = Theme.rounded(palette.current, Theme.dp(activity, 8f).toFloat())
      isSingleLine = true
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, h,
      ).apply { setMargins(Theme.dp(activity, 10f), 0, Theme.dp(activity, 10f), Theme.dp(activity, 2f)) }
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

  /** 搜索框下的快捷词：点击填入搜索框并触发 onQueryChanged。 */
  private fun buildQuickSearches(config: PanelConfig): LinearLayout {
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { setMargins(Theme.dp(activity, 10f), Theme.dp(activity, 2f), Theme.dp(activity, 10f), 0) }
    }
    for (word in config.quickSearches) {
      row.addView(Theme.text(activity, 11f, palette.clayText).apply {
        text = word
        background = Theme.rounded(palette.current, Theme.dp(activity, 12f).toFloat())
        setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 3f), Theme.dp(activity, 10f), Theme.dp(activity, 3f))
        setOnClickListener {
          searchBox?.setText(word)
          config.onQueryChanged?.invoke(word)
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
    val header = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      // 分组标题铺一层淡底：供应商的模型行连着排时，靠这条底色才分得清组界。
      // 供应商组用主题色淡底（clayWash 上 clayText 仍过 4.5:1），其它分组用中性淡底。
      background = Theme.rounded(
        if (group.tint) palette.clayWash else palette.current,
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
    header.addView(Theme.text(activity, 11f, if (group.tint) palette.clayText else palette.faint, bold = group.tint).apply {
      text = group.name
      // 标题与积分各占一行：长积分换行会把 26dp 的表头撑开，压到下面的模型行。
      maxLines = 1
      ellipsize = android.text.TextUtils.TruncateAt.END
      layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
    })
    if (!group.trailing.isNullOrEmpty()) {
      header.addView(Theme.text(activity, 10f, palette.clayText).apply {
        text = group.trailing
        gravity = Gravity.END
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
        // 限宽，否则 WRAP_CONTENT 的长积分会先量走整行，左侧渠道名塌成零宽看不见。
        layoutParams = LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { maxWidth = (activity.resources.displayMetrics.widthPixels * 0.45f).toInt() }
      })
    }
    host.addView(header)
    group.rows.forEach { row -> host.addView(buildRow(row)) }
  }

  /** 单行：picked 用 palette.current 背景 + palette.clayText 文字 + 右侧勾；badge 右对齐；sub 一行省略。 */
  private fun buildRow(row: Row): LinearLayout {
    val pad = Theme.dp(activity, 3f)
    // 没有描述的模型不占双行高度：无 sub 时行高贴近单行文字，有 sub 才给 40dp。
    val minH = if (row.sub.isNullOrEmpty()) Theme.dp(activity, 30f) else Theme.dp(activity, 40f)
    val icon = if (row.picked) palette.clayText else palette.ink
    // 命中关键词才上色；颜色沿用 dsh-connect-credits 的四组（蓝/绿/橙/紫），没命中走默认 icon。
    // 显式 kwGroup 优先；没传就查全局规则（由 models.list 下发），缺规则走 0 无色。
    val group = if (row.kwGroup > 0) row.kwGroup else ModelDecorations.groupOf(row.label)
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
        if (row.picked) palette.current else Color.TRANSPARENT,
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
      val hint = row.brand?.takeIf { it.isNotEmpty() && it != "other" } ?: row.label
      val brandMark = BrandMark(activity, hint, icon, 14f)
      val letter = (row.mark?.takeIf { it.isNotEmpty() }
        ?: BrandMarks.canonical(hint).take(1).uppercase()
          .ifEmpty { row.label.trim().take(1).uppercase() })
        .takeIf { row.brand != null || row.mark != null }
      if (brandMark.hasMark() || letter != null) {
        val side = Theme.dp(activity, 14f)
        val iconView: View = if (brandMark.hasMark()) brandMark else
          Theme.text(activity, 9.5f, palette.clayDeep, Theme.Face.MONO).apply {
            text = letter ?: "?"
            gravity = Gravity.CENTER
            includeFontPadding = false
            background = Theme.rounded(palette.current, Theme.dp(activity, 3f).toFloat())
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
              background = Theme.rounded(palette.current, Theme.dp(activity, 6f).toFloat(), palette.clayText, 1f)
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
            // 描述只显示一行、超出省略，让模型行紧凑（无描述的模型直接不占这一行）。
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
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
}