package com.yekz.dshpocket.native

/**
 * 聊天页帧状态与轮次索引（无 View 引用）。
 *
 * 职责：① 帧状态的写入（appendAnswer/appendThought/… 只改 ChatTurnState 并置脏）；
 * ② 轮次身份（liveId + turnIds）——只存 id 与纯状态，不持有 Turn 的 View 容器。
 * View 侧持有 id → TurnView 映射，按 id 取 View 渲染。
 *
 * 时序约定（逐字保留原语义）：
 * - 追加文本只置脏标记，不渲染；渲染由 flush 合并。
 * - 工具参数按 callId 累积；结果按 callId 回填（pickResultKey 的到达顺序判据不变）。
 */
internal class ChatRenderState {
  /** 当前活动轮次 id；null 表示还没有轮次。 */
  var liveId: String? = null
    private set
  /** 本屏轮次 id 顺序（旧轮在前，新轮在后）。只存 id，不存 View。 */
  val turnIds = ArrayList<String>()

  /** 新建一轮：登记 id 并设为活动轮次。 */
  fun newTurn(id: String) {
    turnIds.add(id)
    liveId = id
  }

  /** 历史回放后设置活动轮次（可为 null）。 */
  fun setLiveId(id: String?) { liveId = id }

  /** 换会话/关页：清空所有轮次索引。 */
  fun clearTurns() {
    turnIds.clear()
    liveId = null
  }

  /** 是否还有活动轮次。 */
  fun hasLive(): Boolean = liveId != null

  /** 思考文本追加 + 置脏。 */
  fun appendThought(state: ChatTurnState, text: String) {
    state.thoughtText.append(text)
    state.thoughtDirty = true
  }

  /** 正文追加 + 置脏。 */
  fun appendAnswer(state: ChatTurnState, text: String) {
    state.answerText.append(text)
    state.answerDirty = true
  }

  /** 工具参数按 callId 追加 + 置脏。 */
  fun appendToolArgs(state: ChatTurnState, callId: String, delta: String) {
    state.toolArgsById.getOrPut(callId) { StringBuilder() }.append(delta)
    state.toolDirty = true
  }

  /** 记工具名（按 callId 与当前名两处），置脏。 */
  fun setToolName(state: ChatTurnState, callId: String, name: String) {
    state.currentToolName = name
    state.toolNamesById[callId] = name
    state.toolDirty = true
  }

  /** 只写当前工具名，不置脏（handleToolResult 的原语义）。 */
  fun setCurrentToolName(state: ChatTurnState, name: String) {
    state.currentToolName = name
  }

  /** 只置工具脏标记（refreshTool 的状态部分）。 */
  fun markToolDirty(state: ChatTurnState) {
    state.toolDirty = true
  }

  /**
   * 结果回填：按到达顺序选第一张未完成的结果行，标记完成，返回 callId。
   * keys 由 View 传入（toolRows 含 Row/View 引用，留在 View 侧），done 集合在 state 里。
   */
  /** 结果自带 callId 时精确标记完成，不靠到达顺序猜。 */
  fun markToolDone(state: ChatTurnState, callId: String) {
    if (callId.isNotEmpty()) state.toolDone.add(callId)
  }

  fun pickResultKey(state: ChatTurnState, keys: Collection<String>): String {
    val key = keys.firstOrNull { !state.toolDone.contains(it) }
      ?: keys.lastOrNull()
      ?: ""
    if (key.isNotEmpty()) state.toolDone.add(key)
    return key
  }

  /** 流式文本标记：收到 text-delta 后置 answerFromChunks，抑制 assistant/message 的摘要重复。 */
  fun markAnswerFromChunks(state: ChatTurnState) { state.answerFromChunks = true }

  /** 流式思考标记。 */
  fun markThoughtFromChunks(state: ChatTurnState) { state.thoughtFromChunks = true }

  /** 计数：思考或工具行。 */
  fun bumpThoughtCount(state: ChatTurnState) { state.thoughtCount += 1 }
  fun bumpToolCount(state: ChatTurnState) { state.toolCount += 1 }
}
