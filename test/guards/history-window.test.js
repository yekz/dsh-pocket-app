// ANR 窗口化守卫：钉住历史分页/分帧/窗口回收与定点定位。
//
// 287 轮会话的 ANR 根因不是一次遍历全量，而是 msgRoot 无界累积 View 后
// revealRow 的 smoothScrollTo 触发整棵测量。守卫生效点：
// ① 分页与分帧常量常驻；② revealRow 用定点 scrollTo，不做整树平滑测量；
// ③ 窗口回收存在且排除 liveTurn；④ 换代/滚动补偿守卫不被删。
// 回归守卫：回收占位必须随滚动回到视口自动恢复，切会话必须清空 recycledTurns。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const KT = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/NativeChatView.kt'), 'utf8');

// 取函数体：从声明处的 '{' 起做花括号配平。
function functionBody(name) {
  const marker = 'fun ' + name + '(';
  const at = KT.indexOf(marker);
  assert.ok(at !== -1, '找不到函数 ' + name);
  const open = KT.indexOf('{', at);
  assert.ok(open !== -1, name + ' 找不到函数体');
  let depth = 0;
  for (let i = open; i < KT.length; i++) {
    if (KT[i] === '{') depth++;
    if (KT[i] === '}' && --depth === 0) return KT.slice(open, i + 1);
  }
  assert.fail(name + ' 函数体未闭合');
}

test('历史分页与分帧常量常驻，避免一帧建完所有轮', () => {
  assert.match(KT, /HISTORY_PAGE_SIZE\s*=\s*3/, '首屏分页常量必须保留');
  assert.match(KT, /HISTORY_CHUNK_TURNS\s*=\s*2/, '分帧常量必须保留');
  const render = functionBody('renderHistory');
  assert.match(render, /post\s*\{\s*drawChunk\(to\)\s*\}/, '必须分帧 post 下一块');
});

test('revealRow 用定点定位，不用整树平滑滚动', () => {
  const body = functionBody('revealRow');
  // 只查真实调用，不查注释（注释里会提到 smoothScrollTo 这个反例）。
  assert.ok(!/\.smoothScrollTo\s*\(/.test(body), 'revealRow 不得调用 smoothScrollTo：287 轮时整树测量超单帧预算');
  assert.match(body, /scroll\.scrollTo\(/, 'revealRow 必须用定点 scrollTo');
});

test('窗口回收存在且排除 liveTurn', () => {
  const recycle = functionBody('recycleOutOfWindow');
  assert.match(recycle, /liveId/, '回收必须按 liveId 排除进行中轮，liveTurn 常驻');
  assert.match(recycle, /removeView/, '窗口外轮次必须从 View 树移除');
});

test('滚动中先恢复进入视口的占位，停手后再回收远处轮', () => {
  const listener = functionBody('initScroll');
  assert.match(listener, /restoreVisibleTurns\(\)[\s\S]*syncRecycledWindow\(\)/, '滚动回调必须先恢复视口占位，再排延后回收');
  const schedule = functionBody('syncRecycledWindow');
  assert.match(schedule, /removeCallbacks\(recycleTick\)/, '连续滚动只排一次');
  assert.match(schedule, /postDelayed\(recycleTick, 300L\)/, '回收在滚动停 300ms 后执行');
  assert.match(KT, /recycleTick\s*=\s*Runnable\s*\{[\s\S]*?recycleOutOfWindow\(\)/, '延后回调负责回收远处轮');
  const restore = functionBody('restoreVisibleTurns');
  assert.match(restore, /recycledTurns/, '恢复必须遍历已回收占位');
  assert.match(restore, /top|bottom/, '恢复必须按视口范围判断');
  assert.match(restore, /restoreTurn\(id\)/, '进入视口的占位必须自动恢复，不等点击');
  const restoreTurn = functionBody('restoreTurn');
  assert.doesNotMatch(restoreTurn, /layoutMutationAtMs\s*=\s*System/, '恢复占位不能写布局变更窗口，否则滑动跟随会被误判');
});

test('换会话与关页必须清空回收状态', () => {
  const reset = functionBody('resetForSession');
  assert.match(reset, /recycledTurns\.clear\(\)/, '换会话必须清空 recycledTurns');
  assert.match(reset, /removeCallbacks\(recycleTick\)/, '换会话必须撤掉待执行的回收');
  const close = functionBody('close');
  assert.match(close, /recycledTurns\.clear\(\)/, '关页必须清空 recycledTurns');
  assert.match(close, /removeCallbacks\(recycleTick\)/, '关页必须撤掉待执行的回收');
});

test('换代与滚动补偿守卫不被删', () => {
  assert.match(KT, /gen\s*!=\s*historyRenderGen/, '异步分帧必须判换代');
  assert.match(KT, /layoutMutationAtMs/, '分页插入必须有布局变更窗口');
});
