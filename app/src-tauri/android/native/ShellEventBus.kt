package com.yekz.dshpocket.native

/**
 * 事件总线：把 [ShellEvent] 分发给注册的 handler。
 *
 * 原为 NativeShell.onEvent 的 when 分支。Router（ShellEventRouter）负责解析成强类型事件，
 * Bus 负责找专用 handler，handler 只依赖自己需要的窄动作。其余事件交回壳的核心分发，
 * 由调用方按 dispatch 的返回值调一次——Bus 不再自己回落到同一个分发函数。
 */
internal class ShellEventBus(
  private val onSettings: () -> Unit,
  private val onTailcatEnrolled: () -> Unit,
  private val onUpdate: () -> Unit,
) {
  /** 返回 true 表示已由专用 handler 消费；false 时调用方负责核心分发。 */
  fun dispatch(event: ShellEvent): Boolean = when (event) {
    is ShellEvent.ViewSettings -> {
      if (event.settings) onSettings()
      true
    }
    ShellEvent.TailcatEnrolled -> {
      onTailcatEnrolled()
      true
    }
    ShellEvent.Update -> {
      onUpdate()
      true
    }
    else -> false
  }
}
