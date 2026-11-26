// 原生聊天页统计行紧凑格式守卫。
// 截图里轮步/TTFT/t/s/缓存/用量占满一行，圆环与耗时代被挤到第二行；
// 去掉标签与多余空格后要能一行放下，圆环前的可见间距不能一起丢。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = () => readNative('NativeChatView.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

const meta = () => bodyOf(chat(), 'private fun updateMeta(');
const render = () => bodyOf(chat(), 'private fun renderMeta(');

test('统计行缓存段只留百分比，不再写「缓存」两字', () => {
  const m = meta();
  assert.doesNotMatch(m, /"缓存/, '标签已删；缺数时整段省略，不画「缓存 —」');
  assert.match(m, /hit\.toString\(\) \+ "%"/, '命中率只留数字与百分号');
  assert.match(m, /val cache = if \(hit >= 0L\)[^\n]*else ""/, '缺数时空段被 filter 去掉');
});

test('轮步与速度段不留多余空格', () => {
  const m = meta();
  assert.match(m, /turns\.toString\(\) \+ "轮" \+ steps\.toString\(\) \+ "步"/, '轮步写成 1轮147步');
  assert.match(m, /speedText\(tps\) \+ "t\/s"/, '速度写成 195.2t/s');
  assert.doesNotMatch(m, /" 轮 " \+|" 步"|" t\/s"/, '旧空格写法已删');
});

test('段间分隔符用「·」，两侧不留空格', () => {
  const m = meta();
  const r = render();
  assert.match(m, /joinToString\("·"\)/, '固定统计段用紧凑分隔符');
  assert.match(r, /append\("·"\)/, '耗时段用同一个分隔符');
  assert.doesNotMatch(m + r, /joinToString\(" · "\)|append\(" · "\)/, '带空格的分隔符已删');
});

test('压缩后圆环前仍留可见空格', () => {
  const m = meta();
  const block = m.slice(m.indexOf('if (ctx >= 0L) {'), m.indexOf('metaBase = base'));
  const gapAt = block.search(/base\.append\(" "\)/);
  const markAt = block.indexOf('val ringStart = base.length');
  assert.ok(gapAt >= 0 && gapAt < markAt, '空格必须留在 span 外，span 覆盖的字符会被圆环替代');
});
