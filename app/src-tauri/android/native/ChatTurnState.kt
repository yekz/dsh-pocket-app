package com.yekz.dshpocket.native

import org.json.JSONObject

/**
 * 一轮会话的纯状态（无 View 引用）。
 *
 * 原为 [Turn] 的字段。Turn 现在只持有 View 层级（block/rowsBox/answerBox/…）与
 * 含 Row 的集合，流式状态、脏标记、工具映射、渲染游标都放在这里。
 * 这样取数/判定逻辑可以只依赖本类，不必碰 View 树。
 *
 * 时序字段不可随意改语义：
 * - [thoughtRenderedLen] 是每拍增量渲染的游标，回退会整段重解析、前进会漏字。
 * - 三个 dirty 标记由帧处理器置位、flushLiveTurn 消费，漏清会重复渲染。
 */
internal class ChatTurnState {
  var thoughtCount = 0
  var toolCount = 0
  /** true=历史回放（用 contentBox 交错渲染）；false=实时流（用 answerBox/rowsBox）。 */
  var historyMode = false
  val thoughtText = StringBuilder()
  val answerText = StringBuilder()
  val toolArgs = StringBuilder()
  /** 同一轮可有几个工具调用：按 chunk.id（= tool/call.callId）分行，结果按同一 callId 回填。 */
  val toolArgsById = LinkedHashMap<String, StringBuilder>()
  val toolNamesById = LinkedHashMap<String, String>()
  val toolDone = HashSet<String>()
  var thoughtFromChunks = false
  var answerFromChunks = false
  /** 脏标记：帧只置标记，渲染交给合并落盘，避免每帧解析整段 Markdown。 */
  var answerDirty = false
  var thoughtDirty = false
  var toolDirty = false
  /** 实时思考已渲染的字符数：每拍只渲染新增的那一段，不再整段重解析。 */
  var thoughtRenderedLen = 0
  var currentToolName = ""
  var lastUsage: JSONObject? = null
  var startedAt = System.currentTimeMillis()
}
