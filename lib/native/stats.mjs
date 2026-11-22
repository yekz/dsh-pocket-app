// 四项指标的薄封装（设计文档 §4）：入参是宿主投影 values，不是单轮 usage。
//
// 底栏真正的取数口是 session-stats.mjs 的 foldSessionStats / readSessionStats。
// 这里只留四个旧名字给既有调用点与测试，每个都是一行折算，不另立算法：
// 四项数只有一份算法，都在 foldSessionStats 里。
//
// 这些数只能从投影读。SSE 帧与历史里的 usage 只有单轮 input/output/total 与
// cacheRead，没有 contextWindow、decodeMs、turns、steps；拿 usage 当入参，
// 上下文相关的两项必然缺窗口而恒为 0。
//
// 与 foldSessionStats 的差别只有一处：这里缺省回 0 而不是 null，保持旧签名
// 的数值返回；要区分「零」与「没有」，直接用 foldSessionStats。

import { foldSessionStats } from './session-stats.mjs';

/**
 * tok/s：投影里 sessionStats 的解码速度。
 * @param {object|null} values 宿主投影 values。
 * @returns {number} 没有解码样本时回 0。
 */
export function tokPerSecond(values) {
  return foldSessionStats(values).tokPerSecond ?? 0;
}

/**
 * 缓存命中率（0–1）：cacheRead / (uncachedInput + cacheRead + cacheWrite)。
 * 与端点同口径按整百分点折算，因此返回的是两位小数。
 * @param {object|null} values 宿主投影 values。
 * @returns {number} 没有输入 token 时回 0。
 */
export function cacheHitRate(values) {
  const percent = foldSessionStats(values).cacheHitPercent;
  return percent === null ? 0 : percent / 100;
}

/**
 * 上下文占用率（0–1）：usedTokens / contextWindow，上限 1。
 * @param {object|null} values 宿主投影 values。
 * @returns {number} 窗口未知时回 0。
 */
export function contextUsage(values) {
  const percent = foldSessionStats(values).contextPercent;
  return percent === null ? 0 : percent / 100;
}

/**
 * 上下文窗口余量（token）：contextWindow - usedTokens，不为负。
 * @param {object|null} values 宿主投影 values。
 * @returns {number} 窗口未知时回 0。
 */
export function contextRemaining(values) {
  const stats = foldSessionStats(values);
  if (stats.contextWindow === null || stats.contextUsedTokens === null) return 0;
  return Math.max(0, stats.contextWindow - stats.contextUsedTokens);
}
