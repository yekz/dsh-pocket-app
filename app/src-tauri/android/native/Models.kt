package com.yekz.dshpocket.native

import org.json.JSONArray
import org.json.JSONObject

/**
 * 原生壳的数据模型。字段来源见 docs/方案/2026-11-15-安卓原生化壳.md §3。
 *
 * 全部字段都有默认值：Rust 端的快照会随版本增减字段，缺一个字段不该让整个抽屉白屏。
 * 解析一律走 [Json] 里的容错读法，禁止直接 `getString`。
 */

data class ServerInfo(
  val id: String = "",
  val name: String = "",
  val lanUrl: String = "",
  val lanPin: String = "",
  val wanUrl: String = "",
  val wanPin: String = "",
  /** Tailcat 直连地址（`tc...`），电脑端起隧道后给你，App 用它直连不走中转。 */
  val tailcatUrl: String = "",
  val platform: String = "",
)

/**
 * 一格心跳。一次探测一格，探不通也记一格。
 *
 * [level] 与阈值都算在 Rust（`beat_sample`），这里只照抄：两处各定一份阈值，
 * 改一处就会在抽屉与面板之间对不上。[ms] 为 null 表示这次没探通，
 * 不能写 0——0 毫秒读起来是「极快」。
 */
data class BeatSample(
  val at: Long = 0L,
  val ms: Long? = null,
  val ch: String = "",
  val level: Int = 0,
)

data class LineStatus(
  val id: String = "",
  val name: String = "",
  val online: Boolean = false,
  val channel: String = "offline",
  /** 首选线路通不通。读数行画 `—` 还是画毫秒，看的是 lanOk/wanOk。 */
  val reachable: Boolean = false,
  /** 首选线路的延迟，也就是顶栏与面板标题上那个数。通着时它等于 connMs（纯链路）。 */
  val ms: Long = 0,
  /**
   * 纯链路延时：只量 TCP 握手那一圈，不含 TLS、不含 HTTP。两条线路各一份，
   * 抽屉里「内 / 公」两格显示的就是它们。回环入口量不出有意义的数，此时是 null。
   */
  val lanConnMs: Long? = null,
  val wanConnMs: Long? = null,
  /** Tailcat 直连线路的读数。连通性、延迟、当前路径（直连/中转回退）都在这里。 */
  val tailcatOk: Boolean = false,
  val tailcatMs: Long = 0,
  val tailcatNote: String = "",
  val tailcatConnMs: Long? = null,
  val lanOk: Boolean = false,
  val lanMs: Long = 0,
  val wanOk: Boolean = false,
  val wanMs: Long = 0,
  val lanNote: String = "",
  val wanNote: String = "",
  /** 最近 BEAT_WINDOW 次探测，旧在前。抽屉画末 16 格，面板按时间窗画折线。 */
  val beat: List<BeatSample> = emptyList(),
  /** 换网中：延迟读数已经不代表新网，抽屉与顶栏写「切换中」而不是旧数字。 */
  val switching: Boolean = false,
  /** 电脑端插件集合的版本哈希。变了就说明插件包换代，手机端要清插件缓存。 */
  val pluginRev: String = "",
)

data class ModelTag(val model: String = "", val brand: String = "", val provider: String = "")

/**
 * 一条会话的任务清单计数（宿主 `todos` 投影折出来的四档）。
 *
 * `todos` 投影声明了 `summary:false`，会话列表摘要里读不到，插件按需单独观察后下发；
 * 没有清单的会话这一项是 null，抽屉据此不画进度条。
 */
data class TaskProgress(
  val total: Int = 0,
  val completed: Int = 0,
  val inProgress: Int = 0,
  val pending: Int = 0,
  /** `timeline` 表示这组数来自 Timeline 叶子（宿主用它代替 Todo），抽屉据此画「线」标记。 */
  val source: String = "",
  /** 一格一条任务的状态与百分比；空表示老插件没带，抽屉退回前 N 格的画法。 */
  val segments: List<BarSegment> = emptyList(),
)

/**
 * 一个正在干活的子代理。
 *
 * `label` 是宿主给子会话起的标题（干的是什么），取不到时退回 id；
 * `startAt` 是它开始的那一刻，抽屉用它在树上写「已经干了多久」。
 */
