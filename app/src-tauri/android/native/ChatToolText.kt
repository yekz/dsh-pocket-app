package com.yekz.dshpocket.native

import android.app.Activity
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.text.SpannableString
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.ReplacementSpan
import android.view.View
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
  /** 代码卡顶部的语言 chip：带底色与描边的圆角胶囊，不再是一行裸文字。 */
  private class ChipSpan(
    private val label: String, private val bg: Int, private val border: Int,
    private val fg: Int, private val padPx: Int,
  ) : ReplacementSpan() {
    override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int =
      (paint.measureText(label) + padPx * 2).toInt()

    override fun draw(
      canvas: Canvas, text: CharSequence, start: Int, end: Int,
      x: Float, top: Int, y: Int, bottom: Int, paint: Paint,
    ) {
      val w = paint.measureText(label) + padPx * 2
      val rect = RectF(x, top.toFloat(), x + w, bottom.toFloat())
      val r = (bottom - top).toFloat() / 2f
      val oldColor = paint.color
      val oldStyle = paint.style
      val oldWidth = paint.strokeWidth
      val oldTypeface = paint.typeface
      paint.style = Paint.Style.FILL
      paint.color = bg
      canvas.drawRoundRect(rect, r, r, paint)
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = 1f
      paint.color = border
      canvas.drawRoundRect(rect, r, r, paint)
      paint.style = Paint.Style.FILL
      paint.color = fg
      paint.typeface = android.graphics.Typeface.DEFAULT_BOLD
      canvas.drawText(label, x + padPx, y.toFloat(), paint)
      paint.color = oldColor
      paint.style = oldStyle
      paint.strokeWidth = oldWidth
      paint.typeface = oldTypeface
    }
  }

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
        val chipStart = out.length
        out.append(' ')
        out.setSpan(
          ChipSpan("typescript", palette.inset, palette.lineStrong, palette.ink2, Theme.dp(activity, 6f)),
          chipStart, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
        )
        out.append("\n")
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

  /** 工具输出渲染：带终端转义序列的按终端上色，是 JSON 就按 JSON 高亮，否则保留原文。 */
  fun renderToolOutput(raw: String): CharSequence {
    if (AnsiText.hasEscape(raw)) return AnsiText.render(raw, Theme.isDark(activity), palette.ink2, palette.inset)
    return JsonHighlight.renderAuto(activity, palette, raw)
  }

  /** diff 渲染交给 DiffRender：unified hunk、行底色、+/- 标记与词级高亮都收在那里。 */
  fun renderDiff(diff: String): CharSequence = DiffRender.render(palette, diff)

  /** 历史时长只用事件自带时间戳，跟运行时钟无关，回放不会再清一色 0.0 s。 */
  fun historyDuration(start: Long, end: Long): String {
    val seconds = (end - start).coerceAtLeast(0L) / 1000.0
    // 不到 1 秒的耗时没有信息量：空串让行首不显示，也不占位。
    if (seconds < 1.0) return ""
    return String.format(Locale.CHINA, "%.1f", seconds) + " s"
  }


  /** 把增删数写入工具行独立计数列，文件名列仍可单独省略，右侧时间列留给耗时。 */
  fun setDiff(stat: TextView, diff: String) {
    var add = 0
    var del = 0
    diff.lineSequence().forEach { line ->
      when {
        line.startsWith("+++") || line.startsWith("---") -> Unit
        line.startsWith("+") -> add += 1
        line.startsWith("-") -> del += 1
      }
    }
    // 没有真实增删（add=0 且 del=0）时不显示 +0 -0，也不占列宽。
    if (add == 0 && del == 0) {
      stat.visibility = View.GONE
      return
    }
    stat.visibility = View.VISIBLE
    val marker = "+" + add + " -" + del
    val span = SpannableString(marker)
    span.setSpan(ForegroundColorSpan(palette.diffAdd), 0, 1 + add.toString().length,
      Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    val delStart = span.length - del.toString().length - 1
    span.setSpan(ForegroundColorSpan(palette.diffDel), delStart, span.length,
      Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    stat.text = span
  }

  /**
   * 工具名 → 中文标题。枚举对齐当前 DSH 的工具目录及可选插件工具，
   * 另保留旧版 cordis_* 等别名以兼容旧宿主。新工具未及时收录时走 humanizeToolName 兜底。
   */
  fun toolTitle(name: String): String = when (name) {
    "advanced_search" -> GeneratedStrings.t("高级网页搜索")
    "apply_patch" -> GeneratedStrings.t("编辑补丁")
    "ask_user_question" -> GeneratedStrings.t("提问")
    "bash" -> GeneratedStrings.t("脚本")
    "cache_search" -> GeneratedStrings.t("搜索缓存页面")
    "check_design" -> GeneratedStrings.t("检查设计稿")
    "compare_design" -> GeneratedStrings.t("比对设计稿")
    "cordis_define" -> GeneratedStrings.t("定义插件")
    "cordis_inspect" -> GeneratedStrings.t("检查运行时")
    "cordis_inspect_list" -> GeneratedStrings.t("检查提供方")
    "cordis_inspect_query" -> GeneratedStrings.t("查询运行时")
    "cordis_inspect_self" -> GeneratedStrings.t("检查插件")
    "cordis_run" -> GeneratedStrings.t("运行插件")
    "cordis_stop" -> GeneratedStrings.t("停止插件")
    "cordis_undefine" -> GeneratedStrings.t("取消定义插件")
    "create_goal" -> GeneratedStrings.t("创建目标")
    "cua_run_code" -> GeneratedStrings.t("操作桌面应用")
    "domain_search" -> GeneratedStrings.t("垂类站点查询")
    "dsh-restart" -> GeneratedStrings.t("重启 DSH 桌面端")
    "dshm_install" -> GeneratedStrings.t("安装插件")
    "dshm_list" -> GeneratedStrings.t("列出已装插件")
    "dshm_restart" -> GeneratedStrings.t("重启 DSH Web")
    "dshm_search" -> GeneratedStrings.t("搜索插件市场")
    "dshm_toggle" -> GeneratedStrings.t("切换插件启用")
    "dshm_uninstall" -> GeneratedStrings.t("卸载插件")
    "dshm_upgrade" -> GeneratedStrings.t("升级插件")
    "edit" -> GeneratedStrings.t("编辑")
    "ego_auth_flush" -> GeneratedStrings.t("持久化登录 Cookie")
    "ego_captcha" -> GeneratedStrings.t("检查验证码")
    "ego_cdp" -> GeneratedStrings.t("发送 CDP 命令")
    "ego_check" -> GeneratedStrings.t("勾选表单选项")
    "ego_cli" -> GeneratedStrings.t("运行浏览器脚本")
    "ego_click" -> GeneratedStrings.t("点击页面元素")
    "ego_dialog" -> GeneratedStrings.t("处理浏览器弹窗")
    "ego_doctor" -> GeneratedStrings.t("检查浏览器环境")
    "ego_download" -> GeneratedStrings.t("等待文件下载")
    "ego_drag" -> GeneratedStrings.t("拖拽页面元素")
    "ego_fill" -> GeneratedStrings.t("填写输入框")
    "ego_help" -> GeneratedStrings.t("查询浏览器指南")
    "ego_hover" -> GeneratedStrings.t("悬停页面元素")
    "ego_http" -> GeneratedStrings.t("发起 HTTP 请求")
    "ego_js" -> GeneratedStrings.t("执行页面脚本")
    "ego_key" -> GeneratedStrings.t("模拟按键输入")
    "ego_login_import" -> GeneratedStrings.t("导入登录 Cookie")
    "ego_navigate" -> GeneratedStrings.t("打开网页")
    "ego_page_info" -> GeneratedStrings.t("读取页面信息")
    "ego_read_element" -> GeneratedStrings.t("读取页面元素")
    "ego_replay" -> GeneratedStrings.t("重放操作轨迹")
    "ego_screenshot" -> GeneratedStrings.t("截取页面截图")
    "ego_script" -> GeneratedStrings.t("运行浏览器任务")
    "ego_scroll" -> GeneratedStrings.t("滚动页面")
    "ego_select" -> GeneratedStrings.t("选择下拉选项")
    "ego_snapshot" -> GeneratedStrings.t("读取页面结构")
    "ego_space_close" -> GeneratedStrings.t("关闭任务空间")
    "ego_space_open" -> GeneratedStrings.t("打开任务空间")
    "ego_status" -> GeneratedStrings.t("检查浏览器状态")
    "ego_tabs" -> GeneratedStrings.t("管理浏览器标签")
    "ego_upload" -> GeneratedStrings.t("上传文件")
    "ego_verify" -> GeneratedStrings.t("校验页面状态")
    "ego_wait" -> GeneratedStrings.t("等待指定时间")
    "ego_wait_for_human" -> GeneratedStrings.t("等待人工操作")
    "ego_wait_for_response" -> GeneratedStrings.t("等待网络响应")
    "ego_wait_for_selector" -> GeneratedStrings.t("等待页面元素")
    "ego_wait_for_url" -> GeneratedStrings.t("等待页面跳转")
    "enter_worktree" -> GeneratedStrings.t("进入工作树")
    "exit_plan_mode" -> GeneratedStrings.t("退出计划")
    "exit_worktree" -> GeneratedStrings.t("退出工作树")
    "extract_design_system" -> GeneratedStrings.t("提取设计系统")
    "find_photos" -> GeneratedStrings.t("查找素材图片")
    "free_search_test" -> GeneratedStrings.t("检测搜索引擎")
    "get_goal" -> GeneratedStrings.t("查看目标")
    "glob" -> GeneratedStrings.t("查找文件")
    "grep" -> GeneratedStrings.t("搜索文件内容")
    "handoff_design" -> GeneratedStrings.t("生成设计交接")
    "interrupt_agent" -> GeneratedStrings.t("中断智能体")
    "job_kill" -> GeneratedStrings.t("取消后台任务")
    "job_list" -> GeneratedStrings.t("查看后台任务")
    "job_output" -> GeneratedStrings.t("读取任务输出")
    "list_agents" -> GeneratedStrings.t("列出子代理")
    "list_mcp_resource_templates" -> GeneratedStrings.t("列出 MCP 模板")
    "list_mcp_resources" -> GeneratedStrings.t("列出 MCP 资源")
    "list_session" -> GeneratedStrings.t("列出会话")
    "list_subagent_models" -> GeneratedStrings.t("查看可用模型")
    "list_workspace" -> GeneratedStrings.t("列出工作区")
    "load_workspace_dependencies" -> GeneratedStrings.t("加载工作区依赖")
    "look_design" -> GeneratedStrings.t("查看设计稿")
    "lsp" -> GeneratedStrings.t("查询代码符号")
    "mcp__omd-state__ast_grep_replace" -> GeneratedStrings.t("结构化替换代码")
    "mcp__omd-state__ast_grep_search" -> GeneratedStrings.t("结构化检索代码")
    "mcp__omd-state__events_read" -> GeneratedStrings.t("读取派发事件")
    "mcp__omd-state__graph_gate_resolve" -> GeneratedStrings.t("裁决人工审批")
    "mcp__omd-state__graph_node_result" -> GeneratedStrings.t("提交节点结果")
    "mcp__omd-state__graph_resume" -> GeneratedStrings.t("恢复图运行")
    "mcp__omd-state__graph_run" -> GeneratedStrings.t("运行任务图")
    "mcp__omd-state__graph_status" -> GeneratedStrings.t("查看图状态")
    "mcp__omd-state__graph_validate" -> GeneratedStrings.t("校验任务图")
    "mcp__omd-state__handoff_list" -> GeneratedStrings.t("列出阶段交接")
    "mcp__omd-state__handoff_read" -> GeneratedStrings.t("读取阶段交接")
    "mcp__omd-state__handoff_write" -> GeneratedStrings.t("写入阶段交接")
    "mcp__omd-state__hud_render" -> GeneratedStrings.t("渲染状态卡")
    "mcp__omd-state__hud_summary" -> GeneratedStrings.t("读取状态摘要")
    "mcp__omd-state__lsp_definition" -> GeneratedStrings.t("跳转符号定义")
    "mcp__omd-state__lsp_diagnostics" -> GeneratedStrings.t("读取代码诊断")
    "mcp__omd-state__lsp_document_symbols" -> GeneratedStrings.t("列出文档符号")
    "mcp__omd-state__lsp_references" -> GeneratedStrings.t("查找符号引用")
    "mcp__omd-state__lsp_start" -> GeneratedStrings.t("启动语言服务")
    "mcp__omd-state__lsp_status" -> GeneratedStrings.t("查看语言服务")
    "mcp__omd-state__lsp_stop" -> GeneratedStrings.t("停止语言服务")
    "mcp__omd-state__notepad_prune" -> GeneratedStrings.t("清理工作记忆")
    "mcp__omd-state__notepad_read" -> GeneratedStrings.t("读取记忆本")
    "mcp__omd-state__notepad_stats" -> GeneratedStrings.t("统计记忆条目")
    "mcp__omd-state__notepad_write_manual" -> GeneratedStrings.t("写入永久备注")
    "mcp__omd-state__notepad_write_priority" -> GeneratedStrings.t("写入优先记忆")
    "mcp__omd-state__notepad_write_working" -> GeneratedStrings.t("写入工作记忆")
    "mcp__omd-state__prd_amend" -> GeneratedStrings.t("修订验收标准")
    "mcp__omd-state__prd_check" -> GeneratedStrings.t("勾选需求完成")
    "mcp__omd-state__prd_status" -> GeneratedStrings.t("查看需求状态")
    "mcp__omd-state__prd_uncheck" -> GeneratedStrings.t("回退需求完成")
    "mcp__omd-state__state_clear" -> GeneratedStrings.t("清除模式状态")
    "mcp__omd-state__state_get_status" -> GeneratedStrings.t("查看模式状态")
    "mcp__omd-state__state_list_active" -> GeneratedStrings.t("列出活跃模式")
    "mcp__omd-state__state_read" -> GeneratedStrings.t("读取模式状态")
    "mcp__omd-state__state_write" -> GeneratedStrings.t("写入模式状态")
    "mcp__omd-state__team_begin" -> GeneratedStrings.t("创建团队工作树")
    "mcp__omd-state__team_cancel" -> GeneratedStrings.t("取消团队运行")
    "mcp__omd-state__team_dispose" -> GeneratedStrings.t("拆除团队工作树")
    "mcp__omd-state__team_heartbeat_scan" -> GeneratedStrings.t("扫描队员心跳")
    "mcp__omd-state__team_mail_ack" -> GeneratedStrings.t("确认团队消息")
    "mcp__omd-state__team_mail_read" -> GeneratedStrings.t("读取团队消息")
    "mcp__omd-state__team_mail_send" -> GeneratedStrings.t("发送团队消息")
    "mcp__omd-state__team_merge_plan" -> GeneratedStrings.t("生成合并计划")
    "mcp__omd-state__team_phase_status" -> GeneratedStrings.t("查看团队阶段")
    "mcp__omd-state__team_phase_transition" -> GeneratedStrings.t("切换团队阶段")
    "mcp__omd-state__team_read_mirror" -> GeneratedStrings.t("读取运行快照")
    "mcp__omd-state__team_register_worker" -> GeneratedStrings.t("登记团队成员")
    "mcp__omd-state__team_registry" -> GeneratedStrings.t("读取成员台账")
    "mcp__omd-state__team_scan_orphans" -> GeneratedStrings.t("扫描遗留工作树")
    "mcp__omd-state__team_worker_heartbeat" -> GeneratedStrings.t("队员心跳上报")
    "mcp__omd-state__team_worker_update" -> GeneratedStrings.t("更新队员状态")
    "mcp__omd-state__team_write_mirror" -> GeneratedStrings.t("写入运行快照")
    "mcp__omd-state__team_write_tree_state" -> GeneratedStrings.t("写入树内状态")
    "mcp__omd-state__trace_begin" -> GeneratedStrings.t("开启证据追踪")
    "mcp__omd-state__trace_event" -> GeneratedStrings.t("记录追踪事件")
    "mcp__omd-state__trace_list" -> GeneratedStrings.t("列出证据追踪")
    "mcp__omd-state__trace_summary" -> GeneratedStrings.t("汇总证据追踪")
    "modlens_read_image" -> GeneratedStrings.t("识读图片")
    "multi_search" -> GeneratedStrings.t("多引擎搜索")
    "office_convert" -> GeneratedStrings.t("转换文档")
    "office_recalculate" -> GeneratedStrings.t("重算表格")
    "office_render" -> GeneratedStrings.t("渲染文档")
    "omd_delegate" -> GeneratedStrings.t("派发子代理")
    "omd_memory_delete" -> GeneratedStrings.t("删除项目记忆")
    "omd_memory_get" -> GeneratedStrings.t("读取项目记忆")
    "omd_memory_list" -> GeneratedStrings.t("列出项目记忆")
    "omd_memory_set" -> GeneratedStrings.t("写入项目记忆")
    "pick_style" -> GeneratedStrings.t("选择设计风格")
    "platform_search" -> GeneratedStrings.t("平台站内搜索")
    "plugin_manager" -> GeneratedStrings.t("管理插件")
    "plugin_market" -> GeneratedStrings.t("插件市场")
    "present" -> GeneratedStrings.t("交付文件")
    "preview_page" -> GeneratedStrings.t("预览设计页面")
    "pwsh" -> GeneratedStrings.t("脚本")
    "ralph" -> GeneratedStrings.t("循环工作流")
    "read" -> GeneratedStrings.t("读取")
    "read_image" -> GeneratedStrings.t("读取图片")
    "read_mcp_resource" -> GeneratedStrings.t("读取 MCP 资源")
    "research" -> GeneratedStrings.t("资料调研")
    "run_code" -> GeneratedStrings.t("代码")
    "save_frame" -> GeneratedStrings.t("保存设计外框")
    "schedule_create" -> GeneratedStrings.t("创建自动化任务")
    "schedule_delete" -> GeneratedStrings.t("删除自动化任务")
    "schedule_edit" -> GeneratedStrings.t("编辑自动化任务")
    "schedule_list" -> GeneratedStrings.t("查看自动化任务")
    "schedule_update" -> GeneratedStrings.t("修改自动化任务")
    "schedule_view" -> GeneratedStrings.t("查看任务详情")
    "send_message" -> GeneratedStrings.t("发送消息")
    "session_event_read" -> GeneratedStrings.t("读取事件")
    "session_event_search" -> GeneratedStrings.t("搜索事件")
    "session_event_trace" -> GeneratedStrings.t("追踪事件")
    "session_search" -> GeneratedStrings.t("搜索会话")
    "session_trace" -> GeneratedStrings.t("追踪会话")
    "sidebar_open" -> GeneratedStrings.t("打开侧栏内容")
    "skill" -> GeneratedStrings.t("加载技能")
    "spawn_teammate" -> GeneratedStrings.t("创建队友")
    "stagehand_act" -> GeneratedStrings.t("浏览器操作")
    "stagehand_extract" -> GeneratedStrings.t("浏览器提取")
    "stagehand_navigate" -> GeneratedStrings.t("浏览器导航")
    "stagehand_observe" -> GeneratedStrings.t("浏览器观察")
    "stagehand_screenshot" -> GeneratedStrings.t("浏览器截图")
    "stagehand_tabs" -> GeneratedStrings.t("浏览器标签")
    "str_replace_editor" -> GeneratedStrings.t("文本替换编辑")
    "subagent" -> GeneratedStrings.t("创建子代理")
    "subagent_fork" -> GeneratedStrings.t("派生子代理")
    "subagent_oar" -> GeneratedStrings.t("子代理审查")
    "team_task_create" -> GeneratedStrings.t("创建团队任务")
    "team_task_get" -> GeneratedStrings.t("读取团队任务")
    "team_task_list" -> GeneratedStrings.t("列出团队任务")
    "team_task_update" -> GeneratedStrings.t("更新团队任务")
    "terminal_close" -> GeneratedStrings.t("关闭终端")
    "terminal_list" -> GeneratedStrings.t("列出终端")
    "terminal_open" -> GeneratedStrings.t("打开终端")
    "terminal_read" -> GeneratedStrings.t("读取终端")
    "terminal_send" -> GeneratedStrings.t("发送终端输入")
    "terminal_signal" -> GeneratedStrings.t("发送终端信号")
    "timeline_pull" -> GeneratedStrings.t("查看任务树")
    "timeline_read" -> GeneratedStrings.t("读取时间线")
    "timeline_reply" -> GeneratedStrings.t("回复讨论")
    "timeline_tasks" -> GeneratedStrings.t("更新任务树")
    "timeline_tree" -> GeneratedStrings.t("创建任务树")
    "todo_write" -> GeneratedStrings.t("更新任务清单")
    "update_goal" -> GeneratedStrings.t("更新目标")
    "user_terminal_list" -> GeneratedStrings.t("列出用户终端")
    "user_terminal_read" -> GeneratedStrings.t("读取用户终端")
    "video_search" -> GeneratedStrings.t("视频搜索")
    "wait_agent" -> GeneratedStrings.t("等待消息")
    "weather" -> GeneratedStrings.t("天气查询")
    "web_fetch" -> GeneratedStrings.t("网页获取")
    "web_search" -> GeneratedStrings.t("网页搜索")
    "workflow" -> GeneratedStrings.t("运行工作流")
    "write" -> GeneratedStrings.t("写入")
    else -> humanizeToolName(name)
  }

  /** 未收录工具的兜底：按词根生成可读名，不再笼统显示「工具调用」。 */
  fun humanizeToolName(name: String): String {
    if (name.isEmpty()) return GeneratedStrings.t("工具调用")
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
    // 等待消息的参数只有超时：等待中这一行要一直挂着，别把原始 JSON 摊在折叠行上。
    // 等待期间读不到结果，预览只能来自参数，见 NativeChatView 的在途行分支。
    if (n == "wait_agent") {
      val ms = obj.optLong("timeout_ms", 0L)
      return if (ms > 0L) GeneratedStrings.t("最多等 ") + (ms / 60000L) + GeneratedStrings.t(" 分钟") else GeneratedStrings.t("等子代理回信")
    }
    // 提问工具：折叠行给第一题正文，别把整包 questions JSON 摊在一行里挤掉标题。
    if (n == "ask_user_question") {
      val questions = obj.optJSONArray("questions")
      val first = if (questions != null && questions.length() > 0) questions.optJSONObject(0) else null
      val question = (first?.optString("question", "") ?: "").ifEmpty { jstr(first, "header") }
        .let { if (it == "null") "" else it }
      return oneLine(question.ifEmpty { trimmed })
    }
    // 消息投递：折叠行只给代理名，跟网页端「发送消息 · 代理名」同一口径，
    // 不把整包 JSON 摊在一行里挤掉标题。
    if (n.contains("send_message")) {
      val agent = obj.optString("agent", "").ifEmpty { obj.optString("to", "") }
        .let { if (it == "null") "" else it }
      return if (agent.isEmpty()) GeneratedStrings.t("子代理") else "· $agent"
    }
    // 终端类工具：折叠行只给会话 / 作业 id，跟网页端「读取终端 · pty-1」同一口径，
    // 不把 {"sessionId":…}、{"job_id":…} 摊在一行里挤掉标题。
    if (ToolCallCard.isPtyTool(name)) {
      val id = obj.optString("job_id", "").ifEmpty { obj.optString("jobId", "") }
        .ifEmpty { obj.optString("sessionId", "") }.ifEmpty { obj.optString("id", "") }
      if (id.isNotEmpty() && id != "null") return "· $id"
    }
    val keys = when {
      // 代码与命令类工具按网页端口径先取 description 作标题，折叠行就能看到这次在做什么；
      // 没有标题再退回 code / command，避免露出整包 JSON。代码本身仍在展开明细里。
      n.contains("run_code") || n.contains("execute") || n.contains("shell") ||
        n.contains("bash") || n.contains("terminal") -> arrayOf("description", "code", "command", "cmd")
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

  /**
   * 从编辑工具的入参生成 unified diff：实时流的结果事件不带 diff，
   * 但 args 里有 old_string / new_string（或 content），在这里补出来，
   * 与历史回放的 diffFromArgs 同口径。空串表示不是编辑或没有可对比内容。
   */
  fun diffFromArgs(args: String): String {
    if (args.isBlank()) return ""
    val obj = runCatching { JSONObject(args) }.getOrNull() ?: return ""
    val oldText = obj.optString("old_string", "")
    val newText = obj.optString("new_string", "")
    if (oldText.isNotEmpty() || newText.isNotEmpty()) {
      return unifiedDiff(oldText, newText)
    }
    // write 整文件新增：只在新内容非空时生成，避免空文件画出一片空 diff。
    val content = obj.optString("content", "")
    if (content.isNotBlank()) return unifiedDiff("", content)
    return ""
  }

  /** 从 oldText/newText 生成 unified diff，供实时 meta.diffs[] 复用。 */
  fun diffFromTexts(oldText: String, newText: String): String = unifiedDiff(oldText, newText)

  /** 逐行对比的简单 unified diff：DiffRender 只需 -/+ 行，不需要 LCS 行号。 */
  private fun unifiedDiff(oldText: String, newText: String): String {
    val oldLines = oldText.lines()
    val newLines = newText.lines()
    val out = StringBuilder()
    for (line in oldLines) out.append('-').append(line).append('\n')
    for (line in newLines) out.append('+').append(line).append('\n')
    return out.toString()
  }
}
