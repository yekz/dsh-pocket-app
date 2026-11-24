// 视图模式可测纯逻辑：模式持久化仍留在本模块；聊天页自建的取数模块已删除。
// JSX 组件本身靠构建验证；这里只测能脱离浏览器直接跑的契约。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VIEW_MODE_KEY,
  readViewMode,
  writeViewMode,
} from '../app/src/chat-config.js';

function storage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
  };
}

test('视图模式缺省为网页，保持既有网页版行为不被悄悄改写', () => {
  assert.equal(readViewMode(storage()), 'web');
  assert.equal(readViewMode(storage({ [VIEW_MODE_KEY]: 'garbage' })), 'web');
});

test('视图模式只认 native / web 两个值', () => {
  assert.equal(readViewMode(storage({ [VIEW_MODE_KEY]: 'native' })), 'native');
  assert.equal(readViewMode(storage({ [VIEW_MODE_KEY]: 'web' })), 'web');
});

test('写模式后读回一致，非法值归一为 web', () => {
  const s = storage();
  assert.equal(writeViewMode('native', s), 'native');
  assert.equal(readViewMode(s), 'native');
  assert.equal(writeViewMode('web', s), 'web');
  assert.equal(readViewMode(s), 'web');
  assert.equal(writeViewMode('nonsense', s), 'web');
});

test('存储读写抛错时模式函数不崩，回落到 web', () => {
  const broken = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
  };
  assert.equal(readViewMode(broken), 'web');
  assert.equal(writeViewMode('native', broken), 'native');
});

test('聊天页专用的旧导出已删除，只保留视图模式读写', async () => {
  const mod = await import('../app/src/chat-config.js');
  assert.deepEqual(Object.keys(mod).sort(), ['VIEW_MODE_KEY', 'readViewMode', 'writeViewMode']);
});
