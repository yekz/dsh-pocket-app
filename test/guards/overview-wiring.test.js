import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../app/index.html', import.meta.url), 'utf8');
const main = readFileSync(new URL('../../app/src/main.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../app/src/style.css', import.meta.url), 'utf8');
const rust = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');

test('会话全览按钮与一键分屏并列，桌面端才显示', () => {
  const at = html.indexOf('class="actions"');
  const actions = html.slice(at, html.indexOf('</div>', at));
  assert.match(actions, /id="overviewBtn"/, '标题栏要有会话全览按钮');
  assert.match(actions, /id="splitBtn"/, '一键分屏不能丢');
  assert.match(main, /\$\('#overviewBtn'\)\.addEventListener\('click'/, '按钮要接 toggleOverview');
});

test('前端接住全览命令与两个事件，布局拖拽走 overview_resize', () => {
  for (const cmd of ['overview_all', 'overview_exit', 'overview_state', 'overview_layout', 'overview_resize']) {
    assert.ok(main.includes(`'${cmd}'`), `main.js 必须调用 ${cmd}`);
  }
  assert.match(main, /listen\('pocket:\/\/overview'/, '要监听 pocket://overview');
  assert.match(main, /listen\('pocket:\/\/overview-layout'/, '要监听 pocket://overview-layout');
  assert.match(main, /resizeCommand\s*=\s*'overview_resize'/, '全览布局的拖拽要发 overview_resize');
});

test('分屏把手整条缝铺实心背景，修掉 8px 透底', () => {
  const at = css.indexOf('#splitHandles .split-handle {');
  assert.ok(at > 0, '把手规则要存在');
  const rule = css.slice(at, css.indexOf('}', at));
  assert.match(rule, /background:/, '把手必须有不透明背景，否则缝里露出主窗口本地页');
});

test('注入底栏有「关闭分区」图片按钮，点它发 dshpocket://close-cell', () => {
  assert.ok(rust.includes('cell-close'), '底栏模板要有 cell-close 按钮');
  const at = rust.indexOf('cell-close');
  assert.match(rust.slice(at - 220, at + 220), /svg|path/, '关闭键要用内联 SVG 图片');
  assert.ok(rust.includes('dshpocket://close-cell'), '关闭按钮要发 close-cell 协议');
  assert.match(rust, /"close-cell"[\s\S]{0,240}close_overview_cell/, 'Rust 要拦下 close-cell 并调用 close_overview_cell');
});

test('进行中会话的关闭键禁用：运行时钩子 + CSS disabled 态由 Rust 权威判据驱动', () => {
  assert.ok(rust.includes('__pocketSetCellClosable'), '要有可重复调用的运行时钩子');
  assert.ok(rust.includes('data-pocket-cell'), 'CSS 要用 data-pocket-cell 控制全览形态才显示关闭键');
  assert.ok(rust.includes('aria-disabled'), '进行中要给 disabled 态');
  assert.ok(rust.includes('set_cell_closable_js'), '注入时要把权威判据推给页面');
  assert.match(rust, /can_close_cell\(/, '关闭与否由 can_close_cell 判据决定');
});

test('全览格跨握手过渡页仍按 overview 表认自己的会话', () => {
  assert.ok(rust.includes('fn session_for_page_load('), '要有按 label 取会话的统一入口');
  const hookAt = rust.indexOf('.on_page_load(|webview, payload|');
  assert.ok(hookAt > 0, 'on_page_load 钩子要存在');
  // 按闭包实际边界切，别用固定字符数：钩子会因门控 / 注释变长，
  // 固定窗口会把末尾的 session_for_page_load 调用挤出去造成假红。
  const hookEnd = rust.indexOf('\n        })', hookAt);
  const hook = rust.slice(hookAt, hookEnd > hookAt ? hookEnd : hookAt + 1400);
  assert.match(
    hook,
    /session_for_page_load\(&mut shared\.lock\(\)\.unwrap\(\), webview\.label\(\)\)/,
    'on_page_load 必须走 session_for_page_load，不能再用 take_pending',
  );
  assert.doesNotMatch(hook, /take_pending\(/, 'on_page_load 不能一次性消费全览待办');
  const cellAt = rust.indexOf('fn open_overview_cell(');
  assert.ok(cellAt > 0, 'open_overview_cell 要存在');
  const cell = rust.slice(cellAt, rust.indexOf('/// 进入会话全览', cellAt));
  assert.doesNotMatch(cell, /pending_sessions/, '全览格不能往一次性 pending 表排队');
});
