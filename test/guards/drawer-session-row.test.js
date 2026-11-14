// 守卫：抽屉里会话行的两件事，本机页（app/src/main.js）与远程页（app/src-tauri/src/lib.rs
// 注入的 REMOTE_FACADE_JS）必须一致，否则同一个 App 的两处抽屉会长得不一样。
//   1. 空白会话（还没发过一句）只显示「当前打开的那条」，其余不画；
//   2. 会话行下面显示它用的模型（品牌 mark + 模型名）。
// 两个写多了的症状：点开一堆「新会话」全挤在同一个工作区下面；
// 或者只有图标没有模型名，看不出它到底在跑哪个模型。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

const local = read('app/src/main.js');
const style = read('app/src/style.css');
const rust = read('app/src-tauri/src/lib.rs');

/** 从 lib.rs 里抽出注入脚本本体（去掉转义的引号，便于按普通 JS 断言）。 */
const facade = (() => {
  const m = rust.match(/const REMOTE_FACADE_JS: &str = r#"([\s\S]*?)"#;/);
  assert.ok(m, 'lib.rs 里找不到 REMOTE_FACADE_JS');
  return m[1].replace(/\\"/g, '"');
})();

test('本机页抽屉：空白会话只留当前那条，其余不画', () => {
  assert.match(local, /sess\.blank/, 'main.js 没有按 blank 过滤，会堆出一片同名「新会话」');
  assert.match(local, /activeSession/, '过滤要拿当前打开的那条做例外');
});

test('本机页抽屉：会话行下面画模型（品牌图标 + 模型名）', () => {
  assert.match(local, /function modelLine\(/, 'main.js 缺少 modelLine');
  assert.match(local, /brand-marks\.json/, '模型图标要来自随包的 brand-marks.json');
  assert.match(local, /class: 'model'/, '会话行里要有 .model 那一行');
  assert.match(style, /\.drawer-session \.model\s*\{/, 'style.css 缺少 .drawer-session .model');
  assert.match(style, /\.drawer-session \.mbadge svg/, 'style.css 缺少图标尺寸约束（否则图标撑大行高）');
});

test('远程页抽屉：空白会话与模型行跟本机页一致', () => {
  assert.match(facade, /one\.blank && one\.id !== curSession/, '远程页没有按 blank 过滤');
  assert.match(facade, /function modelLine\(/, '远程页缺少 modelLine');
  assert.match(facade, /var BRANDS = __BRANDS__/, '品牌图标表要由壳注入');
  assert.match(facade, /modelLine\(s\.model\)/, '远程页会话行没用上 model 字段');
});
