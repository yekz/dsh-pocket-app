package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import org.json.JSONArray
import org.json.JSONObject
import java.text.DecimalFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 右侧抽屉，原生版。和左侧的 `DrawerView` 对称：一个贴左缘、一个贴右缘。
 *
 * 现在里面只放了一件东西——积分面板，但容器本身是通用的：标题行 + 滚动区，
 * 换内容只要换 [render] 认的数据，不叫 CreditsView 就是为了下一样东西进来时不用改名。
 *
 * 为什么必须搬出来：之前面板画在远程页里（`#__pocket_credits`），被 WebView 的边界裁着。
 * WebView 为顶栏底栏让出了上下两条边距，所以页面里的面板 top:0/bottom:0 只够得到正文带，
 * 够不到那两行。为了让它「贴满全高」，只能反过来把顶底栏藏掉——那就和左侧抽屉对不上了：
 * 左边是推开，右边是顶底栏凭空消失。
 *
 * 挂在 host 上（和抽屉、设置页同一层，位于 WebView 之上）之后这两件事一起解决：面板真的
 * 铺满全高；顶底栏不再需要藏，改成跟正文一起被推开。
 *
 * 积分在宿主侧取：Rust 按机器聚合，经 credits 事件推来，壳按 currentServerId
 * 选当前机器的快照交给这里。页面 `rightSet` 推来的旧快照只在 host 通路没数据时兜底，
 * 避免多 WebView 下最后推的那台覆盖前一台。产物区独立于积分，nodata 不清产物。
 */
class RightDrawerView(context: Context, private val shell: ShellActions) : FrameLayout(context) {

  companion object {
    /** 与 lib/artifacts.mjs 的 FILE_DOWNLOAD_PATH 同值；test/guards/native-shell.test.js 盯三处对齐。 */
    const val FILE_DOWNLOAD_PATH = "/__dsh-pocket/file"

    /** 可预览扩展名来自契约生成物，与网页端共用同一集合。 */
    private val PREVIEW_EXT = GeneratedContracts.PREVIEW_EXTENSIONS.toSet()

    /**
     * 图片扩展名：单独一档，走图片查看器而不是文本查看器。
     *
     * 不在 [PREVIEW_EXT] 里另立一套判据，因为两者的出口不同：
     * 文本进 CodeViewerView 画字，图片进 ImageViewerDialog 贴图。
     * 图片塞进文本表只会显示一堆乱码，所以判顺序必须是「先图片、后文本」。
     */
    private val IMAGE_EXT = setOf("png", "jpg", "jpeg", "webp", "gif", "bmp")

    /** 按文件名判是否图片。与 [isPreviewable] 一样只认末段扩展名。 */
    fun isImage(name: String): Boolean {
      val base = name.substringAfterLast('/').substringAfterLast('\\')
      val dot = base.lastIndexOf('.')
      if (dot <= 0) return false
      return IMAGE_EXT.contains(base.substring(dot + 1).lowercase())
    }

    /** 按文件名判是否 App 内预览。Dockerfile / Makefile / .gitignore 也算文本。 */
    fun isPreviewable(name: String): Boolean {
      val base = name.substringAfterLast('/').substringAfterLast('\\')
      val dot = base.lastIndexOf('.')
      if (dot <= 0) {
        val upper = base.uppercase()
        return upper == "DOCKERFILE" || upper == "MAKEFILE" || upper == "GITIGNORE"
      }
      return PREVIEW_EXT.contains(base.substring(dot + 1).lowercase())
    }
  }

  private val p = Theme.palette(context)
  /** 两块标题行各自的时间：产物来自产物快照，积分来自积分快照。两条数据路各带各的。 */
  private var artifactAt = 0L
  private var creditsAt = 0L
  /** Rust 首轮 loading 帧到达时置位，真实快照到达后清零。只影响骨架与提示文案。 */
  private var creditsLoading = true
  private var artifactsLoading = true
  private val body = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
  private val scroll = ScrollView(context).apply {
    isVerticalScrollBarEnabled = false
    addView(body, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
  }

  /** 上一次画的快照签名（积分内容 + 产物内容）。一样就不重画，免得打断正在滚的列表。 */
  private var signature = ""
  /** 页面 rightSet 推来的旧积分快照，只在 host 通路没数据时兜底。 */
  private var creditsJson: String? = null
  /** host 积分（credits 事件）：当前机器的原始快照 + 同帧 error / at。 */
  private var hostSnapshotJson: String? = null
  private var hostError: String = ""
  private var hostAt: Long = 0L
  private var artifactServers: List<ArtifactServer> = emptyList()
  /** 下载链接的回环基址（http://127.0.0.1:<relayPort>），由宿主在拿到中继端口后设进来。 */
  /** 每台机器各有回环端口，切机器后不能沿用事件到达时那一台的基址。 */
  private var artifactBaseUrls: MutableMap<String, String> = HashMap()

  init {
    // 面板铺满全高，会盖到顶底栏那两行，也就会压到状态栏下面；让系统栏的 inset 变成内边距。
    fitsSystemWindows = true
    // 四角直角：面板是整块画布的一部分，圆角只会在屏幕边缘切出一条缝。
    setBackgroundDrawable(Theme.rounded(p.paper))

    addView(
      View(context).apply { setBackgroundColor(p.line) },
      LayoutParams(Theme.dp(context, 1f).coerceAtLeast(1), LayoutParams.MATCH_PARENT).apply { gravity = Gravity.START },
    )

    val column = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(0, 0, 0, 0)
    }
    addView(column, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))

