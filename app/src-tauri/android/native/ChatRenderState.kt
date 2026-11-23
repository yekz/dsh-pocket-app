package com.yekz.dshpocket.native

/**
 * 聊天页帧状态的写入层（无 View 依赖）。
 *
 * 帧处理器（appendAnswer / appendThought / refreshTool / handleChunkData）原来既写
 * [ChatTurnState] 又建 View。这里收拢「纯状态变更 + 脏标记」部分，View 副作用
 * （建 Row、显隐、调度）留在 NativeChatView，由调用方按返回的脏标记决定。
 *
 * 时序约定（逐字保留原语义）：
 * - 追加文本只置脏标记，不渲染；渲染由 flush 合并。
 * - 工具参数按 callId 累积；结果按 callId 回填（pickResultKey 的到达顺序判据不变）。
 * - thoughtRenderedLen 由渲染器更新，这里只提供读写，不自行推进。
 */
internal object ChatRenderState {
  /** 思考文本追加 + 置脏。返回 true 表示需要 View 确保思考行存在。 */
  fun appendThought(state: ChatTurnState, text: String): Boolean {
    state.thoughtText.append(text)
    state.thoughtDirty = true
    return true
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
  fun pickResultKey(state: ChatTurnState, keys: Collection<String>): String {
    val key = keys.firstOrNull { !state.toolDone.contains(it) }
      ?: keys.lastOrNull()
      ?: ""
    if (key.isNotEmpty()) state.toolDone.add(key)
    return key
  }

  /** 流式文本标记：收到 text-delta 后置 answerFromChunks，抑制 assistant/message 的摘要重复。 */
  fun markAnswerFromChunks(state: ChatTurnState) {
    state.answerFromChunks = true
  }

  /** 流式思考标记。 */
  fun markThoughtFromChunks(state: ChatTurnState) {
    state.thoughtFromChunks = true
  }

  /** 计数：思考或工具行。 */
  fun bumpThoughtCount(state: ChatTurnState) { state.thoughtCount += 1 }
  fun bumpToolCount(state: ChatTurnState) { state.toolCount += 1 }
}
