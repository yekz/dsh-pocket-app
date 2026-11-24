package com.yekz.dshpocket.native

import android.app.Activity
import android.text.SpannableStringBuilder
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 一轮会话的渲染执行器：把 [ChatTurnState] 的脏状态落到 View 上。
 *
 * 原为 NativeChatView.flushLiveTurn 里的渲染动作。现在职责分开：
 * - View 的 flushLiveTurn 判定哪些字段脏、清标记、准备数据；
 * - 这里只做「给定数据 → 改 View」，不读会话状态、不做判定。
 * 这样渲染可以单独替换（比如换流式策略），不影响帧状态的判定。
 */
internal class ChatTurnRenderer(
  private val activity: Activity,
  private val palette: Theme.Palette,
  private val format: (String) -> String,
  private val renderToolInput: (String, String) -> CharSequence,
  private val toolPreview: (String, String) -> String,
  private val onLink: (String) -> Unit,
) {
  /** 实时正文：renderInto 出真表格；渲染前清空容器，避免流式追加重复。 */
  fun renderAnswer(box: LinearLayout, answerText: String, window: StepWindow? = null) {
    box.removeAllViews()
    Markdown.renderInto(activity, palette, box, answerText.trimStart(), thinking = false, onLink = onLink)
    box.visibility = View.VISIBLE
    // 流式期间套两行步进窗口；轮次结束由 View 侧 release() 还原全文。
    window?.attach(box)
    window?.start()
  }

  /**
   * 思考正文：与回答共用 renderInto，块效果完全一致，只有 thinking 参数切换字号与颜色。
   * 没有块语法时只把新增文字追加到最后一个 TextView，避免每帧重建整段；
   * 出现块语法就整段重渲染，卡片 / 表格 / 横线才能跟得上。
   */
  fun renderThought(
    container: LinearLayout?,
    prev: TextView,
    full: String,
    renderedLen: Int,
    window: StepWindow? = null,
  ): Int {
    if (container == null) return renderedLen
    if (full.length <= renderedLen) return renderedLen
    val delta = full.substring(renderedLen)
    val last = if (container.childCount > 0) container.getChildAt(container.childCount - 1) else null
    if (Markdown.hasBlock(full) || last !is TextView) {
      container.removeAllViews()
      Markdown.renderInto(activity, palette, container, full, thinking = true, onLink = onLink)
    } else {
      val appended = SpannableStringBuilder(last.text ?: "")
      val appendStart = appended.length
      appended.append(Markdown.render(activity, palette, delta, onLink))
      Markdown.applyLineHeight(activity, appended, appendStart, thinking = true)
      last.text = appended
      Markdown.enableLinks(last)
    }
    // 思考逐字增长时套同一套两行窗口；block-end 收束由 View 侧 release()。
    window?.attach(container)
    window?.start()
    return full.length
  }

  /**
   * 工具卡刷新：每张卡按自己的 callId 更新。已有专用卡（card != null）的行跳过输入块，
   * 否则专用卡会被通用输入块盖住。折叠行显示语义摘要，不是原始 JSON 前 16 字符。
   */
  fun refreshToolRows(
    rows: Map<String, Row>,
    argsById: Map<String, StringBuilder>,
    namesById: Map<String, String>,
    currentToolName: String,
  ) {
    for ((callId, row) in rows) {
      val args = argsById[callId]?.toString() ?: ""
      val name = namesById[callId] ?: currentToolName
      if (row.card == null && row.timelineData == null) row.ioIn?.text = renderToolInput(name, args)
      row.prev.text = toolPreview(name, args)
      // 时间线卡的摘要由解析器给；每次流式刷新都别把「N 条任务」覆盖成原始 JSON。
      if (row.timelineData != null) row.prev.text = row.timelineData!!.summary.ifEmpty { row.label.text.toString() }
    }
  }
}