data class AgentRow(
  val id: String = "",
  val label: String = "",
  val startAt: Long = 0L,
  val waiting: String = "",
)

/**
 * 一条会话的子代理：一共几个、现在几个在干活、干活的都是谁。
 *
 * 与 [TaskProgress] 同一个来源（`subagentCatalog` 投影 + agents 服务的运行态），
 * 只是底栏只要两个数、抽屉要的是明细。没有子代理的会话这一项是 null。
 */
data class AgentProgress(
  val total: Int = 0,
  val working: Int = 0,
  val rows: List<AgentRow> = emptyList(),
)

data class SessionRow(
  val id: String = "",
  val title: String = "",
  val running: Boolean = false,
  /** 空会话：没有内容也没在跑。抽屉里除了当前那条都不显示。 */
  val blank: Boolean = false,
  /** 最后一次更新时间（毫秒）。「已完成待查看」靠它跟上次点开时比。 */
  val updatedAt: Long = 0L,
  /** 最后一次人工提问的时间（毫秒）。更新晚于它就是「跑完了还没点开过」。 */
  val promptAt: Long = 0L,
  /** 非空表示 Agent 卡在等人回答上，内容是这个问题的正文。 */
  val waiting: String = "",
  /** waiting 的类型：ask / plan / approval；空串表示老插件没给（按 ask 处理）。 */
  val waitKind: String = "",
  /** 当前会话是否在计划模式：顶栏标题旁的主题色 plan 徽标读它。 */
  val planActive: Boolean = false,
  /** 非空表示上一轮异常终止，内容是失败摘要。抽屉据此画红叉，点开就降回空闲。 */
  val error: String = "",
  val model: ModelTag = ModelTag(),
  /** 任务清单计数；null 表示这条会话没有清单（或这次没给它读）。 */
  val tasks: TaskProgress? = null,
  /** 子代理；null 表示这条会话没有子代理（或这次没给它读）。 */
  val agents: AgentProgress? = null,
)

/**
 * 一条会话在抽屉里该画成什么样子。
 *
 * 四种状态互斥，判定顺序就是紧急程度：卡在等人回答的优先，
 * 其次是正在跑，再其次是跑完没看过的。都没占就是普通空闲。
 */
enum class SessionState {
  /** Agent 正在干活：主题色实心点 + 呼吸。 */
  RUNNING,

  /** 卡在等你回答：红色问号。 */
  ASK,

  /** 跑完了但还没点开看过：蓝色实心点。 */
  REVIEW,

  /** 上一轮异常终止还没点开过：红色叉。点开就降回空闲。 */
  ERROR,

  /** 空闲：空心圈。 */
  IDLE,
}

data class WorkspaceRow(
  val id: String = "",
  val path: String = "",
  val title: String = "",
  val sessions: List<SessionRow> = emptyList(),
) {
  /** 折叠态持久化用的键。与本地页旧键语义一致：机器 + 工作区标识。 */
  fun foldKey(serverId: String): String = serverId + ":" + (id.ifEmpty { path.ifEmpty { title } })
}

data class ServerSessions(
  val id: String = "",
  val name: String = "",
  val platform: String = "",
  val online: Boolean = false,
  val channel: String = "",
  val notify: Boolean? = null,
  /** 逐类型通知开关（ask/plan/approval/done/error）。空 Map 表示快照还没带到，设置页按「全开」兜底。 */
  val notifyKinds: Map<String, Boolean> = emptyMap(),
  val error: String = "",
  val workspaces: List<WorkspaceRow> = emptyList(),
  /** 离线回填的上次内容：true 表示 workspaces 是缓存，抽屉压暗并说明不是当前状态。 */
  val stale: Boolean = false,
  /** 缓存读到的时刻（ms）。0 表示没有缓存。 */
  val staleAt: Long = 0,
)

data class SessionSnapshot(
  val at: Long = 0,
  /** 逐台推送的中间态。此时未拉完的机器不算真的离线，抽屉不画故障横幅。 */
  val pending: Boolean = false,
  val servers: List<ServerSessions> = emptyList(),
)

