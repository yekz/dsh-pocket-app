// 总结卡视觉守卫：真机截图曾暴露「字段都在但版式全平」——页眉无大耗时、token 无三段条、
// Top5 无排名与进度条、无分区标题。这里钉住设计稿的版式结构，防止再被压平成文字格。
//
// 设计稿：design/round-summary-card/b-panel-native.html（原生 app 手机形态）。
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

test('页眉有大号耗时 hero 与「本轮耗时」标注，ROUND 退为小字', () => {
  const c = card();
  assert.match(chat, /ROUND_SUMMARY_HERO_SP\s*=\s*(1[6-9]|2[0-9])f/, '要有大号耗时字号常量');
  assert.match(c, /text = "本轮耗时"/, '耗时要有说明标注，不能只扔一个数字');
  assert.match(c, /ROUND_SUMMARY_HERO_SP[\s\S]{0,100}palette\.clayText/, '耗时用陶土色做 hero');
});

test('六项本轮统计按标签左、数值右渲染，缺项不建行', () => {
  const c = card();
  assert.match(c, /sectionCap\("本轮统计"\)/, '六项指标有独立分区标题');
  assert.match(c, /fun metricRow\(label: String, value: String\)/, '统计行复用同一两列版式');
  for (const label of ['回合', '步骤', '输出速度', '首 token 平均', '模型用时', '工具调用用时']) {
    assert.ok(c.includes('metricRow("' + label + '"'), '缺少统计项：' + label);
  }
  for (const field of ['round', 'steps', 'tokPerSecond', 'firstTokenAvgMs', 'modelMs', 'toolMs']) {
    assert.ok(c.includes('data.' + field + ' != null'), '缺 ' + field + ' 时不建统计行');
  }
  assert.match(c, /gravity = Gravity\.END/, '数值靠右对齐');
  assert.doesNotMatch(c, /text = "—"/, '缺项不画占位符');
});

test('三数用大字号且与标签分层', () => {
  const c = card();
  assert.match(chat, /ROUND_SUMMARY_VALUE_SP\s*=\s*1[5-9]f/, '三数有大字号常量');
  // 数值 cell 必须用 VALUE_SP，标签用 LABEL_SP，不能都用 TEXT_SP。
  assert.match(c, /statCell\([^\n]*ROUND_SUMMARY_VALUE_SP|ROUND_SUMMARY_VALUE_SP[\s\S]{0,200}statCell/, '数值格要用大字号常量');
});

test('Token 明细有三段堆叠条与带色点图例', () => {
  const c = card();
  assert.match(c, /ROUND_SUMMARY_TOKEN_BAR_DP|seg\(tok\./, '要有 token 三段堆叠条');
  assert.match(c, /seg\(tok\.input, palette\.clay\)/, '输入段陶土色');
  assert.match(c, /seg\(tok\.output, palette\.blue\)/, '输出段蓝色');
  assert.match(c, /seg\(tok\.cacheRead, palette\.(lan|pulse)\)/, '缓存段绿色');
  assert.match(c, /sectionCap\(\s*"Token 明细"/, 'token 区有标题');
});

test('Top5 有排名号、进度条与「耗时 Top 5」分区标题', () => {
  const c = card();
  assert.match(c, /sectionCap\("耗时 Top 5"/, 'Top5 有分区标题');
  assert.match(c, /"合计 " \+ formatTurnDuration\(sumMs\)/, 'Top5 有合计');
  assert.match(c, /rank \+= 1/, '每行有排名号');
  assert.match(c, /ROUND_SUMMARY_TRACK_DP/, '每行有进度条');
});

test('产物区有「本轮产物」标题且常驻折叠之外', () => {
  const c = card();
  assert.match(c, /sectionCap\("本轮产物"/, '产物区有标题');
  const detailsAt = c.indexOf('val details = LinearLayout');
  const artsAt = c.indexOf('val artifactsBox = LinearLayout');
  assert.ok(detailsAt > 0 && artsAt > detailsAt, '产物区在 details 之后定义，不进折叠容器');
});
