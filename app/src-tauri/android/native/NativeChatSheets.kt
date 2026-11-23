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

/**
 * 提问卡：一题一屏，每题选中态按题留存，最后一题统一提交全部答案。
 *
 * 多题卡一次铺开会占满消息区（实测 20sp 粗体正文把卡片顶到整屏）。方向 B 改成
 * 进度头 + 单题正文 16sp 常规字重 + 上一题/下一题，最后一题才调用 onSubmit。
 * 提交契约不变：每题恰好一条 {id, selected[]}，宿主 normalizeAnswers 才接受。
 */
object NativeChatWidgets {

  /** 选项行：整行、圆环、圆环里的实心点、正文、对应的提交值。 */
  data class QuestionOption(
    val row: View,
    val ring: View,
    val dot: View,
    val body: TextView,
    val value: String,
  )

  fun questionCard(
    activity: Activity,
    palette: Theme.Palette,
    card: JSONObject,
    onSubmit: (List<Pair<String, List<String>>>) -> Unit,
  ): View {
    val questions = card.optJSONArray("questions") ?: JSONArray()
    val total = questions.length()
    val picked = LinkedHashMap<String, MutableList<String>>()
    val dots = ArrayList<View>()
    var step = 0

    val root = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      background = Theme.rounded(palette.surface2, Theme.dp(activity, 12f).toFloat(), palette.line, 1f)
      setPadding(
        Theme.dp(activity, 12f), Theme.dp(activity, 10f),
        Theme.dp(activity, 12f), Theme.dp(activity, 10f),
      )
    }