/** 一台机器正在读哪条线。Rust 逐线拉取时推来，抽屉据此写真实等待进度。 */
data class SessionReadProgress(
  val id: String = "",
  val name: String = "",
  val label: String = "",
  val index: Int = 0,
  val total: Int = 0,
  val done: Boolean = false,
)

data class Bootstrap(
  val version: String = "",
  val platform: String = "",
  val servers: List<ServerInfo> = emptyList(),
  // 视图模式唯一权威在 Rust settings.json。它随 bootstrap 的 settings 子对象下发，
  // 顶栏据此显示「原生 / 网页」按钮文案。默认 web 保持既有网页版行为。
  val viewMode: String = "web",
)

/** 容错 JSON 读法：字段缺失或类型不对都退到默认值，不抛异常。 */
internal object Json {
  fun str(o: JSONObject?, key: String, fallback: String = ""): String {
    if (o == null) return fallback
    val v = o.opt(key) ?: return fallback
    if (v is String) return v
    if (v == JSONObject.NULL) return fallback
    return v.toString()
  }

  fun bool(o: JSONObject?, key: String, fallback: Boolean = false): Boolean {
    if (o == null) return fallback
    return o.optBoolean(key, fallback)
  }

  fun long(o: JSONObject?, key: String, fallback: Long = 0L): Long {
    if (o == null) return fallback
    return o.optLong(key, fallback)
  }

  fun obj(o: JSONObject?, key: String): JSONObject? =
    if (o == null) null else o.optJSONObject(key)

  /** 把 {"ask":true,...} 读成 Map；字段缺失或类型不对都退到空 Map，不抛异常。 */
  fun boolMap(o: JSONObject?): Map<String, Boolean> {
    if (o == null) return emptyMap()
    val out = HashMap<String, Boolean>(o.length())
    for (key in o.keys()) {
      out[key] = o.optBoolean(key, true)
    }
    return out
  }

  fun arr(o: JSONObject?, key: String): JSONArray? =
    if (o == null) null else o.optJSONArray(key)

  fun parseObject(raw: String): JSONObject? =
    try {
      if (raw.isBlank()) null else JSONObject(raw)
    } catch (e: Throwable) {
      null
    }
}

