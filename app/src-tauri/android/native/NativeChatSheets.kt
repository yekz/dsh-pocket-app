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
  /** 选项行的三个视图：编号徽标、正文、对应的提交值。 */
  data class QuestionOption(val row: View, val num: TextView, val body: TextView, val value: String)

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
      // 头部标签：设计稿 qcard-head 的 11.5sp muted，不是题目本身。
      val header = q.optString("header", "")
      if (header.isNotEmpty()) {
        box.addView(Theme.text(activity, 11.5f, palette.muted).apply { text = header })
      }
      // 题目正文：设计稿 qcard-title 20sp / 600，上下 12 / 8 间距。
      val text = q.optString("question", "")
      if (text.isNotEmpty()) {
        box.addView(Theme.text(activity, 20f, palette.ink, Theme.Face.SANS_BOLD).apply {
          this.text = text
          setPadding(0, Theme.dp(activity, 12f), 0, Theme.dp(activity, 8f))
        })
      }
      val options = q.optJSONArray("options") ?: JSONArray()
      val multi = q.optBoolean("multiSelect", false) || q.optBoolean("multiple", false)
      val chosen = picked.getOrPut(qid) { ArrayList() }
      val optionViews = ArrayList<QuestionOption>()
      for (j in 0 until options.length()) {
        val (label, value) = optionOf(options.opt(j), j)
        val opt = questionOption(activity, palette, j + 1, label, value, value in chosen) {
          if (multi) {
            if (value in chosen) chosen.remove(value) else chosen.add(value)
          } else {
            chosen.clear(); chosen.add(value)
          }
          for (o in optionViews) {
            o.body.isSelected = o.value in chosen
            o.num.isSelected = o.value in chosen
            paintOptionNumber(o.num, palette)
            o.body.setTypeface(null, if (o.body.isSelected) android.graphics.Typeface.BOLD else android.graphics.Typeface.NORMAL)
          }
        }
        optionViews.add(opt)
        box.addView(opt.row)
      }
      if (options.length() == 0) {
        val opt = questionOption(activity, palette, 1, "确认", "ok", false) {
          chosen.clear(); chosen.add("ok")
        }
        optionViews.add(opt)
        box.addView(opt.row)
      }
    }
    // 提交靠卡片右下：设计稿 qcard-foot 的 spacer + primary 按钮，不占满整行。
    val foot = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
      setPadding(0, Theme.dp(activity, 12f), 0, 0)
    }
    foot.addView(questionSubmit(activity, palette) {
      onSubmit(questions.length().let { n ->
        (0 until n).mapNotNull { k ->
          val q = questions.optJSONObject(k) ?: return@mapNotNull null
          val qid = q.optString("id", "q-" + k)
          qid to (picked[qid]?.toList() ?: emptyList())
        }
      })
    })
    box.addView(foot)
    return box
  }

  /** 选项 JSON → (显示文案, 提交值)：优先 label/name/title，其次 value/id，最后序号。 */
  private fun optionOf(opt: Any?, index: Int): Pair<String, String> {
    val o = opt as? JSONObject ?: return (index + 1).toString() to index.toString()
    val label = listOf("label", "name", "title", "text").firstNotNullOfOrNull { k ->
      o.optString(k, "").takeIf { it.isNotEmpty() }
    } ?: (index + 1).toString()
    val value = listOf("value", "id", "key").firstNotNullOfOrNull { k ->
      o.optString(k, "").takeIf { it.isNotEmpty() }
    } ?: label
    return label to value
  }

  /** 一行选项：左侧编号徽标 + 右侧正文，底部一条分隔线；选中走主题色反色。 */
  private fun questionOption(
    activity: Activity,
    palette: Theme.Palette,
    number: Int,
    label: String,
    value: String,
    selected: Boolean,
    onClick: () -> Unit,
  ): QuestionOption {
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = Theme.dp(activity, 56f)
      setPadding(0, Theme.dp(activity, 6f), 0, Theme.dp(activity, 6f))
      setOnClickListener { onClick() }
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      )
    }
    val num = Theme.text(activity, 11f, palette.ink2, Theme.Face.MONO).apply {
      text = number.toString()
      gravity = Gravity.CENTER
      isSelected = selected
      minimumWidth = Theme.dp(activity, 24f)
      minimumHeight = Theme.dp(activity, 24f)
      background = Theme.rounded(palette.current, Theme.dp(activity, 6f).toFloat())
      setPadding(Theme.dp(activity, 4f), 0, Theme.dp(activity, 4f), 0)
    }
    paintOptionNumber(num, palette)
    row.addView(num, LinearLayout.LayoutParams(
      Theme.dp(activity, 24f), Theme.dp(activity, 24f),
    ).apply { marginEnd = Theme.dp(activity, 9f) })
    val body = Theme.text(activity, 16f, palette.ink, Theme.Face.SANS).apply {
      text = label
      isSelected = selected
      setTypeface(null, if (selected) android.graphics.Typeface.BOLD else android.graphics.Typeface.NORMAL)
      setPadding(0, 0, 0, Theme.dp(activity, 6f))
      background = Theme.rounded(android.graphics.Color.TRANSPARENT, 0f)
    }
    row.addView(body, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    // 底部分隔线：用父容器加一条 1px View，避免 TextView 自身背景把行高撑变。
    val divider = View(activity).apply { setBackgroundColor(palette.line) }
    row.addView(divider, LinearLayout.LayoutParams(Theme.dp(activity, 24f), 1))
    return QuestionOption(row, num, body, value)
  }

  private fun paintOptionNumber(v: TextView, palette: Theme.Palette) {
    val on = v.isSelected
    v.setTextColor(if (on) palette.paper else palette.ink2)
    v.background = Theme.rounded(
      if (on) palette.clay else palette.current,
      Theme.dp(v.context, 6f).toFloat(),
    )
  }

  private fun questionSubmit(activity: Activity, palette: Theme.Palette, onClick: () -> Unit): View =
    Theme.text(activity, 13.5f, palette.paper, Theme.Face.SANS_BOLD).apply {
      text = "提交"
      gravity = Gravity.CENTER
      minimumHeight = Theme.dp(activity, 44f)
      setPadding(Theme.dp(activity, 20f), 0, Theme.dp(activity, 20f), 0)
      background = Theme.rounded(palette.clay, Theme.dp(activity, 10f).toFloat())
      setOnClickListener { onClick() }
    }
}
