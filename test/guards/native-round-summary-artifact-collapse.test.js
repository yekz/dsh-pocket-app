// 本轮产物多到几十条时，卡片下半张被刷满，用户要翻很远才能看到输入区。
// 守卫钉死：默认只挂前五条，余下先隐藏；底部一行显示总数，点一下展开再点收起。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = readNative('NativeChatView.kt');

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

const card = () => bodyOf(chat, 'internal fun renderRoundSummary(');

test('产物默认只显示前五条，第六条的 visibility 先置 GONE', () => {
  const c = card();
  assert.match(chat, /ROUND_SUMMARY_ARTIFACT_LIMIT\s*=\s*5/, '默认展示上限是 5 条');
  assert.match(c, /shownCount >= ROUND_SUMMARY_ARTIFACT_LIMIT/, '按展示计数判定哪条起收起');
  assert.match(c, /row\.visibility = View\.GONE/, '多出来的行默认不显示');
  assert.match(c, /extraArtifactRows\.add\(row\)/, '隐藏的行要记下来供展开使用');
});

test('超过五条才建展开行，展开行显示产物总数且挂在产物容器里', () => {
  const c = card();
  assert.match(c, /if \(extraArtifactRows\.isNotEmpty\(\)\) \{/, '不超过五条不建展开行');
  assert.match(c, /"全部 \$\{data\.artifacts\.size\} 个文件 ▾"/, '展开行写全部多少个文件');
  assert.match(c, /artifactsBox\.addView\(moreRow,/, '展开行挂在产物容器，不进统计折叠区');
});

test('点展开行放开全部行并把箭头翻成收起，再点收回去', () => {
  const c = card();
  const moreAt = c.indexOf('val moreRow =');
  assert.ok(moreAt > 0, '找不到展开行');
  const more = c.slice(moreAt);
  assert.match(more, /setOnClickListener/, '展开行可点');
  assert.match(more, /val opening = extraArtifactRows\.first\(\)\.visibility != View\.VISIBLE/,
    '按现有可见态判断是展开还是收起');
  assert.match(more, /for \(r in extraArtifactRows\) r\.visibility = if \(opening\) View\.VISIBLE else View\.GONE/,
    '展开时放开全部隐藏行，收起时再隐掉');
  assert.match(more, /if \(opening\) "▴" else "▾"/, '箭头随展开态翻转');
  assert.match(more, /if \(opening\) revealRow\(this\)/, '展开后把页脚带回视口');
});
