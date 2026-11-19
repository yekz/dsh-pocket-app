// 前端能力客户端：SSE 解析 + 6 action 调用封装。
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCapabilityResult, createCapabilities, AGUI_CAP_PATH } from '../app/src/capabilities.js';

const sse = (result) => `event: AGUI_CAP_RESULT\ndata: ${JSON.stringify(result)}\n\n`;

test('路径常量落在 agui 前缀下', () => {
  assert.equal(AGUI_CAP_PATH, '/__dsh-pocket/agui/capabilities');
});

test('parseCapabilityResult 解析成功结果', () => {
  const r = parseCapabilityResult(sse({ ok: true, groups: [] }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.groups, []);
});

test('parseCapabilityResult 忽略非结果事件，取到 AGUI_CAP_RESULT', () => {
  const text = `event: RUN_STARTED\ndata: {}\n\n${sse({ ok: true, items: [{ name: 'model' }] })}`;
  const r = parseCapabilityResult(text);
  assert.equal(r.ok, true);
  assert.equal(r.items[0].name, 'model');
});

test('parseCapabilityResult 无结果事件返回 no-result', () => {
  const r = parseCapabilityResult('event: RUN_STARTED\ndata: {}\n\n');
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'no-result');
});

test('parseCapabilityResult 坏 JSON 返回 parse-error', () => {
  const r = parseCapabilityResult('event: AGUI_CAP_RESULT\ndata: {bad\n\n');
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'parse-error');
});

function harness() {
  const calls = [];
  const ipcFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    return { text: async () => sse({ ok: true, action: body.action }) };
  };
  const caps = createCapabilities(ipcFetch, { sessionId: () => 's1' });
  return { caps, calls };
}

test('6 个方法都带 sessionId 发到同一端点', async () => {
  const { caps, calls } = harness();
  await caps.listModels();
  await caps.selectModel('p1', 'm1', 'high');
  await caps.listCommands();
  await caps.executeCommand('/model m1');
  await caps.listCards();
  await caps.answerQuestion('rpc1', { answers: [] });
  assert.equal(calls.length, 6);
  for (const c of calls) {
    assert.equal(c.url, `http://localhost${AGUI_CAP_PATH}`);
    assert.equal(c.body.sessionId, 's1');
  }
  assert.equal(calls[1].body.provider, 'p1');
  assert.equal(calls[3].body.line, '/model m1');
  assert.equal(calls[5].body.rpcId, 'rpc1');
});

test('ipcFetch 抛错时归一成 ok:false exception', async () => {
  const caps = createCapabilities(async () => { throw new Error('桥断了'); }, { sessionId: 's1' });
  const r = await caps.listModels();
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'exception');
});
