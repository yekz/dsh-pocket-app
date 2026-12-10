package com.yekz.dshpocket.native

import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * 状态枚举翻中文：工具卡的唯一翻译源。
 * status 保留英文供颜色与进度判断，statusText 只给界面显示。
 * 未收录的枚举原样返回，避免翻译层吞掉新状态。
 */
internal fun statusLabel(status: String): String = when (status.lowercase(Locale.ROOT)) {
  "done", "completed", "complete" -> GeneratedStrings.t("已完成")
  "active", "in_progress", "working", "running" -> GeneratedStrings.t("进行中")
  "blocked" -> GeneratedStrings.t("受阻")
  "pending" -> GeneratedStrings.t("待办")
  else -> status
}

/** 错误摘要翻中文：常见宿主错误给短句，其余原样，不让英文堆栈铺满卡片。 */
internal fun toolErrorText(error: String): String {
  val raw = error.trim()
  if (raw.isEmpty()) return ""
  val text = when {
    raw.contains("invalid id", ignoreCase = true) || raw.contains("Invalid input", ignoreCase = true) -> GeneratedStrings.t("讨论 id 无效")
    raw.contains("timeout", ignoreCase = true) -> GeneratedStrings.t("调用超时")
    raw.contains("not found", ignoreCase = true) -> GeneratedStrings.t("目标不存在")
    else -> raw
  }
  return if (text.length > 80) text.take(79) + "…" else text
}

/**
 * 子代理名称统一中文：已知英文角色名与编号翻成中文，其余原样保留。
 * label 读不到时宿主回退成 id，这里把常见 id 也翻掉，避免浮窗与工具卡中英混排。
 */
internal fun agentLabel(raw: String): String {
  val name = raw.trim()
  if (name.isEmpty()) return GeneratedStrings.t("子代理")
  return when (name.lowercase(Locale.ROOT)) {
    "lead", "root", "root agent" -> GeneratedStrings.t("主代理")
    "agent-1", "agent1", "subagent-1" -> GeneratedStrings.t("子代理一")
    "agent-2", "agent2", "subagent-2" -> GeneratedStrings.t("子代理二")
    "agent-3", "agent3", "subagent-3" -> GeneratedStrings.t("子代理三")
    "agent-4", "agent4", "subagent-4" -> GeneratedStrings.t("子代理四")
    "reviewer", "checker", "verifier" -> GeneratedStrings.t("审查代理")
    "worker", "helper" -> GeneratedStrings.t("执行代理")
    else -> name
  }
}

/** 百分比文案：整任务数给整数，done=[x,y] 给一位小数，不虚构测量精度。 */
internal fun percentText(value: Float): String {
  val pct = value.coerceIn(0f, 100f)
  return if ((pct * 10f).toLong() % 10L == 0L) "%.0f%%".format(Locale.ROOT, pct)
  else "%.1f%%".format(Locale.ROOT, pct)
}

/**
 * 百分比文案：读 done=[x,y]，完成态满格，待办态零格。
 * 没有 done 读数就给「—」，不按状态猜一个数——分格条读的是同一份 done，
 * 文字若另编 50%，两处就会对不上。
 */
internal fun rowPercentOf(status: String, doneX: Int = 0, doneTotal: Int = 0): String {
  val fraction = when {
    status == "done" || status == "completed" || status == "complete" -> 1f
    doneTotal > 0 -> doneX.toFloat() / doneTotal.toFloat()
    status == "pending" -> 0f
    else -> return "—"
  }
  return percentText(fraction * 100f)
}

/** 时间线工具调用卡里的一行任务：状态与优先级照抄工具数据，展示层只做翻译。 */
internal data class ToolCallRow(
  val title: String,
  val status: String,
  val priority: String,
  val note: String,
  /** `done=[已步,总步]`：浮窗卡的分格条按这个比例填充。 */
  val doneX: Int = 0,
  val doneTotal: Int = 0,
  /** 状态文案：默认取译文，所有构造点自动中文化。 */
  val statusText: String = statusLabel(status),
  /** 状态徽章：新版卡在标题右侧显示。 */
  val badgeText: String = statusLabel(status),
  /** 行百分比：新版卡在行尾显示，由 done 与状态算出。 */
  val rowPercent: String = rowPercentOf(status, doneX, doneTotal),
) {
  val isDone: Boolean get() = status == "done" || status == "completed" || status == "complete"
}

/** 整棵树的完成百分比：按完成任务数算，只作拿不到全树读数时的兜底。 */
internal fun progressPercent(tasks: List<ToolCallRow>): String {
  if (tasks.isEmpty()) return "0%"
  val done = tasks.count { it.isDone }
  return percentText(done * 100f / tasks.size)
}

