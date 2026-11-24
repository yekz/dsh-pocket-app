// 原生聊天取数层：仅给 Android 原生模式用；桌面端与网页模式不接。
export { NATIVE_STREAM_PATH, createNativeStream } from './stream.mjs';
export { NATIVE_SEND_PATH, createNativeSend } from './send.mjs';
export { NATIVE_CANCEL_PATH, createNativeCancel } from './cancel.mjs';
export { NATIVE_HISTORY_PATH, createNativeHistory, deriveHistory, deriveTurns } from './history.mjs';
export { MAX_NATIVE_FRAME_BYTES, wrapEvent, frameText } from './frames.mjs';
export { STEP_KINDS, normalizeStepKind, foldSteps } from './steps.mjs';
export { NATIVE_STATS_PATH, createNativeStats, readSessionStats, foldSessionStats } from './session-stats.mjs';
export { NATIVE_QUEUE_PATH, createNativeQueue, foldQueueState, normalizeQueueItem, normalizeAction, isConvergedError } from './queue.mjs';
export { NATIVE_ATTACHMENT_PATH, createNativeAttachment, attachmentDataUrl } from './attachment.mjs';
export { imageAttachmentsFromEvents, collectImageAttachments, isImageAttachment } from './history.mjs';
export { tokPerSecond, cacheHitRate, contextUsage, contextRemaining } from './stats.mjs';
