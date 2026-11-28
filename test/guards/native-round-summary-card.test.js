// 原生会话「本轮总结卡」守卫（先红）：每个 turn/end 在该轮 block 末尾画一张卡，
// 统计区可折叠、产物区常驻，两卡与旧「最后一轮提示卡」并存。
// 本仓无 JVM，Kotlin 行为靠源码结构 + MuMu 真机验证；这里钉住路径常量、挂点、判空与单读者边界。

import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const stream = readNative('NativeStreamClient.kt');
const models = readNative('Models.kt');
const chatView = readNative('NativeChatView.kt');
const all = nativeSource();

/** 截出函数体：按花括号配对，抗住内部嵌套块。 */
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

/** 截出 data class 的字段清单：从类名到第一个顶格右括号。 */
function fieldsOf(source, name) {
  const signature = 'data class ' + name + '(';
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到 data class：' + name);
  const end = source.indexOf('\n)', start);
  assert.notEqual(end, -1, 'data class 没有闭合：' + name);
  return source.slice(start, end);
}

test('端点路径常量钉死，取数是一次性 GET 且不新开 SSE', () => {
  assert.match(stream, /const val NATIVE_ROUND_SUMMARY_PATH = "\/__dsh-pocket\/native\/round-summary"/,
    '端点路径与后端同值');
  assert.match(stream, /ROUND_SUMMARY_TIMEOUT_MS/, '摘要 GET 有独立读超时');
  const fetch = bodyOf(stream, 'fun fetchRoundSummary(');
  assert.match(fetch, /NATIVE_ROUND_SUMMARY_PATH \+ "\?sessionId="/, '查询串带 sessionId');
  assert.match(fetch, /URLEncoder\.encode\(sessionId, "UTF-8"\)/, 'sessionId 做 URL 编码');
  assert.match(fetch, /if \(turn > 0\) "&turn=" \+ turn/, 'turn<=0 省略可选参数，取最新一轮');
  assert.match(fetch, /hostFor\(targetPort\)/, '回环 IP 跟 port 槽位走');
  assert.match(fetch, /conn\.requestMethod = "GET"/, '一次性 GET，不是长连');
  assert.match(fetch, /main\.post \{ callback\(result\) \}/, '回调切回主线程');
  assert.doesNotMatch(fetch, /STREAM_PATH|text\/event-stream|onFrame/, '摘要不放进 SSE 通道');
  assert.equal((stream.match(/const val STREAM_PATH/g) || []).length, 1, 'SSE 路径常量仍只有一处');
  assert.equal((chatView.match(/NativeStreamClient\(/g) || []).length, 1, '聊天页仍只有一个流客户端');
});

test('Models 的摘要字段缺省是 nullable，不编造 0 或占位符', () => {
  const summary = fieldsOf(models, 'RoundSummary');
  for (const field of ['round', 'startedAt', 'endedAt', 'durationMs', 'thoughts', 'tools', 'steps', 'modelMs', 'toolMs']) {
    assert.ok(summary.includes(field + ': Int?') || summary.includes(field + ': Long?'),
      'RoundSummary.' + field + ' 必须可空');
  }
  for (const field of ['tokPerSecond', 'firstTokenAvgMs']) {
    assert.ok(summary.includes(field + ': Double?'), 'RoundSummary.' + field + ' 必须可空');
  }
  assert.match(models, /fun numberOrNull\(key: String\)/, '坏类型不能折成 0，先验证 JSON number');
  assert.match(models, /fun intOrNull\(key: String\)[\s\S]{0,160}numberOrNull\(key\)/, '整数指标复用 number 判空');
  assert.match(models, /fun longOrNull\(key: String\)[\s\S]{0,160}numberOrNull\(key\)/, '长整数指标复用 number 判空');
  assert.match(models, /fun doubleOrNull\(key: String\)[\s\S]{0,160}numberOrNull\(key\)/, '小数指标复用 number 判空');
  for (const field of ['steps', 'tokPerSecond', 'firstTokenAvgMs', 'modelMs', 'toolMs']) {
    assert.ok(models.includes(field + ' = '), 'RoundSummaryParser 必须读取 ' + field);
  }
  const tokens = fieldsOf(models, 'RoundTokens');
  for (const field of ['input', 'cacheRead', 'cacheWrite', 'output', 'total']) {
    assert.ok(tokens.includes(field + ': Long?'), 'RoundTokens.' + field + ' 必须可空');
  }
  assert.ok(tokens.includes('hitPercent: Double?'), 'RoundTokens.hitPercent 必须可空');
  assert.ok(fieldsOf(models, 'RoundArtifact').includes('size: Long?'), '产物大小缺失时为 null');
  assert.match(models, /data class RoundTop\(/, 'Top5 条目有独立模型');
});

test('finishTurn 拉摘要并画卡，回包判空且防换会话污染', () => {
  const finish = bodyOf(chatView, 'private fun finishTurn()');
  assert.match(finish, /val sessionId = renderedSessionId/, '取当前渲染会话');
  assert.match(finish, /val roundNo = stats\?\.optLong\("turns", 0L\)/, '轮号取会话累计轮数');
  assert.match(finish, /streamClient\.fetchRoundSummary\(sessionId, roundNo\) \{ data ->/, '轮末异步取数');
  assert.match(finish, /if \(data == null/, '空回包不画卡');
  assert.match(finish, /session\.belongsTo\(sessionId\)/, '旧会话回包不画到新会话');
  assert.match(finish, /turnViews\[turn\.id\] !== turn/, '换会话清空后旧 turn 不再收卡');
  assert.match(finish, /renderRoundSummary\(turn, data\)/, '回包落到本轮');
});

test('卡片挂在 turn.block 末尾，跟随本轮滚动且不进消息根容器', () => {
  const card = bodyOf(chatView, 'fun renderRoundSummary(');
  assert.match(card, /turn\.block\.addView\(/, '挂当前轮 block');
  assert.doesNotMatch(card, /msgRoot\.addView/, '不挂消息根容器');
  assert.doesNotMatch(card, /addView\(card, FrameLayout/, '不是根容器悬浮卡');
  assert.match(card, /turn\.block\.removeView\(/, '同一轮重画先撤旧卡，不叠两张');
});

test('页眉点击只折叠统计区，产物区常驻不进折叠容器', () => {
  const card = bodyOf(chatView, 'fun renderRoundSummary(');
  assert.match(card, /val details = LinearLayout\(activity\)/, '统计区独立容器');
  assert.match(card, /details\.visibility = View\.GONE/, '统计区默认收起');
  assert.match(card, /header\.setOnClickListener \{/, '页眉可点');
  assert.match(card, /val opening = details\.visibility != View\.VISIBLE/,
    '点页眉判定是展开还是收起');
  assert.match(card, /if \(opening\) revealRow\(header\)/,
    '展开后自动上滚，明细不被输入区挡住');
  assert.match(card, /card\.addView\(details,/, '统计区是卡片子视图');
  assert.match(card, /val artifactsBox = LinearLayout\(activity\)/, '产物区独立容器');
  assert.match(card, /card\.addView\(artifactsBox,/, '产物区直接挂卡片');
  assert.doesNotMatch(card, /details\.addView\(artifactsBox/, '产物区不能被折叠区包住');
  assert.match(card, /data\.top\.take\(ROUND_SUMMARY_TOP_LIMIT\)/, 'Top5 只取前五');
});

test('文件名点开预览，下载图标落盘，URL 复用产物端点常量', () => {
  const card = bodyOf(chatView, 'fun renderRoundSummary(');
  const at = card.indexOf('for (a in data.artifacts)');
  assert.ok(at > 0, '找不到产物行循环');
  const row = card.slice(at);
  assert.doesNotMatch(row, /text = "查看"/, '不再画「查看」按钮');
  assert.doesNotMatch(row, /text = "下载"/, '下载文字换成图标');
  assert.match(row, /val fileName = Theme\.text\(/, '文件名是独立 TextView');
  const nameAt = row.indexOf('val fileName = Theme.text(');
  assert.match(row.slice(nameAt, nameAt + 900), /setOnClickListener/,
    '文件名本身挂点击，不再依赖旁边的按钮');
  assert.ok(row.includes('contentDescription = "查看 $display"'), '文件名带预览无障碍标签');
  assert.match(row, /Glyphs\.Download\(/, '下载按钮用自绘图标');
  assert.ok(row.includes('contentDescription = "下载 $display"'), '下载图标带无障碍标签');
  assert.match(row, /shell\.openArtifact\(display, a\.path, "", "", "", ""\)/, '点文件名走原生查看器统一入口');
  assert.doesNotMatch(row, /ARTIFACT_PREVIEW_PATH|showArtifactPreview/, '不再拼预览 URL');
  assert.match(row, /RightDrawerView\.FILE_DOWNLOAD_PATH/, '下载端点复用既有常量');
  assert.match(row, /Uri\.encode\(/, '路径与文件名做 URL 编码');
  assert.match(card, /hostFor\(port\)/, '产物 URL 的回环 IP 跟 port 走');
  assert.match(row, /shell\.downloadArtifact\(/, '点图标走系统下载器');
});

test('缺省字段隐藏该格，不画 0 或破折号占位', () => {
  const card = bodyOf(chatView, 'fun renderRoundSummary(');
  for (const field of ['round', 'durationMs', 'thoughts', 'tools']) {
    assert.ok(card.includes('data.' + field + ' != null'), '缺 ' + field + ' 时不画该格');
  }
  // token 字段通过局部别名 tok 判空；新版压平成三段条后，只守卫确实仍在判空。
  assert.ok(/val tok = data\.tokens/.test(card), 'token 用局部别名');
  for (const field of ['input', 'output', 'cacheRead']) {
    assert.ok(new RegExp('tok\\.' + field + ' != null').test(card), '缺 token.' + field + ' 时不画该格');
  }
  assert.ok(card.includes('a.size != null'), '产物大小缺失时不画该格');
  assert.doesNotMatch(card, /"—"/, '总结卡不用破折号占位');
});

test('新旧两处提示不冲突：旧提示已收进顶栏副标题，新卡不覆盖它', () => {
  // 另一会话已把旧悬浮提示卡改成顶栏副标题（shell.promptHint），新总结卡不碰这条路径。
  assert.match(chatView, /setLastPrompt\(text: String\)/, '旧提示入口仍在');
  assert.match(chatView, /shell\.promptHint = text/, '旧提示走顶栏副标题');
  const card = bodyOf(chatView, 'fun renderRoundSummary(');
  assert.doesNotMatch(card, /promptHint|setLastPrompt/, '新卡不碰旧提示路径');
  assert.equal((all.match(/private fun finishTurn\(\)/g) || []).length, 1, '轮末入口仍只有一处');
});
