package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 图片查看器：会话产物里的图片点开就在 App 内看，不跳系统相册。
 *
 * 为什么单独一个类：会话图片条那套查看器绑着会话、缩略图带与左右翻页，
 * 产物只有一张图，不需要翻页与图片带。共用的只有版式口径（全屏、FIT_CENTER、点击关闭）。
 *
 * 解码在后台线程做，主线程只 setImageBitmap。大图先按 inSampleSize 降采样：
 * 手机屏幕最多两千多像素宽，按原图解码一张 50 MB 的截图会直接 OOM。
 */
class ImageViewerDialog(
  private val activity: Activity,
  private val title: String,
) : Dialog(activity) {

  private val palette: Theme.Palette get() = Theme.palette(context)

  private var picture: ImageView? = null
  private var hint: TextView? = null

  /** 解码失败的说明文案：文件坏了、不是图片、或超过上限。 */
  private var failed: String = ""

  init {
    build()
  }

  override fun show() {
    window?.setBackgroundDrawableResource(android.R.color.transparent)
    super.show()
    window?.setLayout(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
    )
  }

  private fun build() {
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(palette.paper)
      setOnClickListener { dismiss() }
    }
    val image = ImageView(activity).apply {
      scaleType = ImageView.ScaleType.FIT_CENTER
      contentDescription = title
      setOnClickListener { dismiss() }
    }
    picture = image
    box.addView(image, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f,
    ))

    val name = Theme.text(activity, 11f, palette.muted, Theme.Face.MONO).apply {
      text = title
      maxLines = 1
      ellipsize = android.text.TextUtils.TruncateAt.MIDDLE
      gravity = Gravity.CENTER
    }
    box.addView(name, LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = Theme.dp(activity, 18f) })

    val status = Theme.text(activity, 12f, palette.muted).apply {
      text = GeneratedStrings.t("正在加载…")
      gravity = Gravity.CENTER
    }
    hint = status
    val overlay = FrameLayout(activity)
    overlay.addView(box, FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
    ))
    overlay.addView(status, FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
      Gravity.CENTER,
    ))
    setContentView(overlay)
  }

  /** 字节到了：后台解码，主线程贴图。失败时把原因留在中间那行，不留白屏。 */
  fun setImage(bytes: ByteArray?) {
    if (bytes == null || bytes.isEmpty()) {
      showFailure(GeneratedStrings.t("打不开这张图片"))
      return
    }
    Thread({
      val bitmap = decodeSampled(bytes)
      activity.runOnUiThread {
        if (bitmap == null) {
          showFailure(GeneratedStrings.t("这张图片解不开，可能已损坏"))
          return@runOnUiThread
        }
        picture?.setImageBitmap(bitmap)
        hint?.text = ""
      }
    }, "image-viewer-decode").start()
  }

  private fun showFailure(reason: String) {
    failed = reason
    hint?.text = reason
  }

  override fun dismiss() {
    // 位图可能很大，关掉就回收，不留给 GC 猜。
    picture?.setImageDrawable(null)
    picture = null
    hint = null
    super.dismiss()
  }

  private companion object {
    /** 解码上限：屏幕再大也不需要原图分辨率，超过就按 2 的幂降采样。 */
    const val MAX_DECODE_PX = 2048

    fun decodeSampled(bytes: ByteArray): Bitmap? {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
      var sample = 1
      while (bounds.outWidth / sample > MAX_DECODE_PX || bounds.outHeight / sample > MAX_DECODE_PX) {
        sample *= 2
      }
      val opts = BitmapFactory.Options().apply { inSampleSize = sample }
      return runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) }.getOrNull()
    }
  }
}
