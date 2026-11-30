// GEN:BLOCK contract — 禁手改。事实源：contracts/domains/*.json
// 生成命令：npm run gen:contracts；新鲜度守卫：test/guards/contract-freshness.test.js

object GeneratedContracts {
  const val RPC_CHANNEL: String = "/dsh-pocket"
  const val LOGOUT_PATH: String = "/__dsh-pocket/logout"
  const val LAYOUT_STORAGE_KEY: String = "dsh-pocket.layout"
  const val TOKEN_COOKIE: String = "dsh_pocket_token"
  const val MOBILE_MAX_PX: Int = 1023
  const val NODEKEY_PATTERN: String = "^nodekey:[0-9a-f]{64}$"
  const val VERSIONS_PROTOCOL: Int = 1
  const val PORTS_UPSTREAM: Int = 3080
  const val PORTS_PROXY: Int = 3081
  const val PORTS_RELAY_BUSY: Int = 8790
  const val PORTS_RELAY_CONTROL: Int = 8791
  const val LIMITS_NATIVE_IMAGE_BASE64_MAX: Int = 4194304
  const val LIMITS_SSE_HEARTBEAT_MS: Int = 20000
  const val LIMITS_RELAY_HEARTBEAT_MS: Int = 15000
  const val LIMITS_PONG_TIMEOUT_MS: Int = 45000
  const val LIMITS_TUNNEL_BUFFER_MAX: Int = 16777216
  const val LIMITS_HTTP_PENDING_MAX: Int = 8388608
  const val LIMITS_MAX_CONCURRENT_STREAMS: Int = 64
  const val LIMITS_MAX_UPLOAD_BYTES: Int = 268435456
  val PREVIEW_EXTENSIONS = listOf("md", "markdown", "mdx", "js", "jsx", "mjs", "cjs", "ts", "tsx", "json", "jsonc", "yaml", "yml", "toml", "ini", "conf", "py", "rb", "go", "rs", "java", "kt", "kts", "c", "h", "cpp", "hpp", "cs", "php", "swift", "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd", "html", "htm", "css", "scss", "less", "sass", "vue", "svelte", "sql", "graphql", "proto", "xml", "svg", "dockerfile", "makefile", "txt", "log", "csv", "env", "properties", "diff", "patch", "gitignore")
  val ALLOWED_METHODS = listOf("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")
  val HOP_BY_HOP = listOf("connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "host", "expect", "sec-websocket-extensions", "sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol", "sec-websocket-accept")
  const val MIN_LENGTH: Int = 8
  const val MAX_LENGTH: Int = 64
  const val GENERATED_LENGTH: Int = 16
  const val ALPHABET: String = "abcdefghjkmnpqrstuvwxyz23456789"
}
