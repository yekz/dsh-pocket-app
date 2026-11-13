// 分屏拖拽的坐标换算验收：像素↔归一化、边界→把手、拖动钳制。
// 布局状态与钳制真源在 Rust，这里只测前端的显示换算。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pixelToFraction, edgesToHandles, clampFraction } from '../app/src/split-layout.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `期望 ${b}，实际 ${a}`);

test('像素→归一化：clientX 除以窗口宽', () => {
  near(pixelToFraction(250, 1000), 0.25);
});

test('像素→归一化：宽度非正时返回 0，不产生 NaN/Infinity', () => {
  assert.equal(pixelToFraction(100, 0), 0);
  assert.equal(pixelToFraction(100, -1), 0);
});

test('像素→归一化：负坐标原样透传，钳制交给 Rust', () => {
  near(pixelToFraction(-50, 1000), -0.05);
});

test('边界→把手：每条归一化边界按窗口宽换算成 x', () => {
  assert.deepEqual(edgesToHandles([0.25, 0.75], 1000), [
    { index: 0, x: 250 },
    { index: 1, x: 750 },
  ]);
});

test('边界→把手：没有边界（单屏）时返回空数组', () => {
  assert.deepEqual(edgesToHandles([], 1000), []);
});

test('边界→把手：非数组输入返回空数组', () => {
  assert.deepEqual(edgesToHandles(null, 1000), []);
});

test('拖动钳制：越过右邻居时停在邻居减最小格', () => {
  near(clampFraction([0.3, 0.6, 0.9], 1, 0.88, 0.12), 0.78);
});

test('拖动钳制：越过左邻居时停在左邻居加最小格', () => {
  near(clampFraction([0.3, 0.6, 0.9], 1, 0.32, 0.12), 0.42);
});

test('拖动钳制：首末边界分别不越过 minFraction 与 1-minFraction', () => {
  near(clampFraction([0.5], 0, -1, 0.12), 0.12);
  near(clampFraction([0.5], 0, 2, 0.12), 0.88);
});

test('拖动钳制：最小格过大导致区间冲突时保持原位', () => {
  near(clampFraction([0.5], 0, 0.7, 0.9), 0.5);
});

test('拖动钳制：越界 index 原样返回，不抛错', () => {
  near(clampFraction([0.5], 5, 0.7, 0.12), 0.7);
});
