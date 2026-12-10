package com.yekz.dshpocket.native

import android.graphics.BitmapFactory
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.yekz.dshpocket.native.Theme.Palette

/**
 * 原生聊天输入区上方的排队消息坞。
 *
 * 布局照 DSH 网页版 QueueDock：多于一条时收成一个「N 条排队消息」页眉，
 * 展开后每行是缩略图 + 文本预览 + 编辑 / 删除 / 插话发送三个动作。
 * 编辑时把预览换成输入框，保存/取消两个动作替代原三个。
 * 本 View 不改队列，只把用户意图交给 onAction，由 NativeChatView 调 lib/native/queue。
 */
class QueueDockView(
  private val activity: android.app.Activity,
  private val palette: Palette,
  private val onAction: (id: String, kind: String, text: String?) -> Unit,
) : LinearLayout(activity) {

  data class Row(val id: String, val text: String, val images: List<NativeQueue.Image>)

  /** 缩略图与三个动作按钮统一尺寸：32dp，不再一行撑得老高。 */
  private val QUEUE_THUMB_DP = 32f
  private val QUEUE_BUTTON_DP = 32f
  private val QUEUE_ICON_DP = 14f
  /** 收起态与输入框同高：输入框收起约 42dp，两端半圆弧半径取一半。 */
  private val DOCK_HEIGHT_DP = 42f
  private val DOCK_RADIUS_DP = 21f

  private var collapsed = true
  private var running = false
  private var rows = emptyList<Row>()
  /** 正在编辑的行；轮询刷新时保留，行消失后自动清除。 */
  private var editingId: String? = null
  private var editingText = ""

  private val header: LinearLayout
  private val countText: TextView
  private val chevron: View
  private val list: LinearLayout

  init {
    orientation = LinearLayout.VERTICAL
    // 圆角与 composer 的 box（18dp）一致，视觉上贴着输入框的那一块。
    // 与输入区同一半径：收起态两端都是半圆弧，两个胶囊并排不出现一个方一个圆。
    background = Theme.rounded(palette.inset, Theme.dp(activity, DOCK_RADIUS_DP).toFloat())
    setPadding(Theme.dp(activity, 8f), Theme.dp(activity, 4f), Theme.dp(activity, 6f), Theme.dp(activity, 4f))

    header = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
    countText = Theme.text(activity, 12f, palette.ink2, Theme.Face.SANS_BOLD).apply {
      text = GeneratedStrings.t("0 条排队消息")
      layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
    }
    chevron = Glyphs.ChevronDown(activity, palette.muted, 11f)
    header.addView(countText)
    header.addView(chevron, LinearLayout.LayoutParams(Theme.dp(activity, 16f), Theme.dp(activity, 16f)))
    header.setOnClickListener { collapsed = !collapsed; renderRows() }
    addView(header, LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, Theme.dp(activity, DOCK_HEIGHT_DP - 8f),
    ))

    list = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    addView(list, LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
    ))
    visibility = View.GONE
  }

  /** 宿主快照更新：只换内容，不重播开合状态。 */
  fun render(snapshot: NativeQueue.Snapshot) {
    running = snapshot.running
    rows = snapshot.items.map { Row(it.id, it.text, it.images) }
    if (editingId != null && rows.none { it.id == editingId }) {
      editingId = null
      editingText = ""
    }
    if (rows.isEmpty()) {
      visibility = View.GONE
      return
    }
    visibility = View.VISIBLE
    countText.text = rows.size.toString() + GeneratedStrings.t(" 条排队消息")
    renderRows()
  }

  private fun renderRows() {
    val expanded = !collapsed || editingId != null || rows.size == 1
    header.visibility = if (rows.size > 1) View.VISIBLE else View.GONE
    list.visibility = if (expanded) View.VISIBLE else View.GONE
    chevron.rotation = if (expanded) 0f else 180f
    if (!expanded) return
    list.removeAllViews()
    for (row in rows) list.addView(buildRow(row))
  }

  private fun buildRow(row: Row): LinearLayout {
    val host = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      // 行高 = 坞高减去上下各 4dp padding：单行坞总高与收起态输入框同为 42dp。
      minimumHeight = Theme.dp(activity, DOCK_HEIGHT_DP - 8f)
      // 32dp 按钮加上下各 1dp 正好 34dp，不会再撑破行高。
      setPadding(0, Theme.dp(activity, 1f), 0, Theme.dp(activity, 1f))
    }
    for (image in row.images) host.addView(buildThumb(image))

    if (editingId == row.id) {
      val editor = EditText(activity).apply {
        setText(editingText)
        setTextSize(14f)
        setTextColor(palette.ink)
        background = null
        maxLines = 3
        setPadding(0, 0, Theme.dp(activity, 4f), 0)
        addTextChangedListener(object : android.text.TextWatcher {
          override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
          override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
            editingText = s?.toString().orEmpty()
          }
          override fun afterTextChanged(s: android.text.Editable?) = Unit
        })
      }
      host.addView(editor, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
      host.addView(actionButton(GeneratedStrings.t("保存排队消息"), "✓", palette.pulse) {
        if (editingText.trim().isNotEmpty()) {
          onAction(row.id, "edit", editingText)
          editingId = null
          editingText = ""
          renderRows()
        }
      })
      host.addView(actionButton(GeneratedStrings.t("取消编辑"), "✕", palette.muted) {
        editingId = null
        editingText = ""
        renderRows()
      })
      return host
    }

    val preview = Theme.text(activity, 13f, palette.ink).apply {
      text = row.text.ifEmpty { if (row.images.isEmpty()) "" else GeneratedStrings.t("图片消息") }
      maxLines = 1
      ellipsize = android.text.TextUtils.TruncateAt.END
      setPadding(Theme.dp(activity, 4f), 0, Theme.dp(activity, 4f), 0)
    }
    host.addView(preview, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
    host.addView(iconButton(GeneratedStrings.t("编辑排队消息"), Glyphs.Pencil(activity, palette.muted, QUEUE_ICON_DP)) {
      editingId = row.id
      editingText = row.text
      renderRows()
    })
    host.addView(iconButton(GeneratedStrings.t("删除排队消息"), Glyphs.Close(activity, palette.muted, QUEUE_ICON_DP)) { onAction(row.id, "remove", null) })
    host.addView(iconButton(GeneratedStrings.t("插话发送"), Glyphs.Send(activity, palette.muted, QUEUE_ICON_DP)) {
      onAction(row.id, "steer", null)
    }.apply { isEnabled = running; alpha = if (running) 1f else 0.35f })
    return host
  }

  /** 40dp 见方的点击区；图标居中，满足小钮也能点。 */
  private fun iconButton(label: String, icon: View, onClick: () -> Unit): FrameLayout =
    FrameLayout(activity).apply {
      contentDescription = label
      addView(icon, FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
      ))
      setOnClickListener { onClick() }
      layoutParams = LinearLayout.LayoutParams(Theme.dp(activity, QUEUE_BUTTON_DP), Theme.dp(activity, QUEUE_BUTTON_DP))
    }

  /** 文字动作钮：✕ / ✓ 没有现成字形，用文本画，点击区与图标钮同尺寸。 */
  private fun actionButton(label: String, glyph: String, color: Int, onClick: () -> Unit): FrameLayout =
    FrameLayout(activity).apply {
      contentDescription = label
      addView(Theme.text(activity, QUEUE_ICON_DP, color).apply { text = glyph; gravity = Gravity.CENTER },
        FrameLayout.LayoutParams(
          FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER,
        ))
      setOnClickListener { onClick() }
      layoutParams = LinearLayout.LayoutParams(Theme.dp(activity, QUEUE_BUTTON_DP), Theme.dp(activity, QUEUE_BUTTON_DP))
    }

  /** 缩略图：base64 只解一次按 40dp 目标采样，避免几十 MB 原图进内存。 */
  private fun buildThumb(image: NativeQueue.Image): View {
    val size = Theme.dp(activity, QUEUE_THUMB_DP)
    val view = ImageView(activity).apply {
      scaleType = ImageView.ScaleType.CENTER_CROP
      contentDescription = GeneratedStrings.t("排队消息图片") + if (image.name.isEmpty()) "" else " " + image.name
      layoutParams = LinearLayout.LayoutParams(size, size).apply { marginEnd = Theme.dp(activity, 4f) }
    }
    val url = image.dataUrl
    if (url.isNullOrEmpty() || !url.contains(",")) {
      view.setBackgroundResource(android.R.color.darker_gray)
      return view
    }
    val bitmap = runCatching {
      val bytes = Base64.decode(url.substring(url.indexOf(',') + 1), Base64.DEFAULT)
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      val target = Theme.dp(activity, QUEUE_THUMB_DP * 2)
      var sample = 1
      while (bounds.outWidth / (sample * 2) >= target && bounds.outHeight / (sample * 2) >= target) sample *= 2
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
    }.getOrNull()
    if (bitmap != null) view.setImageBitmap(bitmap)
    else view.setBackgroundResource(android.R.color.darker_gray)
    return view
  }
}
