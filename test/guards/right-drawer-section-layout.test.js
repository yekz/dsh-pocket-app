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
    head.includes('LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f'),
    '计数宽度要 0dp + 权重 1f：WRAP_CONTENT 配权重拿不到剩余空间，gravity 落空',
  );
  assert.ok(
    /\.apply \{ gravity = Gravity\.END; leftMargin = Theme\.dp\(context, 8f\) \}/.test(head),
    '计数要 gravity END 贴右，并加 8dp 左间距，避免 00:338渠道 粘连',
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
