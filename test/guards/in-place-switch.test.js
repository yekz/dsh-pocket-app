// 结构守卫：同一台电脑内换会话必须是原地注入，不能整页重载。
//
// 手机上只有一个 webview。改前 open_session_inner 里「页面已在内存就直接注入」
// 那一段被 #[cfg(desktop)] 包着，手机端每次都落到「记待办 + connect_to 导航」，
// 于是抽屉里连着点两条会话就是两次整页重载：白屏、会话列表重拉、输入框清空。
// 修法：手机端先看当前页面是不是已经停在这台电脑上（同 scheme + host + port），
// 是就 eval 注入，不再导航、也不再写待办（待办留给「页面还没到这台」的那一次）。
//
// 全是源码骨架断言：没有可执行路径能覆盖 cfg(mobile)。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const rust = read('../../app/src-tauri/src/lib.rs').replace(/\\"/g, '"');

// 函数体按「下一个顶层项」截断：函数里有缩进四格的块收尾，找 `\n}\n` 会命中最里层那个。
const sliceTopLevel = (from) => {
  const after = rust.slice(from + 1);
  const rel = after.search(/\n(?=(#\[|fn |pub\(crate\) fn |pub fn |\/\/\/ ))/);
  return rel < 0 ? after : after.slice(0, rel);
};

const inner = (() => {
  const sig = rust.indexOf('pub(crate) fn open_session_inner(');
  assert.ok(sig >= 0, 'lib.rs 里找不到 open_session_inner');
  return sliceTopLevel(sig);
})();

test('手机端要有「当前页面已在这台电脑上」的判定', () => {
  assert.match(rust, /fn mobile_page_on_server\(/, '要有一个可复用的判定，别在 open_session_inner 里手抄一遍');
  assert.match(
    rust,
    /get_webview_window\("main"\)/,
    '手机端只有一个 webview，取它要用 main 兜底，和 open_view 的 mobile 分支同一口径',
  );
});

test('同源只比 scheme/host/port，不比完整 URL', () => {
  assert.match(rust, /fn same_origin\(/, '同源判定要独立成纯函数');
  for (const field of ['scheme()', 'host_str()', 'port_or_known_default()']) {
    assert.ok(
      rust.includes(field),
      `同源判定要比 ${field}：握手后的 URL 会摘掉 ?token= 与 dsh-pocket-pending，拿整串比必然不等`,
    );
  }
});

test('原地注入的分支排在写待办之前', () => {
  const atInPlace = inner.indexOf('mobile_page_on_server(app,');
  assert.ok(atInPlace >= 0, 'open_session_inner 要在手机端调用这条判定');
  const atPending = inner.indexOf('.pending_sessions.insert(');
  assert.ok(atPending >= 0, '页面还没到这台电脑时仍然要排队待办');
  assert.ok(
    atInPlace < atPending,
    '原地注入必须排在写待办之前并提前 return：否则下次页面加载会再补跳一次，等于又切一遍',
  );
});

test('原地注入走的是同一份注入脚本，不是另抄一份', () => {
  const calls = inner.match(/open_session_js\(session_id, workspace\)/g) ?? [];
  assert.ok(calls.length >= 2, '桌面端与手机端都要用 open_session_js，抄第二份迟早分叉');
});

test('注入脚本要认屏幕上的会话标记，别只看钩子有没有抛错', () => {
  const js = (() => {
    const sig = rust.indexOf('fn open_session_js(');
    assert.ok(sig >= 0, 'lib.rs 里找不到 open_session_js');
    return sliceTopLevel(sig);
  })();
  assert.match(js, /data-conversation-session/, '切成功要以屏幕上的会话标记为准');
  assert.match(js, /setTimeout\(tick, 300\)/, '钩子挂得晚时要有重试，一次性注入会静默失败');
});

test('两个 remote 页的用例都不受影响：pending 只在真导航那一次写', () => {
  assert.match(rust, /dsh-pocket-pending/, '跨机器导航仍要靠 pending 让目标页先藏住首页');
  assert.match(rust, /fn pending_label/, '手机端待办的 label 仍然落在 main');
});

test('注入脚本用 MutationObserver 即时揭盖，不靠 300ms 下一拍', () => {
  const js = (() => {
    const sig = rust.indexOf('fn open_session_js(');
    assert.ok(sig >= 0, 'lib.rs 里找不到 open_session_js');
    return sliceTopLevel(sig);
  })();
  assert.match(js, /new MutationObserver\(/, '标记一出现就揭盖，别让用户平均多等 150ms、最坏 300ms');
  assert.match(js, /attributeFilter/, 'Observer 要按属性过滤，别被无关 DOM 变化触发');
  assert.match(
    js,
    /attributeFilter:\s*\[[^\]]*data-conversation-session/,
    'attributeFilter 要盯住 data-conversation-session 这个切成功标记',
  );
  assert.match(js, /setTimeout\(tick, 300\)/, 'Observer 之外仍保留 300ms 轮询兜底：钩子挂得晚时不能静默失败');
});
