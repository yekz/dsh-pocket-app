package com.yekz.dshpocket.native

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.MotionEvent
import android.view.View
import kotlin.math.max

/**
 * 心跳的三档与几何：抽屉里的格子条、面板里的折线都从这里取值。
 *
 * 档位与阈值算在 Rust（`beat_sample`），这里只认 `level`——两处各定一份阈值，
 * 改一处就会在格子和折线之间对不上。
 *
 * 几何取参考稿的实测值：一格 2.6dp 宽、3.5dp 高、间隙 1.4dp，16 格共 63dp，
 * 右端与读数行右缘对齐。
 */
object Beat {
  /** 探不通。 */
  const val DOWN = 0

  /** 通了但慢。 */
  const val SLOW = 1

  /** 畅通。 */
  const val FAST = 2

  /** 抽屉里的格数：2 分钟的历史，够看出「刚才抖了一下」。 */
  const val STRIP_CELLS = 16

  /** 面板的时间窗：5 分钟。 */
  const val PANEL_WINDOW_MS = 5 * 60 * 1000L

  /**
   * 面板最多展示的最近格数。窗口有 60 格，退避后能跨五个多小时；
   * 面板只取最近这一段，再按真实时间戳裁到 [PANEL_WINDOW_MS]，不把整段全画。
   */
  const val PANEL_CELLS = 30

  const val CELL_DP = 2.6f
  const val CELL_HEIGHT_DP = 3.5f
  const val GAP_DP = 1.4f

  /** 走哪条线就用哪条线的颜色：内网绿、公网琥珀。条与读数同色，不必再标「这是哪条」。 */
  fun tone(channel: String, p: Theme.Palette): Int = if (channel == "wan") p.wan else p.lan

  /** 「延时高」降透明度而不是换色：三档同源，一眼能看出是同一件事的强弱。 */
  fun fill(level: Int, channel: String, p: Theme.Palette): Int {
    val tone = tone(channel, p)
    return when (level) {
      FAST -> tone
      SLOW -> (tone and 0x00FFFFFF) or 0x66000000
      else -> 0
    }
  }
}

/**
 * 一排心跳格：每次探测一格，旧在左、新在右。
 *
 * 只画末 [Beat.STRIP_CELLS] 格，不动 `state`——窗口裁在 Rust，这里再裁一次只是为了让
 * 抽屉在窗口变长时仍显示固定格数。探不通画成空心框，与抽屉里「空闲是空心圈」同一套语法。
 */
class BeatStrip(
  context: Context,
  private val onTap: () -> Unit,
) : View(context) {

  private val p = Theme.palette(context)
  private val cellW = Theme.dp(context, Beat.CELL_DP)
  private val gap = Theme.dp(context, Beat.GAP_DP)
  private val cellH = Theme.dp(context, Beat.CELL_HEIGHT_DP)
  private val radius = Theme.dp(context, 1f).toFloat()
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

  private var samples: List<BeatSample> = emptyList()
  private var channel = ""

  init {
    isClickable = true
    setOnClickListener { onTap() }
  }

  fun bind(list: List<BeatSample>, ch: String) {
    samples = list
    channel = ch
    invalidate()
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(Beat.STRIP_CELLS * cellW + (Beat.STRIP_CELLS - 1) * gap, cellH)
  }

  // 条很矮，点不中：把触摸范围上下各放 6dp，手指落在读数行上也能点到。
  override fun onTouchEvent(ev: MotionEvent): Boolean {
    if (ev.actionMasked == MotionEvent.ACTION_DOWN) return true
    if (ev.actionMasked == MotionEvent.ACTION_UP) {
      if (ev.x >= 0 && ev.x <= width && ev.y >= -Theme.dp(context, 6f) && ev.y <= height + Theme.dp(context, 6f)) {
        performClick()
      }
      return true
    }
    return super.onTouchEvent(ev)
  }

  override fun onDraw(canvas: Canvas) {
    val cells = if (samples.size > Beat.STRIP_CELLS) samples.subList(samples.size - Beat.STRIP_CELLS, samples.size) else samples
    // 少于此格数就贴右画：历史短的时候从右往左长，右缘（现在）不动。
    val startX = width - (cells.size * cellW + (cells.size - 1) * gap)
    for ((i, s) in cells.withIndex()) {
      val x = (startX + i * (cellW + gap)).toFloat()
      val fill = Beat.fill(s.level, if (s.ch.isNotEmpty()) s.ch else channel, p)
      if (fill == 0) {
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = Theme.dp(context, 1f).toFloat()
        paint.color = p.lineStrong
        val inset = paint.strokeWidth / 2f
        canvas.drawRoundRect(x + inset, inset, x + cellW - inset, cellH - inset, radius, radius, paint)
      } else {
        paint.style = Paint.Style.FILL
        paint.color = fill
        canvas.drawRoundRect(x, 0f, x + cellW, cellH.toFloat(), radius, radius, paint)
      }
    }
  }
}

/**
 * 面板里的 5 分钟折线：0 毫秒贴顶，延迟越大越往下沉。
 *
 * 参考稿就是这样定的：线几乎贴着顶走，中间一个小凹口就是一次变慢。若把 0 放在底部，
 * 正常网络会贴着底边，几十毫秒的抖动被放成一整条锯齿，看着像随时要断。
 * 断线（探不通）不连线，断开的那一段留空。
 */
class BeatChart(context: Context) : View(context) {

  private val p = Theme.palette(context)
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = Theme.dp(context, 1.6f).toFloat()
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }
  private val padTop = Theme.dp(context, 4f).toFloat()
  private val padBottom = Theme.dp(context, 6f).toFloat()

  private var samples: List<BeatSample> = emptyList()
  private var now = 0L
  private var channel = ""

  fun bind(list: List<BeatSample>, at: Long, ch: String) {
    samples = list
    now = at
    channel = ch
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    val from = now - Beat.PANEL_WINDOW_MS
    val visible = samples.filter { it.at >= from && it.at <= now }
    if (visible.isEmpty()) return

    paint.color = Beat.tone(channel, p)
    val peak = visible.mapNotNull { it.ms }.maxOrNull() ?: 0L
    // 顶上留一档余量，抖动才看得出起伏；全平的时候也不至于一条直线贴死顶部。
    val yMax = max(20L, peak * 3 / 2)
    val usable = height - padTop - padBottom
    val w = width.toFloat()

    var started = false
    var prevX = 0f
    var prevY = 0f
    for (s in visible) {
      val x = ((s.at - from).toFloat() / Beat.PANEL_WINDOW_MS) * w
      val ms = s.ms
      if (ms == null) {
        started = false
        continue
      }
      val y = padTop + (ms.toFloat() / yMax) * usable
      if (!started) {
        canvas.drawPoint(x, y, paint)
        started = true
      } else {
        canvas.drawLine(prevX, prevY, x, y, paint)
      }
      prevX = x
      prevY = y
    }
  }
}