object SessionParser {
  fun parseBootstrap(raw: String): Bootstrap? {
    val root = Json.parseObject(raw) ?: return null
    if (root.has("error")) return null
    val servers = ArrayList<ServerInfo>()
    val arr = Json.arr(root, "servers")
    if (arr != null) {
      for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        servers.add(
          ServerInfo(
            id = Json.str(o, "id"),
            name = Json.str(o, "name"),
            lanUrl = Json.str(o, "lanUrl"),
            lanPin = Json.str(o, "lanPin"),
            wanUrl = Json.str(o, "wanUrl"),
            wanPin = Json.str(o, "wanPin"),
            tailcatUrl = Json.str(o, "tailcatUrl"),
            platform = Json.str(o, "platform"),
          ),
        )
      }
    }
    // viewMode 在 settings 子对象里（Rust bootstrap_payload 把整个 settings 塞进
    // "settings" 键，字段名 camelCase），不是 bootstrap 顶层。缺失退回 web。
    val mode = Json.str(Json.obj(root, "settings"), "viewMode", "web")
    return Bootstrap(
      version = Json.str(root, "version"),
      platform = Json.str(root, "platform"),
      servers = servers,
      viewMode = if (mode == "native") "native" else "web",
    )
  }

  /** Rust 的 sessionsProgress 帧。done 帧只带机器 id，其余字段按缺省值处理。 */
  fun parseReadProgress(raw: String): SessionReadProgress? {
    val root = Json.parseObject(raw) ?: return null
    val id = Json.str(root, "id")
    if (id.isEmpty()) return null
    return SessionReadProgress(
      id = id,
      name = Json.str(root, "name"),
      label = Json.str(root, "label"),
      index = Json.long(root, "index").toInt(),
      total = Json.long(root, "total").toInt(),
      done = Json.str(root, "phase") == "done",
    )
  }

  /** `shell.logLevel` 的返回：`{"text": "..."}`。 */
  fun parseLog(raw: String): String {
    val root = Json.parseObject(raw) ?: return ""
    return Json.str(root, "text")
  }

  /** 读机器的心跳窗口。缺字段或坏一格都跳过，不让一条脏数据整屏都不画。 */
  private fun beats(server: JSONObject): List<BeatSample> {
    val arr = Json.arr(server, "beat") ?: return emptyList()
    val out = ArrayList<BeatSample>(arr.length())
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      out.add(
        BeatSample(
          at = Json.long(o, "at"),
          ms = if (o.isNull("ms")) null else Json.long(o, "ms"),
          ch = Json.str(o, "ch"),
          level = Json.long(o, "level").toInt(),
        ),
      )
    }
    return out
  }

  fun parseStatus(raw: String): List<LineStatus> {
    val root = Json.parseObject(raw) ?: return emptyList()
    val arr = Json.arr(root, "servers") ?: return emptyList()
    val out = ArrayList<LineStatus>(arr.length())
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      out.add(
        LineStatus(
          id = Json.str(o, "id"),
          name = Json.str(o, "name"),
          online = Json.bool(o, "online"),
          channel = Json.str(o, "channel", "offline"),
          reachable = Json.bool(o, "reachable"),
          ms = Json.long(o, "ms"),
          lanConnMs = if (o.isNull("lanConnMs")) null else Json.long(o, "lanConnMs"),
          wanConnMs = if (o.isNull("wanConnMs")) null else Json.long(o, "wanConnMs"),
          tailcatOk = Json.bool(o, "tailcatOk"),
          tailcatMs = Json.long(o, "tailcatMs"),
          tailcatNote = Json.str(o, "tailcatNote"),
          tailcatConnMs = if (o.isNull("tailcatConnMs")) null else Json.long(o, "tailcatConnMs"),
          lanOk = Json.bool(o, "lanOk"),
          lanMs = Json.long(o, "lanMs"),
          wanOk = Json.bool(o, "wanOk"),
          wanMs = Json.long(o, "wanMs"),
          lanNote = Json.str(o, "lanNote"),
          wanNote = Json.str(o, "wanNote"),
          beat = beats(o),
          switching = Json.bool(o, "switching"),
          pluginRev = Json.str(o, "pluginRev"),
        ),
      )
    }
    return out
  }

  fun parseSessions(raw: String): SessionSnapshot {
    val root = Json.parseObject(raw) ?: return SessionSnapshot()
    val servers = ArrayList<ServerSessions>()
    val arr = Json.arr(root, "servers")
    if (arr != null) {
      for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        servers.add(
          ServerSessions(
            id = Json.str(o, "id"),
            name = Json.str(o, "name"),
            platform = Json.str(o, "platform"),
            online = Json.bool(o, "online"),
            channel = Json.str(o, "channel"),
            notify = if (o.has("notify")) Json.bool(o, "notify") else null,
            notifyKinds = Json.boolMap(Json.obj(o, "notifyKinds")),
            error = Json.str(o, "error"),
            workspaces = parseWorkspaces(Json.arr(o, "workspaces")),
            stale = Json.bool(o, "stale"),
            staleAt = Json.long(o, "staleAt"),
          ),
        )
      }
    }
    return SessionSnapshot(at = Json.long(root, "at"), pending = Json.bool(root, "pending"), servers = servers)
  }

  private fun parseWorkspaces(arr: JSONArray?): List<WorkspaceRow> {
    if (arr == null) return emptyList()
    val out = ArrayList<WorkspaceRow>(arr.length())
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      out.add(
        WorkspaceRow(
          id = Json.str(o, "id"),
          path = Json.str(o, "path"),
          title = Json.str(o, "title"),
          sessions = parseSessionsRows(Json.arr(o, "sessions")),
        ),
      )
    }
    return out
  }

  /** 树上的行：顺序由插件给（开始得早的在前），壳不再排一次。 */
  private fun parseBarSegments(arr: JSONArray?): List<BarSegment> {
    if (arr == null) return emptyList()
    val out = ArrayList<BarSegment>(arr.length())
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      out.add(
        BarSegment(
          state = Json.str(o, "state").ifEmpty { "pending" },
          progress = (o.optDouble("progress", 0.0).takeIf { it.isFinite() } ?: 0.0)
            .coerceIn(0.0, 1.0).toFloat(),
        ),
      )
    }
    return out
  }

  private fun parseAgentRows(arr: JSONArray?): List<AgentRow> {
    if (arr == null) return emptyList()
    val out = ArrayList<AgentRow>(arr.length())
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      out.add(
        AgentRow(
          id = Json.str(o, "id"),
          label = Json.str(o, "label"),
          startAt = Json.long(o, "startAt"),
          waiting = Json.str(o, "waiting"),
        ),
      )
    }
    return out
  }

  private fun parseSessionsRows(arr: JSONArray?): List<SessionRow> {
    if (arr == null) return emptyList()
    val out = ArrayList<SessionRow>(arr.length())
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      val m = Json.obj(o, "model")
      val t = Json.obj(o, "tasks")
      val ag = Json.obj(o, "agents")
      out.add(
        SessionRow(
          id = Json.str(o, "id"),
          title = Json.str(o, "title"),
          running = Json.bool(o, "running"),
          blank = Json.bool(o, "blank"),
          updatedAt = Json.long(o, "updatedAt"),
          promptAt = Json.long(o, "promptAt"),
          waiting = Json.str(o, "waiting"),
          waitKind = Json.str(o, "waitKind"),
          planActive = Json.bool(o, "planActive"),
          error = Json.str(o, "error"),
          model = ModelTag(
            model = Json.str(m, "model"),
            brand = Json.str(m, "brand"),
            provider = Json.str(m, "provider"),
          ),
          agents = ag?.let {
            AgentProgress(
              total = it.optInt("total", 0),
              working = it.optInt("working", 0),
              rows = parseAgentRows(Json.arr(it, "rows")),
            )
          },
          tasks = t?.let {
            TaskProgress(
              total = it.optInt("total", 0),
              completed = it.optInt("completed", 0),
              inProgress = it.optInt("inProgress", 0),
              pending = it.optInt("pending", 0),
              source = it.optString("source", "") ?: "",
              segments = parseBarSegments(Json.arr(it, "segments")),
            )
          },
        ),
      )
    }
    return out
  }
}

