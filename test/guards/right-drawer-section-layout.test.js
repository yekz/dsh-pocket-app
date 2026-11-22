import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const RV = 'app/src-tauri/android/native/RightDrawerView.kt';

test('章节标题行的计数用 0dp 权重贴右，和时间留有间距', () => {
  const kt = read(RV);
  const head = kt.match(/private fun sectionHead\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(head.length > 200, '要能定位到 sectionHead 函数体');
  assert.ok(
    head.includes('LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f'),
    '计数宽度 0dp + 权重 1f、高度 MATCH_PARENT：占满右侧并给垂直居中整行高度',
  );
  assert.ok(
    /cnt\.gravity = Gravity\.END or Gravity\.CENTER_VERTICAL/.test(head),
    '水平 LinearLayout 里 LayoutParams.gravity 管的是垂直方向，水平贴右必须设 TextView 自身 gravity END',
  );
  assert.ok(
    /LinearLayout\.LayoutParams\(0, LinearLayout\.LayoutParams\.MATCH_PARENT, 1f\)/.test(head),
    '计数高度 MATCH_PARENT：让 CENTER_VERTICAL 有整行高度可用，与标题垂直居中对齐',
  );
  assert.ok(
    /leftMargin = Theme\.dp\(context, 8f\)/.test(head),
    '保留 8dp 左间距，避免 00:338渠道 粘连',
  );
});

test('积分章节的陶土横线与标题行缩进 12dp，与会话产物对齐', () => {
  const kt = read(RV);
  const credits = kt.match(/private fun creditsSection\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(credits.length > 200, '要能定位到 creditsSection 函数体');
  // 缩进由容器左 padding 统一提供：dash 与标题行都是 box 的直接子 View，
  // box 缩进 12dp 两者一起对齐（与会话产物章节同轨）。leftMargin 是 LayoutParams 属性，
  // 不能直接 apply 在 View 上，所以不在 dash()/sectionHead() 上硬写。
  assert.ok(
    /setPadding\(Theme\.dp\(context, 12f\), 0, 0, 0\)/.test(credits),
    '积分章节容器左缩进 12dp：横条与标题行由容器 padding 一同对齐',
  );
  assert.ok(
    !/setPadding\(0, 0, 0, 0\)/.test(credits),
    '积分章节容器不能再是零 padding（旧版横条贴左的成因）',
  );
});

test('计数离抽屉右边留 12dp，和产物节对齐，不贴容器边缘', () => {
  const kt = read(RV);
  const head = kt.match(/private fun sectionHead\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(
    /countEndInsetDp: Float/.test(head),
    'sectionHead 要能按章节传入计数右边距',
  );
  assert.ok(
    /rightMargin = Theme\.dp\(context, countEndInsetDp\)/.test(head),
    '计数 rightMargin 由章节传值，不在函数里写死',
  );
  const credits = kt.match(/private fun creditsSection\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(
    /sectionHead\("积分",[^\n]*12f\)/.test(credits),
    '积分节容器右 padding 为 0，计数要自己留 12dp',
  );
  const artifacts = kt.match(/private fun artifactsSection\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(
    /sectionHead\("会话产物"/.test(artifacts),
    '会话产物节容器已有右 12dp padding，计数不必再加',
  );
});
