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
) {
  /** 实时正文：renderInto 出真表格；渲染前清空容器，避免流式追加重复。 */
  fun renderAnswer(box: LinearLayout, answerText: String) {
    box.removeAllViews()
    Markdown.renderInto(activity, palette, box, answerText.trimStart(), thinking = false)
    box.visibility = View.VISIBLE
  }

  /**
   * 思考正文：只渲染这一拍新增的字符。整段重解析既费主线程，又会让 TextView 高度跳变。
   * 思考本身是 markdown，行内码与围栏代码块按等宽 + 底色呈现。
   */
  fun renderThought(body: TextView?, prev: TextView, full: String, renderedLen: Int): Int {
    if (body == null) return renderedLen
    if (full.length > renderedLen) {
      val delta = full.substring(renderedLen)
      val appended = SpannableStringBuilder(body.text ?: "")
      appended.append(Markdown.render(activity, palette, delta))
      body.text = appended
      return full.length
    }
    return renderedLen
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
      if (row.card == null) row.ioIn?.text = renderToolInput(name, args)
      row.prev.text = toolPreview(name, args)
    }
  }
}
