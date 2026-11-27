// 原生任务通知卡守卫：数据层与 Kotlin 渲染层必须认同一组 kind/form 与中文标题。
// 本仓无 JVM，Kotlin 行为由模拟器真机验证；这里钉住分派分支和标题字面量不被改回空实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const history = readFileSync(new URL('../../lib/native/history.mjs', import.meta.url), 'utf8');
const chatView = readNative('NativeChatView.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `找不到函数：${signature}`);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`函数没有闭合：${signature}`);
}

test('数据层只把两类子智能体事件投影成 notice 块', () => {
  const start = history.indexOf('const NOTICE_META');
  const end = history.indexOf('function noticeBlockOf(');
  assert.ok(start >= 0 && end > start, 'NOTICE_META 必须是唯一的 kind + form 白名单');
  const meta = history.slice(start, end);
  assert.match(meta, /subagent-settled\|notice/, '完成通知只认 notice 形式');
  assert.match(meta, /agent-message\|relay/, '来信只认 relay 形式');
  const body = bodyOf(history, 'function noticeBlockOf(');
  assert.match(body, /form !== 'notice' && form !== 'relay'/, '其它 form 必须退回上下文注入');
  assert.match(history, /kind: 'notice'/, 'wire 上要有独立的 notice 块');
  assert.match(history, /subtitle:/, '卡片副标题随块下发，不由 Kotlin 猜');
});

test('Kotlin 画任务通知卡，标题字面量与数据层一致', () => {
  for (const title of ['子智能体已完成任务', '收到任务消息']) {
    assert.ok(chatView.includes(title), `Kotlin 缺少标题：${title}`);
    assert.ok(history.includes(title), `数据层缺少标题：${title}`);
  }
  assert.match(chatView, /"notice"\s*->/, '历史回放要有 notice 分支');
  assert.match(chatView, /private fun addNoticeCard\(/, '实时帧与历史共用同一张卡');
  assert.match(chatView, /Markdown\.renderInto\(/, '卡片正文走统一 Markdown 渲染');
});

test('实时帧先认任务通知，未命中才退回上下文注入', () => {
  const body = bodyOf(chatView, 'private fun handleUserMessage(');
  const noticeAt = body.indexOf('noticeMeta(');
  const contextAt = body.indexOf('addContextInjection(');
  assert.notEqual(noticeAt, -1, '实时帧必须识别任务通知');
  assert.ok(noticeAt < contextAt, '任务通知先判，普通注入走兜底分支');
});
