// 原生聊天帧封装：保全量明细，只做 256 KiB 截断与 SSE 文本化。
// 参考 dsh-mobile-plugin 的 wire-cut 帧思路；按 m01142 去掉裁剪，只留截断。

export const MAX_NATIVE_FRAME_BYTES = 256 * 1024;

/** 把宿主事件包成 §5 帧；超过上限时删明细并置 truncated。 */
export function wrapEvent(event, { sessionId, seq, time } = {}) {
  const frame = {
    type: 'session/event',
    sessionId: sessionId ?? null,
    seq: seq ?? 0,
    time: time ?? 0,
    event: event ?? null,
    truncated: false,
  };
  const size = Buffer.byteLength(JSON.stringify(frame), 'utf8');
  if (size > MAX_NATIVE_FRAME_BYTES) {
    frame.event = event && typeof event === 'object'
      ? { ...event, data: undefined, meta: undefined }
      : null;
    frame.truncated = true;
  }
  return frame;
}

/** 帧 → SSE 文本：event 行 + data 行 + 空行。 */
export function frameText(frame) {
  return `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`;
}
