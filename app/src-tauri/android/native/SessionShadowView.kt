package com.yekz.dshpocket.native

import android.app.Activity
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.view.View

/**
 * 抽屉「进行中」一行的屏幕几何。由 DrawerView 在布局完成后测量并发布，
 * 影子条照抄，保证两处逐行水平对齐。
 *
 * 用屏幕坐标（getLocationOnScreen）而不是相对抽屉的坐标：影子条挂在正文层，
 * 和抽屉不在同一个父容器里，只有屏幕坐标能对上。
 */
data class ActiveRowGeometry(
  val sessionId: String,
  /** 行顶部的屏幕 y（像素）。 */
  val top: Int,
  /** 行高（像素）。含任务条与在跑子代理树撑出的高度。 */
  val height: Int,
)

/**
 * 进行中会话影子条。
 *
 * 贴在原生会话页左缘，是会话页自己的进行中状态视图，不依赖抽屉开合。
 * 竖屏抽屉推开时正文右移，影子条跟着正文一起平移（吃同一份 translationX），
 * 每段与抽屉进行中区对应会话的行齐平。抽屉没打开过时，用共享的 activeRowDp
 * 自己排段，保证一进会话页就能看到状态。
 *
 * 只读：不点击、不跳转、不吃左缘手势。一格一会话，任务分格与子代理树不再切段。
 * 颜色沿用 Theme.palette 五档；进行中段轻微呼吸（B 呼吸档，4dp）。
 */
internal class SessionShadowView(
  activity: Activity,
  private val shell: ShellActions,
) : View(activity) {

  /** 自己按共享算法排的段（抽屉未开时用）。 */
  private var selfGeometry: List<ActiveRowGeometry> = emptyList()
  /** 抽屉发布的真实行框覆盖自身排段；空表示没有进行中会话。 */
  private var geometry: List<ActiveRowGeometry> = emptyList()
  /** 会话 id → 状态色，按抽屉同一份 activeSessions()/stateOf 算。 */
  private var tones: Map<String, Int> = emptyMap()
  /** 当前会话 id：白芯标出，和抽屉同一判据。 */
  private var currentId: String = ""

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val rect = RectF()
  private var breathe = 0f
  private val breathing: Runnable = Runnable {
    val anyRunning = tones.values.any { it == colorOfRunning() }
    if (anyRunning) {
      breathe = (breathe + 0.04f) % (2f * Math.PI.toFloat())
      invalidate()
      postDelayed(breathing, 60L)
    }
  }

  init {
    // 只读装饰层：不吃任何触摸，左缘手势照常交给正文与抽屉。
    isClickable = false
    isFocusable = false
    alpha = 1f
  }

  private fun colorOfRunning(): Int = Theme.palette(context).clay

  /**
   * 由 NativeShell.renderAllBars() 调用：读抽屉同一份集合与状态，
   * 但不重算几何——几何只认 drawerView 发布的真实行框。
   */
  fun render() {
    val listed = shell.shadowSessions()
    val p = Theme.palette(context)
    val map = HashMap<String, Int>()
    for ((serverId, _, session) in listed) {
      val state = shell.stateOf(session, serverId)
      map[session.id] = when (state) {
        SessionState.RUNNING -> p.clay
        SessionState.ASK -> p.off
        SessionState.REVIEW -> p.blue
        SessionState.ERROR -> p.blocked
        // 跑过待处理：IDLE 但仍在进行中区，画灰轨。
        SessionState.IDLE -> p.lineStrong
      }
    }
    tones = map
    currentId = shell.currentSessionId
    // 账本变了（点完会话移出）时，旧 geometry 里的 sessionId 已不属于当前集合，
    // 必须清掉，否则 onDraw 继续画旧段。Drawer 下次发布会填回正确几何。
    val liveIds = listed.map { it.third.id }.toSet()
    if (geometry.isNotEmpty() && geometry.any { it.sessionId !in liveIds }) geometry = emptyList()
    // 自身排段：和抽屉共用 activeRowDp。抽屉发布的真实行框到达后会覆盖这份，
    // 但抽屉没开过时这份保证会话页仍有状态可读。
    val gapPx = Theme.dp(context, 3f)
    // 兜底几何（抽屉从未发布时用）：top 按原始行高累加，段高减 gap，
    // 这样首尾与抽屉行对齐，段间靠"缩短自身"留缝，而不是把段推开。
    // 冷启动抽屉没渲染，几何从会话页正文顶部起：状态栏 + 标题区 ≈ 108dp。
    val baseTop = geometry.firstOrNull()?.top ?: Theme.dp(context, 108f)
    var acc = baseTop
    selfGeometry = listed.map { (_, _, session) ->
      val full = Theme.dp(context, activeRowDp(session))
      val row = ActiveRowGeometry(session.id, acc, (full - gapPx).coerceAtLeast(1))
      acc += full
      row
    }
    applyVisibility()
    invalidate()
    removeCallbacks(breathing)
    if (listed.any { shell.stateOf(it.third, it.first) == SessionState.RUNNING }) postDelayed(breathing, 60L)
  }

  /** 几何由抽屉在布局后推来；row 为空时收起。 */
  fun publishRows(rows: List<ActiveRowGeometry>) {
    if (rows.isEmpty()) {
      // 进行中区清空（点完会话移出）：geometry 必须跟着清，
      // 否则 onDraw 继续用旧段，影子条不会消失。
      geometry = emptyList()
    } else if (rows.all { it.height > 1 && it.top > 0 }) {
      // 有效几何：抽屉收起后 y 不变，照常用。
      geometry = rows
    }
    // else: GONE 时量到 (0,1) 垃圾帧，忽略，保留上一份真实几何。
    applyVisibility()
    invalidate()
  }

  /** 显隐收口：竖屏、原生会话页、有进行中会话就画；与抽屉开合无关。 */
  private fun applyVisibility() {
    val rows = geometry.ifEmpty { selfGeometry }
    val show = !shell.isLandscape() && rows.isNotEmpty()
    visibility = if (show) View.VISIBLE else View.GONE
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (visibility != View.VISIBLE) return
    val p = Theme.palette(context)
    val w = width.toFloat()
    if (w <= 0f) return
    val myLoc = IntArray(2)
    getLocationOnScreen(myLoc)
    val topOfSelf = myLoc[1].toFloat()

    // 始终用同一份几何：抽屉发布的行框（屏幕 y），收起后 y 不变。
    // 自身排段也是屏幕坐标基准，统一减自身屏幕 y 得到 view 内位置。
    val rows = geometry.ifEmpty { selfGeometry }
    for (row in rows) {
      val color = tones[row.sessionId] ?: continue
      val top = row.top.toFloat() - topOfSelf
      val bottom = top + row.height.toFloat()
      rect.set(0f, top, w, bottom)
      // 呼吸：只让进行中的段轻微起伏，其余段保持实色。
      val alpha = if (color == p.clay && breathe > 0f) {
        (0.76 + 0.24 * (0.5 + 0.5 * Math.sin(breathe.toDouble()))).toFloat()
      } else 1f
      paint.color = color
      paint.alpha = (alpha * 255).toInt().coerceIn(0, 255)
      canvas.drawRect(rect, paint)
      // 当前会话白芯：和抽屉选中行同一信号，不靠文字。
      if (row.sessionId == currentId) {
        paint.color = p.paper
        paint.alpha = 210
        rect.set(0f, top, Theme.dp(context, 1f).toFloat(), bottom)
        canvas.drawRect(rect, paint)
      }
    }
    paint.alpha = 255
  }
}
