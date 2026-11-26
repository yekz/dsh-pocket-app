package com.yekz.dshpocket.native

import android.view.View
import androidx.dynamicanimation.animation.DynamicAnimation
import androidx.dynamicanimation.animation.SpringAnimation
import androidx.dynamicanimation.animation.SpringForce

/**
 * 内联面板与输入框开合共用的弹簧位移。
 *
 * 参数只放这里：两处手感一致，改一次就同时生效。取消的弹簧会回调 [onEnd]，
 * 调用方必须看 canceled，不能把「被新动画打断」当成「收起完成」。
 */
internal object SpringMotion {
  /** 面板开合的起止位移：12dp 够看出弹入，又不至于把卡片推到正文里。 */
  const val OFFSET_DP = 12f
  /** 刚度 340 / 阻尼 0.82：约 250 ms 落位，不出回弹，比 80 ms 一拍的流式刷新稳。 */
  const val STIFFNESS = 340f
  const val DAMPING = 0.82f

  /** 从 from 弹到 to。起弹前先写当前位移，SpringAnimation 以它为初值。 */
  fun play(view: View, from: Float, to: Float, onEnd: (Boolean) -> Unit): SpringAnimation {
    view.translationY = from
    return SpringAnimation(view, DynamicAnimation.TRANSLATION_Y, to).apply {
      spring = SpringForce(to).setStiffness(STIFFNESS).setDampingRatio(DAMPING)
      addEndListener { _, canceled, _, _ -> onEnd(canceled) }
      start()
    }
  }
}
