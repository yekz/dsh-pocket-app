package com.yekz.dshpocket.native

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.graphics.Color
import android.os.Build
import android.provider.MediaStore
import android.text.SpannableStringBuilder
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TableLayout
import android.widget.TableRow
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * Markdown 表格全屏查看器。
 * 会话里的表格默认折行；点「全屏查看」进这里看完整内容。
 * 顶栏三操作：复制（TSV，可直接粘进 Excel）、导出 CSV（写系统下载目录）、关闭。
 * 本页是覆盖层，打开时 MainActivity 会禁掉左右抽屉手势，右滑只收本页。
 */
internal class TableViewerView(
  private val activity: Activity,
  private val rows: List<List<String>>,
  private val onClose: () -> Unit,
) : FrameLayout(activity) {

  private val palette: Theme.Palette get() = Theme.palette(activity)
  private val wrap = booleanArrayOf(true)
  private lateinit var tableHost: ScrollView
  private lateinit var table: TableLayout

  init {
    setBackgroundColor(palette.paper)
    val root = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    addView(root, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 10f), Theme.dp(activity, 12f), Theme.dp(activity, 10f))
      background = Theme.rounded(palette.inset, 0f)
    }
    bar.addView(Theme.text(activity, 15f, palette.ink, Theme.Face.SANS_BOLD).apply { text = GeneratedStrings.t("表格") },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
    for (label in listOf(GeneratedStrings.t("复制"), GeneratedStrings.t("导出 CSV"), GeneratedStrings.t("关闭"))) {
      bar.addView(Theme.text(activity, 13f, palette.clayText, Theme.Face.SANS).apply {
        text = label
        setPadding(Theme.dp(activity, 10f), Theme.dp(activity, 4f), Theme.dp(activity, 4f), Theme.dp(activity, 4f))
        setOnClickListener {
          when (label) {
            GeneratedStrings.t("复制") -> copyTsv()
            GeneratedStrings.t("导出 CSV") -> exportCsv()
            GeneratedStrings.t("关闭") -> onClose()
          }
        }
      })
    }
    root.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    table = TableLayout(context).apply { isStretchAllColumns = true }
    tableHost = ScrollView(activity).apply {
      overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
      setBackgroundColor(palette.paper)
      addView(table, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    root.addView(tableHost, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f).apply {
      topMargin = Theme.dp(activity, 8f)
    })

    // 与 CodeViewerView 同一口径：覆盖层挂在 decorView 上，要让开状态栏 inset。
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      val top = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top
      (root.layoutParams as? LayoutParams)?.let {
        it.topMargin = top
        root.layoutParams = it
      }
      insets
    }
    ViewCompat.requestApplyInsets(this)
    render()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    ViewCompat.requestApplyInsets(this)
  }

  private fun render() {
    table.removeAllViews()
    val cols = rows.maxOfOrNull { it.size } ?: 0
    for ((r, row) in rows.withIndex()) {
      val tr = TableRow(context)
      for (c in 0 until cols) {
        val tv = Theme.text(context, 12f, if (r == 0) palette.ink else palette.ink2,
          if (r == 0) Theme.Face.SANS_BOLD else Theme.Face.SANS).apply {
          text = row.getOrNull(c).orEmpty()
          setPadding(Theme.dp(context, 8f), Theme.dp(context, 8f), Theme.dp(context, 8f), Theme.dp(context, 8f))
          gravity = Gravity.START or Gravity.CENTER_VERTICAL
        }
        tr.addView(tv, TableRow.LayoutParams(0, TableRow.LayoutParams.WRAP_CONTENT, 1f))
      }
      table.addView(tr, TableLayout.LayoutParams(TableLayout.LayoutParams.MATCH_PARENT, TableLayout.LayoutParams.WRAP_CONTENT))
      if (r == 0) {
        table.addView(View(context).apply { setBackgroundColor(palette.lineStrong) },
          TableLayout.LayoutParams(TableLayout.LayoutParams.MATCH_PARENT, Theme.dp(context, 1f)))
      }
    }
  }

  private fun tsv(): String = rows.joinToString("\n") { row ->
    row.joinToString("\t") { cell -> cell.replace("\t", " ").replace("\n", " ") }
  }

  private fun copyTsv() {
    val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    cm.setPrimaryClip(ClipData.newPlainText(GeneratedStrings.t("表格"), tsv()))
    Toast.makeText(activity, GeneratedStrings.t("已复制表格"), Toast.LENGTH_SHORT).show()
  }

  private fun csvCell(cell: String): String {
    val safe = cell.replace("\"", "\"\"")
    return if (safe.any { it == ',' || it == '\"' || it == '\n' || it == '\r' }) "\"$safe\"" else safe
  }

  private fun exportCsv() {
    val name = "dsh-pocket-table-" + System.currentTimeMillis() + ".csv"
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      // MediaStore.Downloads 是 API 29+，老设备明确提示而不是崩溃。
      Toast.makeText(activity, GeneratedStrings.t("导出 CSV 需要 Android 10 或更高版本"), Toast.LENGTH_LONG).show()
      return
    }
    val values = ContentValues().apply {
      put(MediaStore.Downloads.DISPLAY_NAME, name)
      put(MediaStore.Downloads.MIME_TYPE, "text/csv")
      put(MediaStore.Downloads.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS)
    }
    val resolver = activity.contentResolver
    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
    if (uri == null) {
      Toast.makeText(activity, GeneratedStrings.t("导出失败：无法创建文件"), Toast.LENGTH_SHORT).show()
      return
    }
    try {
      resolver.openOutputStream(uri)?.use { out ->
        val csv = rows.joinToString("\r\n") { row -> row.joinToString(",") { csvCell(it) } }
        out.write(csv.toByteArray(Charsets.UTF_8))
      }
      Toast.makeText(activity, GeneratedStrings.t("已导出到下载目录：{name}", mapOf("name" to name)), Toast.LENGTH_LONG).show()
    } catch (e: Exception) {
      resolver.delete(uri, null, null)
      Toast.makeText(activity, GeneratedStrings.t("导出失败：{error}", mapOf("error" to (e.message ?: "未知错误"))), Toast.LENGTH_SHORT).show()
    }
  }
}
