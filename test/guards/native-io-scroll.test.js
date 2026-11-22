// IO 卡内部滚动守卫：内容超限时自己吃掉竖向手势，到边界再交还父 ScrollView。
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

test('IO 段限高且保留 ScrollingMovementMethod', () => {
  const body = bodyOf('private fun addIoSection(');
  assert.match(body, /maxHeight = Theme\.dp/, '限高要在');
  assert.match(body, /movementMethod = ScrollingMovementMethod/, '内部滚动方法要在');
});

test('IO 段按可滚动方向与边界决定手势归属', () => {
  assert.match(view, /import android\.view\.MotionEvent/, '要读触摸事件');
  const body = bodyOf('private fun addIoSection(');
  assert.match(body, /setOnTouchListener/, 'IO 段要有自己的触摸处理');
  assert.match(body, /canScrollVertically\(1\)/, '向下还有内容才吃掉上滑');
  assert.match(body, /canScrollVertically\(-1\)/, '向上还有内容才吃掉下滑');
  assert.match(body, /requestDisallowInterceptTouchEvent\(true\)/, '可滚时阻止父 ScrollView 抢手势');
  assert.match(body, /requestDisallowInterceptTouchEvent\(false\)/, '到边界要交还父滚动');
  assert.match(body, /ACTION_UP|ACTION_CANCEL/, '抬手要释放拦截');
  assert.match(body, /\n\s*false\s*\n/, '触摸监听要返回 false 交给 TextView 自己滚');
});
