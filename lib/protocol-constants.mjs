// 跨模块共享的纯常量：改一处就全链路生效。
// 这些值以前在多个文件里各写一份，守卫 test/guards/shared-constants.test.js 钉住单定义。

/** 手机 nodekey：前缀 + 64 位小写 hex。电脑白名单、注册端点与 RPC 入口共用同一判据。 */
export const NODEKEY_RE = /^nodekey:[0-9a-f]{64}$/;

/** 原生端点单张图片 base64 上限。发送、附件读取、排队缩略图三处共用。 */
export const NATIVE_IMAGE_BASE64_MAX = 4 * 1024 * 1024;

/** SSE 心跳间隔：中间层默认 60s 空闲断流，20s 留足余量。 */
export const SSE_HEARTBEAT_MS = 20000;
