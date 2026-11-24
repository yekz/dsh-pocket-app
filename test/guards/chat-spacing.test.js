// 原生聊天间距守卫：紧凑档 4/8/8/12。
// 段→工具 8dp(GAP_SM)、工具间 4dp(GAP_XS)、块间 12dp(GAP_MD)。
// 行距与正文段间距已由 type-scale-tokens 守卫锁定，这里只管元素之间的间距。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const view = nativeSource();
const md = read('app/src-tauri/android/native/Markdown.kt');
const theme = read('app/src-tauri/android/native/Theme.kt');

// 段与正文 / 折叠组之间：三处都要引用 GAP_SM。
test('正文与正文、正文与工具间距统一 12dp（GAP_MD）', () => {
  assert.match(view, /addView\(host, LinearLayout\.LayoutParams[\s\S]{0,240}?topMargin = Theme\.dp\(activity, GAP_MD\)/,
    '正文段之间 12dp');
  assert.match(view, /addView\(wrap, LinearLayout\.LayoutParams[\s\S]{0,240}?topMargin = Theme\.dp\(activity, GAP_MD\)/,
    '正文与工具组之间 12dp');
});

// 工具行内部间距：上下各 GAP_XS/2 = 合计 4dp；明细底部与子行顶部各 GAP_XS。
test('工具行之间 4dp、明细底部与子行顶部 4dp（GAP_XS）', () => {
  assert.match(view, /setPadding\(0, 0, 0, 0\)/, '活动行上下不留 padding，避免工具行之间多一行空行');

  assert.match(view, /val detail = LinearLayout[\s\S]{0,160}?setPadding\(Theme\.dp\(activity, DETAIL_INSET_DP\), 0, 0, Theme\.dp\(activity, GAP_XS\)\)/,
    '工具明细底部 padding 必须引用 GAP_XS（原 2f）');
  assert.doesNotMatch(view, /DETAIL_INSET_DP - 2f/, '子工具竖线已删除，无缩进');
});

// 块（Turn）之间保持 12dp：间距由每个可见段自带，turn.block 不再叠加。
test('消息块之间 12dp（GAP_MD），每段只带一份', () => {
  assert.match(view, /block\.setPadding\(0, 0, 0, 0\)/, '轮次块不再叠加底部 padding');
  assert.doesNotMatch(view, /addView\(turn\.block[\s\S]{0,200}?topMargin/,
    'turn.block 再带 topMargin 会和 rowsBox 的 12dp 叠成 24dp');
  assert.match(view, /block\.addView\(answerBox[\s\S]{0,240}?topMargin = Theme\.dp\(activity, gapMd\)/,
    '正文段自带一份 12dp，替掉 turn.block 的边距');
  assert.match(view, /block\.addView\(rowsBox[\s\S]{0,240}?topMargin = Theme\.dp\(activity, gapMd\)/,
    '工具段自带一份 12dp，段与段之间仍留一段间距');
});

// 正文行距回到设计稿 1.6；思考与正文段间距不动。
test('正文行距 1.6、思考 1.4，正文段间距保持 4dp', () => {
  assert.match(theme, /BODY_LINE_SPACING\s*=\s*1\.6f/);
  assert.match(theme, /THINK_LINE_SPACING\s*=\s*1\.4f/);
  assert.match(theme, /setLineSpacing\(0f, 1\.15f\)/);
  assert.match(md, /val gapPx = dp\(context, 4f\)/, '正文段间距 4dp');
});
