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
  assert.match(js, /var waitedLongEnough = ticks >= 8;/, '等不到也要有上限，不能永远不点');
  assert.match(
    js,
    /canOpen = ready\(\) && \(el \|\| ticks >= 12\)/,
    '列表里没有它时先别调钩子——那会开出空会话',
  );
  assert.match(js, /waitedLongEnough && ticks >= 16/, '最后几轮放开，不把用户钉死');
});

test('新建会话不需要等列表（它本来就不在列表里）', () => {
  const js = script('new_session_js');
  assert.doesNotMatch(js, /function listed\(\)/, '新建会话没有「列表里有它」这一步');
});

test('点开会话要等客户端服务装好（sessions 未就绪会开出空会话）', () => {
  const js = script('open_session_js');
  assert.match(js, /function ready\(\)/, '要有「客户端服务装好了吗」的检查');
  assert.match(js, /window\.__dshPocketReady === true/, '按插件置的标记判断');
  assert.match(js, /var canOpen = ready\(\) && \(el \|\| ticks >= 12\)/, '报好且列表里有它才点');
});

test('网页侧插件装好 sessions 服务后置就绪标记', () => {
  const src = readFileSync(new URL('../../client/index.jsx', import.meta.url), 'utf8');
  assert.match(src, /ctx\.inject\(\['sessions'\]/, '要声明注入 sessions');
  assert.match(src, /globalThis\.__dshPocketReady = true/, '注入成功才置标记');
});