/**
 * 会话产物项。字段与 lib/artifacts.mjs 的产物项一一对应：
 * path 是绝对路径（下载端点定位用），name 是 basename（重名已加序号），
 * source 只取 delivered / changed，改动项带 added/deleted 行数。
 */
data class Artifact(
  val path: String = "",
  val name: String = "",
  val source: String = "",
  val description: String = "",
  val added: Int = 0,
  val deleted: Int = 0,
  val seq: Long = 0L,
  val turn: Long = 0L,
  /** diff 坐标：改动项才有；-1 表示没有（交付项 / 旧快照）。 */
  val sessionId: String = "",
  val index: Int = -1,
)

/**
 * 项目信息：当前会话的工作目录 / 分支 / Worktree。
 * 与产物同机器同会话下发，字段与 lib/project.mjs 的 foldProject 输出一一对应。
 * error 非空时右抽屉只画这一行错误，其余字段按空串处理。
 */
data class ProjectInfo(
  val cwd: String = "",
  val branch: String = "",
  val detached: Boolean = false,
  val worktreePath: String = "",
  val linked: Boolean = false,
  val error: String = "",
  val git: GitInfo = GitInfo(),
)

/** 一行 Git 工作树文件：path 用于显示，abs 用于拼预览 URL，code 是 porcelain 状态字符。 */
data class GitFile(
  val path: String = "",
  val abs: String = "",
  val code: String = "",
  val display: String = "",
)

/** 当前会话工作树的暂存 / 变更两组；每条数据路各带各的错误，坏快照只降级这一段。 */
data class GitInfo(
  val staged: List<GitFile> = emptyList(),
  val changed: List<GitFile> = emptyList(),
  val truncated: Boolean = false,
  /** 相对 HEAD 的增删行数；老插件缺字段时按 0 处理，不画 +/−。 */
  val additions: Int = 0,
  val deletions: Int = 0,
  val error: String = "",
)

