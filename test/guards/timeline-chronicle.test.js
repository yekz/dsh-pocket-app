// 时间脉络跨仓契约守卫：App 渲染依赖的字段必须在插件投影中存在。
// 这里只读本仓可读的插件源码；插件仓不在本仓时不假定存在，只做存在性断言。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PLUGIN = resolve(ROOT, '../dsh-pocket-plugin');

test('插件提供时间脉络合并模型 chronicle.mjs', () => {
  const src = readFileSync(resolve(PLUGIN, 'lib/chronicle.mjs'), 'utf8');
  assert.match(src, /export function buildChronicle/);
  assert.match(src, /MILESTONE_CLUSTER_GAP_MS\s*=\s*5\s*\*\s*MINUTE_MS/);
  assert.match(src, /HIATUS_GAP_MS\s*=\s*30\s*\*\s*MINUTE_MS/);
});

test('live 投影下发 chronicle 四类视图与报告/任务新字段', () => {
  const src = readFileSync(resolve(PLUGIN, 'lib/live.mjs'), 'utf8');
  for (const key of ['chronicle', 'annotations', 'workMs', 'ranges', 'children', 'policy', 'history', 'updatedAt']) {
    assert.ok(src.includes(key), 'live 投影必须下发 ' + key);
  }
});

test('Kotlin 与桌面抽屉都消费 chronicle', () => {
  const kt = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/LivePanelView.kt'), 'utf8');
  const js = readFileSync(resolve(ROOT, 'app/src/drawer/drawer.js'), 'utf8');
  assert.match(kt, /chronicleViewsOf/);
  assert.match(kt, /private fun chronicleCard/);
  assert.match(js, /function normalizeChronicle/);
  assert.match(js, /data-ctab/);
});
