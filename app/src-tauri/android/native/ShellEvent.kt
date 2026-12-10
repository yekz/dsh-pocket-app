package com.yekz.dshpocket.native

/**
 * Rust 下发事件的强类型表示。
 *
 * 原为 NativeShell.onEvent 的九分支：解析与分发混在一起，每个分支直写壳字段、重画 View。
 * 这里只做「kind + payload → 已解析事件」的翻译；副作用（改状态、重画、导航）由
 * EventBus 分发给各 handler（S4）。Router 不碰 View，也不碰壳状态。
 */
internal sealed class ShellEvent {
  data class Status(val statuses: List<LineStatus>) : ShellEvent()
  data class Sessions(val snapshot: SessionSnapshot) : ShellEvent()
  /** 单会话权威补丁：与全量快照同形状，只替换目标行。 */
  data class SessionsPatch(val patch: SessionPatch) : ShellEvent()
  /** 逐线读取进度。壳按机器 id 记一份，抽屉等快照期间按秒刷新。 */
  data class SessionsProgress(val row: SessionReadProgress) : ShellEvent()
  data class Artifacts(val servers: List<ArtifactServer>) : ShellEvent()
  data class Credits(val servers: List<CreditServer>) : ShellEvent()
  object Update : ShellEvent()
  data class ViewSettings(val settings: Boolean) : ShellEvent()
  object Ready : ShellEvent()
  object TailcatEnrolled : ShellEvent()
  /** App 内 debug 通道：启动端点与 UI 动作，原文透传，解析在 NativeShell。 */
  data class Debug(val raw: String) : ShellEvent()
  /** nav / openProgress 的解析留在各自 handler（时序敏感），这里只透传原文。 */
  data class Nav(val raw: String) : ShellEvent()
  data class OpenProgress(val raw: String) : ShellEvent()
  object Unknown : ShellEvent()
}

/** 把 JNI 事件的 kind + payload 翻译成 [ShellEvent]，复用现有 Parser。 */
internal object ShellEventRouter {
  fun parse(kind: String, payloadJson: String): ShellEvent = when (kind) {
    NativeShellSink.KIND_STATUS -> {
      val parsed = SessionParser.parseStatus(payloadJson)
      if (parsed.isNotEmpty()) ShellEvent.Status(parsed) else ShellEvent.Unknown
    }
    NativeShellSink.KIND_SESSIONS -> ShellEvent.Sessions(SessionParser.parseSessions(payloadJson))
    NativeShellSink.KIND_SESSIONS_PATCH -> {
      val patch = SessionParser.parseSessionPatch(payloadJson)
      if (patch != null) ShellEvent.SessionsPatch(patch) else ShellEvent.Unknown
    }
    NativeShellSink.KIND_SESSIONS_PROGRESS -> {
      val row = SessionParser.parseReadProgress(payloadJson)
      if (row != null) ShellEvent.SessionsProgress(row) else ShellEvent.Unknown
    }
    NativeShellSink.KIND_ARTIFACTS -> ShellEvent.Artifacts(ArtifactParser.parseArtifacts(payloadJson))
    NativeShellSink.KIND_CREDITS -> ShellEvent.Credits(CreditParser.parseCredits(payloadJson))
    NativeShellSink.KIND_DEBUG -> ShellEvent.Debug(payloadJson)
    NativeShellSink.KIND_UPDATE -> ShellEvent.Update
    NativeShellSink.KIND_VIEW -> {
      val view = runCatching { org.json.JSONObject(payloadJson).optString("view") }.getOrDefault("")
      ShellEvent.ViewSettings(view == "settings")
    }
    NativeShellSink.KIND_READY -> ShellEvent.Ready
    NativeShellSink.KIND_TAILCAT_ENROLLED -> ShellEvent.TailcatEnrolled
    NativeShellSink.KIND_NAV -> ShellEvent.Nav(payloadJson)
    NativeShellSink.KIND_OPEN_PROGRESS -> ShellEvent.OpenProgress(payloadJson)
    else -> ShellEvent.Unknown
  }
}
