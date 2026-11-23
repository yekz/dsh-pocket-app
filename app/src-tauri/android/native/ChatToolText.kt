package com.yekz.dshpocket.native

import android.app.Activity
import android.text.SpannableString
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.widget.TextView
import java.util.Locale
import org.json.JSONObject

/**
 * 工具卡文本：工具名到中文标题、入参与输出高亮、diff 统计、摘要与归一化。
 * 原属 NativeChatView 的一组纯函数，只依赖 activity、主题色与纯渲染 object。
 * 壳保留同签名转发，方法体未改。
 */
internal class ChatToolText(
  private val activity: Activity,
  private val palette: Theme.Palette,
) {
  /**
   * 工具输入渲染：run_code 的 code 字段按 typescript 代码卡呈现，其余工具按 JSON 高亮。
   *
   * 代码卡顶部带一行 typescript 语言标签：设计稿里【代码】卡固定这个标签，
   * 标签用 muted 色退到背景，不抢代码本身。取不到 code 字段就退回 JSON 高亮，
   * 保证任何工具的入参都能看清结构。
   */
  fun renderToolInput(name: String, args: String): CharSequence {
    val raw = args.ifEmpty { "{}" }
    val n = name.lowercase(Locale.ROOT)
    if (n.contains("run_code")) {
      val code = CodeHighlight.extractCode(raw)
      if (code != null) {
        val out = SpannableStringBuilder()
        val labelStart = out.length
        out.append("typescript\n")
        // 语言标签用更亮的 ink2 + 半粗：muted 在代码卡底色上几乎不可辨。
        out.setSpan(ForegroundColorSpan(palette.ink2), labelStart, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(android.text.style.StyleSpan(android.graphics.Typeface.BOLD), labelStart, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.append(CodeHighlight.render(activity, palette, code, "typescript"))
        return out
      }
    }
    // 运行命令类：输入只显示 command 字段本身，不是整包 JSON。
    if (n.contains("bash") || n.contains("shell") || n.contains("terminal") || n.contains("exec")) {
      val cmd = try { JSONObject(raw).optString("command", "") } catch (e: Exception) { "" }
      if (cmd.isNotEmpty()) {
        return CodeHighlight.render(activity, palette, cmd, "bash")
      }
    }
    return JsonHighlight.render(activity, palette, raw)
  }

  /** 工具输出渲染：先判定是不是 JSON，是就按 JSON 高亮，否则保留原文。 */
  fun renderToolOutput(raw: String): CharSequence =
    JsonHighlight.renderAuto(activity, palette, raw)

  /** diff 渲染交给 DiffRender：unified hunk、行底色、+/- 标记与词级高亮都收在那里。 */
  fun renderDiff(diff: String): CharSequence = DiffRender.render(palette, diff)

  /** 历史时长只用事件自带时间戳，跟运行时钟无关，回放不会再清一色 0.0 s。 */
  fun historyDuration(start: Long, end: Long): String {
    val seconds = (end - start).coerceAtLeast(0L) / 1000.0
    return String.format(Locale.CHINA, "%.1f", seconds) + " s"
  }


  fun setDiff(tv: TextView, diff: String) {
    var add = 0
    var del = 0
    diff.lineSequence().forEach { line ->
      when {
        line.startsWith("+++") || line.startsWith("---") -> Unit
        line.startsWith("+") -> add += 1
        line.startsWith("-") -> del += 1
      }
    }
    // 没有真实增删（add=0 且 del=0）时不显示 +0 -0，让位给正常耗时。
    if (add == 0 && del == 0) return
    val text = "+" + add + "  -" + del
    val split = text.indexOf("  ")
    val span = SpannableString(text)
    span.setSpan(ForegroundColorSpan(palette.diffAdd), 0, split, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    span.setSpan(ForegroundColorSpan(palette.diffDel), split, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    tv.text = span
  }

  /**
   * 工具名 → 中文标题。完整名单来自 DSH 官方 tool-catalog.md（75 个工具），
   * 另保留旧版 cordis_* 等别名以兼容旧宿主。新工具未及时收录时走 humanizeToolName 兜底。
   */
  fun toolTitle(name: String): String = when (name) {
    "apply_patch" -> "编辑补丁"
    "ask_user_question" -> "提问"
    "bash" -> "运行命令"
    "cordis_define" -> "定义插件"
    "cordis_inspect" -> "检查运行时"
    "cordis_inspect_list" -> "检查提供方"
    "cordis_inspect_query" -> "查询运行时"
    "cordis_inspect_self" -> "检查插件"
    "cordis_run" -> "运行插件"
    "cordis_stop" -> "停止插件"
    "cordis_undefine" -> "取消定义插件"
    "create_goal" -> "创建目标"
    "edit" -> "编辑"
    "enter_worktree" -> "进入工作树"
    "exit_plan_mode" -> "退出计划"
    "exit_worktree" -> "退出工作树"
    "get_goal" -> "查看目标"
    "glob" -> "查找文件"
    "grep" -> "搜索文件内容"
    "interrupt_agent" -> "中断智能体"
    "job_kill" -> "取消后台任务"
    "job_list" -> "查看后台任务"
    "job_output" -> "读取任务输出"
    "list_agents" -> "列出子代理"
    "list_mcp_resource_templates" -> "列出 MCP 模板"
    "list_mcp_resources" -> "列出 MCP 资源"
    "list_session" -> "列出会话"
    "list_subagent_models" -> "查看可用模型"
    "list_workspace" -> "列出工作区"
    "load_workspace_dependencies" -> "加载工作区依赖"
    "lsp" -> "查询代码符号"
    "office_convert" -> "转换文档"
    "office_recalculate" -> "重算表格"
    "office_render" -> "渲染文档"
    "plugin_manager" -> "管理插件"
    "plugin_market" -> "插件市场"
    "present" -> "交付文件"
    "pwsh" -> "运行命令"
    "ralph" -> "循环工作流"
    "read" -> "读取"
    "read_image" -> "读取图片"
    "read_mcp_resource" -> "读取 MCP 资源"
    "run_code" -> "代码"
    "schedule_create" -> "创建自动化任务"
    "schedule_delete" -> "删除自动化任务"
    "schedule_edit" -> "编辑自动化任务"
    "schedule_list" -> "查看自动化任务"
    "schedule_update" -> "修改自动化任务"
    "schedule_view" -> "查看任务详情"
    "send_message" -> "发送消息"
    "session_event_read" -> "读取事件"
    "session_event_search" -> "搜索事件"
    "session_event_trace" -> "追踪事件"
    "session_search" -> "搜索会话"
    "session_trace" -> "追踪会话"
    "skill" -> "加载技能"
    "spawn_teammate" -> "创建队友"
    "stagehand_act" -> "浏览器操作"
    "stagehand_extract" -> "浏览器提取"
    "stagehand_navigate" -> "浏览器导航"
    "stagehand_observe" -> "浏览器观察"
    "stagehand_screenshot" -> "浏览器截图"
    "stagehand_tabs" -> "浏览器标签"
    "str_replace_editor" -> "文本替换编辑"
    "subagent" -> "创建子代理"
    "subagent_fork" -> "派生子代理"
    "subagent_oar" -> "子代理审查"
    "team_task_create" -> "创建团队任务"
    "team_task_get" -> "读取团队任务"
    "team_task_list" -> "列出团队任务"
    "team_task_update" -> "更新团队任务"
    "terminal_close" -> "关闭终端"
    "terminal_list" -> "列出终端"
    "terminal_open" -> "打开终端"
    "terminal_read" -> "读取终端"
    "terminal_send" -> "发送终端输入"
    "terminal_signal" -> "发送终端信号"
    "todo_write" -> "更新任务清单"
    "update_goal" -> "更新目标"
    "user_terminal_list" -> "列出用户终端"
    "user_terminal_read" -> "读取用户终端"
    "wait_agent" -> "等待消息"
    "web_fetch" -> "网页获取"
    "web_search" -> "网页搜索"
    "workflow" -> "运行工作流"
    "write" -> "写入"
    else -> humanizeToolName(name)
  }

  /** 未收录工具的兜底：按词根生成可读名，不再笼统显示「工具调用」。 */
  fun humanizeToolName(name: String): String {
    if (name.isEmpty()) return "工具调用"
    val parts = name.split('_')
    return parts.joinToString(" ") { it.replaceFirstChar { c -> c.uppercase() } }
  }

  /**
   * 折叠行右侧那句话：从参数 JSON 里取最能说明「这一步在干什么」的字段。
   *
   * 直接截 JSON 前 16 个字符只会露出 {"path":"… 这类噪声（宿主同样按语义字段取摘要）。
   * 取不到就退回整段压成一行再截断，宁可显示参数，也不留空行。
   */
  fun toolPreview(name: String, args: String): String {
    val trimmed = args.trim()
    if (trimmed.isEmpty()) return ""
    val obj = try {
      JSONObject(trimmed)
    } catch (err: Exception) {
      return oneLine(trimmed)
    }
    val n = name.lowercase(Locale.ROOT)
    val keys = when {
      n.contains("run_code") || n.contains("execute") || n.contains("shell") ||
        n.contains("bash") || n.contains("terminal") -> arrayOf("description", "command", "cmd")
      n.contains("read") || n.contains("cat") || n.contains("open") ->
        arrayOf("path", "file_path", "filePath", "url", "pattern")
      n.contains("search") || n.contains("grep") || n.contains("find") || n.contains("query") ->
        arrayOf("query", "pattern", "q", "keyword")
      n.contains("write") || n.contains("edit") || n.contains("patch") || n.contains("save") ->
        arrayOf("path", "file_path", "filePath", "description")
      n.contains("fetch") || n.contains("http") || n.contains("web") ->
        arrayOf("url", "query", "description")
      n.contains("agent") || n.contains("task") || n.contains("delegate") ->
        arrayOf("description", "prompt", "task")
      else -> arrayOf("description", "path", "query", "command", "name")
    }
    for (k in keys) {
      val v = obj.optString(k, "")
      if (v.isNotEmpty()) {
        // 路径类字段去掉当前工作目录前缀：只显示项目内的相对路径。
        val isPath = k == "path" || k == "file_path" || k == "filePath"
        return oneLine(if (isPath) relativePath(v) else v)
      }
    }
    return oneLine(trimmed)
  }

  /** 把绝对路径裁成相对路径：优先取 projects/<项目>/ 之后，其次取最后两段。 */
  fun relativePath(raw: String): String {
    val norm = raw.replace('\\', '/')
    val marker = "/projects/"
    val idx = norm.indexOf(marker)
    if (idx >= 0) {
      val after = norm.substring(idx + marker.length)
      val slash = after.indexOf('/')
      if (slash > 0) return after.substring(slash + 1)
    }
    val parts = norm.trim('/').split('/')
    return if (parts.size > 2) parts.takeLast(2).joinToString("/") else norm
  }

  /** JSONObject.optString 遇 JSON null 会返回字符串 "null"；归一是空串，避免把 null 画到界面上。 */
  fun jstr(o: JSONObject?, key: String, fallback: String = ""): String {
    if (o == null) return fallback
    val v = o.optString(key, fallback)
    return if (v == "null" || v == "NULL") fallback else v
  }

  /** 压成一行：去掉 JSON 结构噪声与多余空白，再截断。 */
  fun oneLine(raw: String): String {
    val flat = raw.replace('\n', ' ').replace('\r', ' ').replace(Regex("\\s+"), " ").trim()
    return if (flat.length > 60) flat.take(59) + "…" else flat
  }

  /** 与 lib/native/steps.mjs 的 normalizeStepKind 对齐；未知类型归工具。 */
  fun normalizeKind(kind: String): String = when (kind) {
    "reasoning", "thought", "thinking" -> "thought"
    "tool", "tool_call", "toolCall" -> "tool"
    "edit", "edit_file", "write" -> "edit"
    "read", "read_file" -> "read"
    "code" -> "code"
    "cmd" -> "cmd"
    else -> "tool"
  }

  /** 工具结果按名字补出编辑 / 读取 / 代码行；认不出仍是工具行。 */
  fun kindFromToolName(name: String): String {
    val n = name.lowercase(Locale.ROOT)
    return when {
      n.contains("edit") || n.contains("write") || n.contains("patch") || n.contains("save") -> "edit"
      n.contains("read") || n.contains("cat") || n.contains("open") -> "read"
      // 命令与代码分开：命令出 >_ 图标，run_code 出 # 图标（对齐截图）。
      n.contains("bash") || n.contains("shell") || n.contains("terminal") || n.contains("exec") || n.contains("pwsh") -> "cmd"
      n.contains("code") -> "code"
      else -> "tool"
    }
  }
}
