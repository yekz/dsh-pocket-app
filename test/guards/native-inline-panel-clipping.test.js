// 共用内联面板的裁切回归守卫。
// 覆盖 NativeInlinePanel 的两处布局契约：切面板不能继承滚动偏移；
// 视口高度必须按最终卡片实测，而不是把逐项 measure 的结果相加。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const panel = readFileSync(
  new URL('app/src-tauri/android/native/NativeInlinePanel.kt', root),
  'utf8',
);

function functionBody(name) {
  const start = panel.indexOf(`fun ${name}(`);
  assert.notEqual(start, -1, `找不到 ${name}`);
  const bodyStart = panel.indexOf('{', start);
  let depth = 0;
  for (let i = bodyStart; i < panel.length; i += 1) {
    if (panel[i] === '{') depth += 1;
    if (panel[i] === '}') {
      depth -= 1;
      if (depth === 0) return panel.slice(bodyStart, i + 1);
    }
  }
  assert.fail(`${name} 函数体没有闭合`);
}

test('dismiss 关闭面板时 → 共享 scroller 回到顶部，下一块面板不继承滚动偏移', () => {
  // 弹簧落位后才移除视图，清滚动偏移和移除视图收口在同一个 finishDismiss 里。
  assert.match(
    functionBody('dismiss'),
    /finishDismiss\(\)/,
    'dismiss 的结束回调必须走 finishDismiss',
  );
  assert.match(
    functionBody('finishDismiss'),
    /scroller\.scrollTo\(\s*0\s*,\s*0\s*\)|scroller\.scrollY\s*=\s*0/,
    'finishDismiss 必须把 container.scroller 的滚动位置清零',
  );
});

test('layoutSheet 定高时 → 最终卡片按真实宽度量一次，而不是累加子项高度', () => {
  const body = functionBody('layoutSheet');
  assert.match(body, /panel\.measure\(/, '必须 measure 最终卡片');
  assert.match(body, /panel\.measuredHeight/, '必须用最终卡片的实测高度定视口');
  assert.match(body, /View\.(?:GONE|VISIBLE)/, '量卡片时要临时收起超出视口的行，量完恢复');
});

test('内容超出视口时 → 视口底边停在行边界，不露出下一行的一条边', () => {
  const body = functionBody('layoutSheet');
  assert.match(
    body,
    /cardHeight - panel\.paddingBottom/,
    '溢出时要从量出的卡片高度里扣掉下内边距，否则恢复隐藏行后会露出下一行一条边',
  );
  assert.doesNotMatch(
    body,
    /cardHeight \+ head - clearance/,
    '不能先加 8dp 再减 4dp：净多 4dp 正是被切一行露边的来源',
  );
  assert.match(
    body,
    /cardHeight - panel\.paddingBottom/,
    '隐藏行恢复后，卡片下内边距会跑到下一行前面；溢出视口必须扣掉它',
  );
  assert.doesNotMatch(
    body,
    /else\s*\{\s*cardHeight \+ Theme\.dp\(activity, DOCK_PAD_DP\)/,
    '短面板底边留白由外壳 padding 提供，视口不再自己加 8dp',
  );
});
