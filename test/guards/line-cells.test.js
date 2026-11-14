// 源码守卫：线路行文本只能由 lineCells() 产出，lineRow 与 updateCard 都调它。
// 防的是 §5.4 那次合并回归——增量分支另写一套算法，把 URL 挤进结果列、丢掉结果样式。
// 版式定稿后结果只有两处：胶囊（通的延迟）与地址下方的 .line-note（不通的原因）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const main = readFileSync(join(root, 'app/src/main.js'), 'utf8');

test('线路行文本算法只在 line-cells.js 定义，main.js 不内联重复', () => {
  assert.ok(!main.includes('不通${r.note'), '增量更新不能再内联拼「不通 · 原因」');
  assert.ok(!main.includes('${r.url}  ·  ${tail}'), '结果列不能把 URL 拼进去');
  assert.ok(!main.includes('line-tail'), '第三列 ms 已取消，别再写回 .line-tail');
  assert.ok(!/ddCls|dd\.className = .*'bad'/.test(main), '结果列 class 不能绕过 lineCells 自己算');
});

test('lineRow 与增量更新都调用 lineCells', () => {
  const hits = main.match(/lineCells\(/g) ?? [];
  assert.ok(hits.length >= 2, `main.js 至少有 2 处调用 lineCells（首次渲染 + 增量更新），实际 ${hits.length}`);
});
