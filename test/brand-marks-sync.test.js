// 图标同步工具：把 dsh-claude-style 的 lockup 抽成 mark + viewBox。
// 守卫两件事：几何换算（bbox / 2% 外扩 / 弧线）不能错，仓库 json 必须能由来源快照复现。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  parseSource,
  markGroup,
  segments,
  geometryBox,
  paddedViewBox,
  mergeMarks,
  entryOf,
  VIEWBOX_PAD,
} from '../tools/sync-brand-marks.mjs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('只把带 data-combine-word 的 lockup 当品牌，别的 svg 映射不算', () => {
  const src = `x={peak:'<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>',deepseek:'<svg data-combine-word="DeepSeek"></svg>'}`;
  const parsed = parseSource(src);
  assert.deepEqual(Object.keys(parsed), ['deepseek'], '索引色板里的 svg 不能被当成品牌');
});

test('mark 取彩色那份；单色变体的类名也要认', () => {
  const mono = '<svg data-combine-word="GPT"><g class="dsh-combine-mark-mono dsh-combine-mark-color"><g><path d="M0 0H1V1Z"/></g></g></svg>';
  assert.match(markGroup(mono) || '', /dsh-combine-mark-mono dsh-combine-mark-color/, 'mono 变体同样是彩色 mark');
  const color = '<svg data-combine-word="Qwen"><g class="dsh-combine-mark-color"><path d="M0 0H1Z"/></g></svg>';
  assert.match(markGroup(color) || '', /dsh-combine-mark-color/, '普通变体要取到');
});

test('直线路径的几何包围盒就是四个端点', () => {
  const box = geometryBox(segments('M2 3H12V9H2Z', [1, 0, 0, 1, 0, 0]));
  assert.deepEqual(box.map((v) => Math.round(v * 1000) / 1000), [2, 3, 10, 6]);
});

test('弧线按端点参数化折成三次贝塞尔，圆的外框不缩水', () => {
  const box = geometryBox(segments('M10 0A10 10 0 1 1 -10 0A10 10 0 1 1 10 0Z', [1, 0, 0, 1, 0, 0]));
  const [x, y, w, h] = box;
  assert.ok(Math.abs(x + 10) < 0.02, `左边界应贴 -10，实际 ${x}`);
  assert.ok(Math.abs(y + 10) < 0.02, `上边界应贴 -10，实际 ${y}`);
  assert.ok(Math.abs(w - 20) < 0.05, `宽应为 20，实际 ${w}`);
  assert.ok(Math.abs(h - 20) < 0.05, `高应为 20，实际 ${h}`);
});

test('viewBox 四边各外扩 2%，与既有条目同一口径', () => {
  assert.equal(VIEWBOX_PAD, 0.02);
  assert.deepEqual(paddedViewBox([0, 0, 10, 10]), [-0.2, -0.2, 10.4, 10.4]);
  assert.deepEqual(paddedViewBox([-1, 2, 0.5, 4]), [-1.01, 1.92, 0.52, 4.16]);
});

test('合并：形状没变不动，变了替换，新的补进来，量不出单个 mark 的跳过', () => {
  const same = entryOf('<svg data-combine-word="A"><g class="dsh-combine-mark-color"><path d="M0 0H1V1Z"/></g></svg>');
  const current = { same, gone: { word: 'Gone', svg: '<g/>', viewBox: [0, 0, 1, 1] } };
  const upstream = {
    same: '<svg data-combine-word="A"><g class="dsh-combine-mark-color"><path d="M0 0H1V1Z"/></g></svg>',
    changed: '<svg data-combine-word="B"><g class="dsh-combine-mark-color"><path d="M0 0H1.5V1Z"/></g></svg>',
    endless: '<svg data-combine-word="C"><g class="dsh-combine-mark-color"><path d="M0 0H99V1Z"/></g></svg>',
  };
  const { next, report } = mergeMarks(current, upstream);
  assert.equal(next.same, current.same, '形状一致时保留原对象');
  assert.ok(next.changed, '上游新增的补进来');
  assert.equal(next.changed.svg.includes('H1.5'), true, '新条目带上游图形');
  assert.equal(next.endless, undefined, '宽 1039 的 bbox 不是单个 mark，不能进表');
  assert.equal(next.gone.word, 'Gone', '上游没有的品牌保留仓库旧图');
  assert.deepEqual(report.added, ['changed']);
  assert.equal(report.skipped.length, 1);
});

test('仓库 json 能由来源快照复现，禁手改单个条目', () => {
  const current = JSON.parse(read('../app/src/brand-marks.json'));
  const snapshot = JSON.parse(read('../tools/brand-marks-source.json'));
  const { next } = mergeMarks(current, snapshot);
  assert.deepEqual(next, current, 'brand-marks.json 与来源快照不一致：重跑 node tools/sync-brand-marks.mjs --write');
});
