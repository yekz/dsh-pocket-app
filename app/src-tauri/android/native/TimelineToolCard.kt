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

/** 一次时间线工具调用能画成卡的最小读数。 */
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
 * 真机实测的形状不止一种：更新任务树把 `tasks` 放在调用参数里，结果只有 `tree` 与
 * `progress`；创建任务树把 `title` 放在参数里；历史回放里调用块与结果块分两次到达。
 * 所以两边都解析，且 JSON 对象、数组、带前后说明的文字都要能读。
 */
internal object TimelineToolCard {

  private val TOOLS = setOf(
    "timeline_tree", "timeline_tasks", "timeline_pull", "timeline_read", "timeline_reply",
  )

  fun isTimelineTool(name: String): Boolean = name.lowercase(Locale.ROOT) in TOOLS

  fun parse(args: String, output: String, fallbackTitle: String): TimelineToolCardData {
    val tasks = LinkedHashMap<String, TimelineToolTask>()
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
      .ifEmpty { activeTreeTitle(view, activeId) }
      .ifEmpty { treeId }.ifEmpty { fallbackTitle }
    val done = tasks.values.count { it.status == "done" || it.status == "completed" }
    val summary = buildString {
      if (tasks.isNotEmpty()) append("${done}/${tasks.size}")
      if (treeId.isNotEmpty()) append(if (isNotEmpty()) " · " else "").append(treeId)
      if (isEmpty()) append("工具调用")
    }
    // 命中工具名就画卡：即使形状认不出，也比把原始 JSON 摊在聊天里可读。
    return TimelineToolCardData(heading, summary, tasks.values.toList(), true)
  }

  private fun addTasks(target: LinkedHashMap<String, TimelineToolTask>, rows: List<TimelineToolTask>) {
    for (task in rows) {
      val key = task.title.ifEmpty { task.status }
      if (key.isNotEmpty()) target.putIfAbsent(key, task)
    }
  }

  private fun tasksFromArray(text: String): List<TimelineToolTask> {
    val arr = arrayOf(text) ?: return emptyList()
    val out = ArrayList<TimelineToolTask>()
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
    val note = str(o, "details").ifEmpty { str(o, "description") }.ifEmpty { str(o, "note") }.let {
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
