package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.drawable.GradientDrawable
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
 * 数据不在这里取。页面仍然持有 `window.__DCC_CREDITS__`（插件同源发布，含 `at` 时间戳），
 * 由页面每 2 秒比对一次、变了就把整份快照 JSON 通过 `PocketUI.rightSet` 推过来，
 * 原生只负责画。这样积分口径只有一份，不会出现「原生算出来和宿主面板对不上」。
 */
class RightDrawerView(context: Context, private val shell: NativeShell) : FrameLayout(context) {

  private val p = Theme.palette(context)
  private val atText = Theme.text(context, 11f, p.faint, Theme.Face.MONO)
  private val body = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
  private val scroll = ScrollView(context).apply {
    isVerticalScrollBarEnabled = false
    addView(body, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
  }

  /** 上一次画的快照签名（`at|status`）。一样就不重画，免得打断正在滚的列表。 */
  private var signature = ""

  init {
    // 面板铺满全高，会盖到顶底栏那两行，也就会压到状态栏下面；让系统栏的 inset 变成内边距。
    fitsSystemWindows = true
    // 四角直角：面板是整块画布的一部分，圆角只会在屏幕边缘切出一条缝。
    setBackgroundDrawable(Theme.rounded(p.surface))

    addView(
      View(context).apply { setBackgroundColor(p.line) },
      LayoutParams(Theme.dp(context, 1f).coerceAtLeast(1), LayoutParams.MATCH_PARENT).apply { gravity = Gravity.START },
    )

    val column = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(0, 0, 0, 0)
    }
    addView(column, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))