/** 卡头整体进度：与网页端 formatProgress 同口径，两位小数，未满的树封顶 99.99%。 */
internal fun formatOverallProgress(value: Double): String {
  val ratio = value.coerceIn(0.0, 1.0)
  val pct = ratio * 100.0
  val shown = if (ratio < 1.0) minOf(pct, 99.99) else 100.0
  return "%.2f%%".format(Locale.ROOT, shown)
}

/** 工具卡类别：版式按类别分派，百分比与时间只属于任务树。 */
internal enum class ToolCardKind { TIMELINE, SUBAGENT, MESSAGE, GOAL, DELIVER, JOB, PTY, TREE_CREATE, ASK }

/** 一次进度更新的前后读数：旧值来自 App 侧缓存，不是工具数据。 */
internal data class ToolProgressDelta(
  val oldOverall: String,
  val newOverall: String,
  val oldRows: Map<String, String>,
  val lastAt: Long,
)

/** 一次工具调用能画成卡的最小读数。 */
internal data class ToolCallCardData(
  val heading: String,
  val summary: String,
  val tasks: List<ToolCallRow>,
  val hasData: Boolean,
  val kind: ToolCardKind = ToolCardKind.TIMELINE,
  val treeId: String = "",
  /** 全树更新后的整体进度；没有读数时为空，由渲染层按卡片任务行兜底。 */
  val overall: String = "",
  val progressDelta: ToolProgressDelta? = null,
  /** 终端类结果的会话 / 作业 id：折叠行与结果行都显示它。 */
  val target: String = "",
  /** 结果状态：done / active / blocked，空串表示结果没给状态。 */
  val status: String = "",
  /** 结果元信息行：`wait: xxx` 与「第 A-B 行，共 N 行」。 */
  val meta: List<String> = emptyList(),
  /** 结果正文：终端输出，已剥掉尾部元信息。 */
  val body: String = "",
  /** 正文画成等宽块：多行或长文本才用块，一句话的收尾提示用普通正文。 */
  val bodyCode: Boolean = false,
  /** 结果为失败：正文是错误文本，折叠行与结果行都转失败色。 */
  val failed: Boolean = false,
)

/** 交付文件的类型角标：取路径扩展名，没有扩展名就写 FILE。 */
internal fun fileExt(path: String): String {
  val name = path.substringAfterLast('/')
  val dot = name.lastIndexOf('.')
  if (dot <= 0 || dot == name.length - 1) return "FILE"
  return name.substring(dot + 1).uppercase(Locale.ROOT).take(5)
}

/**
 * 时间线工具调用的卡片数据解析（纯函数，无 View）。
 *
 * 聊天里的工具行原本只画原始 JSON。任务树相关的工具调用用浮窗「任务 / 子代理」卡的版式
 * 画出来：从调用参数与结果里取任务行，按状态上色，优先级 P0/P1 单独标出。
 *
 * 真机实测的形状不止一种：更新任务树把任务行放在调用参数里，结果带 `tree` 与整体进度；
 * 创建任务树把 `title` 放在参数里；历史回放里调用块与结果块分两次到达。
 * 所以两边都解析，且 JSON 对象、数组、带前后说明的文字都要能读。
 */
internal object ToolCallCard {

  private val TOOLS = setOf(
    "timeline_tree", "timeline_tasks", "timeline_pull", "timeline_read", "timeline_reply",
  )

  /** 子代理相关工具：与任务树工具共用同一张浮窗卡版式。 */
  private val SUBAGENT_TOOLS = setOf(
    "subagent", "subagent_fork", "omd_delegate", "list_agents",
    "wait_agent", "list_subagent_models",
  )

  /** 消息投递不是代理清单：网页端画成「发送消息 + 送达状态 + 消息正文」。 */
  private val MESSAGE_TOOLS = setOf("send_message")

  /** 提问工具在聊天里画成题目卡，两态由 tool/result 是否到达决定。 */
  private val ASK_TOOLS = setOf("ask_user_question")

  fun isTimelineTool(name: String): Boolean = name.lowercase(Locale.ROOT) in TOOLS

  private val GOAL_TOOLS = setOf("create_goal", "get_goal", "update_goal")
  private val DELIVER_TOOLS = setOf("present")
  private val JOB_TOOLS = setOf("job_list", "job_output", "job_kill")

  /**
   * 终端类工具：结果是一段终端文本，尾部带一行元信息。
   * job_output 尾标记是 `[status: completed, wait: inferred_idle]`，
   * terminal_read 是 `[lines: 450-475 of 503]`。job_list 回的是作业清单，仍走后台任务卡。
   */
  private val PTY_TOOLS = setOf(
    "job_output", "job_kill", "terminal_read", "terminal_open", "terminal_send", "terminal_close",
  )

  fun isPtyTool(name: String): Boolean = name.lowercase(Locale.ROOT) in PTY_TOOLS

  fun isJobTool(name: String): Boolean = name.lowercase(Locale.ROOT) in JOB_TOOLS

