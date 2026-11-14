// 线路行的文本由 line-cells.js 单一产出：lineRow 首次渲染与 updateCard 增量更新都调它。
// 版式定稿：一行三列「标签 / 地址 / 结果」。结果列通写延迟、不通写「不通」，绝不折行；
// 不通的原因另起一行红字。内网、公网各一行，两条都显示（用户要看到两条线的状态与延迟）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineCells } from '../app/src/line-cells.js';

test('探测通 → 结果列写延迟，不产生红字行', () => {
  const c = lineCells({ url: 'http://127.0.0.1:3081', ms: 6, ok: true, note: '' }, false);
  assert.equal(c.urlText, 'http://127.0.0.1:3081');
  assert.equal(c.msText, '6 ms');
  assert.equal(c.msClass, 'line-ms');
  assert.equal(c.noteText, '');
});

test('通了但没测出延迟 → 结果列写「通」，不写 0 ms', () => {
  const c = lineCells({ url: 'http://x', ms: 0, ok: true, note: '' }, false);
  assert.equal(c.msText, '通');
  assert.equal(c.noteText, '');
});

test('探测不通 → 结果列写「不通」，原因单独一行红字且不混入 URL', () => {
  const c = lineCells({ url: 'http://192.168.1.37:3081', ms: 0, ok: false, note: '网络不可达' }, false);
  assert.equal(c.msText, '不通');
  assert.equal(c.msClass, 'line-ms bad');
  assert.equal(c.noteText, '网络不可达', '「不通」已在结果列说过，红字只写原因');
  assert.ok(!c.noteText.includes('192.168.1.37'), '红字里不能把 URL 拼进来');
  assert.equal(c.urlText, 'http://192.168.1.37:3081', '地址列只放地址');
});

test('探测中 → 结果列留空，等结果回来再说话', () => {
  const c = lineCells({ url: 'http://x', ms: 0, ok: false, note: '超时' }, true);
  assert.equal(c.msText, '', '探测中不写结论');
  assert.equal(c.noteText, '', '探测中不显示上一次的「不通」，免得误导');
});

test('不通且无原因 → 结果列「不通」，没有红字行', () => {
  const c = lineCells({ url: 'http://x', ms: 0, ok: false, note: '' }, false);
  assert.equal(c.msText, '不通');
  assert.equal(c.noteText, '');
});

test('地址的 title 在不按时带上原因，通的线路只留地址', () => {
  const bad = lineCells({ url: 'http://x', ms: 0, ok: false, note: '超时' }, false);
  assert.equal(bad.urlTitle, 'http://x · 不通 · 超时');
  const good = lineCells({ url: 'http://x', ms: 3, ok: true, note: '' }, false);
  assert.equal(good.urlTitle, 'http://x');
});
