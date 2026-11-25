// GEN:BLOCK contract — 禁手改。事实源：contracts/domains/*.json
// 生成命令：npm run gen:contracts；新鲜度守卫：test/guards/contract-freshness.test.js

pub const RPC_CHANNEL: &str = "/dsh-pocket";
pub const LOGOUT_PATH: &str = "/__dsh-pocket/logout";
pub const LAYOUT_STORAGE_KEY: &str = "dsh-pocket.layout";
pub const TOKEN_COOKIE: &str = "dsh_pocket_token";
pub const MOBILE_MAX_PX: i64 = 1023;
pub const NODEKEY_PATTERN: &str = "^nodekey:[0-9a-f]{64}$";
pub const PORTS_UPSTREAM: i64 = 3080;
pub const PORTS_PROXY: i64 = 3081;
pub const PORTS_RELAY_BUSY: i64 = 8790;
pub const PORTS_RELAY_CONTROL: i64 = 8791;
pub const LIMITS_NATIVE_IMAGE_BASE64_MAX: i64 = 4194304;
pub const LIMITS_SSE_HEARTBEAT_MS: i64 = 20000;
pub const LIMITS_RELAY_HEARTBEAT_MS: i64 = 15000;
pub const LIMITS_PONG_TIMEOUT_MS: i64 = 45000;
pub const LIMITS_TUNNEL_BUFFER_MAX: i64 = 16777216;
pub const LIMITS_HTTP_PENDING_MAX: i64 = 8388608;
pub const LIMITS_MAX_CONCURRENT_STREAMS: i64 = 64;
pub const LIMITS_MAX_UPLOAD_BYTES: i64 = 268435456;
pub const PREVIEW_EXTENSIONS: &[&str] = &["md", "markdown", "mdx", "js", "jsx", "mjs", "cjs", "ts", "tsx", "json", "jsonc", "yaml", "yml", "toml", "ini", "conf", "py", "rb", "go", "rs", "java", "kt", "kts", "c", "h", "cpp", "hpp", "cs", "php", "swift", "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd", "html", "htm", "css", "scss", "less", "sass", "vue", "svelte", "sql", "graphql", "proto", "xml", "svg", "dockerfile", "makefile", "txt", "log", "csv", "env", "properties", "diff", "patch", "gitignore"];
pub const ALLOWED_METHODS: &[&str] = &["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
pub const HOP_BY_HOP: &[&str] = &["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "host", "expect", "sec-websocket-extensions", "sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol", "sec-websocket-accept"];
pub const MIN_LENGTH: i64 = 8;
pub const MAX_LENGTH: i64 = 64;
pub const GENERATED_LENGTH: i64 = 16;
pub const ALPHABET: &str = "abcdefghjkmnpqrstuvwxyz23456789";
