package com.yekz.dshpocket.native

import java.util.Locale

/**
 * 设置页清除缓存弹窗的唯一读数与清理解释处。
 *
 * 四类缓存各有自己的归属来源：插件包旁车写机器 id，会话副本按机器目录存，
 * 图片与文件新条目写机器旁车、旧条目按当前电脑归。这里只把四份读数折成「每台电脑一行」，
 * 不碰字节、不决定 UI。清理也只调各缓存自己的清空实现，避免一处清错另一处。
 */
object CacheReport {

  enum class Kind { PLUGIN, IMAGE, FILE, SESSION }

  data class Group(
    val id: String,
    val name: String,
    val plugin: Long,
    val image: Long,
    val file: Long,
    val session: Long,
  ) {
    fun of(kind: Kind): Long = when (kind) {
      Kind.PLUGIN -> plugin
      Kind.IMAGE -> image
      Kind.FILE -> file
      Kind.SESSION -> session
    }
  }

  /** 地址簿里每台电脑都出一张卡，哪怕读数全是 0；无归属残留单独一张卡。 */
  fun groups(servers: List<ServerInfo>, current: String): List<Group> {
    val plugin = PluginCache.bytesByMachine()
    val image = NativeImageCache.bytesByMachine(current)
    val file = CodeViewCache.bytesByMachine(current)
    val sessionDirs = SessionStore.bytesByMachine()
    val knownIds = servers.map { it.id }.toSet()
    val knownDirs = servers.map { SessionStore.dirNameOf(it.id) }.toSet()

    val groups = servers.map { server ->
      Group(
        id = server.id,
        name = server.name.ifBlank { GeneratedStrings.t("未命名电脑") },
        plugin = plugin[server.id] ?: 0L,
        image = image[server.id] ?: 0L,
        file = file[server.id] ?: 0L,
        session = sessionDirs[SessionStore.dirNameOf(server.id)] ?: 0L,
      )
    }.toMutableList()

    val total = sumOutside(plugin, knownIds) +
      sumOutside(image, knownIds) +
      sumOutside(file, knownIds) +
      sessionDirs.filterKeys { it !in knownDirs }.values.sum()
    if (total > 0L) {
      groups.add(
        Group(
          id = "",
          name = GeneratedStrings.t("未归属"),
          plugin = sumOutside(plugin, knownIds),
          image = sumOutside(image, knownIds),
          file = sumOutside(file, knownIds),
          session = sessionDirs.filterKeys { it !in knownDirs }.values.sum(),
        ),
      )
    }
    return groups
  }

  /** 按卡片与类别清。空 id 只清不属于地址簿里任何一台电脑的残留。 */
  fun clear(kind: Kind, group: Group, servers: List<ServerInfo>, current: String): String {
    val knownIds = servers.map { it.id }.toSet()
    val knownDirs = servers.map { SessionStore.dirNameOf(it.id) }.toSet()
    return when (kind) {
      Kind.PLUGIN -> if (group.id.isEmpty()) {
        PluginCache.clearUnknown(knownIds)
      } else {
        PluginCache.clear(group.id)
      }
      Kind.IMAGE -> if (group.id.isEmpty()) {
        NativeImageCache.clearUnknown(knownIds, current)
      } else {
        NativeImageCache.clear(group.id, current)
      }
      Kind.FILE -> if (group.id.isEmpty()) {
        CodeViewCache.clearUnknown(knownIds, current)
      } else {
        CodeViewCache.clear(group.id, current)
      }
      Kind.SESSION -> if (group.id.isEmpty()) {
        val dirs = SessionStore.bytesByMachine().keys.filter { it !in knownDirs }
        if (dirs.isEmpty()) GeneratedStrings.t("没有未归属的会话数据") else {
          dirs.forEach { SessionStore.clearDir(it) }
          GeneratedStrings.t("已清空 {count} 台未归属电脑的会话数据", mapOf("count" to dirs.size.toString()))
        }
      } else {
        SessionStore.clearServer(group.id)
      }
    }
  }

  fun bytesText(bytes: Long): String = when {
    bytes <= 0L -> "0 B"
    bytes < 1024L -> "$bytes B"
    bytes < 1024L * 1024L -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
    else -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
  }

  private fun sumOutside(byMachine: Map<String, Long>, known: Set<String>): Long =
    byMachine.filterKeys { it !in known }.values.sum()
}
