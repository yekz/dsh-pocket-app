package com.yekz.dshpocket.native

import android.app.Activity
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 聊天页一轮（Turn）与一条活动行（Row）的状态模型。
 *
 * 原为 NativeChatView 的 private inner class。抽成顶层 internal 类后，
 * 帧渲染、历史回放、工具卡等模块都能直接持有 Turn/Row，不再绕整个 View。
 * Turn 建 View 依赖 activity 与主题色，故用构造参数注入（[activity]/[palette]/[gapMd]）。
 */
  /** 一条活动行：图标 + 两字标签 + 预览 + Diff 计数 + 右侧时长，明细在下方可展开区。 */
  internal class Row(
    val kind: String,
    val rowView: LinearLayout,
    val label: TextView,
    val prev: TextView,
    val diffStat: TextView,
    val dur: TextView,
    val detail: LinearLayout,
  ) {
    var startedAt: Long = System.currentTimeMillis()
    /** 历史回放行：时长只能取事件终点，不能按当前帧算「已用时间」。 */
    var isHistory: Boolean = false
    /** 历史事件的结束时刻；0 表示事件没给终点或这不是历史行。 */
    var endedAt: Long = 0L
    var streaming: Boolean = true
    /** 用户手动点开过明细：收束时不再自动收起，否则点开就被下一次 block-end 立刻折回去。 */
    var userOpen: Boolean = false
    var ioIn: TextView? = null
    var ioOut: TextView? = null
    /** 通用输入/输出共用的卡容器：专用卡替换时整张撤掉。 */
    var ioCard: LinearLayout? = null
    /** 专门渲染卡（当前 diff / read）：有卡时通用输入/输出两块必须缺席。 */
    var card: TextView? = null
    /** 时间线工具调用卡：用浮窗任务/子代理卡的版式画任务行，默认展开。 */
    var toolCard: LinearLayout? = null
    /** 工具结果里的图片条：读取图片这类工具把图直接画在明细顶部，重复回调只建一次。 */
    var imagesBox: LinearLayout? = null
    /** 子工具行：唯一作用是在建行时多一段左缩进，渲染路径与普通工具完全相同。 */
    var isSubTool: Boolean = false
    /** 这一行已经认领的图片 id：父行据此避开子调用已经画过的同一张图。 */
    var imageIds: Set<String> = emptySet()
    /** 调用块与结果块分两次到达时，保留上一次解析出的任务数据。 */
    var timelineData: ToolCallCardData? = null
    var body: TextView? = null
    /** 思考正文容器：与回答共用 renderInto，块卡片、表格、横线的视觉完全一致。 */
    var bodyContainer: LinearLayout? = null
    /** 思考明细的限高滚动容器：流式新增时在区内跟底，外层消息流不跟着涨。 */
    var thoughtScroller: ThoughtScrollView? = null
    /** 历史工具行的延迟详情构建：点开这一行才跑，折叠组展开时不建卡片。 */
    var lazyDetail: (() -> Unit)? = null
    var detailBuilt: Boolean = false
    /** 标题后的主题色呼吸点：这一行还在流式进行中，收束后停止呼吸。 */
    var pulse: Glyphs.Pulse? = null
    /** 正文行：没有图标/标签/时长，永远可见，不参与折叠。 */
    var isBody: Boolean = false
  }

  /** 一轮：活动行区 + 正文 + 进行中一行。历史折叠由 contentBox 内的折叠组负责，轮级不再有页眉。 */
  internal class Turn(
    val id: String,
    private val activity: Activity,
    private val palette: Theme.Palette,
    private val gapMd: Float,
  ) {
    val block = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    val rowsBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    /** 实时正文容器：正文段/表格由 Markdown.renderInto 填充，表格出真 TableLayout。 */
    val answerBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    /** 历史回放：按原始事件顺序交错放正文段与工具组，替代 answerBox+rowsBox 的分离堆叠。 */
    val contentBox = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    val liveRow = LinearLayout(activity)
    val liveText: TextView
    /** 「暂未响应」提示标签，与网页版一致；超时后才出现。 */
    val liveTag: TextView
    val rows = mutableListOf<Row>()
    var processDetail: LinearLayout? = null
    var processLabel: TextView? = null
    var thoughtRow: Row? = null
    var toolRow: Row? = null
    /** 同一轮可有几个工具调用：按 chunk.id（= tool/call.callId）分行，结果按同一 callId 回填。 */
    val toolRows = LinkedHashMap<String, Row>()

    /**
     * 一轮的纯状态（脏标记、文本、工具映射、游标等）。委托转发保留原有 `turn.xxx` 调用点，
     * 状态本身无 View 引用，可独立读写。见 [ChatTurnState]。
     */
    private val stateHolder = ChatTurnState()
    /** 纯状态视图，供 ChatRenderState 写入；View 字段不在此列。 */
    val state: ChatTurnState get() = stateHolder
    var thoughtCount by stateHolder::thoughtCount
    var toolCount by stateHolder::toolCount
    var historyMode by stateHolder::historyMode
    val thoughtText get() = stateHolder.thoughtText
    val answerText get() = stateHolder.answerText
    val toolArgs get() = stateHolder.toolArgs
    val toolArgsById get() = stateHolder.toolArgsById
    val toolNamesById get() = stateHolder.toolNamesById
    val toolDone get() = stateHolder.toolDone
    var thoughtFromChunks by stateHolder::thoughtFromChunks
    var answerFromChunks by stateHolder::answerFromChunks
    var answerDirty by stateHolder::answerDirty
    var thoughtDirty by stateHolder::thoughtDirty
    var toolDirty by stateHolder::toolDirty
    var thoughtRenderedLen by stateHolder::thoughtRenderedLen
    var currentToolName by stateHolder::currentToolName
    var lastUsage by stateHolder::lastUsage
    var startedAt by stateHolder::startedAt

    init {
      // 轮次间距只在 newTurn 的 topMargin 留一层，这里不再 padding，避免叠加。
      block.setPadding(0, 0, 0, 0)
      answerBox.visibility = View.GONE
      val pulse = Glyphs.Pulse(activity, palette.pulse, 6f, true)
      liveText = Theme.text(activity, 12.5f, palette.muted).apply { text = "" }
      liveRow.apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        visibility = View.GONE
        addView(pulse, LinearLayout.LayoutParams(Theme.dp(activity, 6f), Theme.dp(activity, 6f)))
        addView(liveText, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { marginStart = Theme.dp(activity, 6f) })
        liveTag = Theme.text(activity, 10f, palette.clayText).apply { visibility = View.GONE }
        // 「暂未响应」标签已按需求去掉，不再 addView，也永不显示。

      }
      // live 态用 answerBox + rowsBox；历史回放用 contentBox 按事件顺序交错渲染。
      // 正文段自带一份 12dp：turn.block 不设边距，这里承担轮次到正文的间距。
      block.addView(answerBox, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, gapMd) })
      // 正文与工具行之间留 12dp，与历史路径一致（工具行之间仍为 0）。
      block.addView(rowsBox, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, gapMd) })
      contentBox.visibility = View.GONE
      block.addView(contentBox, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ))
      block.addView(liveRow, LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(activity, 4f) })
    }
  }
