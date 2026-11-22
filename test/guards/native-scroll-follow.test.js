// 自动跟随守卫：程序改内容引起的 scrollY 回落不能误判成用户上滑。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const view = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

function bodyOf(signature) {
  const start = view.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = view.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < view.length; i += 1) {
    if (view[i] === '{') depth += 1;
    else if (view[i] === '}') {
      depth -= 1;
      if (depth === 0) return view.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('有布局变更时间戳，收束行时标记', () => {
  assert.match(view, /layoutMutationAtMs/, '要有程序改内容的时间戳');
  const body = bodyOf('private fun finishRow(');
  assert.match(body, /layoutMutationAtMs = System\.currentTimeMillis\(\)/, '行收束会收缩内容，要标记');
  assert.match(body, /scrollDown\(\)/, '收束后补一次滚底');
});

test('滚动监听在布局变更窗口内不解除跟随', () => {
  const start = view.indexOf('scroll.setOnScrollChangeListener');
  const body = view.slice(start, start + 700);
  assert.match(body, /layoutMutationAtMs/, '监听要读时间戳');
  assert.match(body, /return@setOnScrollChangeListener/, '窗口内跳过判定');
  assert.match(body, /scrollY < oldScrollY/, '窗口外仍按用户上滑处理');
});