    val head = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(Theme.dp(context, 12f), Theme.dp(context, 12f), Theme.dp(context, 8f), Theme.dp(context, 8f))
    }
    val title = Theme.text(context, 15f, p.ink, Theme.Face.SERIF)
    title.text = "积分"
    head.addView(title)
    head.addView(
      atText,
      LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply {
        leftMargin = Theme.dp(context, 8f)
      },
    )
    val close = Theme.text(context, 20f, p.muted, Theme.Face.SANS)
    close.text = "×"
    close.gravity = Gravity.CENTER
    close.setPadding(Theme.dp(context, 8f), 0, Theme.dp(context, 6f), 0)
    Theme.tag(close, "关闭积分面板")
    close.setOnClickListener { shell.closeRightDrawer() }
    head.addView(close)
    column.addView(head, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))

    column.addView(scroll, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))

    // 先铺一帧空态。空面板看起来像「坏了」，有一句可见说明才知道是「还没收到数据」。
    render(null)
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
    val data = try {
      if (json.isNullOrBlank()) null else JSONObject(json)
    } catch (e: Exception) {
      null
    }
    val totals = data?.optJSONObject("totals")
    if (data != null && data.optBoolean("nodata", false)) {
      signature = ""
      atText.text = ""
      body.removeAllViews()
      body.addView(nodataNote())
      return
    }
    if (data == null || totals == null) {
      signature = ""
      atText.text = ""
      body.removeAllViews()
      body.addView(emptyNote())
      return
    }
    val at = data.optLong("at", 0L)
    if (at > 0L) atText.text = "更新 " + SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(at))
    // 签名只看内容，不看 at：插件 2 秒刷一次时间戳，按 at 比对就是 2 秒整屏重建一次，
    // 屏幕上表现为不停闪。时间戳单独更新，不牵动列表。
    val sig = totals.toString() + "|" + (data.optJSONArray("groups")?.toString() ?: "") + "|" + str(data, "status")
    if (sig == signature) return
    signature = sig

    val keepY = scroll.scrollY
    body.removeAllViews()
    body.addView(summary(totals))

    val groups = data.optJSONArray("groups") ?: JSONArray()
    for (gi in 0 until groups.length()) {
      val g = groups.optJSONObject(gi) ?: continue
      val accounts = g.optJSONArray("accounts") ?: JSONArray()
      body.addView(groupHead(str(g, "name"), accounts))
      if (accounts.length() == 0) body.addView(note("没有可显示的账号"))
      for (ai in 0 until accounts.length()) {
        val a = accounts.optJSONObject(ai) ?: continue
        body.addView(accountRow(a))
      }
    }
    scroll.post { scroll.scrollTo(0, keepY) }
  }

  private fun summary(totals: JSONObject): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      setPadding(Theme.dp(context, 12f), 0, Theme.dp(context, 12f), Theme.dp(context, 10f))
    }
    val limited = totals.optInt("limited", 0)
    val cells = listOf(
      "总积分" to if (totals.optBoolean("hasCredits", true)) num(optNum(totals, "credits")) else "—",
      "临期" to num(optNum(totals, "expiringSoon")),
      "限流" to if (limited > 0) "$limited 个" else "—",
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
      setPadding(Theme.dp(context, 12f), Theme.dp(context, 10f), Theme.dp(context, 12f), Theme.dp(context, 2f))
    }
    val n = Theme.text(context, 11f, p.muted, Theme.Face.SANS_BOLD)
    n.text = name.ifBlank { "未命名渠道" }
    head.addView(n, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    val v = Theme.text(context, 11f, p.faint, Theme.Face.MONO)
    v.text = if (known) num(sum) else "—"
    head.addView(v)
    return head
  }

  private fun accountRow(a: JSONObject): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(Theme.dp(context, 12f), Theme.dp(context, 5f), Theme.dp(context, 12f), Theme.dp(context, 5f))
    }
    val current = a.optBoolean("current", false)
    val dot = View(context).apply {
      setBackgroundDrawable(Theme.ring(context, if (current) p.clay else p.faint))
    }
    row.addView(dot, LinearLayout.LayoutParams(Theme.dp(context, 7f), Theme.dp(context, 7f)).apply {
      rightMargin = Theme.dp(context, 6f)
    })
    val n = Theme.text(context, 12f, if (current) p.clayText else p.ink, Theme.Face.SANS)
    n.text = str(a, "name").ifBlank { "账号" }
    n.isSingleLine = true
    n.ellipsize = android.text.TextUtils.TruncateAt.END
    row.addView(n, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply {
      rightMargin = Theme.dp(context, 6f)
    })

    val limit = str(a, "limit")
    if (limit.isNotBlank()) {
      val lim = Theme.text(context, 10f, p.faint, Theme.Face.MONO)
      lim.text = limit
      row.addView(lim, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        rightMargin = Theme.dp(context, 6f)
      })
    }
    val soon = optNum(a, "expiringSoon")
    if (!soon.isNaN() && soon > 0) {
      val ex = Theme.text(context, 10f, p.clayText, Theme.Face.MONO)
      ex.text = "临期 " + num(soon)
      row.addView(ex, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        rightMargin = Theme.dp(context, 6f)
      })
    }
    val v = Theme.text(context, 12f, p.ink, Theme.Face.MONO)
    v.text = num(optNum(a, "credits"))
    v.gravity = Gravity.END
    row.addView(v, LinearLayout.LayoutParams(Theme.dp(context, 46f), LayoutParams.WRAP_CONTENT))
    return row
  }

  private fun note(text: String): View = Theme.text(context, 11f, p.faint, Theme.Face.SANS).apply {
    this.text = text
    setPadding(Theme.dp(context, 12f), Theme.dp(context, 2f), Theme.dp(context, 12f), Theme.dp(context, 6f))
  }

  /** 通路是通的，但页面里没有 `__DCC_CREDITS__`：说明缺的是数据源，不是桥。 */
  private fun nodataNote(): View = Theme.text(context, 12f, p.muted, Theme.Face.SANS).apply {
    text = "还没有读到积分数据。\n页面没有发布 __DCC_CREDITS__：dsh-connect-credits 没装、或还没渲染过。"
    setPadding(Theme.dp(context, 12f), Theme.dp(context, 8f), Theme.dp(context, 12f), Theme.dp(context, 8f))
  }

  private fun emptyNote(): View = Theme.text(context, 12f, p.muted, Theme.Face.SANS).apply {
    text = "还没有读到积分数据。\n这台机器没装 dsh-connect-credits，或者插件还没加载完。"
    setPadding(Theme.dp(context, 12f), Theme.dp(context, 8f), Theme.dp(context, 12f), Theme.dp(context, 8f))
  }

}

