// 原生提问卡：展开折叠 + 跳过。
// DSH 自带提问 UI 的两个动作在此对齐：
// - 收起/展开问题卡片：让出屏幕看聊天正文；
// - 长文展开/收起：题目与 detail 正文不再被截断后没法看全；
// - 跳过：为当前题发出空 { selected: [] }，其余题草稿保留。
// Kotlin 无 JVM 单测，这里钉住结构；行为在模拟器点一遍（铁律 21）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const sheets = readFileSync(new URL('app/src-tauri/android/native/NativeChatSheets.kt', root), 'utf8');
const chat = readFileSync(new URL('app/src-tauri/android/native/NativeChatView.kt', root), 'utf8');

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

test('提问卡渲染 detail 正文，长文可展开/收起', () => {
  const body = bodyOf(sheets, 'fun questionCard(');
  assert.match(body, /optString\("detail"/, 'detail（正文）必须渲染，不能只画 question 与选项');
  assert.match(sheets, /private fun addExpandableText\(/, '长文展开/收起要有单一入口');
  const helper = bodyOf(sheets, 'private fun addExpandableText(');
  assert.match(helper, /"展开"/, '收起态给展开按钮');
  assert.match(helper, /"收起"/, '展开态给收起按钮');
  assert.match(helper, /maxLines = if \(expanded\)/, '展开切换必须改 maxLines');
});

test('提问卡页眉可折叠，收起后只留一行', () => {
  const body = bodyOf(sheets, 'fun questionCard(');
  assert.match(body, /var collapsed/, '折叠状态要有具名变量');
  assert.match(body, /head\.setOnClickListener/, '点页眉切换折叠');
  assert.match(body, /scroller\.visibility = if \(collapsed\) View\./, '收起时题目区隐藏');
  assert.match(body, /foot\.visibility = if \(collapsed\) View\./, '收起时底部导航隐藏');
  assert.match(body, /if \(collapsed\) "展开" else "收起"/, '页眉按钮文案随状态切换');
});

test('跳过当前题交空 selected，保留其他题草稿', () => {
  const body = bodyOf(sheets, 'fun questionCard(');
  assert.match(body, /fun skipCurrent\(/, '跳过要有单一入口');
  assert.match(body, /"跳过"/, '底部导航要有跳过按钮');
  const skip = bodyOf(sheets, 'fun skipCurrent(');
  assert.match(skip, /picked\[qid\] = ArrayList\(\)/, '跳过的题写空列表，不写其他题的选中值');
  assert.match(skip, /submitAll\(\)/, '最后一题跳过即整组提交');
});

test('answerCard 允许空 selected 数组通过', () => {
  const body = bodyOf(chat, 'private fun answerCard(');
  assert.match(body, /JSONArray\(values\)/, '空列表必须落成 []，不能改成占位值');
  assert.doesNotMatch(body, /values\.isEmpty\(\)/, '跳过项不能被丢掉，否则宿主 normalizeAnswers 会拒收整批');
});