  fun isSubagentTool(name: String): Boolean = name.lowercase(Locale.ROOT) in SUBAGENT_TOOLS

  fun isMessageTool(name: String): Boolean = name.lowercase(Locale.ROOT) in MESSAGE_TOOLS

  fun isAskTool(name: String): Boolean = name.lowercase(Locale.ROOT) in ASK_TOOLS

  fun isGoalTool(name: String): Boolean = name.lowercase(Locale.ROOT) in GOAL_TOOLS

  fun isDeliverTool(name: String): Boolean = name.lowercase(Locale.ROOT) in DELIVER_TOOLS

  /**
   * 宿主没给整体进度时，按任务的 weight 与 done 复算根进度，口径与网页端 measureAll 一致。
   * 分组进度由子任务加权得出；叶子读 done=[已步,总步]，完成态记满格。
   */
  internal fun measureOverallProgress(tasks: JSONArray): Double {
    val children = HashMap<String?, MutableList<JSONObject>>()
    for (i in 0 until tasks.length()) {
      val task = tasks.optJSONObject(i) ?: continue
      if (str(task, "status") == "retired") continue
      val parent = str(task, "parent").ifEmpty { null }
      children.getOrPut(parent) { ArrayList() }.add(task)
    }
    fun leafProgress(task: JSONObject): Double {
      if (str(task, "status") in setOf("done", "completed", "complete")) return 1.0
      val done = task.optJSONArray("done") ?: return 0.0
      val total = done.optDouble(1, 0.0)
      return if (total > 0.0) (done.optDouble(0, 0.0) / total).coerceIn(0.0, 1.0) else 0.0
    }
    fun weightOf(task: JSONObject): Double {
      val weight = task.optDouble("weight", 1.0)
      return if (weight.isFinite() && weight > 0.0) weight else 1.0
    }
    fun groupProgress(rows: List<JSONObject>, visiting: MutableSet<String>): Double {
      val values = rows.map { row ->
        val id = str(row, "id")
        if (id.isEmpty() || !visiting.add(id)) leafProgress(row)
        else try {
          val kids = children[id]
          if (kids.isNullOrEmpty()) leafProgress(row) else groupProgress(kids, visiting)
        } finally {
          visiting.remove(id)
        }
      }
      val weights = rows.map { weightOf(it) }
      val largest = weights.maxOrNull() ?: 1.0
      val total = weights.sumOf { it / largest }
      if (values.all { it >= 1.0 }) return 1.0
      if (total <= 0.0) return 0.0
      val weighted = weights.indices.sumOf { values[it] * weights[it] / largest } / total
      return minOf(0.9999, weighted)
    }
    return groupProgress(children[null].orEmpty(), HashSet())
  }

  /**
   * 工具结果里的全树整体进度。优先读宿主给出的读数；缺字段时用结果里的任务树复算。
   * 两条路都没有时返回空串，交给调用方按卡片任务行兜底。
   */
  internal fun overallProgressOf(output: String): String {
    val root = objOf(output) ?: return ""
    val tree = root.optJSONObject("tree") ?: root
    val progress = tree.optJSONObject("progress")
    if (progress != null) {
      val value = progress.optDouble("progress", Double.NaN)
      if (value.isFinite()) return formatOverallProgress(value)
    }
    val direct = root.optDouble("progress", Double.NaN)
    if (direct.isFinite()) return formatOverallProgress(direct)
    val tasks = tree.optJSONArray("tasks") ?: return ""
    if (tasks.length() == 0) return ""
    return formatOverallProgress(measureOverallProgress(tasks))
  }

  fun parse(
    args: String,
    output: String,
    fallbackTitle: String,
    subagent: Boolean = false,
    goal: Boolean = false,
    deliver: Boolean = false,
    createTree: Boolean = false,
    job: Boolean = false,
    message: Boolean = false,
    pty: Boolean = false,
  ): ToolCallCardData {
    if (pty) return parsePty(args, output, fallbackTitle)
    if (subagent) return parseSubagent(args, output, fallbackTitle)
    if (message) return parseMessage(args, output, fallbackTitle)
    if (goal) return parseGoal(args, output, fallbackTitle)
    if (deliver) return parseDeliver(args, output, fallbackTitle)
    if (job) return parseJobs(args, output, fallbackTitle)
    // 创建树的结果会列出会话里所有树；这张卡只画刚建的这一棵，不把别的树混进来。
    val parsed = parseTimeline(args, if (createTree) "" else output, fallbackTitle)
    if (!createTree) return parsed
    // 新建树只有标题，没有任务行、完成率与调用时刻。单独一类，交给自己的卡壳画。
    return parsed.copy(tasks = emptyList(), summary = GeneratedStrings.t("任务树"), kind = ToolCardKind.TREE_CREATE)
  }

