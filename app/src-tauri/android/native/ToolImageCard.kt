package com.yekz.dshpocket.native

import android.app.Activity
import android.graphics.Bitmap
import android.widget.ImageView
import android.widget.LinearLayout

/**
 * 工具结果里的图片版式：读取图片（read_image）这类工具把图放在结果内容里，
 * 工具行明细顶部直接画出来，不再只留一行路径文本。
 *
 * 版式与会话图片条同源（圆角底、FIT_CENTER、按真实宽高比定宽），只差高度更大。
 * 取字节、解码与主线程回调留在 NativeChatView：那边持有会话判据、缩略图缓存与代次。
 */
object ToolImageCard {
  /** 卡内展示高度：够看清界面截图，又不至于把一次工具调用撑成一屏。 */
  const val HEIGHT_DP = 132f

  /** 圆角与会话图片条一致，两处不各写一套。 */
  const val RADIUS_DP = 10f

  /** 字节没到时先占一个方形，取到后按真实宽高比改宽。 */
  const val PLACEHOLDER_DP = 96f

  /** 多图之间的间距。 */
  const val GAP_DP = 8f

  /** 横向一条：多张并排，超出屏幕先由外层消息区横滑。 */
  fun container(activity: Activity): LinearLayout = LinearLayout(activity).apply {
    orientation = LinearLayout.HORIZONTAL
  }

  /** 一张工具图：未取到字节时只铺底色，取到后由调用方 setImageBitmap。 */
  fun image(
    activity: Activity, palette: Theme.Palette, bitmap: Bitmap?, description: String, onClick: () -> Unit,
  ): ImageView = ImageView(activity).apply {
    scaleType = ImageView.ScaleType.FIT_CENTER
    background = Theme.rounded(palette.inset, Theme.dp(activity, RADIUS_DP).toFloat())
    contentDescription = description
    bitmap?.let { setImageBitmap(it) }
    setOnClickListener { onClick() }
  }

  /**
   * 布局：在图卡最大宽高内按原比例收口。
   * 竖图仍按 HEIGHT_DP 定高、宽度按宽高比算；宽图顶到 [maxWidthPx] 后高度同比缩小，
   * 否则 132dp 高乘一个很大的宽高比会把卡片顶出消息区。
   * [maxWidthPx] 由调用方按消息区实际内边距算，这里不另写一份屏宽口径。
   */
  fun params(
    activity: Activity, bitmap: Bitmap?, withGap: Boolean, maxWidthPx: Int,
  ): LinearLayout.LayoutParams {
    val maxHeightPx = Theme.dp(activity, HEIGHT_DP)
    val minSidePx = Theme.dp(activity, 20f)
    if (bitmap == null) {
      return LinearLayout.LayoutParams(
        Theme.dp(activity, PLACEHOLDER_DP).coerceAtMost(maxWidthPx), maxHeightPx,
      ).apply { if (withGap) marginStart = Theme.dp(activity, GAP_DP) }
    }
    val aspect = bitmap.width.toFloat() / bitmap.height.coerceAtLeast(1)
    val widthPx: Int
    val heightPx: Int
    if (aspect * maxHeightPx > maxWidthPx) {
      // 宽图：先按可用宽度收口，高度同比缩小，FIT_CENTER 才不会上下留白。
      widthPx = maxWidthPx
      heightPx = (widthPx / aspect).toInt().coerceAtLeast(minSidePx)
    } else {
      widthPx = (maxHeightPx * aspect).toInt().coerceAtLeast(minSidePx)
      heightPx = maxHeightPx
    }
    return LinearLayout.LayoutParams(widthPx, heightPx).apply {
      if (withGap) marginStart = Theme.dp(activity, GAP_DP)
    }
  }
}
