package com.yekz.dshpocket.native

import android.webkit.WebView

/**
 * 原生视图层能看到的壳能力。
 *
 * 视图原本各自持有整个 [NativeShell]，等于把桥、导航、隧道、日志全部暴露给每个按钮。
 * 这里只声明视图真正用到的动作与只读状态：实现仍是同一个 NativeShell，行为不变；
 * 差别在编译期——视图拿不到它不该碰的字段，日后壳内部重构也不会波及所有 View。
 *
 * 属性状态：视图只读 currentSessionId / bootstrap 这些状态；接口用 var 兼容壳内 var，视图侧不作为写入契约。
 */
interface ShellActions {
  // ---- 状态属性（视图只读；statuses 为壳内 var，接口用 var 兼容） ----
  val bootstrap: Bootstrap
  val currentServerId: String
  val currentSessionId: String
  val relayNote: String
  val relayPort: Int
  /** 中继转发目标是否已落地。冷启动首波请求要等它，端口先到不代表能转发。 */
  fun lineRelayReady(): Boolean
  /** 中继目标是不是给这条会话的。换会话不能直接沿用上一条留下的 ready 布尔。 */
  fun lineRelayReadyFor(sessionId: String): Boolean
  val sessionsNote: String
  /** 某台电脑的读取进度。并行拉取时两个骨架行不能共用第一条进度。 */
  fun sessionsNoteFor(id: String): String
  var statuses: List<LineStatus>
  /** 最近一句用户消息：原生聊天页写入，顶栏第二行副标题读。 */
  var promptHint: String
  /** 原生聊天页是否打开：影子条据此只在会话页出现，不在首页画。 */
  val chatOpen: Boolean
  /** 会话是否进行中：顶栏标题左侧呼吸点读。壳是唯一写入点。 */
  var chatBusy: Boolean
  /** 聊天页的 busy 变了：壳立刻刷顶栏呼吸点，不等下一次导航/快照事件。 */
  fun onChatBusyChanged(busy: Boolean)
  /** 会话已进行时长：统计栏读。 */
  var chatElapsed: String
  /** 本地事件先改会话列表：开始提问 / 停止生成时立即同步 running，权威数据到达后收敛。 */
  fun setLocalSessionRunning(running: Boolean)

  // ---- 地址簿与会话 ----
  fun servers(): List<ServerInfo>
  fun activeSessions(): List<Triple<String, String, SessionRow>>
  /** 影子条用的进行中集合：与 activeSessions 同判定，但不滤离线机器——会话页要能看自己会话状态。 */
  fun shadowSessions(): List<Triple<String, String, SessionRow>>
  /**
   * 抽屉「进行中」列布局完成后发布的每行屏幕几何。影子条照抄这份几何，
   * 不自己算行高：子树撑高、自滚偏移都只在这里量一次。
   * 空列表表示没有进行中会话，影子条应收起。
   */
  fun publishActiveRowGeometry(rows: List<ActiveRowGeometry>)
  /** 会话投影行：聊天页按它显示这条会话自己的模型，不用宿主全局默认。 */
  fun sessionRow(sessionId: String): SessionRow?
  /** 会话状态点：serverId 必须是这条会话所属机器，账本按机器隔离已读。 */
  fun stateOf(session: SessionRow, serverId: String): SessionState
  fun refreshSessions(done: (() -> Unit)? = null)
  fun markActioned(sessionId: String, stamp: Long)
  fun openSessionInMode(serverId: String, sessionId: String)
  /** 归档会话：把 client 的归档钩子注入到目标机器的常驻 WebView。 */
  fun archiveSession(serverId: String, sessionId: String)
  /** agentPreset 是新建浮窗里选的宿主模式 id；空值时宿主用自己的默认模式。 */
  fun newSession(serverId: String, workspaceId: String, agentPreset: String? = null)
  fun saveServer(json: String, done: (String) -> Unit)
  fun deleteServer(id: String, done: (String) -> Unit)

  // ---- 抽屉与面板 ----
  fun openDrawer()
  /** 右侧抽屉：聊天页总结条的右半区据此打开。 */
  fun openRightDrawer()
  fun closeDrawer()
  fun isDrawerOpen(): Boolean
  fun pushDrawer(px: Float, durationMs: Long = 0L)
  /** 手指落在横向可滚元素（图片条等）里时锁住画布横滑，这一手留给该元素。 */
  fun lockSwipe(locked: Boolean)
  fun openSettings()
  fun closeSettings()
  fun openLog()
  fun closeLog()
  fun openCrashes()
  fun closeCrashes()
  fun openNotifySettings()
  fun closeNotifySettings()

