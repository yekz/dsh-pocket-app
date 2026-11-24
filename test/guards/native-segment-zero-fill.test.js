import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 分格条填充口径：0% 表示「没有真实进度读数」，整格填状态色；
 * 只有明确的 20% / 40% 这类读数才按比例填充。受阻色要明显红于陶土色。
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');
const bar = readFileSync(join(native, 'SegmentBar.kt'), 'utf8');
const theme = readFileSync(join(native, 'Theme.kt'), 'utf8');

function bodyOf(source, name) {
  const start = source.search(new RegExp(`(?:^|\\n)\\s*(?:private|internal) fun ${name}\\(`));
  assert.ok(start > 0, `${name} 必须存在`);
  let depth = 0;
  let seenOpen = false;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '{') { depth += 1; seenOpen = true; }
    if (source[i] === '}') {
      depth -= 1;
      if (seenOpen && depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`${name} 没有闭合`);
}

test('progress=0 整格填色，只有非零点才按比例', () => {
  const fill = bodyOf(bar, 'fillOf');
  assert.match(fill, /base <= 0f/, '零值要单独判定');
  assert.match(fill, /return 1f/, '零值整格填色');
  assert.match(fill, /return base/, '非零按真实比例');
  assert.doesNotMatch(bar, /MIN_ACTIVE_FILL/, '不再有 16% 保底');
});

test('受阻用鲜红，和陶土色拉开距离', () => {
  assert.match(theme, /blocked = 0xFFE03131/, '浅色用鲜红');
  assert.match(theme, /blocked = 0xFFFF6B6B/, '深色用亮红');
  assert.doesNotMatch(theme, /blocked = 0xFFB31D28/, '不再是暗红');
  assert.doesNotMatch(theme, /blocked = 0xFFFF9492/, '不再是粉红');
});
