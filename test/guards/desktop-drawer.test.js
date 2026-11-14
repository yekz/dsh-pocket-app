// 结构守卫：桌面版 App 的抽屉不能因为「点了一下 DSH 视窗」就自动收起。
//
// 远程页立面用一层透明全屏遮罩（#__pocket_mask）接「点外面关掉」。手机竖屏这是对的；
// 桌面端窗口天然是横的、syncLand 被 IS_DESKTOP 钉成 false，永远进不了横屏停靠态，
// 于是这层遮罩一直盖在正文上 —— 用户只是想在会话里选中文字 / 点一下输入框，
// 点击先落到遮罩上，抽屉就被 closeDrawer 收掉了。桌面端必须整个摘掉这层命中层。
//
// 这一层是注入到 DSH 页面里的字符串常量，没有组件树可依赖，只能钉住源码里的骨架。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rust = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8').replace(/\\"/g, '"');

const block = (name) => {
  const hit = new RegExp(`const ${name}: &str = r#"([\\s\\S]*?)"#;`).exec(rust);
  assert.ok(hit, `lib.rs 里找不到 ${name}`);
  return hit[1];
};

test('桌面端摘掉透明遮罩：CSS 按 data-pocket-desktop 强制不显示', () => {
  const css = block('REMOTE_FACADE_CSS');
  assert.match(
    css,
    /html\[data-pocket-desktop="1"\] #__pocket_mask\s*\{[^}]*display:\s*none/,
    '桌面端要有一条针对遮罩的 display:none 规则，否则点视窗还是会命中它',
  );
});

test('桌面端开抽屉不挂遮罩，点视窗不会触发 closeDrawer', () => {
  const js = block('REMOTE_FACADE_JS');
  assert.match(js, /getAttribute\('data-pocket-desktop'\)/, '抽屉脚本要认桌面标记，决定遮罩要不要参与');
  assert.match(js, /if \(!DESKTOP_NO_MASK\) mask\.classList\.add\('open'\)/, '桌面端开抽屉时不给遮罩挂 open 类');
  assert.match(
    js,
    /if \(!DESKTOP_NO_MASK\) mask\.addEventListener\('click', closeDrawer\)/,
    '遮罩的「点一下就关」命中层只在非桌面端绑定；桌面端点了视窗不该收抽屉',
  );
  assert.doesNotMatch(
    js,
    /^\s*mask\.addEventListener\('click', closeDrawer\);/m,
    '不能留一条无条件的遮罩点击绑定，绕过桌面标记判断',
  );
});
