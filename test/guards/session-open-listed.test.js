// 跨电脑切会话时，目标会话可能还没同步到新页面的会话列表里。
// 这时候就调 DSH 的 openSession，会在页面上开出一条「标题是原始 id、内容空白」的
// 空会话——用户看到的就是 `session-fbfc25b0-…` 这种。所以要先等列表里出现它。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lib = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');

function script(name) {
  const at = lib.indexOf(`fn ${name}(`);
  assert.ok(at > 0, `lib.rs 里要有 ${name}`);
  const end = lib.indexOf('\nfn ', at + 5);
  return lib.slice(at, end > 0 ? end : at + 4000);
}

test('点开会话前要确认它在页面会话列表里', () => {
  const js = script('open_session_js');
  assert.match(js, /function listed\(\)/, '要有「列表里有它吗」的判断');
  assert.match(js, /data-session-id="' \+ id\.replace/, '按 data-session-id 找它那一行');
  assert.match(js, /var waitedLongEnough = \(20 - left\) >= 8;/, '等不到也要有上限，不能永远不点');
  assert.match(
    js,
    /if \(\(el \|\| waitedLongEnough\) && typeof hook === 'function'\)/,
    '列表里没有它时先别调钩子——那会开出空会话',
  );
});

test('新建会话不需要等列表（它本来就不在列表里）', () => {
  const js = script('new_session_js');
  assert.doesNotMatch(js, /function listed\(\)/, '新建会话没有「列表里有它」这一步');
});
