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
 * 状态推送按读数指纹短路：读数没变就不动卡片，避免换掉手指下的按钮、
 * 把滚动位置弹回顶部。后台每 10 秒推一次状态，这两点都会被放大。
 */
class SettingsView(
  private val activity: Activity,
  private val shell: ShellActions,
) : FrameLayout(activity) {

  private val palette: Theme.Palette get() = Theme.palette(context)

  /** 顶栏、卡片区、底栏各只建一次，[render] 不动它们本身。 */
  private val header = FrameLayout(activity)
  private val cardsBox = LinearLayout(activity)
  private val footer = LinearLayout(activity)
  /** 设置项与电脑卡共用一个滚动内容，底栏不再独立占屏。 */
  private val pageContent = LinearLayout(activity).apply {
    orientation = LinearLayout.VERTICAL
    setPadding(dp(14f), dp(10f), dp(14f), dp(18f))
  }

  /** 底栏右侧的当前值：跟着数据变，所以提出来单独改文本。 */
  private val versionValue = rowValue()
  private val themeValue = rowValue()
  private val languageValue = rowValue()
  private val notifyValue = rowValue()

  /** 标题右侧的台数徽标：机器增减时原地改文本。 */
  private val pageCount = Theme.text(activity, 13f, palette.clayText, bold = true)

  /** 上一次画进卡片区的读数指纹。后台每 10 秒推一次状态，读数没变就别换按钮。 */
  private var cardsSignature = ""

  init {
    // 不透明底色：这一层要盖住下面的 WebView。半透明会把远程页透出来。
    setBackgroundColor(Theme.palette(activity).paper)
    build()
    // 边到边（MainActivity 里 enableEdgeToEdge）：顶栏吃掉状态栏高度，
    // 底栏吃掉导航条高度，否则「返回 / 设置 / ＋」会压在时间和电量上。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      header.setPadding(dp(6f), bars.top, dp(6f), 0)
      pageContent.setPadding(dp(14f), dp(10f), dp(14f), dp(18f) + bars.bottom)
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
    Theme.tag(back, GeneratedStrings.t("返回"))
    back.setOnClickListener { shell.closeSettings() }
    header.addView(
      back,
      FrameLayout.LayoutParams(dp(44f), dp(56f), Gravity.START).apply { leftMargin = dp(2f) },
    )

    val add = Theme.text(activity, 22f, p.clayText).apply {
      text = "＋"
      gravity = Gravity.CENTER
      background = Theme.rounded(p.clayWash, dp(20f).toFloat())
    }
    Theme.tag(add, GeneratedStrings.t("添加电脑"))
    add.setOnClickListener { AddServerDialog(activity, shell).show() }
    header.addView(
      add,
      FrameLayout.LayoutParams(dp(40f), dp(40f), Gravity.END or Gravity.CENTER_VERTICAL).apply { rightMargin = dp(8f) },
    )

    val title = Theme.text(activity, 16f, p.ink, bold = true).apply {
      text = GeneratedStrings.t("设置")
      gravity = Gravity.CENTER
    }
    header.addView(
      title,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(56f), Gravity.CENTER),
    )
    header.setBackgroundColor(p.paper)
    val headerLine = View(activity).apply {
      setBackgroundColor(p.line)
    }
    header.addView(
      headerLine,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1f), Gravity.BOTTOM),
    )

    // ---- 滚动区：只装卡片区，卡片由 render 重建 ----
    cardsBox.orientation = LinearLayout.VERTICAL
    val scroller = ScrollView(activity).apply {
      isFillViewport = true
      overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
    }
    val content = pageContent
    val heading = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(2f), dp(4f), dp(2f), dp(2f))
    }
    heading.addView(
      Theme.text(activity, 20f, p.ink, bold = true).apply { text = GeneratedStrings.t("我的电脑") },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    pageCount.background = Theme.rounded(p.clayWash, dp(10f).toFloat())
    pageCount.setPadding(dp(8f), dp(2f), dp(8f), dp(2f))
    heading.addView(pageCount, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    content.addView(heading)
    content.addView(Theme.text(activity, 12f, p.muted).apply {
      text = GeneratedStrings.t("管理远程连接与本机设置")
      setPadding(dp(2f), 0, dp(2f), dp(10f))
    })
    content.addView(
      cardsBox,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    val addRow = Theme.text(activity, 14f, p.clayText, bold = true).apply {
      text = GeneratedStrings.t("＋ 添加电脑")
      gravity = Gravity.CENTER
      setPadding(dp(12f), dp(12f), dp(12f), dp(12f))
      background = Theme.rounded(p.paper, dp(12f).toFloat(), p.line, dp(1f).toFloat())
      setOnClickListener { AddServerDialog(activity, shell).show() }
    }
    content.addView(
      addRow,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(2f)
      },
    )
    pageContent.addView(
      footer,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    scroller.addView(
      content,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )

    // ---- 设置区：跟着电脑卡一起滚，左右边距由 pageContent 统一给 ----
    footer.orientation = LinearLayout.VERTICAL
    footer.setPadding(0, dp(4f), 0, 0)

    footer.addView(groupLabel(GeneratedStrings.t("应用")))
    val updateRow = settingRow(GeneratedStrings.t("检查更新"), versionValue)
    updateRow.setOnClickListener {
      shell.flash(GeneratedStrings.t("正在检查更新…"))
      shell.checkUpdate { result ->
        when {
          !result.ok -> shell.flash(GeneratedStrings.t("检查失败：{error}", mapOf("error" to result.error.ifEmpty { "请稍后再试" })))
          result.info == null -> shell.flash(GeneratedStrings.t("已是最新版本"))
          else -> UpdateDialog(activity, shell, result.info).show()
        }
      }
    }
    val themeRow = settingRow(GeneratedStrings.t("主题色"), themeValue)
    themeRow.setOnClickListener { ThemeColorDialog(activity, shell).show() }
    val languageRow = settingRow(GeneratedStrings.t("语言"), languageValue)
    languageRow.setOnClickListener { LanguageDialog(activity, shell).show() }

    // 清缓存按电脑分开统计。弹窗自己读四类占用，不在这里预取——设置页每 10 秒重画一次，
    // 缓存目录扫描放到点开的那一刻才不会拖慢每次状态刷新。
    val cacheRow = settingRow(GeneratedStrings.t("清除缓存"), rowValue().apply { text = GeneratedStrings.t("按电脑查看") })
    cacheRow.setOnClickListener { ClearCacheDialog(activity, shell).show() }
    val licenseRow = settingRow(GeneratedStrings.t("许可证"), rowValue().apply { text = "MITNC-1.0" })
    licenseRow.setOnClickListener {
      val notices = activity.assets.open("licenses/NOTICES.txt").bufferedReader(Charsets.UTF_8).use { it.readText() }
      android.app.AlertDialog.Builder(activity)
        .setTitle(GeneratedStrings.t("许可证"))
        .setMessage(notices)
        .setNeutralButton("Rust") { _, _ ->
          val rust = activity.assets.open("licenses/RUST-NOTICES.txt").bufferedReader(Charsets.UTF_8).use { it.readText() }
          android.app.AlertDialog.Builder(activity)
            .setTitle("Rust")
            .setMessage(rust)
            .setPositiveButton(GeneratedStrings.t("关闭"), null)
            .show()
        }
        .setPositiveButton(GeneratedStrings.t("关闭"), null)
        .show()
    }
    footer.addView(
      sectionCard(listOf(updateRow, themeRow, languageRow, cacheRow, licenseRow)),
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )

    footer.addView(groupLabel(GeneratedStrings.t("安全与诊断")))
    val notifyRow = settingRow(GeneratedStrings.t("通知与权限"), notifyValue)
    notifyRow.setOnClickListener { shell.openNotifySettings() }

    // 诊断日志：真机上拿不到 logcat，出了问题得能在这里看到桥与聚合走到哪一步。
    val logValue = rowValue()
    logValue.text = GeneratedStrings.t("查看")
    val logRow = settingRow(GeneratedStrings.t("诊断日志"), logValue)
    logRow.setOnClickListener { shell.openLog() }

    // 崩溃记录：和诊断日志分开两个入口。用户报「闪退」时先看这一页，
    // 它只收未捕获异常与 panic，不会被几百行运行日志淹掉。
    val crashValue = rowValue()
    crashValue.text = CrashLog.summary()
    val crashRow = settingRow(GeneratedStrings.t("崩溃记录"), crashValue)
    crashRow.setOnClickListener { shell.openCrashes() }
    footer.addView(
      sectionCard(listOf(notifyRow, logRow, crashRow)),
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )

    val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    column.addView(header, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    // height=0 + weight=1：滚动区吃掉顶栏以下的全部高度，设置项跟着电脑卡一起滚。
    column.addView(scroller, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    addView(column, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  /**
   * 重画这一页。
   *
   * 卡片区按读数指纹短路：状态推送没改变机器与线路读数时，原卡片留在原地，
   * 手指正按着的按钮不会被换掉，滚动位置也不会弹回顶部。底栏数值原地改文本。
   *
   * 由 NativeShell 在 bootstrap / sessions 刷新、以及设置页打开时调用。
   */
  fun render(force: Boolean = false) {
    renderCards(force)
    renderFooter()
  }

  // ---- 卡片区 ----

  private fun renderCards(force: Boolean = false) {
    val servers = shell.servers()
    pageCount.text = GeneratedStrings.t("{count} 台", mapOf("count" to servers.size.toString()))
    // 指纹只收这一页真正画出来的读数：线路状态每拍都推，多数拍与上次完全相同。
    val signature = servers.joinToString("\u001f") { server ->
      val st = shell.statuses.firstOrNull { it.id == server.id }
      listOf(
        // 主题换了也要重建卡片，否则指纹相同时颜色还停在上一种主题。
        Theme.isDark(activity).toString(),
        server.id, server.name, server.platform,
        server.lanUrl, server.wanUrl, server.tailcatUrl,
        st?.online?.toString().orEmpty(),
        st?.lanOk?.toString().orEmpty(), st?.lanConnMs?.toString().orEmpty(),
        st?.wanOk?.toString().orEmpty(), st?.wanConnMs?.toString().orEmpty(),
        st?.tailcatOk?.toString().orEmpty(), st?.tailcatConnMs?.toString().orEmpty(),
      ).joinToString("\u001e")
    }
    if (!force && signature == cardsSignature) return
    cardsSignature = signature
    cardsBox.removeAllViews()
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
      setPadding(dp(14f), dp(10f), dp(14f), dp(6f))
      background = Theme.rounded(p.paper, dp(14f).toFloat(), p.line, dp(1f).toFloat())
    }

    val head = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    head.addView(
      Glyphs.Platform(activity, p.clayText, platformKind(server.platform), 24f),
      LinearLayout.LayoutParams(dp(24f), dp(24f)).apply { rightMargin = dp(10f) },
    )
    val name = Theme.text(activity, 17f, p.ink, bold = true).apply {
      text = server.name.ifEmpty { GeneratedStrings.t("未命名电脑") }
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
      val stateBox = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
      }
      stateBox.addView(
        Glyphs.Dot(activity, if (st.online) p.lan else p.off, 5f),
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          rightMargin = dp(6f)
        },
      )
      stateBox.addView(
        Theme.text(activity, 12f, if (st.online) p.lan else p.off).apply {
          text = if (st.online) GeneratedStrings.t("在线") else GeneratedStrings.t("离线")
        },
      )
      head.addView(
        stateBox,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          leftMargin = dp(8f)
        },
      )
    }
    card.addView(head, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    // 三条线路并列，称呼与抽屉、诊断面板一致。
    card.addView(divider())
    card.addView(lineRow(GeneratedStrings.t("内网"), server.lanUrl, st?.lanOk, st?.lanConnMs ?: 0L))
    card.addView(divider())
    card.addView(lineRow(GeneratedStrings.t("中转"), server.wanUrl, st?.wanOk, st?.wanConnMs ?: 0L))
    if (server.tailcatUrl.isNotEmpty()) {
      card.addView(divider())
      card.addView(lineRow("Tailcat", server.tailcatUrl, st?.tailcatOk, st?.tailcatConnMs ?: 0L))
    }

    card.addView(divider())
    val actions = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      setPadding(0, dp(2f), 0, 0)
    }
    actions.addView(
      textButton(GeneratedStrings.t("编辑"), p.muted) { AddServerDialog(activity, shell, server).show() },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    actions.addView(
      textButton(GeneratedStrings.t("删除"), p.off) { confirmDelete(server) },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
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
    box.addView(Theme.text(activity, 15f, p.ink).apply { text = GeneratedStrings.t("还没有添加电脑") })
    box.addView(Theme.text(activity, 13f, p.muted).apply {
      text = GeneratedStrings.t("点右上角 ＋ 添加，或从电脑上的 dsh-pocket 设置页扫码")
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(0, dp(8f), 0, 0)
    })
    return box
  }

  /** 一条线路：标签 + 单行地址 + 状态胶囊。地址为空时右侧不画状态，只写「未填写」。 */
  private fun lineRow(label: String, url: String, ok: Boolean?, ms: Long): LinearLayout {
    val p = palette
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = dp(36f)
      setPadding(0, dp(2f), 0, dp(2f))
    }
    row.addView(
      Theme.text(activity, 12f, p.muted).apply { text = label },
      LinearLayout.LayoutParams(dp(48f), ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    val address = Theme.text(activity, 11f, if (url.isEmpty()) p.faint else p.ink, Theme.Face.MONO).apply {
      text = if (url.isEmpty()) GeneratedStrings.t("未填写") else url
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    row.addView(
      address,
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { rightMargin = dp(8f) },
    )
    // 只有拿到过状态才画延迟：没探测过就写「不通」同样是假信息。
    if (url.isNotEmpty() && ok != null) {
      val side = Theme.text(activity, 12f, if (ok) p.lan else p.off, bold = true).apply {
        text = if (ok) "$ms ms" else GeneratedStrings.t("不通")
        background = Theme.rounded(p.inset, dp(8f).toFloat())
        setPadding(dp(8f), dp(3f), dp(8f), dp(3f))
      }
      row.addView(side, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    return row
  }

  private fun badge(text: String): TextView =
    Theme.text(activity, 11f, palette.muted).apply {
      this.text = text
      setPadding(dp(8f), dp(3f), dp(8f), dp(3f))
      background = Theme.rounded(palette.inset, dp(8f).toFloat())
    }

  /**
   * 平台徽标。地址簿里存空串表示「自动」——新加的机器还没上报过平台。
   */
  private fun platformLabel(platform: String): String = when (platform) {
    "darwin" -> "macOS"
    "win32" -> "Windows"
    "linux" -> "Linux"
    else -> GeneratedStrings.t("自动")
  }

  /** 图标用的平台标识，和展示用的中文名分开。 */
  private fun platformKind(platform: String): String = when (platform) {
    "darwin" -> "mac"
    "win32" -> "win"
    else -> "unknown"
  }

  // ---- 底栏 ----

  private fun renderFooter() {
    val version = shell.bootstrap.version
    versionValue.text = if (version.isBlank()) "—" else version

    // 主题色是 App 级偏好，和当前连着哪台电脑无关。
    val accent = ThemeColorPrefs.custom(activity)
    themeValue.text = if (accent == null) GeneratedStrings.t("陶土") else ThemeColorPrefs.currentHex(activity)

    // 语言值跟着本地偏好走；切换后重挂壳会重建本页，这里再刷一次读数。
    val lang = LocalePrefs.current(activity)
    languageValue.text = GeneratedStrings.LANG_LABELS[lang] ?: lang

    // 通知是 App 级偏好，显示的是本地总开关，和当前连着哪台电脑无关。
    notifyValue.text = if (NotifyPrefs.enabled(activity)) GeneratedStrings.t("已开") else GeneratedStrings.t("已关")
  }

  private fun settingRow(label: String, value: TextView): LinearLayout {
    val p = palette
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = dp(48f)
      setPadding(dp(16f), 0, dp(16f), 0)
      isClickable = true
    }
    row.addView(
      Theme.text(activity, 14f, p.ink).apply { text = label },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    row.addView(value, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    row.addView(
      Theme.text(activity, 16f, p.faint).apply { text = "›" },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = dp(8f)
      },
    )
    return row
  }

  /** 设置项的卡片外壳：行间细线只在相邻两行之间出现。 */
  private fun sectionCard(rows: List<View>): LinearLayout {
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      background = Theme.rounded(palette.paper, dp(12f).toFloat(), palette.line, dp(1f).toFloat())
    }
    rows.forEachIndexed { index, row ->
      box.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      if (index < rows.size - 1) box.addView(divider())
    }
    return box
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
    Theme.text(activity, 14f, color).apply {
      text = label
      gravity = Gravity.CENTER
      minimumHeight = dp(44f)
      setPadding(dp(8f), dp(6f), dp(8f), dp(6f))
      setOnClickListener { onClick() }
    }

  private fun groupLabel(text: String): TextView =
    Theme.text(activity, 12f, palette.muted, bold = true).apply {
      this.text = text
      setPadding(dp(2f), dp(10f), dp(2f), dp(4f))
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
      background = Theme.rounded(p.paper, dp(16f).toFloat())
    }
    box.addView(Theme.text(activity, 16f, p.ink, bold = true).apply { text = GeneratedStrings.t("删除这台电脑？") })
    box.addView(Theme.text(activity, 13f, p.muted).apply {
      text = GeneratedStrings.t("只从这台手机的地址簿里移除「{name}」，电脑上的设置不动。", mapOf("name" to server.name.ifEmpty { "未命名电脑" }))
      setPadding(0, dp(8f), 0, 0)
    })

    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
      setPadding(0, dp(8f), 0, 0)
    }
    bar.addView(textButton(GeneratedStrings.t("取消"), p.ink2) { dialog.dismiss() })
    bar.addView(
      textButton(GeneratedStrings.t("删除"), p.off) {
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
