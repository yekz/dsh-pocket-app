package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Toast
import android.widget.TextView
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.zxing.BinaryBitmap
import com.google.zxing.MultiFormatReader
import com.google.zxing.NotFoundException
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import org.json.JSONObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * 添加 / 编辑一台电脑。existing 为 null 表示新增。
 *
 * 为什么用代码建布局：这一页的颜色全部来自 [Theme]，XML 里写死颜色在深色模式下
 * 就对不上；五个输入框也不值得单开一份布局文件。
 *
 * 为什么是 Dialog 而不是新页面：加一台机器是一次短输入，填完就退。
 * 做成页面还要管返回键、还要在设置页记一个「从哪来」。
 */
class AddServerDialog(
  private val activity: Activity,
  private val shell: ShellActions,
  private val existing: ServerInfo? = null,
) : Dialog(activity) {

  private val palette: Theme.Palette get() = Theme.palette(context)

  private lateinit var nameInput: EditText
  private lateinit var lanUrlInput: EditText
  private lateinit var lanPinInput: EditText
  private lateinit var wanUrlInput: EditText
  private lateinit var wanPinInput: EditText
  private lateinit var tailcatUrlInput: EditText

  /** 保存是异步的：不挡一下，连点两下会加出两台一样的电脑。 */
  private var saving = false

  /**
   * 相机权限请求走 ActivityResultRegistry 的原始注册口，和 NativeChatView 拍照同一条路。
   * 不用 registerForActivityResult：壳在日夜切换 / 绑定兜底时会重建，
   * 那个 API 要求 STARTED 之前注册，重建时就抛 IllegalStateException 直接崩。
   */
  private val cameraPermKey = "add-server-camera-perm-" + System.identityHashCode(this)
  private val requestCamera = (activity as? androidx.activity.ComponentActivity)?.activityResultRegistry?.register(
    cameraPermKey,
    androidx.activity.result.contract.ActivityResultContracts.RequestPermission(),
  ) { granted ->
    if (granted) launchScan()
    else Toast.makeText(context, GeneratedStrings.t("需要相机权限才能扫码，请把配置串粘到下面"), Toast.LENGTH_SHORT).show()
  }

  /** 扫码对话框与解码资源：只在本对话框生命周期内存在。 */
  private var scanDialog: Dialog? = null
  private val scanExecutor: ExecutorService by lazy { Executors.newSingleThreadExecutor() }
  private val decoder = MultiFormatReader()
  /** 连帧解码时防重入：一帧没处理完不来下一帧。 */
  @Volatile private var analyzing = false
  /** 扫到码后只回填一次，随后关闭预览，避免重复扫同一张码。 */
  @Volatile private var scanned = false

  init {
    build()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // 小屏上键盘弹出会把窗口压矮。RESIZE 让表单跟着缩、内部滚动，
    // 否则最下面那个密码框会被键盘整个盖住，用户以为「没这一项」。
    window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
  }

  override fun show() {
    val w = window
    // 先去掉主题自带的窗口背景再显示：后设会闪一帧默认的方角白底。
    w?.setBackgroundDrawableResource(android.R.color.transparent)
    super.show()
    w?.setLayout(
      (activity.resources.displayMetrics.widthPixels * 0.92f).toInt(),
      ViewGroup.LayoutParams.WRAP_CONTENT,
    )
  }

  private fun build() {
    val p = palette
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(20f), dp(18f), dp(20f), dp(12f))
      background = Theme.rounded(p.paper, dp(16f).toFloat())
    }

    box.addView(Theme.text(activity, 16f, p.ink, bold = true).apply {
      text = if (existing == null) GeneratedStrings.t("添加电脑") else GeneratedStrings.t("编辑电脑")
    })
    box.addView(Theme.text(activity, 12f, p.muted).apply {
      text = GeneratedStrings.t("地址和密码在电脑上的 dsh-pocket 设置页里都有。")
      setPadding(0, dp(4f), 0, 0)
    })

    // 新增才给「扫码 / 粘贴配置串」：编辑一台已有机器时这些字段已经填好了，
    // 再来一个配置串只会覆盖掉用户刚改的内容。
    if (existing == null) {
      box.addView(pairBar())
      box.addView(pairInput())
    }

    nameInput = addField(box, GeneratedStrings.t("名称"), existing?.name ?: "", GeneratedStrings.t("例如 家里的 Mac"), password = false)
    lanUrlInput = addField(box, GeneratedStrings.t("内网地址"), existing?.lanUrl ?: "", "http://192.168.1.10:3081", password = false)
    lanPinInput = addField(box, GeneratedStrings.t("内网密码"), "", GeneratedStrings.t("没有就留空"), password = true)
    wanUrlInput = addField(box, GeneratedStrings.t("中转地址"), existing?.wanUrl ?: "", "https://xxx.dsh-pocket.vip:8443", password = false)
    wanPinInput = addField(box, GeneratedStrings.t("中转密码"), "", GeneratedStrings.t("没有就留空"), password = true)
    tailcatUrlInput = addField(box, GeneratedStrings.t("Tailcat 直连"), existing?.tailcatUrl ?: "", GeneratedStrings.t("tc...（扫码获取，可留空）"), password = false)

    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
      setPadding(0, dp(16f), 0, 0)
    }
    bar.addView(button(GeneratedStrings.t("取消"), p.ink2, bold = false) { dismiss() })
    bar.addView(
      button(GeneratedStrings.t("保存"), p.clay, bold = true) { save() },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = dp(8f)
      },
    )
    box.addView(bar)

    // 包一层 ScrollView：键盘把窗口压矮时，这里才滚得动。
    val scroller = ScrollView(activity).apply {
      overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
      addView(
        box,
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }
    setContentView(scroller)
  }

  private lateinit var pairBox: EditText

  /** 扫码 / 粘贴的两颗按钮，和旧版 Web 壳的入口一一对应。 */
  private fun pairBar(): View {
    val p = palette
    val row = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(0, dp(12f), 0, 0)
    }
    row.addView(
      button(GeneratedStrings.t("扫码添加"), p.clay, bold = true) { scan() },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    row.addView(Theme.text(activity, 12f, p.muted).apply {
      text = GeneratedStrings.t("扫码打不开就把配置串粘到下面")
      setPadding(dp(10f), 0, 0, 0)
    }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    return row
  }

  /** 配置串输入框 + 「填入表单」。旧版是粘完直接解析，这里多一步让用户看得见结果。 */
  private fun pairInput(): View {
    val p = palette
    val wrap = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    val input = EditText(activity).apply {
      hint = "dshpocket://add?v=1&name=…&lan=…&lpin=…&wan=…&wpin=…"
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      setPadding(dp(10f), dp(8f), dp(10f), dp(8f))
      maxLines = 3
      minLines = 1
      setBackground(Theme.rounded(p.inset, dp(10f).toFloat(), p.line, dp(1f).toFloat()))
    }
    pairBox = input
    wrap.addView(input, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    wrap.addView(
      button(GeneratedStrings.t("填入表单"), p.ink2, bold = false) { fillFromPair() },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = dp(6f)
      },
    )
    return wrap
  }

  /**
   * 点「扫码添加」：先要 CAMERA 权限，拿到后开原生预览。
   * 原生首屏和设置页都盖着本地页 WebView，页面那份 jsQR 弹不出相机，
   * 所以这里走 CameraX + ZXing 在原生层解码。
   */
  private fun scan() {
    val granted = ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) ==
      PackageManager.PERMISSION_GRANTED
    if (granted) {
      launchScan()
    } else {
      // 权限回调里 launchScan；拒绝时 Toast 提示，下面的粘贴框一直留着。
      requestCamera?.launch(Manifest.permission.CAMERA) ?: Toast.makeText(
        context, GeneratedStrings.t("当前系统无法请求相机权限，请把配置串粘到下面"), Toast.LENGTH_SHORT,
      ).show()
    }
  }

  /** 开一个独立的相机预览对话框，叠在添加对话框之上。 */
  private fun launchScan() {
    val previewView = PreviewView(activity).apply {
      implementationMode = PreviewView.ImplementationMode.COMPATIBLE
      scaleType = PreviewView.ScaleType.FILL_CENTER
    }
    val hint = Theme.text(activity, 13f, palette.ink, bold = false).apply {
      text = GeneratedStrings.t("把二维码对准屏幕，扫到后自动填入")
      gravity = Gravity.CENTER
      setPadding(dp(12f), dp(10f), dp(12f), dp(10f))
    }
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      background = Theme.rounded(palette.paper, dp(16f).toFloat())
      addView(previewView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(320f)))
      addView(hint, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    val dialog = Dialog(activity, android.R.style.Theme_Translucent_NoTitleBar).apply {
      setContentView(box)
      setOnDismissListener { closeScan() }
    }
    dialog.window?.setLayout(
      (activity.resources.displayMetrics.widthPixels * 0.9f).toInt(),
      ViewGroup.LayoutParams.WRAP_CONTENT,
    )
    scanDialog = dialog
    scanned = false
    dialog.show()
    bindCamera(previewView)
  }

  /** 绑定 CameraX：Preview 出画面，ImageAnalysis 逐帧喂 ZXing。 */
  private fun bindCamera(previewView: PreviewView) {
    val future = ProcessCameraProvider.getInstance(activity)
    future.addListener(
      {
        val provider = try {
          future.get()
        } catch (e: Throwable) {
          Toast.makeText(context, GeneratedStrings.t("相机启动失败，请把配置串粘到下面"), Toast.LENGTH_SHORT).show()
          scanDialog?.dismiss()
          return@addListener
        }
        val preview = Preview.Builder().build().also {
          it.setSurfaceProvider(previewView.surfaceProvider)
        }
        val analysis = ImageAnalysis.Builder()
          .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
          .build()
        analysis.setAnalyzer(scanExecutor) { image -> decodeFrame(image) }
        try {
          provider.bindToLifecycle(
            activity as LifecycleOwner,
            CameraSelector.DEFAULT_BACK_CAMERA,
            preview,
            analysis,
          )
        } catch (e: Throwable) {
          Toast.makeText(context, GeneratedStrings.t("相机被占用，请把配置串粘到下面"), Toast.LENGTH_SHORT).show()
          scanDialog?.dismiss()
        }
      },
      ContextCompat.getMainExecutor(activity),
    )
  }

  /** 后台线程解码一帧 YUV；扫到码就回主线程回填并关预览。 */
  private fun decodeFrame(image: ImageProxy) {
    if (scanned || analyzing) {
      image.close()
      return
    }
    analyzing = true
    try {
      val plane = image.planes[0]
      val buffer = plane.buffer
      val data = ByteArray(buffer.remaining())
      buffer.get(data)
      val source = PlanarYUVLuminanceSource(
        data, image.width, image.height, 0, 0, image.width, image.height, false,
      )
      val raw = try {
        decoder.decode(BinaryBitmap(HybridBinarizer(source)))?.text
      } catch (e: NotFoundException) {
        null
      } catch (e: Throwable) {
        null
      }
      if (!raw.isNullOrEmpty()) {
        scanned = true
        ContextCompat.getMainExecutor(activity).execute {
          scanDialog?.dismiss()
          applyPairResult(raw)
        }
      }
    } finally {
      image.close()
      analyzing = false
    }
  }

  /** 关预览：解绑相机、停解码线程，不让相机在后台空转。 */
  private fun closeScan() {
    try {
      ProcessCameraProvider.getInstance(activity).get().unbindAll()
    } catch (e: Throwable) {
      // 相机还没绑定成功时就关窗，解绑失败无需处理
    }
    scanExecutor.shutdownNow()
    scanDialog = null
  }

  /** 粘贴路径：解析输入串并回填。 */
  private fun fillFromPair() {
    applyPairResult(pairBox.text?.toString().orEmpty())
  }

  /** 扫码与粘贴共用：解析结果、回填六字段、提示。 */
  private fun applyPairResult(raw: String) {
    val pair = Pairing.parse(raw)
    if (pair == null) {
      shell.flash(GeneratedStrings.t("这不是配置串：要 dshpocket://add?… 或 https://…/?token=…"))
      return
    }
    nameInput.setText(pair.name)
    lanUrlInput.setText(pair.lanUrl)
    lanPinInput.setText(pair.lanPin)
    wanUrlInput.setText(pair.wanUrl)
    wanPinInput.setText(pair.wanPin)
    tailcatUrlInput.setText(pair.tailcatUrl)
    shell.flash(GeneratedStrings.t("已填入，确认后保存"))
  }

  private fun addField(
    box: LinearLayout,
    label: String,
    value: String,
    hint: String,
    password: Boolean,
  ): EditText {
    val p = palette
    box.addView(Theme.text(activity, 12f, p.muted).apply {
      text = label
      setPadding(0, dp(10f), 0, dp(4f))
    })
    val input = EditText(activity).apply {
      setText(value)
      this.hint = hint
      setSingleLine()
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      setTextColor(p.ink)
      setHintTextColor(p.faint)
      inputType = if (password) {
        InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
      } else {
        InputType.TYPE_CLASS_TEXT
      }
      background = Theme.rounded(p.paper, dp(8f).toFloat(), p.line, dp(1f).toFloat())
      setPadding(dp(10f), dp(8f), dp(10f), dp(8f))
    }
    box.addView(
      input,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    return input
  }

  private fun button(label: String, color: Int, bold: Boolean, onClick: () -> Unit): TextView =
    Theme.text(activity, 14f, color, bold).apply {
      text = label
      gravity = Gravity.CENTER
      setPadding(dp(12f), dp(8f), dp(12f), dp(8f))
      setOnClickListener { onClick() }
    }

  private fun save() {
    if (saving) return

    val name = nameInput.text.toString().trim()
    val lanUrl = lanUrlInput.text.toString().trim()
    val wanUrl = wanUrlInput.text.toString().trim()
    val tailcatUrl = tailcatUrlInput.text.toString().trim()
    if (name.isEmpty()) {
      shell.flash(GeneratedStrings.t("请填写名称"))
      nameInput.requestFocus()
      return
    }
    if (lanUrl.isEmpty() && wanUrl.isEmpty() && tailcatUrl.isEmpty()) {
      shell.flash(GeneratedStrings.t("内网、中转、Tailcat 至少要填一条地址"))
      lanUrlInput.requestFocus()
      return
    }

    // 密码不 trim：前后空格可能就是密码的一部分，剪掉就连不上了。
    val json = JSONObject().apply {
      put("id", existing?.id ?: "")
      put("name", name)
      put("lanUrl", lanUrl)
      put("lanPin", lanPinInput.text.toString())
      put("wanUrl", wanUrl)
      put("wanPin", wanPinInput.text.toString())
      put("tailcatUrl", tailcatUrl)
      put("platform", existing?.platform ?: "")
    }

    saving = true
    shell.saveServer(json.toString()) { result ->
      saving = false
      val error = serverErrorOf(result)
      if (error.isNotEmpty()) {
        // 留在对话框里：地址写错了要就地改，关掉再重新填一遍太重。
        shell.flash(error)
      } else {
        // 列表不用自己刷：NativeShell 保存成功后会 refreshBootstrap，设置页跟着 render。
        dismiss()
      }
    }
  }

  private fun dp(value: Float): Int = Theme.dp(activity, value)
}

/**
 * `shell.saveServer` / `shell.deleteServer` 的返回载荷。
 *
 * Rust 侧任何失败都退化成 `{"error": "..."}`（见 native_bridge.rs），成功时是最小对象
 * 或空串。这里只判断有没有 error，不猜成功载荷的字段——那条契约还没定下来。
 */
internal fun serverErrorOf(result: String): String {
  val text = result.trim()
  // 非 JSON 的返回值当成功处理：Rust 的 dispatch 只会回 JSON，出现别的说明是桥的问题，
  // 这时报「保存失败」会误导人。
  if (text.isEmpty() || !text.startsWith("{")) return ""
  return try {
    val obj = JSONObject(text)
    if (obj.has("error")) obj.optString("error").ifEmpty { GeneratedStrings.t("保存失败") } else ""
  } catch (e: Throwable) {
    ""
  }
}