object GitParser {
  fun parse(raw: org.json.JSONObject?): GitInfo {
    if (raw == null) return GitInfo()
    fun rows(key: String): List<GitFile> {
      val arr = raw.optJSONArray(key) ?: return emptyList()
      val out = ArrayList<GitFile>(arr.length())
      for (i in 0 until arr.length()) {
        val row = arr.optJSONObject(i) ?: continue
        out.add(GitFile(
          path = Json.str(row, "path"),
          abs = Json.str(row, "abs"),
          code = Json.str(row, "code"),
          display = Json.str(row, "display"),
        ))
      }
      return out
    }
    return GitInfo(
      staged = rows("staged"),
      changed = rows("changed"),
      truncated = Json.bool(raw, "truncated"),
      additions = raw.optInt("additions", 0),
      deletions = raw.optInt("deletions", 0),
      error = Json.str(raw, "error"),
    )
  }
}

object ProjectParser {
  fun parse(raw: org.json.JSONObject?): ProjectInfo {
    if (raw == null) return ProjectInfo()
    return ProjectInfo(
      cwd = Json.str(raw, "cwd"),
      branch = Json.str(raw, "branch"),
      detached = Json.bool(raw, "detached"),
      worktreePath = Json.str(raw, "worktreePath"),
      linked = Json.bool(raw, "linked"),
      error = Json.str(raw, "error"),
      git = GitParser.parse(raw.optJSONObject("git")),
    )
  }
}

/** 一台机器的产物行：机器 id/name + 产物列表 + 项目信息 + 可选错误 + 快照时间（标题行右侧显示）。 */
data class ArtifactServer(
  val id: String = "",
  val name: String = "",
  val artifacts: List<Artifact> = emptyList(),
  val project: ProjectInfo = ProjectInfo(),
  val error: String = "",
  val at: Long = 0L,
)

/**
 * Rust push_event("artifacts", json) 的载荷解析。
 * 快照形状 { at, servers:[{id,name,artifacts:[...],error?}] }。
 * 全部走 Json 容错读：一条坏数据不该把整个抽屉打白。
 */
object ArtifactParser {
  fun parseArtifacts(raw: String): List<ArtifactServer> {
    val root = Json.parseObject(raw) ?: return emptyList()
    val arr = Json.arr(root, "servers") ?: return emptyList()
    // 更新时间在快照顶层（{at,servers}），标题行右侧每台都显示同一时刻。
    val at = root.optLong("at", 0L)
    val out = ArrayList<ArtifactServer>(arr.length())
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      val items = ArrayList<Artifact>()
      val files = Json.arr(o, "artifacts")
      if (files != null) {
        for (j in 0 until files.length()) {
          val f = files.optJSONObject(j) ?: continue
          items.add(
            Artifact(
              path = Json.str(f, "path"),
              name = Json.str(f, "name"),
              source = Json.str(f, "source"),
              description = Json.str(f, "description"),
              added = f.optInt("added", 0),
              deleted = f.optInt("deleted", 0),
              seq = Json.long(f, "seq"),
              turn = Json.long(f, "turn"),
              sessionId = Json.str(f, "sessionId"),
              index = f.optInt("index", -1),
            ),
          )
        }
      }
      out.add(
        ArtifactServer(
          id = Json.str(o, "id"),
          name = Json.str(o, "name"),
          artifacts = items,
          project = ProjectParser.parse(Json.obj(o, "project")),
          error = Json.str(o, "error"),
          at = at,
        ),
      )
    }
    return out
  }
}

/**
 * 一台机器的积分行：机器 id/name/platform + 原始积分快照 + 可选错误 + 快照时间。
 *
 * snapshotJson 是 credits 对象序列化后的字符串。原生右抽屉直接用 JSONObject 解析它，
 * 不在这里解释积分字段——口径只有插件宿主那一份。
 */
data class CreditServer(
  val id: String = "",
  val name: String = "",
  val platform: String = "",
  val snapshotJson: String = "",
  val error: String = "",
  val at: Long = 0L,
)

/**
 * Rust push_event("credits", json) 的载荷解析。
 * 快照形状 { at, servers:[{id,name,platform?,snapshot:object|null,error?}] }。
 *
 * snapshot 在载荷里是嵌套 JSON 对象，转成字符串后交给 RightDrawerView 复用既有
 * 积分解析；异常路径也可能发字符串，统一走 Json 容错读。一条坏数据不该把整屏打白。
 */
