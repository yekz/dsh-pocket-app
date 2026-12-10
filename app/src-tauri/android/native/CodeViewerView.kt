package com.yekz.dshpocket.native

import android.app.Activity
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
 * App 内原生代码查看器：按 design/code-viewer-polish 的双态布局。
 *
 * 内容来自手机本地文件（NativeShell 已把电脑上的工作区文件拉到 filesDir），
 * 不再让 WebView 去服务端拼 URL——那会在 403 时把 JSON 错误页直接显示给用户。
 * md / markdown / mdx 的预览态用 Markdown.renderInto 渲染富文本，与聊天正文同套。
 * 其它扩展名仍用 CodeHighlight / JsonHighlight 上色；diff 态用 DiffRender。
 * 三者都与工具卡共用同一套原生渲染，深浅主题自动成立。
 */
internal class CodeViewerView(
  private val activity: Activity,
  private val onClose: () -> Unit,
  private val onLink: (String) -> Unit = {},
) : FrameLayout(activity) {

  private val palette: Theme.Palette get() = Theme.palette(activity)
  private var mode = MODE_PREVIEW

  private val titleView: TextView
  private val subtitleView: TextView
  private val previewTab: TextView
  private val diffTab: TextView
  private val body: ScrollView
  private val content: TextView
  private val rendered: LinearLayout

  private var name: String = ""
  private var markdown = false
  private var previewText: CharSequence = ""
  private var diffText: String = ""

  init {
    setBackgroundColor(palette.paper)
    val root = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    addView(root, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    // 顶栏：返回 + 标题/副标题 + 预览/diff 分段控件。
    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 10f), Theme.dp(activity, 12f), Theme.dp(activity, 10f))
      background = Theme.rounded(palette.inset, 0f)
    }
    val back = Theme.text(activity, 22f, palette.ink, Theme.Face.SANS).apply {
      text = "‹"
      contentDescription = GeneratedStrings.t("返回")
      setOnClickListener { onClose() }
    }
    bar.addView(back, LinearLayout.LayoutParams(Theme.dp(activity, 40f), ViewGroup.LayoutParams.MATCH_PARENT))

    val heading = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    titleView = Theme.text(activity, 15f, palette.ink, Theme.Face.SANS_BOLD).apply { maxLines = 1 }
    subtitleView = Theme.text(activity, 11f, palette.muted, Theme.Face.MONO).apply { maxLines = 1 }
    heading.addView(titleView)
    heading.addView(subtitleView)
    bar.addView(heading, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))

    val segmented = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      background = Theme.rounded(palette.line, Theme.dp(activity, 8f).toFloat())
    }
    previewTab = tab(GeneratedStrings.t("预览")) { switchMode(MODE_PREVIEW) }
    diffTab = tab("diff") { switchMode(MODE_DIFF) }
    segmented.addView(previewTab)
    segmented.addView(diffTab)
    bar.addView(segmented, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    root.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    content = Theme.selectableText(activity, 12.5f, palette.ink2, Theme.Face.MONO).apply {
      setTextIsSelectable(true)
      setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 10f), Theme.dp(activity, 12f), Theme.dp(activity, 24f))
    }
    rendered = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 10f), Theme.dp(activity, 12f), Theme.dp(activity, 24f))
      visibility = View.GONE
    }
    body = ScrollView(activity).apply {
      overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
      setBackgroundColor(palette.paper)
      // ScrollView 只能有一个直接子 View。源码树与渲染树都挂在 stack 里，
      // 由 switchMode 切可见性；直接 addView 两次会在构造期抛 IllegalStateException。
      val stack = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        addView(content, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        addView(rendered, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      }
      addView(stack, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    root.addView(body, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    paintTabs()

    // 这个覆盖层挂在 decorView 上，系统状态栏会压住顶栏。与 LogView / TopBarView
    // 同一口径：读 statusBars inset 让出顶部；横屏沉浸时 inset 归零，式子仍成立。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      val top = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top
      if (top != insetTop) {
        insetTop = top
        (root.layoutParams as? LayoutParams)?.let {
          it.topMargin = top
          root.layoutParams = it
        }
      }
      insets
    }
    ViewCompat.requestApplyInsets(this)
  }

  private var insetTop = -1

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    // 查看器由 showCodeViewer 动态 addView。构造期那次请求早于挂载，首帧拿不到 inset，
    // 状态栏就会压住顶栏。挂载后重问一次，让 inset 监听器把 root.topMargin 设上。
    ViewCompat.requestApplyInsets(this)
  }

  private fun tab(label: String, onClick: () -> Unit): TextView = Theme.text(activity, 12f, palette.ink2, Theme.Face.SANS).apply {
    text = label
    gravity = Gravity.CENTER
    setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 6f), Theme.dp(activity, 12f), Theme.dp(activity, 6f))
    setOnClickListener { onClick() }
  }

  /** 载入本地文件内容；diff 为空时隐藏 diff 页签。 */
  fun load(name: String, text: String, diff: String) {
    this.name = name
    markdown = isMarkdown(name)
    rendered.removeAllViews()
    if (markdown) {
      Markdown.renderInto(activity, palette, rendered, text, onLink = { url -> onLink(url) })
    } else {
      previewText = renderPreview(name, text)
    }
    this.diffText = diff
    titleView.text = name
    val lines = text.lineSequence().count()
    subtitleView.text = languageOf(name) + " · " + lines + GeneratedStrings.t(" 行 · UTF-8")
    diffTab.visibility = if (diff.isEmpty()) View.GONE else View.VISIBLE
    // 有 diff 就进 diff 态：实例初值恒为预览，沿用它会让「有 diff」仍停在源码页。
    switchMode(if (diff.isEmpty()) MODE_PREVIEW else MODE_DIFF)
  }

  private fun renderPreview(name: String, text: String): CharSequence {
    val body = if (JsonHighlight.looksLikeJson(text)) {
      JsonHighlight.render(activity, palette, text)
    } else {
      CodeHighlight.render(activity, palette, text, languageOf(name))
    }
    return body
  }

  private fun isMarkdown(name: String): Boolean = when (name.substringAfterLast('.').lowercase()) {
    "md", "markdown", "mdx" -> true
    else -> false
  }

  private fun languageOf(name: String): String = if (isMarkdown(name)) "Markdown" else when (name.substringAfterLast('.').lowercase()) {
    "json", "jsonc" -> "JSON"
    "ts", "tsx" -> "TypeScript"
    "js", "jsx", "mjs", "cjs" -> "JavaScript"
    "py" -> "Python"
    "go" -> "Go"
    "rs" -> "Rust"
    "kt", "kts" -> "Kotlin"
    "java" -> "Java"
    "sh", "bash", "zsh" -> "Shell"
    "html", "htm", "css", "scss", "less" -> "Web"
    "sql" -> "SQL"
    "yml", "yaml" -> "YAML"
    else -> GeneratedStrings.t("纯文本")
  }

  private fun switchMode(next: String) {
    mode = next
    val showRendered = markdown && mode == MODE_PREVIEW
    rendered.visibility = if (showRendered) View.VISIBLE else View.GONE
    content.visibility = if (showRendered) View.GONE else View.VISIBLE
    if (!showRendered) {
      content.text = if (mode == MODE_DIFF && diffText.isNotEmpty()) DiffRender.render(palette, diffText) else previewText
    }
    body.scrollY = 0
    paintTabs()
  }

  private fun paintTabs() {
    val active = if (mode == MODE_DIFF) palette.clay else palette.clayText
    previewTab.setTextColor(if (mode == MODE_PREVIEW) active else palette.muted)
    diffTab.setTextColor(if (mode == MODE_DIFF) active else palette.muted)
  }

  companion object {
    private const val MODE_PREVIEW = "preview"
    private const val MODE_DIFF = "diff"
  }
}
