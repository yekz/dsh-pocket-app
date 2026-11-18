// chat 视图的可测纯逻辑：模式持久化、AG-UI Agent URL、CopilotKit thread 拼接。
// 浏览器里不传 storage 时会自动用 localStorage；node:test 传假对象直测。
// 与 lib/agui.mjs 的 AGUI_RUN_PATH、app/src-tauri/src/lib.rs 的 AGUI_RUN_PATH 同值，
// 守卫 test/guards/chat-config.test.js 会拦住三处漂移。

/** 视图模式存在 localStorage 的哪个键：'native' 本地聊天 / 'web' 远程整页。 */
export const VIEW_MODE_KEY = 'pocket.viewMode';

/** 插件 AG-UI 端点路径，与 lib/agui.mjs 同值。 */
export const AGUI_RUN_PATH = '/__dsh-pocket/agui/run';

/** selfManagedAgents 里注入的 agent id（CopilotKit 用 agentId 找它）。 */
// CopilotKit v2 内部若干组件（如 interrupt 状态桥）会在 chat 配置作用域外
// 调用无参 useAgent()，回落到 DEFAULT_AGENT_ID='default'。把注册 key 直接用
// 'default'，让显式绑定和内部回落命中同一个 agent，避免
// "useAgent: Agent 'default' not found (Known agents: [dsh])"。
export const AGENT_ID = 'default';

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 读模式：只认 native / web，其它（含存储抛错）一律回落 web。 */
export function readViewMode(storage = defaultStorage()) {
  try {
    const v = storage?.getItem(VIEW_MODE_KEY);
    return v === 'native' ? 'native' : 'web';
  } catch {
    return 'web';
  }
}

/** 写模式：只接受 native / web，非法值归一为 web。返回实际写入值。 */
export function writeViewMode(mode, storage = defaultStorage()) {
  const value = mode === 'native' ? 'native' : 'web';
  try { storage?.setItem(VIEW_MODE_KEY, value); } catch { /* 隐私模式写不进去就算了 */ }
  return value;
}

/**
 * HttpAgent 的 url。自定义 fetch（ipc-fetch.js）只用 pathname 转发，
 * host/port/token 都由 Rust 侧按 server id 拼，这里填一个合法的占位 origin。
 */
export function aguiAgentUrl() {
  return `http://localhost${AGUI_RUN_PATH}`;
}

/** CopilotKit thread id：机器 + 会话，稳定且区分不同会话。 */
export function threadIdOf(serverId, sessionId) {
  return `${serverId}::${sessionId}`;
}
