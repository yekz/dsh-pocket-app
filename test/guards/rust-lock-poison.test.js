import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// 生产代码里的 Mutex 取锁必须容忍毒化：一处持锁 panic 不应让后续所有调用连锁崩溃。
// 历史写法 .lock().unwrap() 会在锁被毒化后让每个入口 panic，真机上表现为整屏卡死。
const PROD_RS = [
  'app/src-tauri/src/lib.rs',
  'app/src-tauri/src/native_bridge.rs',
  'app/src-tauri/src/embed_proxy.rs',
];
const BARE = '.lock()' + '.unwrap()';
const TOLERANT = '.lock().unwrap_or_else(|e| e.into_inner())';

test('生产 Rust 代码没有裸 .lock().unwrap()（毒化后会连锁 panic）', () => {
  for (const rel of PROD_RS) {
    const src = read(rel);
    const lines = src.split('\n');
    const bare = lines
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => line.includes(BARE));
    assert.equal(bare.length, 0,
      `${rel} 仍有 ${bare.length} 处裸取锁，首个在第 ${bare[0]?.n} 行：${bare[0]?.line?.trim()}`);
  }
});

test('生产 Rust 代码用毒化容忍写法取锁', () => {
  let total = 0;
  for (const rel of PROD_RS) {
    total += (read(rel).match(/unwrap_or_else\(\|e\| e\.into_inner\(\)\)/g) || []).length;
  }
  assert.ok(total >= 100, `生产代码应有大量毒化容忍取锁，实际仅 ${total} 处`);
});