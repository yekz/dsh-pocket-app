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

test('线路文本只由 lineCells 产出，刷新时复用同一条渲染路径', () => {
  const hits = main.match(/lineCells\(/g) ?? [];
  assert.ok(hits.length >= 1, `main.js 要用 lineCells 生成线路文本，实际 ${hits.length}`);
  // 不通行会多一条原因行，行数随状态变；增量刷新直接重建整块，不再维护两套下标逻辑
  assert.match(main, /wanted\.flatMap\(\(r\) => lineRow\(/, '刷新时复用 lineRow，不另写一套文本');
});
