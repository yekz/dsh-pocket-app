// 结构守卫：常驻页（原生模式切回网页、点抽屉会话）落地时要盖住首页，去掉「跳过页面」那一闪。
//
// 原生切回网页走 openResident → shell.residentTarget → Rust resident_target 算回环地址，
// 页面首次加载 / 渲染进程被回收后整页重载时，会先渲染 DSH 首页，再由 open_session_js
// 点开会话。那一帧首页就是用户说的「点一下跳过页面 / 闪页」。
// 修法：resident_target 在有会话要打开时给回环 URL 带 dsh-pocket-pending=1，
// 与 connect_to 同源。代理在 document-start 藏住首页，open_session_js 成功后揭盖。
//
// 全是源码骨架断言：真机这轮无法复现，先把「同源同标记」这条契约钉住。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const rust = read('../../app/src-tauri/src/lib.rs').replace(/\\"/g, '"');

// 函数体按「下一个顶层项」截断，和 in-place-switch 守卫同一口径。
const sliceTopLevel = (from) => {
  const after = rust.slice(from + 1);
  const rel = after.search(/\n(?=(#\[|fn |pub\(crate\) fn |pub fn |\/\/\/ ))/);
  return rel < 0 ? after : after.slice(0, rel);
};

const residentTarget = (() => {
  const sig = rust.indexOf('pub(crate) fn resident_target(');
  assert.ok(sig >= 0, 'lib.rs 里找不到 resident_target');
  return sliceTopLevel(sig);
})();

test('resident_target 打开已有会话时给回环 URL 带 pending 过渡标记', () => {
  assert.match(
    residentTarget,
    /dsh-pocket-pending=1/,
    'resident_target 要给回环地址带 dsh-pocket-pending=1，否则常驻页整页重载会先闪一帧首页',
  );
});

test('pending 标记只在有会话要打开时加，新建会话不盖首页', () => {
  // 有 session_id 才注入 open_session_js（要揭盖），空 sid 是新建会话（new_session_js）。
  // pending 必须跟 open_session_js 同一个分支条件，别无条件给所有 resident 落地都盖。
  assert.match(
    residentTarget,
    /if\s*!session_id\.is_empty\(\)/,
    'pending 标记应放在 session_id 非空的分支里，新建会话路径不带盖',
  );
});
