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
    /pub\(crate\) fn connect_to\([\s\S]{0,320}?desktop_layout: bool,\s*probe_lines: bool,\s*did_navigate: Option<&mut bool>,?\s*\)/,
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
  // 末位是 did_navigate 回执（Some(&mut navigated)）——它不影响「不探测」这个意图，
  // 只决定没导航时谁去消费 pending。
  assert.match(
    body('open_session_inner'),
    /connect_to\(app, shared\.clone\(\), id, None, false, false, Some\(&mut navigated\)\)/,
    '点开会话：不探测',
  );
  assert.match(
    body('new_session_inner'),
    /connect_to\(app, shared\.clone\(\), id, None, false, false, Some\(&mut navigated\)\)/,
    '新建会话同理',
  );
});

test('不探测时不发起内网探测，也不验密码', () => {
  assert.match(lib, /let want_probe_lan = probe_lines && channel\.is_none\(\)/, '内网探测要受开关约束');
  assert.match(lib, /if probe_lines \{\s*\/\/ 三条线都要预检/, '密码预检要整段受开关约束');
});

test('没指定线路时从状态里挑一条已知可用的，而不是现探', () => {
  assert.match(lib, /fn known_line\(/, '要有一个「按状态挑线」的纯查询');
  assert.match(lib, /channel\.or_else\(\|\| known_line\(/, '打开时用它补上线路');
  // 优先当前 active 那条：用户看到的线路就是他刚在用的那条
  assert.match(lib, /if let Some\(\(aid, ch\)\) = &st\.active/, '优先沿用 active');
});