  /**
   * 消息投递：代理名与消息正文来自调用参数，结果决定送达状态。
   * 与子代理清单分开画，消息全文不塞进代理行的小字里。
   */
  private fun parseMessage(args: String, output: String, fallbackTitle: String): ToolCallCardData {
    val argObj = objOf(args)
    val outObj = objOf(output)
    val agent = str(argObj, "agent").ifEmpty { str(argObj, "to") }
      .ifEmpty { str(argObj, "agentName") }.ifEmpty { str(outObj, "agent") }
    val message = str(argObj, "message").ifEmpty { str(argObj, "text") }
      .ifEmpty { str(outObj, "message") }
    val result = output.trim().lineSequence().firstOrNull { it.isNotBlank() }.orEmpty()
    val failed = result.contains(GeneratedStrings.t("失败")) || result.contains("error", ignoreCase = true) ||
      result.contains("failed", ignoreCase = true)
    val statusText = when {
      result.isEmpty() -> GeneratedStrings.t("消息发送中")
      failed -> GeneratedStrings.t("消息未送达")
      result.length <= 16 -> result
      else -> GeneratedStrings.t("消息已送达")
    }
    val status = when (statusText) {
      GeneratedStrings.t("消息发送中") -> "active"
      GeneratedStrings.t("消息未送达") -> "pending"
      else -> "done"
    }
    val row = ToolCallRow(
      title = agentLabel(agent.ifEmpty { GeneratedStrings.t("子代理") }),
      status = status,
      priority = "",
      note = message,
      statusText = statusText,
      badgeText = statusText,
    )
    val summary = if (agent.isEmpty()) "" else "· $agent"
    return ToolCallCardData(fallbackTitle, summary, listOf(row), true, ToolCardKind.MESSAGE)
  }

  /**
   * 提问工具：questions 是题目，answers 是用户选择。
   * 结果没到按参数画题目并标「待回答」；结果到了按 id 对齐，把 selected 写进题目并标「已回答」。
   * 参数还没流完整时取不到题目，hasData 为假，调用方继续画通用 IO 卡，不画半截卡。
   */
  internal fun parseAsk(args: String, output: String, fallbackTitle: String): ToolCallCardData {
    val argObj = objOf(args)
    val outObj = objOf(output)
    val questions = argObj?.optJSONArray("questions") ?: outObj?.optJSONArray("questions") ?: JSONArray()
    val answerArr = outObj?.optJSONArray("answers") ?: argObj?.optJSONArray("answers") ?: JSONArray()
    val selectedById = LinkedHashMap<String, String>()
    for (i in 0 until answerArr.length()) {
      val answer = answerArr.optJSONObject(i) ?: continue
      val id = str(answer, "id")
      val values = ArrayList<String>()
      val choices = answer.optJSONArray("selected")
      if (choices == null) {
        // org.json 的 optString 对数组会返回它的字面量。只有标量才当单值，
        // 否则数组元素和 ["..."] 会被当成两项画出来。
        val single = str(answer, "selected")
        if (single.isNotEmpty() && !single.startsWith("[")) values.add(single)
      } else {
        for (j in 0 until choices.length()) {
          val value = choices.optString(j, "")
          if (value.isNotEmpty() && value != "null") values.add(value)
        }
      }
      if (id.isNotEmpty()) selectedById[id] = values.distinct().joinToString("、")
    }
    val answered = answerArr.length() > 0
    val rows = ArrayList<ToolCallRow>()
    for (i in 0 until questions.length()) {
      val q = questions.optJSONObject(i) ?: continue
      val title = str(q, "question").ifEmpty { str(q, "header") }.ifEmpty { fallbackTitle }
      val selected = selectedById[str(q, "id")].orEmpty()
      val statusText = if (answered) GeneratedStrings.t("已回答") else GeneratedStrings.t("待回答")
      rows.add(ToolCallRow(
        title = title,
        status = if (answered) "done" else "pending",
        priority = "",
        note = when {
          !answered -> GeneratedStrings.t("等待你的答复")
          selected.isEmpty() -> statusText
          else -> GeneratedStrings.t("已选：{selected}", mapOf("selected" to selected))
        },
        statusText = statusText,
        badgeText = statusText,
      ))
    }
    if (rows.isEmpty()) return ToolCallCardData(fallbackTitle, "", emptyList(), false, ToolCardKind.ASK)
    // 状态只在题目行画一次。卡头再写一遍会变成两处「已回答」。
    return ToolCallCardData(fallbackTitle, "", rows, true, ToolCardKind.ASK)
  }

