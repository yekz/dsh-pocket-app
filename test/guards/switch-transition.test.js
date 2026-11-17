// 结构守卫：跨机器切会话的连续过渡（手机端三连击：闪上一台页面 / 先出首页 / UA 掉回手机版）。
//
// 切到别台电脑是三段整页导航：旧远程页 → 本地页(tauri.localhost) → 目标 DSH 页。
// 三段各有自己的文档，中间两帧本来会露出「上一台的最后画面」和本地会话列表；
// 目标 DSH 页又会先渲染首页、再由 open_session_js 点开会话。
// 修法是三段各盖一层不透明过渡层，目标页在 document-start 就把内容藏住、开会话成功后才揭。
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

test('reveal 延迟要短：揭盖不等 120ms 的过渡', () => {
  const hit = /function reveal\(\)\{if\(revealed\)return;revealed=true;\s*setTimeout\(function\(\)\{[\s\S]*?\},(\d+)\);\}/.exec(proxy);
  assert.ok(hit, '找不到 PENDING_COVER_SHIM 里的 reveal 延迟结构');
  const ms = Number(hit[1]);
  assert.ok(Number.isFinite(ms) && ms <= 50, `reveal 延迟应 ≤50ms，当前 ${ms}ms 偏慢`);
  assert.match(proxy, /setTimeout\(reveal,/, '硬超时兜底不能被改掉');
});

test('目标 DSH 页：document-start 按 pending 标记藏首页，成功后才揭', () => {
  assert.match(proxy, /PENDING_COVER_SHIM/, '代理要在 <head> 注入一段 document-start 脚本');
  assert.match(proxy, /dsh-pocket-pending/, 'pending 标记是 URL 参数，inject 脚本据此决定是否藏内容');
  assert.match(proxy, /__dshPocketReveal/, '要暴露一个揭开函数，让 open_session_js 成功/超时后调用');
  assert.match(proxy, /setTimeout\(reveal,/, '必须有硬超时兜底：揭开失败也不能永久空白');
  // 打开会话走 render 后钩子，DSH 无 URL 深链；这里只钉住「藏到钩子被调用为止」的契约。
  assert.match(rust, /__dshPocketReveal\(\)/, 'open_session_js 成功后要主动揭开过渡层');
});

test('pending 标记要穿过 token 握手：过渡页跳回时不能把参数丢掉', () => {
  assert.match(proxy, /function withPendingParam|withPendingParam\(/, '握手过渡页拼 next 时要保留 pending 参数');
  assert.match(proxy, /PENDING_PARAM/, '参数名收敛成常量，别在两处手写字符串');
});

test('跨机器导航把 pending 带进目标 URL，并让手机端 pending 落到主 webview', () => {
  assert.match(rust, /dsh-pocket-pending/, 'connect_to 要把 pending 标记拼进导航 URL');
  assert.match(rust, /fn pending_label/, '手机端只有一个 webview，pending 的 label 要落到 main，否则 take_pending 永远取不到');
  assert.match(rust, /matches!\(payload\.event\(\), PageLoadEvent::Finished\)/, 'pending 只在 Finished 那一跳消费：Started 时 eval 会丢');
});