    // 右抽屉不设顶栏与关闭按钮：两块（产物、积分）是同级章节，标题直接起排。
    // 关闭交给右缘拖拽手势 / Android 返回键（见 NativeShell.settleRight / onBackPressed）。
    column.addView(scroll, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))

    // 先铺一帧骨架。三块标题常驻，用户看得出模块在等数据，而不是被撤掉。
    render(null)
  }

  /** 只读 Rust 快照顶层的 loading 字段，不碰服务器行结构。 */
  private val sinkListener = object : NativeShellSink.Listener {
    override fun onEvent(kind: String, payloadJson: String) {
      if (kind != NativeShellSink.KIND_CREDITS && kind != NativeShellSink.KIND_ARTIFACTS) return
      val loading = runCatching { JSONObject(payloadJson).optBoolean("loading", false) }.getOrDefault(false)
      if (kind == NativeShellSink.KIND_CREDITS) {
        if (creditsLoading != loading) {
          creditsLoading = loading
          post { paint() }
        }
      } else if (artifactsLoading != loading) {
        artifactsLoading = loading
        post { paint() }
      }
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    NativeShellSink.add(sinkListener)
  }

  override fun onDetachedFromWindow() {
    NativeShellSink.remove(sinkListener)
    super.onDetachedFromWindow()
  }

  /** 千分位；没有数值写破折号，不写 0——0 是「真的没积分」。 */
  private fun num(n: Double): String =
    if (n.isNaN() || n.isInfinite()) "—" else DecimalFormat("#,###").format(Math.round(n))

  private fun optNum(o: JSONObject?, key: String): Double = o?.optDouble(key, Double.NaN) ?: Double.NaN

  /** JSON 里的 null 经 optString 会变成字符串 "null"（会原样画到屏幕上），统一当空看。 */
  private fun str(o: JSONObject?, key: String): String {
    val v = o?.optString(key, "") ?: ""
    return if (v == "null" || v == "NULL") "" else v
  }

  /**
   * 画一份快照。传 null 或空串就是空态。
   *
   * 整体重建而不是原地改文字：原生这边一屏最多几十行，重建一次不到一帧；
   * 滚动位置自己存取，所以不会像网页那样必须「滚动中跳过刷新」。
   */
  fun render(json: String?) {
    // 旧插件兜底路：只在 host 快照缺席时生效，不覆盖 host 数据。
    creditsJson = json
    paint()
  }

  /**
   * host 积分入口（Rust push_event("credits") → NativeShell.onEvent → 这里）。
   * [snapshotJson] 是当前机器的原始积分快照（可能为空），[error] 是取数失败说明，
   * [at] 是快照时间。host 通路优先于页面 rightSet 推来的 creditsJson。
   */
  fun renderHostCredits(snapshotJson: String?, error: String, at: Long) {
    hostSnapshotJson = snapshotJson
    hostError = error
    hostAt = at
    paint()
  }

  /**
   * 产物事件入口（Rust push_event("artifacts") → NativeShell.onEvent → 这里）。
   * [servers] 是整份快照里的机器行，[baseUrl] 是本机回环绝对地址（http://127.0.0.1:<端口>）；
   * token 不在这里拼——LineRelay 会给每个请求自动补当前线路的 token。
   */
  fun renderArtifacts(servers: List<ArtifactServer>, baseUrls: Map<String, String>) {
    artifactServers = servers
    artifactBaseUrls = HashMap(baseUrls)
    paint()
  }

  /**
   * 当前这台机器的产物行：只按宿主传来的当前机器 id 认。
   *
   *  early bootstrap 时 currentServerId 还没到，才退第一条有数据的；一旦认了机器，
   *  绝不能拿别台机器的 HTTP 503 或产物盖在当前机器上——那正是「串机器」。
   */
  private fun currentArtifacts(): ArtifactServer? {
    val want = shell.currentServerId
    if (want.isNotEmpty()) return artifactServers.firstOrNull { it.id == want }
    return artifactServers.firstOrNull { it.artifacts.isNotEmpty() || it.error.isNotEmpty() }
  }

  private fun paint() {
    // host 快照优先；页面 rightSet 的 creditsJson 仅作旧插件兜底。
    val useHost = !hostSnapshotJson.isNullOrBlank() || hostError.isNotEmpty() || hostAt > 0L
    val json = if (useHost) hostSnapshotJson else creditsJson
    val data = try {
      if (json.isNullOrBlank()) null else JSONObject(json)
    } catch (e: Exception) {
      null
    }
    // nodata 只在页面兜底路认：host 通路已在时它不代表当前机器，更不能清屏。
    val nodata = !useHost && data != null && data.optBoolean("nodata", false)
    // 产物区独立于积分存在：积分还没推来时，产物也该能单独画。
    val cur = currentArtifacts()
    val git = cur?.project?.git ?: GitInfo()
    loadModeLabel()
    val gitSig = "|G:" + git.error + ":" + git.truncated + ":" + git.additions + ":" + git.deletions +
      ":" + git.staged.joinToString("|") { it.code + it.path + it.abs } +
      ":" + git.changed.joinToString("|") { it.code + it.path + it.abs }
    val artifactsSig = cur?.let { s ->
      val proj = s.project
      s.error + "|" + s.artifacts.joinToString("|") { it.path + ":" + it.name + ":" + it.source } +
        // 环境卡片的机器 / 项目 / 分支也进签名：切会话、切机器、切 worktree 都要重画。
        "|P:" + s.name + ":" + proj.cwd + ":" + proj.branch + ":" + proj.detached +
        ":" + proj.worktreePath + ":" + proj.linked + ":" + proj.error + ":" + modeLabel
    } ?: ""
    // 两路都还没到也照画三块骨架，不再整屏撤成一行提示。
    artifactAt = cur?.at ?: 0L
    creditsAt = if (useHost) hostAt else (data?.optLong("at", 0L) ?: 0L)
    // 签名只看内容，不看 at：两个 at 每轮都变，按 at 比对就是 2 秒整屏重建一次，
    // 屏幕上表现为不停闪。host 错误 / nodata / 产物都进签名，改了就得重画；
    // 时间戳单独更新，不牵动列表。
    val totals = data?.optJSONObject("totals")
    val totalsStr = if (totals == null) "" else totals.toString()
    val quotaStr = data?.optJSONObject("goQuota")?.toString() ?: ""
    val sig = totalsStr + "|" + (data?.optJSONArray("groups")?.toString() ?: "") +
      "|" + (data?.let { str(it, "status") } ?: "") + "|Q:" + quotaStr + "|A:" + artifactsSig + gitSig +
      "|E:" + hostError + "|N:" + nodata
    if (sig == signature) {
      // 内容没变也要刷新两块标题行的时间，否则时间会冻在上一次重画那一刻。
      refreshSectionTimes()
      return
    }
    signature = sig

    val keepY = scroll.scrollY
    body.removeAllViews()
    artifactTimeView = null
    creditsTimeView = null
    // 环境卡片在最前，其后依次是会话产物、积分。三块常驻，缺数据的那块画骨架。
    body.addView(environmentSection(cur) ?: environmentSkeleton())
    body.addView(divider())
    body.addView(artifactsSection(cur) ?: artifactsSkeleton())
    // 积分插件没装时整节不画，也不留空态说明；宿主路由仍在，只是没有数据可显示。
    val pluginInstalled = data?.optBoolean("pluginInstalled", true) ?: true
    if (pluginInstalled) {
      body.addView(divider())
      when {
        nodata -> body.addView(creditsPlaceholder(GeneratedStrings.t("还没有积分数据。页面没有发布 __DCC_CREDITS__。")))
        hostError.isNotEmpty() -> body.addView(creditsPlaceholder(hostError))
        totals == null -> body.addView(creditsPlaceholder(
          if (creditsLoading) GeneratedStrings.t("正在读取积分…") else GeneratedStrings.t("还没有读到积分数据。")
        ))
        else -> {
          // OpenCode Go 三窗口额度放在积分区最上面：用户先看循环额度，再看余额榜。
          val quota = data!!.optJSONObject("goQuota")
          val quotaSection = if (quota != null) goQuotaSection(quota) else null
          if (quotaSection != null) {
            body.addView(quotaSection)
            body.addView(divider(12f))
          }
          body.addView(creditsSection(data, totals))
        }
      }
    }
    scroll.post { scroll.scrollTo(0, keepY) }
  }

  /** 内容没变时只改两块标题行的时间TextView，不重建列表（避免 2 秒整屏闪）。 */
  private fun refreshSectionTimes() {
    artifactTimeView?.text = if (artifactAt > 0L) clock(artifactAt) else ""
    creditsTimeView?.text = if (creditsAt > 0L) clock(creditsAt) else ""
  }

  private var artifactTimeView: android.widget.TextView? = null
  private var creditsTimeView: android.widget.TextView? = null

  /** 本地变更展开态。签名相同不重画时也要留住，重画后按这个值恢复。 */
  private var changesExpanded = false
  /** 当前会话的模式名，与聊天页模式 chip 同源；读不到就不画这一行。 */
  private var modeLabel = ""
  private var modeKey = ""

  /** 模式按机器 + 会话同步一次；每次进新会话都要重读当前 preset，和聊天页口径一致。 */
  private fun loadModeLabel() {
    val serverId = shell.currentServerId
    val sessionId = shell.currentSessionId
    val key = serverId + ":" + sessionId
    if (key == modeKey || sessionId.isEmpty()) return
    modeKey = key
    NativeModeMemory.syncOnce(context, serverId, shell.relayPort, sessionId) { snap ->
      post {
        val id = snap.current.ifEmpty { snap.defaultId }
        val name = snap.modes.firstOrNull { it.id == id }?.name.orEmpty()
        if (name != modeLabel) {
          modeLabel = name
          paint()
        }
      }
    }
  }

  /** 时间戳 → HH:mm。两条数据路各带各的，不再共用顶栏那一处。 */
  private fun clock(ms: Long): String = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(ms))

  /**
   * 环境卡片：机器 / 模式 / 项目 / 分支 / 本地变更，画在所有章节最前。
   * 项目信息与 Git 合成同一张卡；本地变更那行点一下展开文件列表。
   * 没有机器行（老插件 / 还没取到产物快照）就整节不画，不占一条空标题。
   */
  private fun environmentSection(cur: ArtifactServer?): View? {
    if (cur == null) return null
    val proj = cur.project
    val git = proj.git
    if (proj.cwd.isEmpty() && proj.worktreePath.isEmpty() && proj.error.isEmpty()
      && git.staged.isEmpty() && git.changed.isEmpty() && git.error.isEmpty()) return null
    val box = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(Theme.dp(context, 12f), Theme.dp(context, 18f), Theme.dp(context, 12f), Theme.dp(context, 10f))
    }
    box.addView(dash())
    // 与产物同一帧到来，没有独立时间戳：标题右侧留空。
    box.addView(sectionHead(GeneratedStrings.t("环境"), Theme.text(context, 12f, p.muted, Theme.Face.MONO), ""))
    box.addView(envRow(GeneratedStrings.t("机器"), cur.name.ifBlank { GeneratedStrings.t("本机") }))
    if (modeLabel.isNotEmpty()) box.addView(envRow(GeneratedStrings.t("模式"), modeLabel))
    box.addView(envRow(GeneratedStrings.t("项目"), projectLabel(proj.cwd)))
    val branchValue = buildString {
      when {
        proj.error.isNotEmpty() -> append(proj.error)
        proj.branch.isEmpty() -> append("—")
        else -> {
          append(proj.branch)
          if (proj.linked) {
            // 关联工作树并进同一行，不再单占一条：目录名通常与分支同名。
            val wt = proj.worktreePath.substringAfterLast('/')
            if (wt.isNotEmpty()) append(" · ").append(wt)
          } else if (proj.detached) append(GeneratedStrings.t("（游离 HEAD）"))
        }
      }
    }
    box.addView(envRow(GeneratedStrings.t("分支"), branchValue))

    val total = git.staged.size + git.changed.size
    val changeRow = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, Theme.dp(context, 4f), 0, Theme.dp(context, 4f))
    }
    val changeLabel = Theme.text(context, 11f, p.muted, Theme.Face.SANS)
    changeLabel.text = GeneratedStrings.t("本地变更")
    changeRow.addView(changeLabel, LinearLayout.LayoutParams(Theme.dp(context, 76f), LayoutParams.WRAP_CONTENT))
    val changeValue = Theme.text(context, 12.5f, p.ink, Theme.Face.MONO)
    changeValue.text = if (git.error.isNotEmpty()) git.error else GeneratedStrings.t("{total} 个文件", mapOf("total" to total.toString()))
    changeRow.addView(changeValue, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    if (git.additions > 0 || git.deletions > 0) {
      val count = Theme.text(context, 11f, p.faint, Theme.Face.MONO)
      count.text = coloredDiffStat(git.additions, git.deletions)
      changeRow.addView(count, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        leftMargin = Theme.dp(context, 6f)
      })
    }
    val chevron = Theme.text(context, 12f, p.faint, Theme.Face.SANS)
    chevron.text = if (changesExpanded) "▴" else "▾"
    changeRow.addView(chevron, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
      leftMargin = Theme.dp(context, 6f)
    })
    box.addView(changeRow)

    val details = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      visibility = if (changesExpanded) View.VISIBLE else View.GONE
    }
    if (git.error.isNotEmpty()) {
      details.addView(note(git.error))
    } else {
      details.addView(gitGroupHead(GeneratedStrings.t("已暂存"), git.staged.size))
      if (git.staged.isEmpty()) details.addView(note(GeneratedStrings.t("无"))) else for (f in git.staged) details.addView(gitRow(f, proj, true))
      details.addView(gitGroupHead(GeneratedStrings.t("变更"), git.changed.size))
      if (git.changed.isEmpty()) details.addView(note(GeneratedStrings.t("无"))) else for (f in git.changed) details.addView(gitRow(f, proj, false))
      if (git.truncated) details.addView(note(GeneratedStrings.t("每组只显示前 50 项，还有更多改动")))
    }
    changeRow.setOnClickListener {
      changesExpanded = !changesExpanded
      details.visibility = if (changesExpanded) View.VISIBLE else View.GONE
      chevron.text = if (changesExpanded) "▴" else "▾"
    }
    box.addView(details)
    return box
  }

  /** 环境卡片的一行：左标签贴首行，右值按剩余宽度折行，长路径完整可见。 */
  private fun envRow(labelText: String, valueText: String): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.TOP
      setPadding(0, Theme.dp(context, 4f), 0, Theme.dp(context, 4f))
    }
    val label = Theme.text(context, 11f, p.muted, Theme.Face.SANS)
    label.text = labelText
    row.addView(label, LinearLayout.LayoutParams(Theme.dp(context, 76f), LayoutParams.WRAP_CONTENT))
    val value = Theme.text(context, 12.5f, p.ink, Theme.Face.MONO)
    value.text = valueText.ifBlank { "—" }
    // 不设 singleLine / ellipsize：路径比抽屉宽时折行，避免末尾变成省略号。
    row.addView(value, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    return row
  }

  /** 项目行：目录名 · 父目录，home 缩成 ~；路径比抽屉宽时整串折行。 */
  private fun projectLabel(cwd: String): String {
    if (cwd.isEmpty()) return "—"
    val normalized = cwd.trimEnd('/')
    val home = System.getProperty("user.home").orEmpty()
    val short = if (home.isNotEmpty() && (normalized == home || normalized.startsWith(home + "/"))) {
      "~" + normalized.removePrefix(home)
    } else normalized
    val name = normalized.substringAfterLast('/')
    val parent = short.substringBeforeLast('/', "")
    return if (parent.isEmpty()) name else "$name · $parent"
  }

  /**
   * 产物章节（B 版）：陶土短线 + 标题行（会话产物 / 时间 / 项数）+ 每行文件名（可点下载）。
   * 与下面的积分章节同级，不是它的子卡。全是原生 TextView，文件名只走 setText。
   */
  private fun artifactsSection(cur: ArtifactServer?): View? {
    if (cur == null) return null
    val box = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(Theme.dp(context, 12f), Theme.dp(context, 18f), Theme.dp(context, 12f), Theme.dp(context, 10f))
    }
    box.addView(dash())
    val count = if (cur.error.isNotEmpty()) "" else GeneratedStrings.t("{count} 项", mapOf("count" to cur.artifacts.size.toString()))
    artifactTimeView = Theme.text(context, 12f, p.muted, Theme.Face.MONO)
    box.addView(sectionHead(GeneratedStrings.t("会话产物"), artifactTimeView!!, count))
    artifactTimeView?.text = if (artifactAt > 0L) clock(artifactAt) else ""
    if (cur.error.isNotEmpty()) {
      box.addView(note(cur.error))
      return box
    }
    if (cur.artifacts.isEmpty()) {
      box.addView(note(GeneratedStrings.t("暂无产物")))
      return box
    }
    for (a in cur.artifacts) {
      box.addView(artifactRow(a))
    }
    return box
  }

  /** Git 分组小标题：左组名，右计数。展开态下由环境卡片的本地变更行带出来。 */
  private fun gitGroupHead(name: String, size: Int): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, Theme.dp(context, 10f), Theme.dp(context, 12f), Theme.dp(context, 2f))
    }
    val label = Theme.text(context, 11f, p.muted, Theme.Face.SANS_BOLD)
    label.text = name
    row.addView(label, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    val count = Theme.text(context, 11f, p.faint, Theme.Face.MONO)
    count.text = "$size"
    row.addView(count)
    return row
  }

  /** 加减速的共用着色：+ 用增色，− 用删色，其余沿用调用方的淡色。 */
  private fun coloredDiffStat(added: Int, deleted: Int): CharSequence {
    val meta = "+$added −$deleted"
    return SpannableString(meta).apply {
      val plus = meta.indexOf('+')
      val minus = meta.indexOf('−')
      if (plus >= 0) setSpan(ForegroundColorSpan(p.diffAdd), plus, if (minus > plus) minus else length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      if (minus >= 0) setSpan(ForegroundColorSpan(p.diffDel), minus, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
  }
  /** 一行 Git 文件：状态字符 + 路径 + 逐文件增删。点一下进 App 内预览看真实 git diff。 */
  private fun gitRow(f: GitFile, proj: ProjectInfo?, staged: Boolean): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, Theme.dp(context, 5f), 0, Theme.dp(context, 5f))
    }
    val badge = Theme.text(context, 10f, p.clayText, Theme.Face.MONO)
    badge.text = f.code.ifBlank { "?" }
    row.addView(badge, LinearLayout.LayoutParams(Theme.dp(context, 18f), LayoutParams.WRAP_CONTENT))
    val name = Theme.text(context, 12.5f, p.ink, Theme.Face.MONO)
    name.text = f.path.ifBlank { f.display }
    name.isSingleLine = true
    name.ellipsize = android.text.TextUtils.TruncateAt.END
    row.addView(name, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    // 逐文件增删行相对 HEAD；老插件不带这两项时为 0，不画，避免满屏 +0 −0。
    if (f.added > 0 || f.deleted > 0) {
      val stat = Theme.text(context, 10f, p.faint, Theme.Face.MONO)
      stat.text = coloredDiffStat(f.added, f.deleted)
      row.addView(stat, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        leftMargin = Theme.dp(context, 6f)
      })
    }

    val display = f.display.ifBlank { f.path.substringAfterLast('/') }
    val baseUrl = artifactBaseUrls[shell.currentServerId].orEmpty()
    if (baseUrl.isEmpty()) return row
    // abs 由插件算好；旧快照缺 abs 时用项目信息的 cwd 兜底（git status 带 --relative）。
    val base = proj?.cwd.orEmpty().trimEnd('/')
    val abs = f.abs.ifBlank { if (base.isEmpty()) f.path else base + "/" + f.path }
    if (abs.isEmpty()) return row
    val preview = isPreviewable(display)
    val image = isImage(display)
    val scope = if (staged) "staged" else "unstaged"
    val url = baseUrl.trimEnd('/') + FILE_DOWNLOAD_PATH +
      "?path=" + Uri.encode(abs) + "&name=" + Uri.encode(display)
    row.setOnClickListener {
      // 图片必须先判：它是二进制，进文本查看器只会显示乱码。
      when {
        image -> shell.openImageArtifact(abs, display)
        preview -> shell.openArtifact(display, abs, scope, "", "", "")
        else -> shell.confirmDownloadArtifact(url, display, abs)
      }
    }
    return row
  }

  /** 积分章节（B 版）：与产物同级，陶土短线 + 标题行（积分 / 时间 / 渠道数）+ 原积分内容。 */
  private fun creditsSection(data: JSONObject, totals: JSONObject): View {
    val box = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      // 左缩进 12dp，与会话产物章节同轨：dash 与标题行都跟着对齐。
      // 旧版 padding 为 0，横条与标题贴左，比会话产物那节偏了一截。
      setPadding(Theme.dp(context, 12f), 0, 0, 0)
    }
    box.addView(dash())
    val groupCount = data.optJSONArray("groups")?.length() ?: 0
    creditsTimeView = Theme.text(context, 12f, p.muted, Theme.Face.MONO)
    box.addView(sectionHead(GeneratedStrings.t("积分"), creditsTimeView!!, GeneratedStrings.t("{count} 渠道", mapOf("count" to groupCount.toString())), 12f))
    creditsTimeView?.text = if (creditsAt > 0L) clock(creditsAt) else ""
    box.addView(summary(totals))
    val groups = data.optJSONArray("groups") ?: JSONArray()
    for (gi in 0 until groups.length()) {
      val g = groups.optJSONObject(gi) ?: continue
      val accounts = g.optJSONArray("accounts") ?: JSONArray()
      box.addView(groupHead(str(g, "name"), accounts))
      if (accounts.length() == 0) box.addView(note(GeneratedStrings.t("没有可显示的账号")))
      for (ai in 0 until accounts.length()) {
        val a = accounts.optJSONObject(ai) ?: continue
        box.addView(accountRow(a))
      }
    }
    return box
  }

  /** 每章标题上方的一道陶土短线（22×2dp），B 版的签名细节。 */
  private fun dash(): View = View(context).apply {
    setBackgroundDrawable(GradientDrawable().apply {
      setColor(p.clay)
      shape = GradientDrawable.RECTANGLE
    })
  }.also {
    it.layoutParams = LinearLayout.LayoutParams(Theme.dp(context, 22f), Theme.dp(context, 2f)).apply {
      bottomMargin = Theme.dp(context, 10f)
    }
  }

  /** 章节标题行：标题（15sp 粗 ink）+ 时间（等宽，紧跟）+ 计数（等宽，贴右）。
   * countEndInsetDp：计数离容器右边的 dp。容器自己没右 padding 的章节（积分）传 12，
   * 让「9 渠道」不贴抽屉边缘；容器已有右 12dp 的章节（会话产物）用默认 0。 */
  private fun sectionHead(titleText: String, timeView: android.widget.TextView, countText: String, countEndInsetDp: Float = 0f): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, 0, 0, Theme.dp(context, 8f))
    }
    val title = Theme.text(context, 15f, p.ink, Theme.Face.SANS_BOLD)
    title.text = titleText
    row.addView(title)
    row.addView(timeView, LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { leftMargin = Theme.dp(context, 8f) })
    if (countText.isNotEmpty()) {
      val cnt = Theme.text(context, 12f, p.muted, Theme.Face.MONO)
      cnt.text = countText
      // 0dp + 1f 权重让计数占满右侧剩余宽度。水平 LinearLayout 里 LayoutParams.gravity
      // 只管垂直方向，水平贴右必须设 TextView 自身 gravity=END。
      // 高度 MATCH_PARENT 配 CENTER_VERTICAL：与标题垂直居中，不会贴顶。
      // 8dp 左间距避免时间紧跟计数时粘成「00:338渠道」。
      cnt.gravity = Gravity.END or Gravity.CENTER_VERTICAL
      row.addView(cnt, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f).apply {
        leftMargin = Theme.dp(context, 8f)
        rightMargin = Theme.dp(context, countEndInsetDp)
      })
    }
    return row
  }

  /** 模块之间的一条淡线。 */
  private fun divider(verticalDp: Float = 0f): View = View(context).apply {
    setBackgroundColor(p.line)
  }.also {
    it.layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, 1,
    ).apply {
      leftMargin = Theme.dp(context, 12f)
      rightMargin = Theme.dp(context, 12f)
      topMargin = Theme.dp(context, verticalDp)
      bottomMargin = Theme.dp(context, verticalDp)
    }
  }

  /** 一行产物：左边文件名（点一下下载），右边来源 / 增删行数。 */
  private fun artifactRow(a: Artifact): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, Theme.dp(context, 5f), 0, Theme.dp(context, 5f))
    }
    val name = Theme.text(context, 12.5f, p.clayText, Theme.Face.SANS)
    name.text = a.name.ifBlank { a.path.ifBlank { GeneratedStrings.t("产物") } }
    name.isSingleLine = true
    name.ellipsize = android.text.TextUtils.TruncateAt.END
    row.addView(name, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    val meta = when (a.source) {
      "delivered" -> GeneratedStrings.t("交付")
      "changed" -> if (a.added != 0 || a.deleted != 0) GeneratedStrings.t("改动 +{added} −{deleted}", mapOf("added" to a.added.toString(), "deleted" to a.deleted.toString())) else GeneratedStrings.t("改动")
      else -> ""
    }
    // 改动数双色：新增用绿、删除用红。颜色取调色板语义色，不写死字面量；
    // 其它来源（交付 / 无增删）回退单色 meta，不套 Span。
    val metaText: CharSequence = if (a.source == "changed" && (a.added != 0 || a.deleted != 0)) {
      SpannableString(meta).apply {
        val plus = meta.indexOf('+')
        val minus = meta.indexOf('−')
        if (plus >= 0) setSpan(ForegroundColorSpan(p.diffAdd), plus, if (minus > plus) minus else length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        if (minus >= 0) setSpan(ForegroundColorSpan(p.diffDel), minus, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
    } else meta
    if (meta.isNotEmpty()) {
      val m = Theme.text(context, 10f, p.faint, Theme.Face.MONO)
      m.text = metaText
      row.addView(m, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        leftMargin = Theme.dp(context, 6f)
      })
    }
    // 点击分流：图片进图片查看器，代码 / Markdown 走 App 内文本查看器，其余先确认再下载。
    // 两条 URL 的 token 都由 LineRelay 按当前线路自动补，这里不手拼（它也没有 token 明文）。
    val baseUrl = artifactBaseUrls[shell.currentServerId].orEmpty()
    if (a.path.isNotEmpty() && baseUrl.isNotEmpty()) {
      val base = baseUrl.trimEnd('/')
      val display = a.name.ifBlank { a.path }
      if (isImage(display)) {
        // 图片是二进制，进文本查看器只会是乱码；判在可预览之前。
        row.setOnClickListener { shell.openImageArtifact(a.path, display) }
      } else if (isPreviewable(display)) {
        // 改动项带全 diff 坐标，原生查看器才显示「预览 / diff」切换。
        // seq 用产物快照带的 seq；sessionId/index 只有新插件快照才有，旧插件缺就只有预览。
        val sid: String
        val seq: String
        val idx: String
        if (a.sessionId.isNotEmpty() && a.index >= 0) {
          sid = a.sessionId
          seq = a.seq.toString()
          idx = a.index.toString()
        } else {
          sid = ""
          seq = ""
          idx = ""
        }
        row.setOnClickListener { shell.openArtifact(display, a.path, "", sid, seq, idx) }
      } else {
        val url = base + FILE_DOWNLOAD_PATH +
          "?path=" + Uri.encode(a.path) + "&name=" + Uri.encode(display)
        row.setOnClickListener { shell.confirmDownloadArtifact(url, display, a.path) }
      }
    }
    return row
  }

  private fun summary(totals: JSONObject): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      setPadding(0, 0, Theme.dp(context, 12f), Theme.dp(context, 10f))
    }
    val limited = totals.optInt("limited", 0)
    val cells = listOf(
      GeneratedStrings.t("总积分") to if (totals.optBoolean("hasCredits", true)) num(optNum(totals, "credits")) else "—",
      GeneratedStrings.t("临期") to num(optNum(totals, "expiringSoon")),
      GeneratedStrings.t("限流") to if (limited > 0) GeneratedStrings.t("{count} 个", mapOf("count" to limited.toString())) else "—",
    )
    cells.forEach { (label, value) ->
      val cell = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
      val k = Theme.text(context, 10f, p.muted, Theme.Face.SANS)
      k.text = label
      val v = Theme.text(context, 16f, p.ink, Theme.Face.MONO)
      v.text = value
      v.setPadding(0, Theme.dp(context, 2f), 0, 0)
      cell.addView(k)
      cell.addView(v)
      row.addView(cell, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    }
    return row
  }

  private fun groupHead(name: String, accounts: JSONArray): View {
    var sum = 0.0
    var known = false
    for (ai in 0 until accounts.length()) {
      val c = optNum(accounts.optJSONObject(ai), "credits")
      if (!c.isNaN()) {
        sum += c
        known = true
      }
    }
    val head = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, Theme.dp(context, 10f), Theme.dp(context, 12f), Theme.dp(context, 2f))
    }
    val n = Theme.text(context, 11f, p.muted, Theme.Face.SANS_BOLD)
    n.text = name.ifBlank { GeneratedStrings.t("未命名渠道") }
    head.addView(n, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    val v = Theme.text(context, 11f, p.faint, Theme.Face.MONO)
    v.text = if (known) num(sum) else "—"
    head.addView(v)
    return head
  }

  /** 一行账号：第一行放点 / 名字 / 临期 / 积分，限流全文另起一行。
   * limit 是多行文案，和积分挤在同一水平行会吃满宽度，把临期与积分顶出屏幕。 */
  private fun accountRow(a: JSONObject): View {
    val box = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(0, Theme.dp(context, 5f), Theme.dp(context, 12f), Theme.dp(context, 5f))
    }
    val line = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    val current = a.optBoolean("current", false)
    val dot = View(context).apply {
      setBackgroundDrawable(Theme.ring(context, if (current) p.clay else p.faint))
    }
    line.addView(dot, LinearLayout.LayoutParams(Theme.dp(context, 7f), Theme.dp(context, 7f)).apply {
      rightMargin = Theme.dp(context, 6f)
    })
    val n = Theme.text(context, 12f, if (current) p.clayText else p.ink, Theme.Face.SANS)
    n.text = str(a, "name").ifBlank { GeneratedStrings.t("账号") }
    n.isSingleLine = true
    n.ellipsize = android.text.TextUtils.TruncateAt.END
    line.addView(n, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply {
      rightMargin = Theme.dp(context, 6f)
    })
    val soon = optNum(a, "expiringSoon")
    if (!soon.isNaN() && soon > 0) {
      val ex = Theme.text(context, 10f, p.clayText, Theme.Face.MONO)
      ex.text = GeneratedStrings.t("临期 ") + num(soon)
      line.addView(ex, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        rightMargin = Theme.dp(context, 6f)
      })
    }
    val v = Theme.text(context, 12f, p.ink, Theme.Face.MONO)
    v.text = num(optNum(a, "credits"))
    v.gravity = Gravity.END
    line.addView(v, LinearLayout.LayoutParams(Theme.dp(context, 46f), LayoutParams.WRAP_CONTENT))
    box.addView(line, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))

    val limit = str(a, "limit")
    if (limit.isNotBlank()) {
      val lim = Theme.text(context, 10f, p.faint, Theme.Face.MONO)
      lim.text = limit
      box.addView(lim, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
        // 与名字左对齐：点 7dp + 间距 6dp。
        leftMargin = Theme.dp(context, 13f)
      })
    }
    return box
  }


  /** OpenCode Go 三窗口额度：只在快照带完整 windows 时画，缺字段就不画这一节。 */
  private fun goQuotaSection(quota: JSONObject): View? {
    val windows = quota.optJSONArray("windows") ?: return null
    if (windows.length() != 3) return null
    val box = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(Theme.dp(context, 12f), 0, 0, 0)
    }
    box.addView(dash())
    box.addView(sectionHead(GeneratedStrings.t("OpenCode Go 额度"), Theme.text(context, 12f, p.muted, Theme.Face.MONO), "", 12f))
    val ringRow = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL }
    for (i in 0 until windows.length()) {
      val w = windows.optJSONObject(i) ?: continue
      val raw = optNum(w, "percent")
      val percent = if (raw.isNaN()) 0.0 else raw.coerceIn(0.0, 100.0)
      val arcColor = when (str(w, "level")) {
        "limited" -> p.blocked
        "high" -> p.clayDeep
        else -> p.clay
      }
      val col = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
      }
      col.layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
      col.addView(QuotaRingView(context, percent, p.line, arcColor, p.ink))
      val label = Theme.text(context, 11f, p.ink, Theme.Face.SANS)
      label.text = str(w, "label")
      label.gravity = Gravity.CENTER
      col.addView(label)
      val reset = Theme.text(context, 10f, p.muted, Theme.Face.MONO)
      reset.text = str(w, "resetText")
      reset.gravity = Gravity.CENTER
      col.addView(reset)
      ringRow.addView(col)
    }
    box.addView(ringRow)
    if (quota.optBoolean("monthlyHigh")) {
      val raw = optNum(windows.optJSONObject(2), "percent")
      val pct = if (raw.isNaN()) 0 else raw.toInt()
      val alert = Theme.text(context, 11f, p.blocked, Theme.Face.SANS)
      alert.text = GeneratedStrings.t("月度额度已用 {percent}%", mapOf("percent" to pct.toString()))
      alert.setPadding(Theme.dp(context, 6f), Theme.dp(context, 4f), Theme.dp(context, 6f), Theme.dp(context, 4f))
      box.addView(alert, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { topMargin = Theme.dp(context, 6f) })
    }
    return box
  }

  /** 单个圆环：轨道 + 已用弧 + 圆心百分比，固定 56dp。 */
  private class QuotaRingView(
    context: Context,
    private val percent: Double,
    track: Int,
    arc: Int,
    ink: Int,
  ) : View(context) {
    private val stroke = Theme.dp(context, 6f).toFloat()
    private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      color = track
      strokeWidth = this@QuotaRingView.stroke
    }
    private val arcPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      color = arc
      strokeWidth = this@QuotaRingView.stroke
    }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = ink
      textAlign = Paint.Align.CENTER
      textSize = Theme.dp(context, 13f).toFloat()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      val size = Theme.dp(context, 56f)
      setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
      val cx = width / 2f
      val cy = height / 2f
      val radius = (minOf(width, height) - stroke) / 2f
      canvas.drawCircle(cx, cy, radius, trackPaint)
      val sweep = 360f * (percent / 100.0).toFloat()
      if (sweep > 0f) {
        canvas.drawArc(RectF(cx - radius, cy - radius, cx + radius, cy + radius), -90f, sweep, false, arcPaint)
      }
      val text = "${percent.toInt()}%"
      canvas.drawText(text, cx, cy - (textPaint.descent() + textPaint.ascent()) / 2f, textPaint)
    }
  }
  /** 骨架占位条。用淡线色，数据未到时也能看出这一块大概几行。 */
  private fun skeletonBar(widthDp: Int): View = View(context).apply {
    setBackgroundColor(p.line)
  }.also {
    it.layoutParams = LinearLayout.LayoutParams(
      Theme.dp(context, widthDp.toFloat()), Theme.dp(context, 9f),
    ).apply { topMargin = Theme.dp(context, 7f) }
  }

  /** 环境骨架行：标签用真实字段名，值的位置放占位条。 */
  private fun envSkeletonRow(labelText: String): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.TOP
      setPadding(0, Theme.dp(context, 4f), 0, Theme.dp(context, 4f))
    }
    val label = Theme.text(context, 11f, p.muted, Theme.Face.SANS)
    label.text = labelText
    row.addView(label, LinearLayout.LayoutParams(Theme.dp(context, 76f), LayoutParams.WRAP_CONTENT))
    row.addView(View(context).apply { setBackgroundColor(p.line) },
      LinearLayout.LayoutParams(Theme.dp(context, 120f), Theme.dp(context, 10f)))
    return row
  }

  /** 环境骨架：五个真实字段名常驻，Rust 首轮 loading 期间写「正在读取环境…」。 */
  private fun environmentSkeleton(): View {
    val box = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(Theme.dp(context, 12f), Theme.dp(context, 18f), Theme.dp(context, 12f), Theme.dp(context, 10f))
    }
    box.addView(dash())
    box.addView(sectionHead(GeneratedStrings.t("环境"), Theme.text(context, 12f, p.muted, Theme.Face.MONO), ""))
    for (label in listOf(GeneratedStrings.t("机器"), GeneratedStrings.t("模式"), GeneratedStrings.t("项目"), GeneratedStrings.t("分支"), GeneratedStrings.t("本地变更"))) box.addView(envSkeletonRow(label))
    box.addView(note(if (artifactsLoading) GeneratedStrings.t("正在读取环境…") else GeneratedStrings.t("还没有读到环境数据")))
    return box
  }

  /** 产物骨架：标题与时间行常驻，loading 期间写「正在读取会话产物…」。 */
  private fun artifactsSkeleton(): View {
    val box = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(Theme.dp(context, 12f), Theme.dp(context, 18f), Theme.dp(context, 12f), Theme.dp(context, 10f))
    }
    box.addView(dash())
    val time = Theme.text(context, 12f, p.muted, Theme.Face.MONO)
    artifactTimeView = time
    time.text = if (artifactAt > 0L) clock(artifactAt) else ""
    box.addView(sectionHead(GeneratedStrings.t("会话产物"), time, ""))
    box.addView(note(if (artifactsLoading) GeneratedStrings.t("正在读取会话产物…") else GeneratedStrings.t("还没有读到产物数据")))
    for (w in intArrayOf(150, 108, 132)) box.addView(skeletonBar(w))
    return box
  }

  /** 积分空态与骨架共用一节：错误优先，其余按 loading 决定提示。 */
  private fun creditsPlaceholder(message: String): View {
    val box = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(Theme.dp(context, 12f), 0, 0, 0)
    }
    box.addView(dash())
    val time = Theme.text(context, 12f, p.muted, Theme.Face.MONO)
    creditsTimeView = time
    time.text = if (creditsAt > 0L) clock(creditsAt) else ""
    box.addView(sectionHead(GeneratedStrings.t("积分"), time, "", 12f))
    box.addView(note(message))
    if (creditsLoading && hostError.isEmpty() && !message.startsWith(GeneratedStrings.t("还没有积分数据"))) {
      for (w in intArrayOf(140, 100, 120)) box.addView(skeletonBar(w))
    }
    return box
  }

  private fun note(text: String): View = Theme.text(context, 11f, p.faint, Theme.Face.SANS).apply {
    this.text = text
    // 左 padding 为 0：与所属章节的标题贴齐，右 12dp 留边。
    setPadding(0, Theme.dp(context, 2f), Theme.dp(context, 12f), Theme.dp(context, 6f))
  }

}