  /** 交付文件：files[] 里每个文件一行，路径作标题、说明作小字。 */
  private fun parseDeliver(args: String, output: String, fallbackTitle: String): ToolCallCardData {
    val argObj = objOf(args)
    val outObj = objOf(output)
    val rows = LinkedHashMap<String, ToolCallRow>()
    for (source in listOf(argObj, outObj)) {
      val files = source?.optJSONArray("files") ?: continue
      for (i in 0 until files.length()) {
        val file = files.optJSONObject(i) ?: continue
        val path = str(file, "path")
        val note = str(file, "description").ifEmpty { str(file, "url") }
        rows.putIfAbsent(path, ToolCallRow(path.ifEmpty { GeneratedStrings.t("文件") }, "done", "", note))
      }
    }
    val list = rows.values.toList()
    return ToolCallCardData(
      fallbackTitle,
      if (list.isEmpty()) GeneratedStrings.t("工具调用") else GeneratedStrings.t("{count} 份", mapOf("count" to list.size.toString())),
      list,
      true,
      ToolCardKind.DELIVER,
    )
  }

  /** 目标工具：目标正文作行标题，动作与阶段作小字，完成/暂停映射状态点。 */
  private fun parseGoal(args: String, output: String, fallbackTitle: String): ToolCallCardData {
    val outObj = objOf(output)
    val argObj = objOf(args)
    val goalObj = outObj?.optJSONObject("goal") ?: outObj
    val source = if (goalObj != null && goalObj.length() > 0) goalObj else argObj
    val objective = str(source, "objective").ifEmpty { str(argObj, "objective") }
    val phase = str(source, "phase").ifEmpty { str(argObj, "phase") }
      .ifEmpty { str(argObj, "action") }
    val status = when {
      phase.contains("complete") || phase.contains("done") -> "done"
      phase.contains("active") || phase.contains("resume") || phase.contains("edit") -> "active"
      else -> "pending"
    }
    val note = buildString {
      if (phase.isNotEmpty()) append(statusLabel(phase))
      val id = str(source, "id").ifEmpty { str(argObj, "goal_id") }
      if (id.isNotEmpty()) {
        val short = if (id.length > 8) id.take(8) + "…" else id
        append(if (isNotEmpty()) " · " else "").append(short)
      }
    }.let { if (it.length > 80) it.take(79) + "…" else it }
    val title = objective.ifEmpty { fallbackTitle }
    val row = ToolCallRow(title, status, "", note)
    return ToolCallCardData(fallbackTitle,
      if (phase.isEmpty()) GeneratedStrings.t("目标") else statusLabel(phase), listOf(row), true, ToolCardKind.GOAL)
  }

  /**
   * 终端类结果：正文是终端输出，末行带一行方括号元信息。
   * 元信息只在「贴着末尾、且整段都是 key: value」时才算尾标记，正文里的方括号不动。
   * 失败结果的正文以 `Error:` 开头，没有尾标记。
   */
  private fun parsePty(args: String, output: String, fallbackTitle: String): ToolCallCardData {
    val argObj = objOf(args)
    val raw = output.trim()
    var body = raw
    val marks = ArrayList<String>()
    while (body.endsWith("]")) {
      val open = body.lastIndexOf('[')
      if (open <= 0 || body[open - 1] != '\n') break
      val inner = body.substring(open + 1, body.length - 1)
      if (!isMetaSegment(inner)) break
      marks.add(0, inner)
      body = body.substring(0, open).trimEnd()
    }

    var status = ""
    val meta = ArrayList<String>()
    for (mark in marks) {
      for (part in mark.split(',').map { it.trim() }.filter { it.isNotEmpty() }) {
        val key = part.substringBefore(':').trim()
        val value = part.substringAfter(':').trim()
        when (key) {
          "status" -> status = when {
            value.startsWith("fail") || value.startsWith("error") -> "blocked"
            value.startsWith("run") || value.startsWith("activ") || value.startsWith("start") -> "active"
            else -> "done"
          }
          "wait" -> meta.add("wait: $value")
          "lines" -> meta.add(lineWindow(value))
          else -> meta.add("$key: $value")
        }
      }
    }

    val failed = body.startsWith("Error:")
    val target = str(argObj, "job_id").ifEmpty { str(argObj, "jobId") }
      .ifEmpty { str(argObj, "id") }.ifEmpty { str(argObj, "sessionId") }
      .ifEmpty { idFromText(raw) }
    val text = if (failed) "" else body
    val code = marks.isNotEmpty() || text.contains('\n') || text.length > 160
    return ToolCallCardData(
      heading = fallbackTitle,
      summary = if (failed) singleLine(body) else if (target.isEmpty()) GeneratedStrings.t("终端") else "· $target",
      tasks = emptyList(),
      hasData = true,
      kind = ToolCardKind.PTY,
      target = target,
      status = status,
      meta = meta,
      body = text,
      bodyCode = code,
      failed = failed,
    )
  }

  /** 尾标记判据：逗号分段，每段都是 `key: value`。 */
  private fun isMetaSegment(segment: String): Boolean {
    val parts = segment.split(',').map { it.trim() }.filter { it.isNotEmpty() }
    if (parts.isEmpty()) return false
    for (part in parts) {
      val colon = part.indexOf(':')
      if (colon <= 0 || colon + 1 >= part.length || part[colon + 1] != ' ') return false
      // 键里允许空格：作业结果是 `exit code: 0`，按单字段名判会漏掉整段尾标记。
      if (!part.substring(0, colon).all { it.isLetter() || it == '_' || it == ' ' }) return false
    }
    return true
  }