    // 进度头：需要你确认 + 圆点 + "1 / N"。圆点数按题数，单题也留一个。
    val head = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = Theme.dp(activity, 28f)
    }
    head.addView(Theme.text(activity, 11.5f, palette.muted).apply { text = "需要你确认" },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    val dotRow = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    for (i in 0 until maxOf(total, 1)) {
      val d = View(activity).apply {
        background = Theme.rounded(palette.current, Theme.dp(activity, 3f).toFloat())
      }
      dots.add(d)
      dotRow.addView(d, LinearLayout.LayoutParams(
        Theme.dp(activity, 6f), Theme.dp(activity, 6f),
      ).apply { if (i > 0) marginStart = Theme.dp(activity, 5f) })
    }
    head.addView(dotRow)
    val counter = Theme.text(activity, 12f, palette.ink2, Theme.Face.MONO).apply {
      text = "1 / " + maxOf(total, 1)
      setPadding(Theme.dp(activity, 10f), 0, 0, 0)
    }
    head.addView(counter)
    root.addView(head)

    // 题目区：一次只画一道题，卡片整体限高 58% 屏高，超出在卡内滚。
    val body = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    val scroller = ScrollView(activity).apply {
      isFillViewport = false
      addView(body)
    }
    root.addView(scroller, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f,
    ))

    // 底部导航：左侧进度提示，右侧上一题 / 下一题（最后一题变提交）。
    val foot = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, Theme.dp(activity, 10f), 0, 0)
    }
    val hint = Theme.text(activity, 11.5f, palette.muted)
    foot.addView(hint, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    val prev = Theme.text(activity, 14f, palette.ink2, Theme.Face.SANS).apply {
      text = "上一题"
      gravity = Gravity.CENTER
      minimumHeight = Theme.dp(activity, 44f)
      setPadding(Theme.dp(activity, 16f), 0, Theme.dp(activity, 16f), 0)
      background = Theme.rounded(0x00000000, Theme.dp(activity, 22f).toFloat(), palette.lineStrong, 1f)
    }
    val next = Theme.text(activity, 14f, palette.paper, Theme.Face.SANS_BOLD).apply {
      text = if (total > 1) "下一题" else "提交"
      gravity = Gravity.CENTER
      minimumHeight = Theme.dp(activity, 44f)
      setPadding(Theme.dp(activity, 22f), 0, Theme.dp(activity, 22f), 0)
      background = Theme.rounded(palette.clay, Theme.dp(activity, 22f).toFloat())
    }
    foot.addView(prev)
    foot.addView(next, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { marginStart = Theme.dp(activity, 8f) })
    root.addView(foot)

    fun submitAll() {
      onSubmit((0 until total).mapNotNull { k ->
        val q = questions.optJSONObject(k) ?: return@mapNotNull null
        val qid = q.optString("id", "q-$k")
        qid to (picked[qid]?.toList() ?: emptyList())
      })
    }

    fun renderStep() {
      body.removeAllViews()
      val q = if (step < total) questions.optJSONObject(step) else null
      val qid = q?.optString("id", "q-$step") ?: "q-0"
      val header = q?.optString("header", "") ?: ""
      if (header.isNotEmpty()) {
        body.addView(Theme.text(activity, 11.5f, palette.clayText).apply {
          text = header
          background = Theme.rounded(palette.clayWash, Theme.dp(activity, 4f).toFloat())
          setPadding(Theme.dp(activity, 6f), Theme.dp(activity, 2f), Theme.dp(activity, 6f), Theme.dp(activity, 2f))
        }, LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ))
      }
      val text = q?.optString("question", "") ?: card.optString("question", "需要你的确认")
      if (text.isNotEmpty()) {
        body.addView(Theme.text(activity, 16f, palette.ink, Theme.Face.SANS).apply {
          this.text = text
          setPadding(0, Theme.dp(activity, 10f), 0, Theme.dp(activity, 12f))
        })
      }
      val options = q?.optJSONArray("options") ?: JSONArray()
      val multi = q?.optBoolean("multiSelect", false) == true || q?.optBoolean("multiple", false) == true
      val chosen = picked.getOrPut(qid) { ArrayList() }
      val views = ArrayList<QuestionOption>()

      fun repaint() {
        for (o in views) {
          val on = o.value in chosen
          o.dot.visibility = if (on) View.VISIBLE else View.GONE
          o.ring.background = Theme.ring(
            activity,
            if (on) palette.clay else palette.lineStrong,
            if (on) 2f else 1.5f,
          )
          o.row.background = Theme.rounded(
            if (on) palette.clayWash else 0x00000000,
            Theme.dp(activity, 8f).toFloat(),
            if (on) palette.clay else palette.line,
            1f,
          )
          o.body.setTypeface(null, if (on) android.graphics.Typeface.BOLD else android.graphics.Typeface.NORMAL)
        }
      }

      for (j in 0 until options.length()) {
        val (label, value) = optionOf(options.opt(j), j)
        val opt = questionOption(activity, palette, label, value) {
          if (multi) {
            if (value in chosen) chosen.remove(value) else chosen.add(value)
          } else {
            chosen.clear(); chosen.add(value)
          }
          repaint()
        }
        views.add(opt)
        body.addView(opt.row)
      }
      if (options.length() == 0) {
        val opt = questionOption(activity, palette, "确认", "ok") {
          chosen.clear(); chosen.add("ok"); repaint()
        }
        views.add(opt)
        body.addView(opt.row)
      }
      repaint()

      counter.text = (step + 1).toString() + " / " + maxOf(total, 1)
      hint.text = when {
        total <= 1 -> ""
        step >= total - 1 -> "最后一题"
        else -> "还有 " + (total - step - 1) + " 题"
      }
      prev.isEnabled = step > 0
      prev.alpha = if (step > 0) 1f else 0.45f
      next.text = if (step >= total - 1) "提交" else "下一题"
      for (k in dots.indices) {
        dots[k].background = Theme.rounded(
          if (k == step) palette.clay else palette.current,
          Theme.dp(activity, 3f).toFloat(),
        )
      }
      scroller.post {
        val maxBody = (activity.resources.displayMetrics.heightPixels * 0.58f).toInt() -
          head.measuredHeight - foot.measuredHeight - Theme.dp(activity, 20f)
        body.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED)
        val wanted = body.measuredHeight
        scroller.layoutParams.height = if (maxBody > 0 && wanted > maxBody) maxBody else ViewGroup.LayoutParams.WRAP_CONTENT
        scroller.requestLayout()
      }
    }

    prev.setOnClickListener { if (step > 0) { step -= 1; renderStep() } }
    next.setOnClickListener {
      if (step < total - 1) { step += 1; renderStep() } else submitAll()
    }

    renderStep()
    return root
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

  /** 一行选项：左侧单选圆环 + 右侧正文。选中走强调淡底 + 陶土圆环 + 实心点。 */
  private fun questionOption(
    activity: Activity,
    palette: Theme.Palette,
    label: String,
    value: String,
    onClick: () -> Unit,
  ): QuestionOption {
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = Theme.dp(activity, 48f)
      setPadding(Theme.dp(activity, 12f), Theme.dp(activity, 8f), Theme.dp(activity, 12f), Theme.dp(activity, 8f))
      setOnClickListener { onClick() }
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      )
    }
    val ring = FrameLayout(activity).apply {
      background = Theme.ring(activity, palette.lineStrong, 1.5f)
    }
    val dot = View(activity).apply {
      background = Theme.rounded(palette.clay, Theme.dp(activity, 5f).toFloat())
      visibility = View.GONE
    }
    ring.addView(dot, FrameLayout.LayoutParams(
      Theme.dp(activity, 10f), Theme.dp(activity, 10f), Gravity.CENTER,
    ))
    row.addView(ring, LinearLayout.LayoutParams(
      Theme.dp(activity, 20f), Theme.dp(activity, 20f),
    ).apply { marginEnd = Theme.dp(activity, 12f) })
    val body = Theme.text(activity, 14f, palette.ink, Theme.Face.SANS).apply {
      text = label
    }
    row.addView(body, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    return QuestionOption(row, ring, dot, body, value)
  }
}
