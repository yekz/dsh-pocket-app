package com.yekz.dshpocket.native

import android.app.Activity
import android.app.Dialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 更新提示：版本号 + 变更说明 + 稍后 / 立即更新。
 *
 * 什么时候弹由壳决定（Rust 推 `update` 事件、或用户点「检查更新」），
 * 这个类只负责把已知信息摆出来，不自己去查有没有新版本。
 *
 * 变更说明现在是常量：Rust 侧还没有一份带下载地址与条目列表的更新信息载荷。
 */
class UpdateDialog(
  private val activity: Activity,
  private val shell: ShellActions,
  private val info: UpdateInfo = UpdateInfo("", "", ""),
) : Dialog(activity) {

  /** 一次检查的结果。空字段表示那份清单里没有对应内容，界面就不假装有。 */
  data class UpdateInfo(val latest: String, val notes: String, val url: String)

  /**
   * 检查更新的完整结果：成功但无新版、成功且有新版、失败三种状态要能分清。
   * 以前 bridge 只回 `info:null`，取数失败被当成「已是最新」——这是用户看得到谎言。
   */
  data class UpdateResult(
    val ok: Boolean,
    val info: UpdateInfo? = null,
    val error: String = "",
  )

  private val palette: Theme.Palette get() = Theme.palette(context)

  init {
    build()
  }

  override fun show() {
    val w = window
    // 先去掉主题自带的窗口背景再显示：后设会闪一帧默认的方角白底。
    w?.setBackgroundDrawableResource(android.R.color.transparent)
    super.show()
    w?.setLayout(
      (activity.resources.displayMetrics.widthPixels * 0.9f).toInt(),
      ViewGroup.LayoutParams.WRAP_CONTENT,
    )
  }

  private fun build() {
    val p = palette
    val box = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(20f), dp(18f), dp(20f), dp(10f))
      background = Theme.rounded(p.paper, dp(16f).toFloat())
    }

    box.addView(Theme.text(activity, 16f, p.ink, bold = true).apply { text = GeneratedStrings.t("发现新版本") })

    // 版本号取自启动快照。它可能还没到（空串），那种情况别写「新版本 」后面空着。
    val version = shell.bootstrap.version.ifBlank { GeneratedStrings.t("未知") }
    box.addView(Theme.text(activity, 13f, p.muted).apply {
      text = if (info.latest.isBlank()) GeneratedStrings.t("当前版本 {version}", mapOf("version" to version)) else GeneratedStrings.t("当前 {version} → 最新 {latest}", mapOf("version" to version, "latest" to info.latest.toString()))
      setPadding(0, dp(6f), 0, 0)
    })

    // 清单里有说明就照抄，没有就说清「这次没有说明」，不编条目。
    box.addView(Theme.text(activity, 13f, p.ink2).apply {
      text = info.notes.ifBlank { GeneratedStrings.t("这次的更新清单里没有写变更说明。") }
      setPadding(0, dp(12f), 0, 0)
      setLineSpacing(dp(4f).toFloat(), 1.2f)
    })

    // 下载地址明摆出来：chooser 候选里没有夸克时，用户也能复制网址自己打开。
    // 窄屏上一行放不下，省略显示即可；完整地址由「复制链接」按钮写进剪贴板。
    if (info.url.isNotBlank()) {
      box.addView(Theme.text(activity, 12f, p.muted).apply {
        text = info.url
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
        setPadding(0, dp(10f), 0, 0)
      })
    }

    val bar = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
      setPadding(0, dp(14f), 0, 0)
    }
    bar.addView(button(GeneratedStrings.t("稍后"), p.ink2, bold = false) { dismiss() })
    if (info.url.isNotBlank()) {
      bar.addView(
        button(GeneratedStrings.t("复制链接"), p.ink2, bold = false) { copyLink(info.url) },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          leftMargin = dp(8f)
        },
      )
    }
    bar.addView(
      button(GeneratedStrings.t("立即更新"), p.clay, bold = true) {
        if (info.url.isBlank()) {
          shell.flash(GeneratedStrings.t("清单里没有下载地址"))
        } else {
          // 交给系统下载器：壳不自己下 APK，安装时还要走系统的未知来源确认。
          // 弹浏览器选择器：让用户选夸克等浏览器打开更新链接，不写死包名。
          shell.openExternalChooser(info.url)
        }
        dismiss()
      },
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        leftMargin = dp(8f)
      },
    )
    box.addView(bar)

    setContentView(box)
  }

  private fun button(label: String, color: Int, bold: Boolean, onClick: () -> Unit): TextView =
    Theme.text(activity, 14f, color, bold).apply {
      text = label
      gravity = Gravity.CENTER
      setPadding(dp(12f), dp(8f), dp(12f), dp(8f))
      setOnClickListener { onClick() }
    }

  /** 复制完整下载地址。剪贴板写法与 CrashView 一致，不新增跨层命令。 */
  private fun copyLink(url: String) {
    val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    cm.setPrimaryClip(ClipData.newPlainText(GeneratedStrings.t("更新下载地址"), url))
    shell.flash(GeneratedStrings.t("已复制下载地址"))
  }

  private fun dp(value: Float): Int = Theme.dp(activity, value)

}