  /** 行窗口元信息：`450-475 of 503` 翻成「第 450-475 行，共 503 行」，读不懂就原样给。 */
  private fun lineWindow(value: String): String {
    val match = Regex("""^(\d+)-(\d+) of (\d+)$""").find(value.trim()) ?: return "lines: $value"
    val (from, to, total) = match.destructured
    return GeneratedStrings.t("第 {from}-{to} 行，共 {total} 行", mapOf("from" to from.toString(), "to" to to.toString(), "total" to total.toString()))
  }

  /** 参数里没有 id 时从结果首句取：`started background job pty-…`、`closed terminal session pty-1`。 */
  private fun idFromText(text: String): String =
    Regex("""\b(?:pty|job|bash|shell)-[A-Za-z0-9]{1,64}""").find(text)?.value ?: ""

  /** 折叠行只放一行：元信息与多行正文都压成单行，超出交给 TextView 省略。 */
  private fun singleLine(text: String): String =
    text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.joinToString(" ")

  /** 后台任务：jobs[] 里每个后台作业一行，作业名/命令作标题、状态与输出作小字。 */
  private fun parseJobs(args: String, output: String, fallbackTitle: String): ToolCallCardData {
    val rows = LinkedHashMap<String, ToolCallRow>()
    for (text in listOf(output, args)) {
      val obj = objOf(text) ?: continue
      for (key in arrayOf("jobs", "tasks", "rows", "items")) {
        val arr = obj.optJSONArray(key) ?: continue
        for (i in 0 until arr.length()) {
          val job = arr.optJSONObject(i) ?: continue
          val id = str(job, "id").ifEmpty { str(job, "jobId") }
          val title = str(job, "description").ifEmpty { str(job, "title") }
            .ifEmpty { str(job, "command") }.ifEmpty { id }.ifEmpty { fallbackTitle }
          val raw = str(job, "status").ifEmpty { str(job, "state") }
          val status = when {
            raw.contains("running") || raw.contains("active") -> "active"
            raw.contains("done") || raw.contains("complete") || raw.contains("finished") -> "done"
            else -> "pending"
          }
          val note = str(job, "kind").ifEmpty { raw }.ifEmpty { str(job, "output") }.let {
            if (it.length > 80) it.take(79) + "…" else it
          }
          rows.putIfAbsent(id.ifEmpty { title }, ToolCallRow(title, status, "", note))
        }
      }
      if (rows.isEmpty()) {
        val raw = str(obj, "status").ifEmpty { str(obj, "state") }
        val title = str(obj, "description").ifEmpty { str(obj, "title") }.ifEmpty { fallbackTitle }
        rows.putIfAbsent(title, ToolCallRow(title, raw, "", str(obj, "output")))
      }
    }
    if (rows.isEmpty()) {
      // job_output 回的是纯文本，不是 JSON：每行都是输出，末行是 [status: ...] 元信息。
      val lines = output.lineSequence().map { it.trimEnd() }.filter { it.isNotBlank() }.toList()
      val raw = lines.lastOrNull { it.startsWith("[status:") }
        ?.removePrefix("[status:")?.removeSuffix("]")?.trim().orEmpty()
      val body = lines.filterNot { it.startsWith("[status:") }
      if (body.isNotEmpty()) {
        val status = when {
          raw.contains("running") || raw.contains("active") -> "active"
          raw.contains("completed") || raw.contains("done") -> "done"
          else -> "pending"
        }
        val argObj = objOf(args)
        val id = str(argObj, "jobId").ifEmpty { str(argObj, "id") }.ifEmpty { str(argObj, "job_id") }
        val title = id.ifEmpty { fallbackTitle }
        rows.putIfAbsent(title, ToolCallRow(title, status, "", body.joinToString("\n")))
      }
    }
    val list = rows.values.toList()
    return ToolCallCardData(
      fallbackTitle,
      if (list.isEmpty()) GeneratedStrings.t("工具调用") else GeneratedStrings.t("{running} 在跑 · {count} 个", mapOf("running" to list.count { it.status == "active" }.toString(), "count" to list.size.toString())),
      list,
      true,
      ToolCardKind.JOB,
    )
  }

  /** 子代理工具：从参数/结果里取代理行，画成「名字 + 描述 + 状态」的任务卡行。 */
  private fun parseSubagent(args: String, output: String, fallbackTitle: String): ToolCallCardData {
    val rows = LinkedHashMap<String, ToolCallRow>()
    addTasks(rows, subagentRows(output))
    if (rows.isEmpty()) addTasks(rows, subagentRows(args))
    val list = rows.values.toList()
    val summary = if (list.isEmpty()) GeneratedStrings.t("工具调用")
      else GeneratedStrings.t("{running} 在跑 · {count} 位", mapOf("running" to list.count { it.status == "active" }.toString(), "count" to list.size.toString()))
    return ToolCallCardData(fallbackTitle, summary, list, true, ToolCardKind.SUBAGENT)
  }

