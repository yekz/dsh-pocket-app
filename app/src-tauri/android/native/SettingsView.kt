package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.graphics.Typeface
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * 设置页：全屏铺在 WebView 之上。
 *
 * 为什么整页在 Kotlin 里画：安卓上本地页只剩一张空 bootstrap，设置页必须在
 * WebView 还没加载出来时也能用；而且增删机器后不该等页面重载才看到结果。
 *
 * 结构固定为「顶栏 / 滚动区 / 底栏」三块，[render] 只重建滚动区里的卡片与底栏数值。
 * 每次状态推送都全量重建整页，会把手指正按着的按钮换掉（点击落空），
 * 也会把滚动位置弹回顶部。后台每 10 秒推一次状态，这两点都会被放大。
 */
class SettingsView(
  private val activity: Activity,
  private val shell: NativeShell,
) : FrameLayout(activity) {

  private val palette: Theme.Palette get() = Theme.palette(context)

  /** 顶栏、卡片区、底栏各只建一次，[render] 不动它们本身。 */
  private val header = FrameLayout(activity)
  private val cardsBox = LinearLayout(activity)

  /** 设置页最下面的桥诊断区（见 renderDiag）。 */
  private val diagBox = LinearLayout(activity)
  private val footer = LinearLayout(activity)

  /** 底栏右侧的当前值：跟着数据变，所以提出来单独改文本。 */
  private val versionValue = rowValue()
  private val notifyValue = rowValue()
  private var orientValueRef: TextView? = null

  /** 逐类型通知开关：kind → 中文标签，与网页设置页同一套类型，只是原生页不接 i18n。 */
  private val notifyKindRows = listOf(
    "ask" to "等你回答",
    "plan" to "计划评审",
    "approval" to "待审批",
    "done" to "任务完成",
    "error" to "任务失败",
  )

  /** 每行的当前值 TextView：build 时建一次，render 时只改文本，不重建（保住滚动位置与点击）。 */
  private val notifyKindValues = HashMap<String, TextView>()

  init {
    // 不透明底色：这一层要盖住下面的 WebView。半透明会把远程页透出来。
    setBackgroundColor(Theme.palette(activity).paper)
    build()
    // 边到边（MainActivity 里 enableEdgeToEdge）：顶栏吃掉状态栏高度，
    // 底栏吃掉导航条高度，否则「返回 / 设置 / ＋」会压在时间和电量上。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      header.setPadding(dp(6f), bars.top, dp(6f), 0)
      footer.setPadding(0, 0, 0, bars.bottom)
      insets
    }
  }

  private fun build() {
    val p = palette

    // ---- 顶栏：返回 / 标题 / 加号。左右各占一个固定槽位，标题绝对居中。 ----
    val back = Theme.text(activity, 20f, p.ink).apply {
      text = "←"
      gravity = Gravity.CENTER
    }
    Theme.tag(back, "返回")
    back.setOnClickListener { shell.closeSettings() }
    header.addView(
      back,
      FrameLayout.LayoutParams(dp(44f), dp(56f), Gravity.START).apply { leftMargin = dp(2f) },
    )

    val add = Theme.text(activity, 20f, p.ink).apply {
      text = "＋"
      gravity = Gravity.CENTER
      background = Theme.rounded(p.surface2, dp(20f).toFloat(), p.line, dp(1f).toFloat())
    }
    Theme.tag(add, "添加电脑")
    add.setOnClickListener { AddServerDialog(activity, shell).show() }
    header.addView(
      add,
      FrameLayout.LayoutParams(dp(40f), dp(40f), Gravity.END or Gravity.CENTER_VERTICAL).apply { rightMargin = dp(8f) },
    )

    val title = Theme.text(activity, 16f, p.ink, bold = true).apply {
      text = "设置"
      gravity = Gravity.CENTER
    }
    header.addView(
      title,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(56f), Gravity.CENTER),
    )

    // ---- 滚动区：只装卡片区，卡片由 render 重建 ----
    cardsBox.orientation = LinearLayout.VERTICAL
    val scroller = ScrollView(activity).apply {
      isFillViewport = true
      overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
    }
    val content = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(14f), dp(10f), dp(14f), dp(18f))
    }
    content.addView(groupLabel("电脑"))
    content.addView(
      cardsBox,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )

    // 逐类型通知开关放在滚动区：底栏空间有限，5 行塞进去会把「方向/检查更新」挤出屏幕。
    // 语义与网页设置页一致：改的是当前那台在线电脑插件的 notifyKinds，App 本地不存。
    content.addView(groupLabel("按事件类型通知"))
    for ((kind, label) in notifyKindRows) {
      val value = rowValue()
      notifyKindValues[kind] = value
      val row = settingRow(label, value)
      row.setOnClickListener {
        val target = shell.snapshot.servers.firstOrNull { it.online }
        if (target == null) {
          shell.flash("没有在线的电脑，先连上一台再改通知")
          return@setOnClickListener
        }
        // 快照没带到这一项时按「全开」兜底（与插件 notifyKinds() 的缺省一致）。
        val current = target.notifyKinds[kind] ?: true
        val next = !current
        value.text = if (next) "开" else "关"
        shell.notifySetKind(target.id, kind, next) { ok ->
          if (!ok) value.text = "—"
        }
      }
      content.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      content.addView(divider())
    }

    content.addView(
      diagBox.apply { orientation = LinearLayout.VERTICAL },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    scroller.addView(
      content,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )

    // ---- 底栏：一行一件事，右边是当前值 ----
    footer.orientation = LinearLayout.VERTICAL
    footer.addView(divider())

    val updateRow = settingRow("检查更新", versionValue)
    updateRow.setOnClickListener {
      shell.flash("正在检查更新…")
      shell.checkUpdate { info ->
        if (info == null) {
          shell.flash("已是最新版本")
        } else {
          UpdateDialog(activity, shell, info).show()
        }
      }
    }
    footer.addView(updateRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    footer.addView(divider())

    val orientValue = rowValue()
    orientValueRef = orientValue
    val orientRow = settingRow("屏幕方向", orientValue)
    orientRow.setOnClickListener {
      // 两态切换，和底栏那颗方向键、远程页那颗是同一个属性（MainActivity.landscapeMode）。
      shell.setLandscape(!shell.isLandscape())
      orientValue.text = if (shell.isLandscape()) "横屏（电脑版）" else "竖屏（手机版）"
    }
    footer.addView(orientRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    footer.addView(divider())

    val notifyRow = settingRow("任务通知", notifyValue)
    notifyRow.setOnClickListener {
      // 改的是「那台电脑插件」里的开关：通知由页面里的插件弹，App 本地存一份没有意义。
      val target = shell.snapshot.servers.firstOrNull { it.online }
      if (target == null) {
        shell.flash("没有在线的电脑，先连上一台再改通知")
        return@setOnClickListener
      }
      val next = target.notify != true
      notifyValue.text = if (next) "开" else "关"
      shell.notifySet(target.id, next) { ok ->
        if (!ok) notifyValue.text = "—"
      }
    }
    footer.addView(notifyRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    footer.addView(divider())

    // 诊断日志：真机上拿不到 logcat，出了问题得能在这里看到桥与聚合走到哪一步。
    val logValue = rowValue()
    logValue.text = "查看"
    val logRow = settingRow("诊断日志", logValue)
    logRow.setOnClickListener { shell.openLog() }
    footer.addView(logRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    column.addView(header, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    // height=0 + weight=1：滚动区吃掉顶栏与底栏之间的剩余高度，底栏永远贴底。
    column.addView(scroller, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    column.addView(footer, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    addView(column, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  /**
   * 重画这一页。幂等：先清空卡片区再按当前数据重建。
   *
   * 由 NativeShell 在 bootstrap / sessions 刷新、以及设置页打开时调用。
   */
  fun render() {
    renderCards()
    renderFooter()
    renderDiag()
  }

  // ---- 卡片区 ----

  private fun renderCards() {
    cardsBox.removeAllViews()
    val servers = shell.servers()
    if (servers.isEmpty()) {
      cardsBox.addView(emptyState())
      return
    }
    for (server in servers) {
      cardsBox.addView(
        card(server),
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          bottomMargin = dp(10f)
        },
      )
    }
  }

  private fun card(server: ServerInfo): LinearLayout {
    val p = palette
    val st = shell.statuses.firstOrNull { it.id == server.id }

    val card = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      // 圆角 12dp、surface2 底：比页面底色抬一层，对应本地页的 .card
      setPadding(dp(14f), dp(12f), dp(14f), dp(8f))
      background = Theme.rounded(p.surface2, dp(12f).toFloat(), p.line, dp(1f).toFloat())
    }

    val head = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    val name = Theme.text(activity, 16f, p.ink, bold = true).apply {
      text = server.name.ifEmpty { "未命名电脑" }
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    head.addView(name, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    head.addView(
      badge(platformLabel(server.platform)),
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    // 没探测过就不写「离线」：那是假信息，等 status 到了再画。
    if (st != null) {
      val state = Theme.text(activity, 11f, if (st.online) p.lan else p.off).apply {
        text = if (st.online) "在线" else "离线"
      }
      head.addView(
        state,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          leftMargin = dp(8f)
        },
      )
    }
    card.addView(head, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    card.addView(lineRow("内网", server.lanUrl, st?.lanOk, st?.lanMs ?: 0L))
    card.addView(lineRow("公网", server.wanUrl, st?.wanOk, st?.wanMs ?: 0L))

    val actions = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
      setPadding(0, dp(6f), 0, 0)
    }
    actions.addView(textButton("编辑", p.ink2) { AddServerDialog(activity, shell, server).show() })
    actions.addView(
      textButton("删除", p.off) { confirmDelete(server) },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = dp(12f)
      },
    )
    card.addView(actions, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    return card
  }

  private fun emptyState(): LinearLayout {
    val p = palette
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(dp(6f), dp(48f), dp(6f), dp(40f))
    }
    box.addView(Theme.text(activity, 15f, p.ink).apply { text = "还没有添加电脑" })
    box.addView(Theme.text(activity, 13f, p.muted).apply {
      text = "点右上角 ＋ 添加，或从电脑上的 dsh-pocket 设置页扫码"
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(0, dp(8f), 0, 0)
    })
    return box
  }

  /** 一条线路：标签 + 地址 + 右侧延迟。地址为空时右侧不画状态，只写「未填写」。 */
  private fun lineRow(label: String, url: String, ok: Boolean?, ms: Long): LinearLayout {
    val p = palette
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, dp(4f), 0, 0)
    }
    row.addView(
      Theme.text(activity, 11f, p.faint).apply { text = label },
      LinearLayout.LayoutParams(dp(30f), ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    val address = Theme.text(activity, 12f, if (url.isEmpty()) p.faint else p.muted).apply {
      text = if (url.isEmpty()) "未填写" else url
      typeface = Typeface.MONOSPACE
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    row.addView(
      address,
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { rightMargin = dp(8f) },
    )
    // 只有拿到过状态才画延迟：没探测过就写「不通」同样是假信息。
    if (url.isNotEmpty() && ok != null) {
      val side = Theme.text(activity, 12f, if (ok) p.lan else p.off).apply {
        text = if (ok) "$ms ms" else "不通"
        typeface = Typeface.MONOSPACE
      }
      row.addView(side, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    return row
  }

  private fun badge(text: String): TextView =
    Theme.text(activity, 11f, palette.muted).apply {
      this.text = text
      setPadding(dp(8f), dp(3f), dp(8f), dp(3f))
      background = Theme.rounded(palette.paper, dp(6f).toFloat(), palette.lineStrong, dp(1f).toFloat())
    }

  /**
   * 平台徽标。地址簿里存空串表示「自动」——新加的机器还没上报过平台。
   */
  private fun platformLabel(platform: String): String = when (platform) {
    "darwin" -> "macOS"
    "win32" -> "Windows"
    "linux" -> "Linux"
    else -> "自动"
  }

  // ---- 底栏 ----

  /**
   * 最下面这块是给排障看的：桥到底有没有被调用、花了多久、返回了什么。
   *
   * 真机没有 adb、也不能连 logcat 的时候，这一块就是唯一的证据，
   * 别删；等这一轮问题定案再考虑收进设置页的二级页。
   */
  private fun renderDiag() {
    diagBox.removeAllViews()
    val p = Theme.palette(activity)
    val calls = NativeShellBridge.recentCalls()
    val lines = ArrayList<String>()
    lines.add("网络：" + (if (shell.lanCapableNow()) "Wi-Fi/有线" else "蜂窝"))
    lines.add("会话：" + (shell.sessionsNote.ifBlank { "—" }))
    if (calls.isEmpty()) lines.add("桥：还没有调用记录")
    for (call in calls) lines.add(call)
    for (line in lines) {
      diagBox.addView(
        Theme.text(activity, 11f, p.faint).apply {
          text = line
          setPadding(Theme.dp(activity, 2f), Theme.dp(activity, 1f), Theme.dp(activity, 2f), Theme.dp(activity, 1f))
        },
      )
    }
  }

  private fun renderFooter() {
    val version = shell.bootstrap.version
    versionValue.text = if (version.isBlank()) "—" else version

    // 任务通知开关改的是「那台电脑插件」里的设置，不是 App 本地的开关，
    // 所以显示哪台的值取决于当前操作的那台：取第一台在线的机器。
    // 一台都没在线时显示「—」，不假装「关」——否则用户会以为已经关掉了。
    val notify = shell.snapshot.servers.firstOrNull { it.online }?.notify
    notifyValue.text = when (notify) {
      true -> "开"
      false -> "关"
      null -> "—"
    }

    // 逐类型开关：和总开关取同一台在线电脑；没在线时显示「—」，不假装某个值。
    // 快照缺项按「全开」回显，与插件 notifyKinds() 的全键缺省保持一致。
    val target = shell.snapshot.servers.firstOrNull { it.online }
    for ((kind, _) in notifyKindRows) {
      val value = notifyKindValues[kind] ?: continue
      value.text = when (target?.notifyKinds?.get(kind)) {
        true -> "开"
        false -> "关"
        null -> if (target == null) "—" else "开"
      }
    }

    // 方向是 Activity 的属性，不是远端设置：直接问一次，别在这里再存一份。
    orientValueRef?.text = if (shell.isLandscape()) "横屏（电脑版）" else "竖屏（手机版）"
  }

  private fun settingRow(label: String, value: TextView): LinearLayout {
    val p = palette
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      // 约 48dp 一行：手指点得准，也和本地页的 .set-row 高度接近。
      minimumHeight = dp(48f)
      setPadding(dp(16f), 0, dp(16f), 0)
      isClickable = true
    }
    row.addView(
      Theme.text(activity, 14f, p.ink).apply { text = label },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    row.addView(value, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    return row
  }

  private fun rowValue(): TextView =
    Theme.text(activity, 12f, Theme.palette(activity).muted).apply {
      gravity = Gravity.END or Gravity.CENTER_VERTICAL
      typeface = Typeface.MONOSPACE
    }

  private fun divider(): View = View(activity).apply {
    setBackgroundColor(palette.line)
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f))
  }

  private fun textButton(label: String, color: Int, onClick: () -> Unit): TextView =
    Theme.text(activity, 13f, color).apply {
      text = label
      gravity = Gravity.CENTER
      setPadding(dp(8f), dp(6f), dp(8f), dp(6f))
      setOnClickListener { onClick() }
    }

  private fun groupLabel(text: String): TextView =
    Theme.text(activity, 11f, palette.faint, bold = true).apply {
      this.text = text
      letterSpacing = 0.08f
      setPadding(dp(2f), dp(2f), dp(2f), dp(8f))
    }

  // ---- 删除确认 ----

  /**
   * 删除确认。自绘 Dialog 而不是 AlertDialog：AlertDialog 的配色来自主题，
   * 和这一页的 palette 对不上，深色模式下会跳出一块异物。
   */
  private fun confirmDelete(server: ServerInfo) {
    val p = palette
    val dialog = Dialog(activity)

    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(20f), dp(18f), dp(20f), dp(10f))
      background = Theme.rounded(p.surface, dp(16f).toFloat())
    }
    box.addView(Theme.text(activity, 16f, p.ink, bold = true).apply { text = "删除这台电脑？" })
    box.addView(Theme.text(activity, 13f, p.muted).apply {
      text = "只从这台手机的地址簿里移除「${server.name.ifEmpty { "未命名电脑" }}」，电脑上的设置不动。"
      setPadding(0, dp(8f), 0, 0)
    })

    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
      setPadding(0, dp(8f), 0, 0)
    }
    bar.addView(textButton("取消", p.ink2) { dialog.dismiss() })
    bar.addView(
      textButton("删除", p.off) {
        dialog.dismiss()
        shell.deleteServer(server.id) { result ->
          // 回调已回主线程（NativeShell 里 runOnUiThread）。成功不用提示：
          // refreshBootstrap 之后卡片自己消失，失败才需要说明原因。
          val error = serverErrorOf(result)
          if (error.isNotEmpty()) shell.flash(error)
        }
      },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = dp(12f)
      },
    )
    box.addView(bar)

    dialog.setContentView(box)
    dialog.window?.setBackgroundDrawableResource(android.R.color.transparent)
    dialog.show()
    // 自绘对话框默认撑满屏宽，收窄到 86% 才像一张卡片。
    dialog.window?.setLayout(
      (activity.resources.displayMetrics.widthPixels * 0.86f).toInt(),
      ViewGroup.LayoutParams.WRAP_CONTENT,
    )
  }

  private fun dp(value: Float): Int = Theme.dp(activity, value)
}
