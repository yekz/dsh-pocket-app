// 结构守卫：跨机器切会话的连续过渡（闪上一台页面 / 本地会话列表 / UA 掉回手机版）。
//
// 切到别台电脑是三段整页导航：旧远程页 → 本地页(tauri.localhost) → 目标 DSH 页。
// 远程页与本地页各盖一层不透明过渡层，避免露出上一台画面与本地会话列表。
// 目标 DSH 页的 pending 盖层（「点一下跳过」）已按用户要求整体移除，
// 代价是切过去会先闪一帧 DSH 首页；会话待办机制（pending_sessions）保留。
// 这段全是对注入字符串/源码骨架的断言（没有组件树可依赖）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const rust = read('../../app/src-tauri/src/lib.rs').replace(/\\"/g, '"');
const mainJs = read('../../app/src/main.js');
const indexHtml = read('../../app/index.html');
const styleCss = read('../../app/src/style.css');
const proxy = read('../../lib/proxy.mjs');

const block = (name) => {
  const hit = new RegExp(`const ${name}: &str = r#"([\\s\\S]*?)"#;`).exec(rust);
  assert.ok(hit, `lib.rs 里找不到 ${name}`);
  return hit[1];
};

test('远程页：切机器前先盖过渡层，会话行与机器行都要盖', () => {
  const js = block('REMOTE_FACADE_JS');
  assert.match(js, /function coverForSwitch\(/, '要有一个可复用的过渡层函数');
  assert.match(js, /__pocket_jump/, '过渡层用固定 id，重复点不会叠出好几层');
  assert.match(js, /coverForSwitch\(m\.name\)/, '会话行导航前要盖上，并带上目标机器名');
  // 机器行在 for(var k) 循环里，引用 m.name 必须用 IIFE 捕获，否则拿到最后一台。
  assert.match(js, /\(function \(label\) \{[\s\S]{0,200}coverForSwitch\(label\)/, '机器行导航前也要盖，且闭包要捕获当前机器名');
});

test('本地页：带 pocket_server 启动时第一帧盖住，别先露出会话列表', () => {
  assert.match(indexHtml, /id="bootCover"/, '本地页要有一个默认就盖着的过渡层元素');
  assert.match(styleCss, /#bootCover/, '过渡层要有不透明底色与居中排版');
  assert.match(mainJs, /showBootCover\(/, 'boot 段要主动展开/更新过渡层文案');
  assert.match(mainJs, /hideBootCover\(/, '目标不存在或失败时要揭开，不能把用户卡在空白页');
});

test('目标页的 pending 盖层已移除', () => {
  assert.doesNotMatch(proxy, /PENDING_COVER_SHIM/, '代理不再注入目标页盖层');
  assert.doesNotMatch(proxy, /__dshPocketReveal/, '不再暴露揭盖钩子');
});

test('握手过渡页仍透传 dsh-layout：横屏布局参数不能丢', () => {
  assert.match(proxy, /function withPendingParam|withPendingParam\(/, '握手过渡页拼 next 时要保留 dsh-layout');
  assert.match(proxy, /dsh-layout/, '布局参数按 URL 透传');
});

test('待办会话按 webview label 排队，只在加载完成那一跳消费', () => {
  assert.match(rust, /fn pending_label/, '手机端只有一个 webview，待办的 label 要落到 main，否则 take_pending 永远取不到');
  assert.match(rust, /matches!\(payload\.event\(\), PageLoadEvent::Finished\)/, '待办只在 Finished 那一跳消费：Started 时 eval 会丢');
});