  // ---- 顶栏与页面 ----
  fun toggleViewMode()
  fun toggleSidebar()
  fun toggleRightbar()
  /** 手动切换日夜后重挂原生壳，让所有 View 用新调色板重画。 */
  fun applyTheme()
  /** 切换语言时同步 Rust 侧语言，让经桥回传的文案（超时、线路状态等）也跟着变。 */
  fun setLanguage(lang: String)

  // ---- 底栏浮窗：任务 / 目标 / 智能体团队 / 共享任务 ----

  /** 点底栏那颗计数胶囊：摊开或收起浮窗。 */
  fun toggleLivePanel()
  fun closeLivePanel()
  fun isLivePanelOpen(): Boolean
  /** debug 通道专用：强制打开底栏浮窗，不改 toggleLivePanel 的切换语义。 */
  fun debugOpenFloating()
  /** 本会话的共享任务条数：输入栏团队图标据此上色；快照不属于这条会话时给 0。 */
  fun teamTaskTotal(sessionId: String): Int
  /** 输入条上方的总结条取数：只认当前会话的 live 快照，与浮窗同一份。 */
  fun stripLive(sessionId: String): LiveSnapshot?
  /** 总结条右半区的项目读数：与右侧抽屉同源，按当前机器选一行。 */
  fun stripProject(): ProjectInfo?
  /** 总结条左半区的项目名：新建回包的标题 → 会话所在工作区 → 工作目录末段。 */
  fun stripProjectName(sessionId: String): String
  fun isLandscape(): Boolean
  fun setLandscape(on: Boolean)
  fun openExternal(url: String)
  /** 更新入口专用：弹系统浏览器选择器，让用户选浏览器打开链接。 */
  fun openExternalChooser(url: String)
  fun checkUpdate(done: (UpdateDialog.UpdateResult) -> Unit)
  fun attachWebView(view: WebView)
  fun currentWebView(): WebView?
  fun scanAdd()
  fun showHeartbeat(serverId: String, name: String, platform: String, line: LineStatus)

  // ---- 会话产物 ----
  /** 其他文件走系统下载器，避免 ACTION_VIEW 在浏览器里打开下载链接。 */
  fun downloadArtifact(url: String, name: String)
  /**
   * 下载前先确认：弹窗问一次，用户点「下载」才真的入队。
   *
   * 与 [downloadArtifact] 分开是因为两个入口的意图不同：抽屉里的下载按钮是
   * 「我已经决定了」，产物行点击是「我想看看这个文件」，后者要先给一次确认。
   */
  fun confirmDownloadArtifact(url: String, name: String, path: String)
  /** 图片产物：App 内看图，不跳系统相册，也不走文本查看器。 */
  fun openImageArtifact(path: String, name: String)
  /** 原生代码查看器：按机器 id 从文件端点拉内容，回 {"ok","content"} 或 {"ok":false,"error"}。 */
  fun fetchFile(serverId: String, path: String, name: String, done: (String) -> Unit)
  /** 原生查看器的 diff：git 用 path+scope，会话改动用 sessionId+seq+index，回 {"ok","diff"}。 */
  fun fetchDiff(serverId: String, path: String, scope: String, sessionId: String, seq: String, index: String, done: (String) -> Unit)
  /** 打开 App 内原生查看器：内容已落盘到 filesDir，diff 可选。 */
  fun showCodeViewer(name: String, path: String, diff: String)
  /** 打开 App 内全屏表格查看器：rows 为已解析的表格单元格，默认折行。 */
  fun showTableViewer(rows: List<List<String>>)
  /** 全屏覆盖页是否打开：MainActivity 据此禁用左右抽屉手势。 */
  fun overlayPageOpen(): Boolean
  /**
   * 产物预览统一入口：先拉内容，再按坐标取 diff，最后开原生查看器。
   * git 文件传 path+scope；会话改动传 sessionId+seq+index；两者都空则只显示文件。
   */
  fun openArtifact(name: String, path: String, gitScope: String, sessionId: String, seq: String, index: String)

  // ---- 反馈 ----
  fun flash(message: String)
}
