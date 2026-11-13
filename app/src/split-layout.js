// 分屏分割线的显示换算。边界的取值与钳制真源在 Rust（lib.rs 的 clamp_edge /
// effective_split_edges），这里只把归一化边界翻译成屏幕像素，并在拖动时先
// 本地钳一次，让分割线跟手；Rust 收到 split_resize 会再钳一次。

/** 鼠标的 clientX 换算成归一化位置；窗口宽度非法时返回 0，不产生 NaN。 */
export function pixelToFraction(px, width) {
  if (!Number.isFinite(width) || width <= 0) return 0;
  return px / width;
}

/** 每条归一化边界画一个把手：{ index, x }，x 是窗口内的逻辑像素。 */
export function edgesToHandles(edges, width) {
  if (!Array.isArray(edges) || !Number.isFinite(width)) return [];
  return edges.map((fraction, index) => ({ index, x: fraction * width }));
}

/**
 * 拖动第 index 条边界到 value（归一化）时，保证左右两格都不小于 minFraction。
 * 与 Rust 的 clamp_edge 同构：区间冲突或非有限数时保持原位。
 */
export function clampFraction(edges, index, value, minFraction) {
  if (!Array.isArray(edges) || index < 0 || index >= edges.length) return value;
  if (!Number.isFinite(value)) return edges[index];
  const lo = (index === 0 ? 0 : edges[index - 1]) + minFraction;
  const hi = (index + 1 === edges.length ? 1 : edges[index + 1]) - minFraction;
  if (lo > hi) return edges[index];
  return Math.min(Math.max(value, lo), hi);
}
