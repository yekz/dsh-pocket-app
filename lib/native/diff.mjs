// 原生聊天 diff 算法：LCS 行对齐 + unified hunk。
// 旧实现按位置逐行比：插入一行会把后面每一行都误报成「删了又加」。
// 输入是 edit 的 old_string/new_string，通常几十行；超限退回位置比对，防内存爆。

/** DP 单元上限。超过就走线性兜底，宁可对齐差一点也不卡住主线程。 */
export const MAX_DIFF_CELLS = 250000;

function linesOf(text) {
  return text === '' ? [] : text.split('\n');
}

/** 超大输入的位置比对兜底：相同位置相同行算上下文，不同就各出一行删除与新增。 */
function positionalDiff(oldLines, newLines) {
  const ops = [];
  const max = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < max; i += 1) {
    const oldLine = oldLines[i];
    const newLine = newLines[i];
    if (oldLine === newLine) ops.push({ kind: 'equal', text: oldLine });
    else {
      if (oldLine !== undefined) ops.push({ kind: 'del', text: oldLine });
      if (newLine !== undefined) ops.push({ kind: 'add', text: newLine });
    }
  }
  return ops;
}

/**
 * 行级 LCS 对齐。返回 [{kind:'equal'|'del'|'add', text}]，text 不含前缀字符。
 * 相同内容取 equal；不同内容优先出 del 再出 add，保证 Kotlin 能配对做行内高亮。
 */
export function diffLines(oldText, newText) {
  if (typeof oldText !== 'string' || typeof newText !== 'string') return [];
  const oldLines = linesOf(oldText);
  const newLines = linesOf(newText);
  const n = oldLines.length;
  const m = newLines.length;
  if (n === 0 && m === 0) return [];
  if (n * m > MAX_DIFF_CELLS) return positionalDiff(oldLines, newLines);

  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] = oldLines[i] === newLines[j]
        ? dp[(i + 1) * width + j + 1] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: 'equal', text: oldLines[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      ops.push({ kind: 'del', text: oldLines[i] });
      i += 1;
    } else {
      ops.push({ kind: 'add', text: newLines[j] });
      j += 1;
    }
  }
  while (i < n) { ops.push({ kind: 'del', text: oldLines[i] }); i += 1; }
  while (j < m) { ops.push({ kind: 'add', text: newLines[j] }); j += 1; }
  return ops;
}

/** unified 的区间计数写法：只有一行时省略 ,1，空区间保留 ,0。 */
function countText(start, count) {
  return count === 1 ? String(start) : start + ',' + count;
}

/**
 * 生成带 hunk 头的 unified diff，给 Kotlin 画行底色 / hunk 头 / 行内高亮。
 * 相邻改动合进同一 hunk；context 默认 3 行。无改动返回空串。
 */
export function unifiedDiff(oldText, newText, context = 3) {
  const ops = diffLines(oldText, newText);
  const firstChange = ops.findIndex((op) => op.kind !== 'equal');
  if (firstChange === -1) return '';
  const pad = Number.isSafeInteger(context) && context >= 0 ? context : 3;

  const positions = [];
  let oldNo = 1;
  let newNo = 1;
  for (const op of ops) {
    positions.push({ oldNo, newNo });
    if (op.kind !== 'add') oldNo += 1;
    if (op.kind !== 'del') newNo += 1;
  }

  const ranges = [];
  for (let idx = firstChange; idx < ops.length; idx += 1) {
    if (ops[idx].kind === 'equal') continue;
    const start = Math.max(0, idx - pad);
    const end = Math.min(ops.length - 1, idx + pad);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  }

  const out = [];
  for (const range of ranges) {
    let oldCount = 0;
    let newCount = 0;
    for (let idx = range.start; idx <= range.end; idx += 1) {
      if (ops[idx].kind !== 'add') oldCount += 1;
      if (ops[idx].kind !== 'del') newCount += 1;
    }
    const oldStart = oldCount === 0 ? Math.max(0, positions[range.start].oldNo - 1) : positions[range.start].oldNo;
    const newStart = newCount === 0 ? Math.max(0, positions[range.start].newNo - 1) : positions[range.start].newNo;
    out.push('@@ -' + countText(oldStart, oldCount) + ' +' + countText(newStart, newCount) + ' @@');
    for (let idx = range.start; idx <= range.end; idx += 1) {
      const op = ops[idx];
      out.push((op.kind === 'add' ? '+' : op.kind === 'del' ? '-' : ' ') + op.text);
    }
  }
  return out.join('\n');
}

/**
 * hunk 结构还原成 unified diff 文本，给原生 DiffRender 用。
 * 与 unifiedDiff 共用 countText，hunk 头写法一致；传入的 lines 已带 +/-/空格前缀。
 */
export function hunksToUnifiedText(hunks) {
  return (Array.isArray(hunks) ? hunks : []).map((h) => {
    const head = '@@ -' + countText(h.oldStart, h.oldLines) + ' +' + countText(h.newStart, h.newLines) + ' @@';
    return head + '\n' + (Array.isArray(h.lines) ? h.lines.join('\n') : '');
  }).join('\n');
}
