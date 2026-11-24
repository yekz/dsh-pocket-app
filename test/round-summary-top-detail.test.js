// 耗时 Top5 带出工具调用的原始入参与输出，供原生/网页弹窗复用渲染。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeRound } from '../lib/round-summary.mjs';

test('top 每项带出 args/output/error/callId', () => {
  const out = summarizeRound({
    sessionId: 's',
    turnNo: 1,
    turn: {
      blocks: [
        { kind: 'tool', name: 'bash', text: '{"command":"ls"}', output: 'a.txt\nexit code: 0',
          error: '', callId: 'c1', startMs: 100, endMs: 200 },
      ],
    },
  });
  assert.equal(out.summary.top.length, 1);
  const t = out.summary.top[0];
  assert.equal(t.name, 'bash');
  assert.equal(t.kind, 'tool');
  assert.equal(t.durationMs, 100);
  assert.equal(t.args, '{"command":"ls"}', '带出原始入参');
  assert.equal(t.output, 'a.txt\nexit code: 0', '带出原始输出');
  assert.equal(t.error, '', '带出错误');
  assert.equal(t.callId, 'c1', '带出 callId');
});

test('缺失字段带空串，不出现 undefined', () => {
  const out = summarizeRound({
    turnNo: 1,
    turn: { blocks: [{ kind: 'tool', name: 'read', startMs: 1, endMs: 2 }] },
  });
  const t = out.summary.top[0];
  for (const key of ['args', 'output', 'error', 'callId']) {
    assert.equal(t[key], '', key + ' 缺失时为空串');
  }
});
