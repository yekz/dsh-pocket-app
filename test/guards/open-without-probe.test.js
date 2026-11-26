import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * 打开会话不该重新选线。
 *
 * 用户原话：「打开一个会话就是用现在选中的线路去打开，不需要再探测，也不应该。」
 *
 * 之前点一次会话会白等一轮：探内网 + 三条线并发验密码，最坏撞满
 * CONNECT_DEADLINE_MS（5 秒）才开始导航。选线是看门狗与状态推送的职责——
 * 状态里已经有结论，点开会话只需要照着用。
 *
 * 这几条钉的就是「打开路径上不许有网络探测」。
 *
 * 「不重新探测」不等于「沿用 active」：缓存里 active 那条可能已经失效（中转入口关了，
 * wan_ok 还是 true），沿用会先吃一个 503 再等看门狗 12 秒回内网。
 * 所以从状态挑线按 LineId::PREFERENCE 取第一条缓存可用的，不发请求。
 */

const root = new URL('../../', import.meta.url);
const lib = readFileSync(new URL('app/src-tauri/src/lib.rs', root), 'utf8');

const slice = (from, to) => {
  const at = lib.indexOf(from);
  assert.ok(at > 0, `找不到锚点：${from}`);
  const end = lib.indexOf(to, at);
  return lib.slice(at, end > 0 ? end : at + 4000);
};

test('connect_to 有一个「要不要探测」的开关', () => {
  assert.match(
    lib,
    /pub\(crate\) fn connect_to\([\s\S]{0,320}?desktop_layout: bool,\s*probe_lines: bool,\s*did_navigate: Option<&mut bool>,\s*explicit_identity: Option<\(&str, &str\)>,\s*\)/,
    '探测与否必须是显式参数：默认探测会把「打开会话」和「切换线路」混成一件事',
  );
});

test('打开会话与新建会话都传 false，不探测', () => {
  const body = (name) => {
    const at = lib.indexOf(`pub(crate) fn ${name}(`);
    assert.ok(at > 0, `找不到 ${name}`);
    // 切到下一条函数定义为止（两种前缀都算）
    const rest = lib.slice(at + 10);
    const nexts = [rest.search(/\npub\(crate\) fn /), rest.search(/\nfn /)].filter((n) => n > 0);
    const end = nexts.length ? at + 10 + Math.min(...nexts) : lib.length;
    return lib.slice(at, end);
  };
  // 末两位是 did_navigate 回执与显式导航身份——它们不影响「不探测」这个意图，
  // 前者决定没导航时谁消费 pending，后者避免原生模式从只写 map 猜会话。
  assert.match(
    body('open_session_inner'),
    /connect_to\(app, shared\.clone\(\), id, None, false, false, Some\(&mut navigated\), Some\(\(session_id, workspace\)\)\)/,
    '点开会话：不探测，且带本次点击的会话身份',
  );
  assert.match(
    body('new_session_inner'),
    /connect_to\(app, shared\.clone\(\), id, None, false, false, Some\(&mut navigated\), None\)/,
    '新建会话同理',
  );
});

test('不探测时不发起内网探测，也不验密码', () => {
  assert.match(lib, /let want_probe_lan = probe_lines && channel\.is_none\(\)/, '内网探测要受开关约束');
  assert.match(lib, /if probe_lines \{\s*\/\/ 三条线都发预检/, '密码预检要整段受开关约束');
});

test('没指定线路时从状态里按偏好挑一条已知可用的，而不是现探', () => {
  const at = lib.indexOf('fn known_line(');
  assert.ok(at > 0, '要有一个「按状态挑线」的纯查询');
  const end = lib.indexOf('\n}', at);
  const body = lib.slice(at, end > 0 ? end : at + 1200);
  assert.match(lib, /channel\.or_else\(\|\| known_line\(/, '打开时用它补上线路');
  assert.match(body, /LineId::PREFERENCE/, '按内网 → Tailcat → 中转的偏好取第一条缓存可用的');
  assert.doesNotMatch(body, /st\.active/, '不能沿用已失效的 active 中转，否则先吃 503 再等看门狗');
});
