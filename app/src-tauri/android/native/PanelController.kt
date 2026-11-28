package com.yekz.dshpocket.native

import android.app.Activity
import android.view.View
import android.widget.FrameLayout

/**
 * 二级面板（设置 / 日志 / 崩溃 / 通知）的开关与层级。
 *
 * 原属 NativeShell 的四族开关状态与挂载。它们共用一条「返回键先关最上层」
 * 的规则，却和会话、线路、Web 导航无关，单独放这里，NativeShell 只做转发。
 * 面板视图本身仍持有 shell 作动作回调——这次只搬开关状态，不动那个契约。
 */
internal class PanelController(
  private val activity: Activity,
  private val host: FrameLayout,
  private val closeDrawer: () -> Unit,
) {
  private var settings: SettingsView? = null
  private var logView: LogView? = null
  private var crashView: CrashView? = null
  private var notifyView: NotifySettingsView? = null

  private var settingsOpen = false
  private var logOpen = false
  private var crashOpen = false
  private var notifyOpen = false

  /** mount 里按层级挂载：通知页最后建，盖在设置页之上。 */
  fun attach(shell: ShellActions) {
    val settingsPanel = SettingsView(activity, shell).also {
      host.addView(it, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
      it.visibility = View.GONE
      settings = it
    }
    val logs = LogView(activity, shell).also {
      host.addView(it, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
      it.visibility = View.GONE
      logView = it
    }
    val crashes = CrashView(activity, shell).also {
      host.addView(it, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
      it.visibility = View.GONE
      crashView = it
    }
    // 通知与权限页最后建、层级最高：从设置页点进来要盖住它。
    val notifyPanel = NotifySettingsView(activity, shell).also {
      host.addView(it, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
      it.visibility = View.GONE
      notifyView = it
    }
  }

  fun openSettings() {
    if (settingsOpen) return
    val panel = settings ?: return
    closeDrawer()
    settingsOpen = true
    // 打开时强制重建：面板关闭期间主题或布局可能变过，后台推送会因指纹未变而短路。
    panel.render(force = true)
    panel.visibility = View.VISIBLE
  }

  fun closeSettings() {
    if (!settingsOpen) return
    settings?.visibility = View.GONE
    settingsOpen = false
  }

  fun isSettingsOpen(): Boolean = settingsOpen

  /** 后台状态变化时重画设置页。面板没建也不受影响。 */
  fun renderSettings() {
    settings?.render()
  }

  fun openLog() {
    if (logOpen) return
    val panel = logView ?: return
    closeDrawer()
    closeSettings()
    logOpen = true
    panel.visibility = View.VISIBLE
    panel.reload()
  }

  fun closeLog() {
    if (!logOpen) return
    logView?.visibility = View.GONE
    logOpen = false
  }

  fun isLogOpen(): Boolean = logOpen

  fun openCrashes() {
    if (crashOpen) return
    val panel = crashView ?: return
    closeDrawer()
    closeSettings()
    closeLog()
    crashOpen = true
    panel.visibility = View.VISIBLE
    panel.reload()
  }

  fun closeCrashes() {
    if (!crashOpen) return
    crashView?.visibility = View.GONE
    crashOpen = false
  }

  fun isCrashOpen(): Boolean = crashOpen

  fun openNotifySettings() {
    if (notifyOpen) return
    val panel = notifyView ?: return
    // 不 closeSettings：返回时回到设置页，符合「二级页」的层级预期。
    notifyOpen = true
    panel.render()
    panel.visibility = View.VISIBLE
  }

  fun closeNotifySettings() {
    if (!notifyOpen) return
    notifyView?.visibility = View.GONE
    notifyOpen = false
  }

  fun isNotifyOpen(): Boolean = notifyOpen

  /** 右滑返回的页判据：任一二级页开着就把手势交给返回链，不去开抽屉。 */
  fun hasOpenPage(): Boolean = notifyOpen || crashOpen || logOpen || settingsOpen

  /** 返回键：通知页 → 崩溃页 → 日志页 → 设置页 → 交给 NativeShell 关抽屉。 */
  fun handleBack(): Boolean {
    if (notifyOpen) {
      closeNotifySettings()
      return true
    }
    if (crashOpen) {
      closeCrashes()
      return true
    }
    if (logOpen) {
      closeLog()
      return true
    }
    if (settingsOpen) {
      closeSettings()
      return true
    }
    return false
  }
}