  private fun subagentRows(text: String): List<ToolCallRow> {
    val out = ArrayList<ToolCallRow>()
    val obj = objOf(text)
    if (obj != null) {
      for (key in arrayOf("agents", "members", "subagents", "rows", "models", "tools", "tasks")) {
        val arr = obj.optJSONArray(key) ?: continue
        for (i in 0 until arr.length()) {
          val row = arr.optJSONObject(i) ?: continue
          out.add(subagentRow(row))
        }
      }
      if (out.isEmpty()) out.add(subagentRow(obj))
    }
    if (out.isEmpty()) {
      val arr = arrayOf(text)
      if (arr != null) {
        for (i in 0 until arr.length()) {
          val row = arr.optJSONObject(i) ?: continue
          out.add(subagentRow(row))
        }
      }
    }
    if (out.isEmpty()) {
      // 子代理清单工具回的是文本：每行形如 `lead [running] — root agent`。
      // 只取第一行会丢掉其余代理，按行拆开才和浮窗的子代理卡一样能看到全部。
      val agentLine = Regex("""^\s*(\S+)\s*\[([^\]]+)\]\s*[—–-]\s*(.*)$""")
      for (line in text.lineSequence()) {
        val match = agentLine.matchEntire(line) ?: continue
        val state = match.groupValues[2]
        val status = when {
          state.contains("running") || state.contains("active") || state.contains("working") -> "active"
          state.contains("done") || state.contains("complete") || state.contains("finished") -> "done"
          else -> "pending"
        }
        out.add(ToolCallRow(match.groupValues[1], status, "", match.groupValues[3]))
      }
    }
    if (out.isEmpty()) {
      val first = text.trim().lineSequence().firstOrNull { it.isNotBlank() }?.trim() ?: ""
      if (first.isNotEmpty()) out.add(ToolCallRow(first, "pending", "", ""))
    }
    return out
  }

  private fun subagentRow(o: JSONObject): ToolCallRow {
    val name = str(o, "name").ifEmpty { str(o, "model") }.ifEmpty { str(o, "id") }
    val title = name.ifEmpty { str(o, "description") }.ifEmpty { str(o, "prompt") }.let { agentLabel(it) }
    val detail = if (name.isNotEmpty()) str(o, "description") else str(o, "prompt")
    val note = detail.ifEmpty { str(o, "message") }.ifEmpty { str(o, "role") }
      .ifEmpty { str(o, "tier") }.ifEmpty { str(o, "status") }.let {
        if (it.length > 80) it.take(79) + "…" else it
      }
    val raw = str(o, "status").ifEmpty { str(o, "state") }
    val active = raw.contains("running") || raw.contains("active") || raw.contains("working") || o.optBoolean("running", false)
    val status = when {
      active -> "active"
      raw.contains("done") || raw.contains("complete") || raw.contains("finished") -> "done"
      else -> "pending"
    }
    return ToolCallRow(title, status, "", note)
  }

  private fun parseTimeline(args: String, output: String, fallbackTitle: String): ToolCallCardData {
    val tasks = LinkedHashMap<String, ToolCallRow>()
    val argObj = objOf(args)
    val outObj = objOf(output)
    val view = outObj?.optJSONObject("view")
    val activeId = str(view, "activeTreeId")

    // 结果优先：view.trees → 结果顶层 tasks → 参数 tasks。
    addTasks(tasks, tasksOf(view?.optJSONArray("trees"), activeId))
    if (tasks.isEmpty()) addTasks(tasks, tasksOf(outObj?.optJSONArray("tasks"), activeId))
    if (tasks.isEmpty()) addTasks(tasks, tasksOf(argObj?.optJSONArray("tasks"), activeId))
    // 有些宿主把调用参数包成数组：[{"tasks":[...]}, ...]，或整段就是任务数组。
    if (tasks.isEmpty()) addTasks(tasks, tasksFromArray(args))
    if (tasks.isEmpty()) addTasks(tasks, tasksFromArray(output))

    val treeId = str(argObj, "tree").ifEmpty { str(argObj, "treeId") }
      .ifEmpty { str(outObj, "tree") }.ifEmpty { activeId }
    val heading = str(argObj, "title").ifEmpty { str(argObj, "treeTitle") }
      .ifEmpty { activeTreeTitle(view, activeId.ifEmpty { treeId }) }
      .ifEmpty { fallbackTitle }
    val done = tasks.values.count { it.status == "done" || it.status == "completed" }
    val summary = buildString {
      if (tasks.isNotEmpty()) append("${done}/${tasks.size}")
      if (treeId.isNotEmpty()) append(if (isNotEmpty()) " · " else "").append(treeId)
      if (isEmpty()) append(GeneratedStrings.t("工具调用"))
    }
    // 命中工具名就画卡：即使形状认不出，也比把原始 JSON 摊在聊天里可读。
    return ToolCallCardData(heading, summary, tasks.values.toList(), true, ToolCardKind.TIMELINE, treeId,
      overall = overallProgressOf(output))
  }

