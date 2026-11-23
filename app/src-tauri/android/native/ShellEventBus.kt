package com.yekz.dshpocket.native

/**
 * 事件总线：把 [ShellEvent] 分发给注册的 handler。
 *
 * 原为 NativeShell.onEvent 的 when 分支。Router（ShellEventRouter）负责解析成强类型事件，
 * Bus 负责找 handler，handler 只依赖自己需要的窄动作。Nav / OpenProgress 的时序敏感事件
 * 仍由壳直接处理（经 [fallback]），保证 navAck 与进度层的顺序语义不变。
 */
internal class ShellEventBus(
  private val onSettings: () -> Unit,
  private val onTailcatEnrolled: () -> Unit,
  private val onUpdate: () -> Unit,
  private val fallback: (ShellEvent) -> Unit,
) {
  /** 分发一个事件。返回 true 表示已由专用 handler 消费。 */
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
    // 其余事件的副作用是壳状态本身，由 fallback 留在壳里处理，避免假解耦。
    else -> {
      fallback(event)
      false
    }
  }
}
