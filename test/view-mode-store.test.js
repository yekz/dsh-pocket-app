// 前端视图模式的权威存储：Rust settings.json 是唯一权威，通过 get_view_mode
// 启动时读一次 + pocket://view-mode 事件持续下发；前端不再从 localStorage 做决策。
// localStorage 兼容性只留作非 Tauri 环境（开发/单测）兜底，不参与模式判断。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createViewModeStore } from '../app/src/view-mode-store.js';

test('apply 只认 native/web，非法值归一为 web', () => {
  const s = createViewModeStore();
  assert.equal(s.apply('native'), 'native');
  assert.equal(s.apply('web'), 'web');
  assert.equal(s.apply('bogus'), 'web', '非法值归一 web');
  assert.equal(s.apply(undefined), 'web');
});

test('apply 变化才通知订阅者，重复同值不通知', () => {
  const s = createViewModeStore();
  let hits = 0;
  s.onChange(() => { hits += 1; });
  s.apply('native');
  assert.equal(hits, 1);
  s.apply('native');
  assert.equal(hits, 1, '同值不重复通知');
  s.apply('web');
  assert.equal(hits, 2);
});

test('get 返回已应用的权威值', () => {
  const s = createViewModeStore();
  assert.equal(s.get(), 'web', '默认 web');
  s.apply('native');
  assert.equal(s.get(), 'native');
});

// ── 接线守卫 ──────────────────────────────────────────────────────────
const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

test('Rust 写模式后 emit pocket://view-mode 下发权威', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  const fn = rust.slice(rust.indexOf('pub(crate) fn set_view_mode_inner'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.match(body, /emit\(/, '写模式后要发事件');
  assert.match(body, /pocket:\/\/view-mode/, '事件名固定 pocket://view-mode');
});

test('前端监听 pocket://view-mode 并读权威，不再从 localStorage 决策', () => {
  const main = read('app/src/main.js');
  assert.match(main, /createViewModeStore/, 'main.js 接入权威存储');
  assert.match(main, /listen\(\s*['"]pocket:\/\/view-mode['"]/, '要监听 Rust 下发的模式');
  assert.match(main, /viewModeStore\.apply\(/, '事件负载要 apply 进权威存储');
  // readViewMode 不再用于模式决策（启动读权威 + 顶栏文案都读 store）。
  assert.doesNotMatch(main, /readViewMode\(\)\s*===\s*['"]native['"]/, '别再用 localStorage 判模式');
  // 切模式要 invoke 写 Rust 权威，而不是只写本地镜像。
  assert.match(main, /invoke\(\s*['"]set_view_mode['"]/, 'toggleMode 要写 Rust 权威');
});
