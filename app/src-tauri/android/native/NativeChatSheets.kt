package com.yekz.dshpocket.native

import android.app.Activity
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject

/**
 * 聊天页里的底部弹层：模型列表、斜杠命令共用一套。
 *
 * 弹层挂在 [host] 上（聊天页根布局），半透明遮罩铺满，卡片贴底。
 * 遮罩点一下关闭；卡片内部点击不穿透。
 */
class NativeSheet(private val activity: Activity, private val palette: Theme.Palette) {

  /** 一行可选条目：标题 + 可选副标题。 */
  data class Item(val label: String, val sub: String?, val picked: Boolean = false, val onClick: () -> Unit)

  private var overlay: View? = null

  val isOpen: Boolean get() = overlay != null

  fun show(host: ViewGroup, title: String, items: List<Item>) {
    dismiss()
    android.util.Log.i("DshPocket", "sheet open title=" + title + " items=" + items.size)
    val scrim = FrameLayout(activity).apply {
      setBackgroundColor(0x99000000.toInt())
      isClickable = true
      setOnClickListener { dismiss() }
    }
    val card = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      background = Theme.rounded(palette.surface2, Theme.dp(activity, 16f).toFloat())
      setPadding(
        Theme.dp(activity, 14f), Theme.dp(activity, 12f),
        Theme.dp(activity, 14f), Theme.dp(activity, 10f),
      )
      isClickable = true
    }
    card.addView(Theme.text(activity, 11.5f, palette.muted).apply {
      text = title
      setPadding(Theme.dp(activity, 2f), 0, 0, Theme.dp(activity, 6f))
    })
    if (items.isEmpty()) {
      card.addView(Theme.text(activity, 13.5f, palette.muted).apply {
        text = "没有可用项"
        setPadding(Theme.dp(activity, 2f), Theme.dp(activity, 8f), 0, Theme.dp(activity, 8f))
      })
    }
    val list = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    for (item in items) list.addView(row(item))
    val scroller = ScrollView(activity).apply {
      isFillViewport = false
      addView(list)
    }
    card.addView(scroller, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { height = Theme.dp(activity, 320f) })

    scrim.addView(card, FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM,
    ).apply { bottomMargin = Theme.dp(activity, 8f); marginStart = Theme.dp(activity, 8f); marginEnd = Theme.dp(activity, 8f) })
    host.addView(scrim, ViewGroup.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
    ))
    overlay = scrim
  }

  fun dismiss() {
    val view = overlay ?: return
    overlay = null
    (view.parent as? ViewGroup)?.removeView(view)
  }

  private fun row(item: Item): View {
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = Theme.dp(activity, 44f)
      background = Theme.rounded(
        if (item.picked) palette.current else 0x00000000,
        Theme.dp(activity, 10f).toFloat(),
      )
      setPadding(Theme.dp(activity, 8f), Theme.dp(activity, 6f), Theme.dp(activity, 8f), Theme.dp(activity, 6f))
      isClickable = true
      setOnClickListener {
        dismiss()
        item.onClick()
      }
    }
    val labels = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    labels.addView(Theme.text(
      activity, 13.5f, if (item.picked) palette.clayText else palette.ink, bold = item.picked,
    ).apply { text = item.label })
    if (!item.sub.isNullOrEmpty()) {
      labels.addView(Theme.text(activity, 10.5f, palette.muted).apply {
        text = item.sub
        maxLines = 2
      })
    }
    box.addView(labels, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    if (item.picked) box.addView(Glyphs.Dot(activity, palette.clayText, 6f), LinearLayout.LayoutParams(
      Theme.dp(activity, 14f), Theme.dp(activity, 14f),
    ))
    return box
  }
}

/** 提问卡：一条宿主提问 + 选项，选中后统一提交全部题目。 */
object NativeChatWidgets {