  private fun addTasks(target: LinkedHashMap<String, ToolCallRow>, rows: List<ToolCallRow>) {
    for (task in rows) {
      val key = task.title.ifEmpty { task.status }
      if (key.isNotEmpty()) target.putIfAbsent(key, task)
    }
  }

  private fun tasksFromArray(text: String): List<ToolCallRow> {
    val arr = arrayOf(text) ?: return emptyList()
    val out = ArrayList<ToolCallRow>()
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      out.addAll(tasksOf(o.optJSONArray("tasks"), ""))
      if (o.has("title") || o.has("status")) out.add(taskOf(o))
    }
    return out
  }

  private fun activeTreeTitle(view: JSONObject?, activeId: String): String {
    val trees = view?.optJSONArray("trees") ?: return ""
    for (i in 0 until trees.length()) {
      val tree = trees.optJSONObject(i) ?: continue
      if (activeId.isNotEmpty() && str(tree, "id") != activeId) continue
      return str(tree, "title")
    }
    return ""
  }

  private fun tasksOf(trees: JSONArray?, activeId: String): List<ToolCallRow> {
    if (trees == null) return emptyList()
    val out = ArrayList<ToolCallRow>()
    for (i in 0 until trees.length()) {
      val tree = trees.optJSONObject(i) ?: continue
      if (activeId.isNotEmpty() && str(tree, "id") != activeId) continue
      val tasks = tree.optJSONArray("tasks") ?: continue
      for (j in 0 until tasks.length()) {
        val task = tasks.optJSONObject(j) ?: continue
        out.add(taskOf(task))
      }
      if (out.isNotEmpty()) break
    }
    return out
  }

  private fun taskOf(o: JSONObject): ToolCallRow {
    val title = str(o, "title").ifEmpty { str(o, "id") }
    val note = str(o, "details").ifEmpty { str(o, "description") }.ifEmpty { str(o, "note") }.let {
      if (it.length > 80) it.take(79) + "…" else it
    }
    val done = o.optJSONArray("done")
    return ToolCallRow(
      title = title,
      status = str(o, "status").ifEmpty { "pending" },
      priority = str(o, "priority"),
      note = note,
      doneX = if (done != null && done.length() >= 2) done.optInt(0, 0) else 0,
      doneTotal = if (done != null && done.length() >= 2) done.optInt(1, 0) else 0,
    )
  }

  /** JSON 里的 null 经 optString 会变成字符串 "null"，统一当空看。 */
  private fun str(o: JSONObject?, key: String): String {
    val value = o?.optString(key, "") ?: return ""
    return if (value == "null" || value == "NULL") "" else value
  }

  private fun objOf(text: String): JSONObject? {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return null
    try {
      return JSONObject(trimmed)
    } catch (_: Exception) { }
    // 输出常带前后说明文字或包着多个 JSON 段：取第一段花括号包住的对象。
    for (candidate in balanced(trimmed, '{', '}')) {
      try {
        val obj = JSONObject(candidate)
        if (obj.length() > 0) return obj
      } catch (_: Exception) { }
    }
    return null
  }

  private fun arrayOf(text: String): JSONArray? {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return null
    try {
      return JSONArray(trimmed)
    } catch (_: Exception) { }
    // 形如 "说明... [{...}, {...}] 尾巴"：从第一个 [ 起取平衡段。
    for (candidate in balanced(trimmed, '[', ']')) {
      try {
        val arr = JSONArray(candidate)
        if (arr.length() > 0) return arr
      } catch (_: Exception) { }
    }
    return null
  }

  /** 按括号配平切出完整 JSON 段，字符串里的括号不算数。 */
  private fun balanced(text: String, open: Char, close: Char): List<String> {
    val out = ArrayList<String>()
    var depth = 0
    var start = -1
    var inString = false
    var escaped = false
    for (i in text.indices) {
      val c = text[i]
      if (inString) {
        if (escaped) escaped = false
        else if (c == '\\') escaped = true
        else if (c == '"') inString = false
        continue
      }
      when (c) {
        '"' -> inString = true
        open -> {
          if (depth == 0) start = i
          depth++
        }
        close -> {
          depth--
          if (depth == 0 && start >= 0) {
            out.add(text.substring(start, i + 1))
            start = -1
          }
          if (depth < 0) depth = 0
        }
      }
    }
    return out
  }
}
