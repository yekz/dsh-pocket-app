import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const RV = 'app/src-tauri/android/native/RightDrawerView.kt';

test('产物改动数：+N 绿 −M 红用 Spannable 双色，其它来源保持单色', () => {
  const kt = read(RV);
  const row = kt.match(/private fun artifactRow\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(row.length > 200, '要能定位到 artifactRow 函数体');

  assert.ok(
    /a\.source == "changed"/.test(row),
    '只有 changed 来源才把改动数拆成双色 Spannable',
  );
  assert.ok(
    /SpannableString/.test(row),
    '改动数用 SpannableString 承载两段不同颜色的 Span',
  );
  const spans = row.match(/ForegroundColorSpan\(/g) ?? [];
  assert.ok(
    spans.length >= 2,
    '+N 与 −M 各需要一个 ForegroundColorSpan，共两个',
  );
  assert.ok(
    /ForegroundColorSpan\(p\.diffAdd\)/.test(row),
    '+N 用调色板的正绿 p.diffAdd，不写死颜色字面量',
  );
  assert.ok(
    /ForegroundColorSpan\(p\.diffDel\)/.test(row),
    '−M 用调色板的正红 p.diffDel，不写死颜色字面量',
  );
  const th = read('app/src-tauri/android/native/Theme.kt');
  assert.ok(/val diffAdd: Int/.test(th) && /val diffDel: Int/.test(th), 'Palette 要有正绿/正红两个字段');
  assert.ok(/diffAdd = 0xFF/.test(th) && /diffDel = 0xFF/.test(th), 'light/dark 两套主题都要定义正色');
  assert.ok(
    /\} else meta\b/.test(row),
    'delivered/else 回退到单色 meta，不套双色 Span',
  );
});
