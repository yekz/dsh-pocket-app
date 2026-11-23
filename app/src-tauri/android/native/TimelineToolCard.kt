package com.yekz.dshpocket.native

import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/** 时间线工具调用卡里的一行任务：状态与优先级照抄工具数据，展示层只做翻译。 */
internal data class TimelineToolTask(
  val title: String,
  val status: String,
  val priority: String,
  val note: String,
)

/** 一次时间线工具调用能画成卡的最小读数。没有任务也没有标题时 [hasData] 为 false。 */
internal data class TimelineToolCardData(
  val heading: String,
  val summary: String,
  val tasks: List<TimelineToolTask>,
  val hasData: Boolean,
)

/**
 * 时间线工具调用的卡片数据解析（纯函数，无 View）。
 *
 * 聊天里的工具行原本只画原始 JSON。任务树相关的工具调用用浮窗「任务 / 子代理」卡的版式
 * 画出来：从调用参数与结果里取任务行，按状态上色，优先级 P0/P1 单独标出。
 *
 * 结果形状可能来自三处，按优先级取：结果的 `view.trees`、结果的 `tasks`、参数的 `tasks`。
 * 历史回放里调用块与结果块是两条事件，参数与结果分别到达，所以两边都要看。
 */
internal object TimelineToolCard {

  private val TOOLS = setOf(
    "timeline_tree", "timeline_tasks", "timeline_pull", "timeline_read", "timeline_reply",
  )

  fun isTimelineTool(name: String): Boolean = name.lowercase(Locale.ROOT) in TOOLS

  fun parse(args: String, output: String): TimelineToolCardData {
    val argObj = objOf(args)
    val outObj = objOf(output)
    val view = outObj?.optJSONObject("view")
    val activeId = str(view, "activeTreeId")

    var tasks = tasksOf(view?.optJSONArray("trees"), activeId)
    if (tasks.isEmpty()) tasks = tasksOf(outObj?.optJSONArray("tasks"), activeId)
    if (tasks.isEmpty()) tasks = tasksOf(argObj?.optJSONArray("tasks"), activeId)

    val treeId = str(argObj, "tree").ifEmpty { str(argObj, "treeId") }.ifEmpty { activeId }
    val heading = str(argObj, "title").ifEmpty { str(argObj, "treeTitle") }
      .ifEmpty { activeTreeTitle(view, activeId) }
      .ifEmpty { treeId }
    val summary = buildString {
      if (tasks.isNotEmpty()) append("${tasks.size} 条任务")
      if (treeId.isNotEmpty()) append(if (isNotEmpty()) " · " else "").append(treeId)
    }
    return TimelineToolCardData(heading, summary, tasks, tasks.isNotEmpty() || heading.isNotEmpty())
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

  private fun tasksOf(trees: JSONArray?, activeId: String): List<TimelineToolTask> {
    if (trees == null) return emptyList()
    val out = ArrayList<TimelineToolTask>()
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

  private fun taskOf(o: JSONObject): TimelineToolTask {
    val title = str(o, "title").ifEmpty { str(o, "id") }
    val note = str(o, "details").ifEmpty { str(o, "note") }.let {
      if (it.length > 80) it.take(79) + "…" else it
    }
    return TimelineToolTask(
      title = title,
      status = str(o, "status").ifEmpty { "pending" },
      priority = str(o, "priority"),
      note = note,
    )
  }

  /** JSON 里的 null 经 optString 会变成字符串 "null"，统一当空看。 */
  private fun str(o: JSONObject?, key: String): String {
    val value = o?.optString(key, "") ?: return ""
    return if (value == "null" || value == "NULL") "" else value
  }

  /** 工具输出可能带前后说明文字，取第一段花括号包住的 JSON 再试。 */
  private fun objOf(text: String): JSONObject? {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return null
    try {
      return JSONObject(trimmed)
    } catch (_: Exception) {
      val from = trimmed.indexOf('{')
      val to = trimmed.lastIndexOf('}')
      if (from < 0 || to <= from) return null
      return try {
        JSONObject(trimmed.substring(from, to + 1))
      } catch (_: Exception) {
        null
      }
    }
  }
}
