import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const NATIVE_DIR = 'app/src-tauri/android/native';
const BRIDGE = 'app/src-tauri/src/native_bridge.rs';
const nativeFiles = () => readdirSync(new URL(`../../${NATIVE_DIR}`, import.meta.url)).filter((f) => f.endsWith('.kt'));
const kotlinSource = () => nativeFiles().map((f) => read(`${NATIVE_DIR}/${f}`)).join('\n');

// 桥契约的单一事实：Rust 的 route() 表。枚举、Kotlin 字面量都必须与它闭合。
const routeEntries = () => {
  const bridge = read(BRIDGE);
  return [...bridge.matchAll(/"(shell\.[A-Za-z]+)"\s*=>\s*Some\(Method::([A-Za-z]+)\)/g)].map((m) => ({ name: m[1], variant: m[2] }));
};

test('route 表每个方法都有唯一的 Method 变体', () => {
  const entries = routeEntries();
  assert.ok(entries.length >= 20, `桥方法至少 20 条，实际 ${entries.length}`);
  const variants = entries.map((e) => e.variant);
  assert.equal(new Set(variants).size, variants.length, '同一个 Method 变体被两条 route 映射，方法名会互相覆盖');
});

test('Method 枚举每个变体都在 route 表里有映射', () => {
  const bridge = read(BRIDGE);
  const enumBody = bridge.match(/pub enum Method \{([\s\S]*?)\n\}/)?.[1] ?? '';
  const variants = [...enumBody.matchAll(/^\s{4}([A-Z][A-Za-z]+)[,\s]*$/gm)].map((m) => m[1]);
  assert.ok(variants.length >= 20, `Method 变体至少 20 个，实际 ${variants.length}`);
  const routed = new Set(routeEntries().map((e) => e.variant));
  for (const v of variants) {
    assert.ok(routed.has(v), `Method::${v} 没有 route 映射，JNI 调用永远到不了它`);
  }
});

test('Kotlin 的 shell 字面量与 Rust route 表双向闭合', () => {
  const routed = new Set(routeEntries().map((e) => e.name));
  const called = new Set([...kotlinSource().matchAll(/"(shell\.[A-Za-z]+)"/g)].map((m) => m[1]));
  assert.ok(called.size >= 20, `Kotlin 侧至少调 20 个 shell 方法，实际 ${called.size}`);
  for (const name of called) {
    assert.ok(routed.has(name), `Kotlin 调了 ${name}，但 route 表没有它——点了会没反应`);
  }
  // 反向：Rust 有路由却没人调，说明 Kotlin 侧漏了封装或方法名拼错了。
  for (const name of routed) {
    assert.ok(called.has(name), `route 表有 ${name}，但 Kotlin 侧没有调用点——桥契约已漂移`);
  }
});
