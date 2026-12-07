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
 * 贴在原生会话页左缘、抽屉右缘与正文之间的那条竖缝里。竖屏抽屉推开时，
 * 正文右移，这条缝露出来；影子条跟着正文一起平移（吃同一份 translationX），
 * 每段与抽屉进行中区对应会话的行齐平。
 *
 * 只读：不点击、不跳转、不吃左缘手势。一格一会话，任务分格与子代理树不再切段。
 * 颜色沿用 Theme.palette 五档；进行中段轻微呼吸（B 呼吸档，4dp）。
 */
internal class SessionShadowView(
  activity: Activity,
  private val shell: ShellActions,
) : View(activity) {

  /** 抽屉发布的真实行几何；空表示没有进行中会话。 */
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
    val listed = shell.activeSessions()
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
    applyVisibility()
    invalidate()
    removeCallbacks(breathing)
    if (listed.any { shell.stateOf(it.third, it.first) == SessionState.RUNNING }) postDelayed(breathing, 60L)
  }

  /** 几何由抽屉在布局后推来；row 为空时收起。 */
  fun publishRows(rows: List<ActiveRowGeometry>) {
    geometry = rows
    applyVisibility()
    invalidate()
  }

  /** 显隐收口：竖屏、原生模式、抽屉开着、有行时才画。 */
  private fun applyVisibility() {
    val show = !shell.isLandscape()
      && shell.bootstrap.viewMode == "native"
      && shell.isDrawerOpen()
      && geometry.isNotEmpty()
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

    for (row in geometry) {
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