  /**
   * 造一张提问卡。[card] 形状 {rpcId, questions:[{id, header?, question?, options?, multiSelect?}]}。
   *
   * 选不了的根因：旧实现单选点一下就提交单题，多题卡被宿主 normalizeAnswers 以
   * 「每题恰好一条 {id, selected[]}」拒绝。这里改成每题先记选中态，底部一次提交全部。
   */
  fun questionCard(
    activity: Activity,
    palette: Theme.Palette,
    card: JSONObject,
    onSubmit: (List<Pair<String, List<String>>>) -> Unit,
  ): View {
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      background = Theme.rounded(palette.surface2, Theme.dp(activity, 12f).toFloat(), palette.line, 1f)
      setPadding(
        Theme.dp(activity, 12f), Theme.dp(activity, 10f),
        Theme.dp(activity, 12f), Theme.dp(activity, 10f),
      )
    }
    // 每题的选中值。单选取一个、多选累加；key 是题 id。
    val picked = LinkedHashMap<String, MutableList<String>>()
    val questions = card.optJSONArray("questions") ?: JSONArray()
    if (questions.length() == 0) {
      box.addView(Theme.text(activity, 13.5f, palette.ink).apply { text = card.optString("question", "需要你的确认") })
    }
    for (i in 0 until questions.length()) {
      val q = questions.optJSONObject(i) ?: continue
      val qid = q.optString("id", "q-" + i)
      val header = q.optString("header", "")
      if (header.isNotEmpty()) {
        box.addView(Theme.text(activity, 11.5f, palette.muted).apply { text = header })
      }
      val text = q.optString("question", "")
      if (text.isNotEmpty()) {
        box.addView(Theme.text(activity, 13.5f, palette.ink).apply {
          this.text = text
          setPadding(0, Theme.dp(activity, 2f), 0, Theme.dp(activity, 6f))
        })
      }
      val options = q.optJSONArray("options") ?: JSONArray()
      val multi = q.optBoolean("multiSelect", false) || q.optBoolean("multiple", false)
      val chosen = picked.getOrPut(qid) { ArrayList() }
      val chips = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
      val optionViews = ArrayList<Pair<TextView, String>>()
      for (j in 0 until options.length()) {
        val (label, value) = optionOf(options.opt(j), j)
        val btn = optionButton(activity, palette, label, selected = value in chosen) {
          if (multi) {
            if (value in chosen) chosen.remove(value) else chosen.add(value)
            // 每题多选可反复切换，重画这一组按钮的选中态。
            for ((v, val2) in optionViews) v.isSelected = val2 in chosen
          } else {
            chosen.clear(); chosen.add(value)
            for ((v, val2) in optionViews) v.isSelected = val2 in chosen
          }
          repaintOptions(optionViews, palette)
        }
        optionViews.add(btn to value)
        chips.addView(btn)
      }
      if (options.length() == 0) {
        chips.addView(optionButton(activity, palette, "确认") { chosen.clear(); chosen.add("ok") })
      }
      box.addView(chips)
    }
    // 统一提交：每题恰好一条 {id, selected[]}，与宿主 normalizeAnswers 契约一致。
    box.addView(optionButton(activity, palette, "提交", primary = true) {
      onSubmit(questions.length().let { n ->
        (0 until n).mapNotNull { k ->
          val q = questions.optJSONObject(k) ?: return@mapNotNull null
          val qid = q.optString("id", "q-" + k)
          qid to (picked[qid]?.toList() ?: emptyList())
        }
      })
    })
    return box
  }

  private fun optionOf(raw: Any?, index: Int): Pair<String, String> {
    if (raw is String) return raw to raw
    val obj = raw as? JSONObject ?: return ("选项 " + (index + 1)) to ("选项" + (index + 1))
    val label = obj.optString("label", obj.optString("text", obj.optString("title", "选项 " + (index + 1))))
    val value = obj.optString("value", obj.optString("id", label))
    return label to value
  }

  private fun optionButton(
    activity: Activity,
    palette: Theme.Palette,
    label: String,
    primary: Boolean = false,
    selected: Boolean = false,
    onClick: () -> Unit,
  ): TextView = TextView(activity).apply {
    text = label
    textSize = 13.5f
    isSelected = selected || primary
    tag = primary
    gravity = Gravity.CENTER_VERTICAL
    minHeight = Theme.dp(activity, 44f)
    setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 8f), Theme.dp(activity, 12f), Theme.dp(activity, 8f))
    isClickable = true
    setOnClickListener { onClick() }
    layoutParams = LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = Theme.dp(activity, 6f) }
  }

  /** 用 isSelected 决定底/字色：选中走主题陶土底 + 纸色字，未选中走中性的 current 底。 */
  private fun paintOption(v: TextView, palette: Theme.Palette) {
    val on = v.isSelected
    v.setTextColor(if (on) palette.paper else palette.ink2)
    v.background = Theme.rounded(
      if (on) palette.clay else palette.current,
      Theme.dp(v.context, 10f).toFloat(),
    )
  }

  /** 只重画选项按钮，不碰提交按钮（提交按钮靠 tag 常驻陶土色）。 */
  private fun repaintOptions(views: List<Pair<TextView, String>>, palette: Theme.Palette) {
    for ((v, _) in views) if (v.tag != true) paintOption(v, palette)
  }
}
