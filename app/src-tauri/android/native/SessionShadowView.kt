package com.yekz.dshpocket.native

import android.app.Activity
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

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
 * 每段与抽屉进行中区对应会话的行齐平。抽屉还没发布几何时，按抽屉底栏与
 * 进行中区下边距从底边反推兜底段，冷启动那一帧也落在会画行的位置。
 *
 * 只读：不点击、不跳转、不吃左缘手势。一格一会话，任务分格与子代理树不再切段。
 * 颜色沿用 Theme.palette 五档；进行中段轻微呼吸（B 呼吸档，4dp）。
 */
internal class SessionShadowView(
  activity: Activity,
  private val shell: ShellActions,
) : View(activity) {

  /** 自己按共享算法排的段（抽屉还没发布几何时用，从底边反推）。 */
  private var selfGeometry: List<ActiveRowGeometry> = emptyList()
  /** 抽屉发布的真实行框；收到空列表表示抽屉明确没有进行中会话，两份段都清空。 */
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
    // 账本变了（点完会话移出）时，旧 geometry 里的 sessionId 已不属于当前集合，
    // 必须清掉，否则 onDraw 继续画旧段。Drawer 下次发布会填回正确几何。
    val liveIds = listed.map { it.third.id }.toSet()
    if (geometry.isNotEmpty() && geometry.any { it.sessionId !in liveIds }) geometry = emptyList()
    // 兜底几何只在抽屉还没发布过行框时用：从屏幕底边反推，不猜顶部标题高度。
    // 底边依次扣掉手势区、抽屉底栏、1dp 下分隔线与进行中区下留白，
    // 再从最后一行往上按共享行高累加，首尾都落在抽屉会画行的位置。
    val gapPx = Theme.dp(context, 3f)
    val navBottom = ViewCompat.getRootWindowInsets(this)
      ?.getInsets(WindowInsetsCompat.Type.navigationBars())?.bottom ?: 0
    var bottom = resources.displayMetrics.heightPixels - navBottom -
      Theme.dp(context, DrawerView.FOOT_DP + 1f + DrawerView.ACTIVE_GAP_DP)
    val fallback = ArrayList<ActiveRowGeometry>(listed.size)
    for (i in listed.indices.reversed()) {
      val session = listed[i].third
      val full = Theme.dp(context, activeRowDp(session))
      val top = bottom - full
      fallback.add(ActiveRowGeometry(session.id, top, (full - gapPx).coerceAtLeast(1)))
      bottom = top
    }
    selfGeometry = fallback.asReversed()
    applyVisibility()
    invalidate()
    removeCallbacks(breathing)
    if (listed.any { shell.stateOf(it.third, it.first) == SessionState.RUNNING }) postDelayed(breathing, 60L)
  }

  /** 几何由抽屉在布局后推来；row 为空时收起。 */
  fun publishRows(rows: List<ActiveRowGeometry>) {
    if (rows.isEmpty()) {
      // 抽屉明确报告没有进行中会话：两份段都清，不回退自排段继续画。
      geometry = emptyList()
      selfGeometry = emptyList()
    } else if (rows.all { it.height > 1 && it.top > 0 }) {
      // 有效几何：抽屉收起后 y 不变，照常用。
      geometry = rows
    }
    // else: GONE 时量到 (0,1) 垃圾帧，忽略，保留上一份真实几何。
    applyVisibility()
    invalidate()
  }

  /** 抽屉还没发布几何时才用自排段；明确发布空后两份都空，条收起。 */
  private fun effectiveRows(): List<ActiveRowGeometry> =
    if (geometry.isNotEmpty()) geometry else selfGeometry

  /** 显隐收口：竖屏、有段就画；与抽屉开合无关。 */
  private fun applyVisibility() {
    val show = !shell.isLandscape() && effectiveRows().isNotEmpty()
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

    // 显隐与绘制共用同一份段，避免一处收起、另一处还在画旧段。
    // 两种几何都是屏幕坐标基准，统一减自身屏幕 y 得到 view 内位置。
    val rows = effectiveRows()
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