object CreditParser {
  fun parseCredits(raw: String): List<CreditServer> {
    val root = Json.parseObject(raw) ?: return emptyList()
    val arr = Json.arr(root, "servers") ?: return emptyList()
    // 更新时间在快照顶层（{at,servers}），每台机器一行都带同一时刻。
    val at = root.optLong("at", 0L)
    val out = ArrayList<CreditServer>(arr.length())
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      val snapshot = Json.obj(o, "snapshot")?.toString() ?: Json.str(o, "snapshot")
      out.add(
        CreditServer(
          id = Json.str(o, "id"),
          name = Json.str(o, "name"),
          platform = Json.str(o, "platform"),
          snapshotJson = snapshot,
          error = Json.str(o, "error"),
          at = at,
        ),
      )
    }
    return out
  }
}

/**
 * 本轮总结：GET /__dsh-pocket/native/round-summary 的 summary 对象。
 * 字段缺省是 null 而不是 0：0 表示「测到了零」，null 表示「没有这个数」，壳按 null 隐藏该格。
 */
data class RoundSummary(
  val round: Int? = null,
  val sessionId: String = "",
  val startedAt: Long? = null,
  val endedAt: Long? = null,
  val durationMs: Long? = null,
  val thoughts: Int? = null,
  val tools: Int? = null,
  val steps: Int? = null,
  val tokPerSecond: Double? = null,
  val firstTokenAvgMs: Double? = null,
  val modelMs: Long? = null,
  val toolMs: Long? = null,
  val tokens: RoundTokens = RoundTokens(),
  val top: List<RoundTop> = emptyList(),
  val artifacts: List<RoundArtifact> = emptyList(),
)

/** token 四项口径与会话统计一致：input+cacheRead+cacheWrite+output；hitPercent 是缓存命中百分比。 */
data class RoundTokens(
  val input: Long? = null,
  val cacheRead: Long? = null,
  val cacheWrite: Long? = null,
  val output: Long? = null,
  val total: Long? = null,
  val hitPercent: Double? = null,
)

/** 耗时榜一条：name 是工具名，kind 是工具类别，durationMs 是 endMs-startMs。 */
data class RoundTop(
  val name: String = "",
  val kind: String = "",
  val durationMs: Long = 0L,
  /** 原始调用详情：Top5 行显示一行摘要，点击弹窗复用工具调用渲染。 */
  val args: String = "",
  val output: String = "",
  val error: String = "",
  val callId: String = "",
)

/** 本轮产物一条：path 是绝对路径（查看/下载端点定位用），size 是 stat 现取的字节数。 */
data class RoundArtifact(
  val name: String = "",
  val path: String = "",
  val size: Long? = null,
  val source: String = "",
  val turn: Int = 0,
)

/**
 * 总结条：GET /__dsh-pocket/native/summary-strip 的回包。
 * 左两行取 goal，右两行取工作区与 git 改动，下面接在跑的子代理与会话图片。
 */
data class SummaryStrip(
  val workspace: String = "",
  val goalTitle: String = "",
  val goalCompleted: Int = 0,
  val goalTotal: Int = 0,
  val timelineCompleted: Int = 0,
  val timelineTotal: Int = 0,
  /** 当前活动树标题：与耗时并排放在总结条第一行。 */
  val timelineTitle: String = "",
  val agentTotal: Int = 0,
  val agentRows: List<SummaryAgentRow> = emptyList(),
  /** 当前工作区的分支名：与右侧抽屉同源。 */
  val gitBranch: String = "",
  val gitFiles: Int = 0,
  val gitAdditions: Int = 0,
  val gitDeletions: Int = 0,
  val progressPercent: Int = 0,
)

/** 总结条里的一条在跑子代理：名称与已运行时长，时长未知给 null。 */
data class SummaryAgentRow(
  val label: String = "",
  val durationMs: Long? = null,
)

