// 四项指标纯函数（设计文档 §4）。
// input/cacheRead/cacheWrite/output 都按 DSH TokenUsage 字段口径。

export function tokPerSecond(outputTokens, firstTime, lastTime) {
  const seconds = (Number(lastTime) - Number(firstTime)) / 1000;
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Number(outputTokens || 0) / seconds;
}

export function cacheHitRate(usage = {}) {
  const read = Number(usage.cacheReadTokens || 0);
  const input = Number(usage.inputTokens || 0);
  const write = Number(usage.cacheWriteTokens || 0);
  const total = input + read + write;
  return total > 0 ? read / total : 0;
}

export function contextUsage(usage = {}) {
  const window = Number(usage.contextWindow || 0);
  if (window <= 0) return 0;
  const used = Number(usage.inputTokens || 0)
    + Number(usage.cacheReadTokens || 0)
    + Number(usage.cacheWriteTokens || 0)
    + Number(usage.outputTokens || 0);
  return used / window;
}

export function contextRemaining(usage = {}) {
  const window = Number(usage.contextWindow || 0);
  if (window <= 0) return 0;
  const used = Number(usage.inputTokens || 0)
    + Number(usage.cacheReadTokens || 0)
    + Number(usage.cacheWriteTokens || 0)
    + Number(usage.outputTokens || 0);
  return Math.max(0, window - used);
}