/** summary-strip 端点回包解析：顶层 ok=true 才读，坏字段退到空值，不抛异常。 */
object SummaryStripParser {
  fun parse(body: JSONObject?): SummaryStrip? {
    if (body?.optBoolean("ok", false) != true) return null
    val goal = body.optJSONObject("goal")
    val timeline = body.optJSONObject("timeline")
    val agents = body.optJSONObject("agents")
    val git = body.optJSONObject("git")
    val rows = ArrayList<SummaryAgentRow>()
    Json.arr(agents, "rows")?.let { arr ->
      for (i in 0 until arr.length()) {
        val row = arr.optJSONObject(i) ?: continue
        val duration = row.opt("durationMs")
        rows.add(SummaryAgentRow(
          label = Json.str(row, "label"),
          durationMs = if (duration is Number && duration.toDouble().isFinite()) duration.toLong() else null,
        ))
      }
    }
    return SummaryStrip(
      workspace = Json.str(body, "workspace"),
      goalTitle = Json.str(goal, "title"),
      goalCompleted = goal?.optInt("completed", 0) ?: 0,
      goalTotal = goal?.optInt("total", 0) ?: 0,
      timelineCompleted = timeline?.optInt("completed", 0) ?: 0,
      timelineTotal = timeline?.optInt("total", 0) ?: 0,
      timelineTitle = timeline?.optString("title", "").orEmpty(),
      agentTotal = agents?.optInt("total", 0) ?: 0,
      agentRows = rows,
      gitBranch = git?.optString("branch", "").orEmpty(),
      gitFiles = git?.optInt("files", 0) ?: 0,
      gitAdditions = git?.optInt("additions", 0) ?: 0,
      gitDeletions = git?.optInt("deletions", 0) ?: 0,
      progressPercent = body.optInt("progressPercent", 0),
    )
  }
}

/** round-summary 端点回包解析：顶层 ok=true 才读 summary，坏字段退到 null，不抛异常。 */
object RoundSummaryParser {
  fun parse(body: JSONObject?): RoundSummary? {
    val s = body?.optJSONObject("summary") ?: return null
    fun numberOrNull(key: String): Number? {
      val value = s.opt(key)
      return if (value is Number && value.toDouble().isFinite()) value else null
    }
    fun longOrNull(key: String): Long? = numberOrNull(key)?.toLong()
    fun intOrNull(key: String): Int? = numberOrNull(key)?.toInt()
    fun doubleOrNull(key: String): Double? = numberOrNull(key)?.toDouble()
    val tok = s.optJSONObject("tokens")
    fun tokenOrNull(key: String): Long? {
      val value = tok?.opt(key)
      return if (value is Number && value.toDouble().isFinite()) value.toLong() else null
    }
    val hitValue = tok?.opt("hitPercent")
    val hit = if (hitValue is Number && hitValue.toDouble().isFinite()) hitValue.toDouble() else null

    val top = ArrayList<RoundTop>()
    Json.arr(s, "top")?.let { arr ->
      for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        top.add(RoundTop(
          name = Json.str(o, "name"),
          kind = Json.str(o, "kind"),
          durationMs = Json.long(o, "durationMs"),
          args = Json.str(o, "args"),
          output = Json.str(o, "output"),
          error = Json.str(o, "error"),
          callId = Json.str(o, "callId"),
        ))
      }
    }
    val artifacts = ArrayList<RoundArtifact>()
    Json.arr(s, "artifacts")?.let { arr ->
      for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        val size = if (o.has("size") && !o.isNull("size")) o.optLong("size") else null
        artifacts.add(RoundArtifact(
          name = Json.str(o, "name"),
          path = Json.str(o, "path"),
          size = size,
          source = Json.str(o, "source"),
          turn = o.optInt("turn", 0),
        ))
      }
    }
    return RoundSummary(
      round = intOrNull("round"),
      sessionId = Json.str(s, "sessionId"),
      startedAt = longOrNull("startedAt"),
      endedAt = longOrNull("endedAt"),
      durationMs = longOrNull("durationMs"),
      thoughts = intOrNull("thoughts"),
      tools = intOrNull("tools"),
      steps = intOrNull("steps"),
      tokPerSecond = doubleOrNull("tokPerSecond"),
      firstTokenAvgMs = doubleOrNull("firstTokenAvgMs"),
      modelMs = longOrNull("modelMs"),
      toolMs = longOrNull("toolMs"),
      tokens = RoundTokens(
        input = tokenOrNull("input"),
        cacheRead = tokenOrNull("cacheRead"),
        cacheWrite = tokenOrNull("cacheWrite"),
        output = tokenOrNull("output"),
        total = tokenOrNull("total"),
        hitPercent = hit,
      ),
      top = top,
      artifacts = artifacts,
    )
  }
}
