// 前端 IPC fetch shim 的契约：本地页不能直连插件端点（跨站 CORS），
// 由 createIpcFetch 把 fetch 调用转成 Tauri command，SSE 字节经 Channel 回流。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aguiPathOf, toBytes, createIpcFetch } from '../app/src/ipc-fetch.js';

test('aguiPathOf: 从绝对 URL 取出 AG-UI 路径，丢掉 token 与 query', () => {
  assert.equal(
    aguiPathOf('https://x.example:8443/__dsh-pocket/agui/run?token=abc'),
    '/__dsh-pocket/agui/run'
  );
});

test('aguiPathOf: 非 AG-UI 路径被拒绝，不当任意 URL 代理', () => {
  assert.throws(() => aguiPathOf('https://x.example/api/health'), /AG-UI|白名单/);
  assert.throws(() => aguiPathOf('https://x.example/__dsh-pocket/sessions'), /AG-UI|白名单/);
});

test('toBytes: ArrayBuffer / Uint8Array / string 归一成字节', () => {
  const enc = new TextEncoder();
  assert.deepEqual([...toBytes(enc.encode('hi'))], [104, 105]);
  assert.deepEqual([...toBytes(new Uint8Array([1, 2, 3]).buffer)], [1, 2, 3]);
  assert.deepEqual([...toBytes('ok')], [111, 107]);
});

test('createIpcFetch: invoke 收到 path/body/channel，响应是 SSE 字节流', async () => {
  const captured = {};
  class FakeChannel {
    constructor(cb) {
      this.cb = cb;
      captured.channel = this;
    }
    emit(data) {
      this.cb({ data });
    }
  }
  const fakeInvoke = async (cmd, args) => {
    captured.cmd = cmd;
    captured.args = args;
    const enc = new TextEncoder();
    args.onChunk.emit(enc.encode('data: A\n\n'));
    args.onChunk.emit(enc.encode('data: B\n\n'));
    return null;
  };
  const ipcFetch = createIpcFetch({
    invoke: fakeInvoke,
    Channel: FakeChannel,
    machineId: 'srv-1',
    sessionId: 'sess-42',
  });
  const res = await ipcFetch('https://x/__dsh-pocket/agui/run?token=p', {
    method: 'POST',
    body: '{"threadId":"t1","messages":[]}',
  });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  assert.equal(captured.cmd, 'pocket_fetch_stream');
  assert.equal(captured.args.id, 'srv-1');
  assert.equal(captured.args.path, '/__dsh-pocket/agui/run');
  // 注入 DSH 会话 id：端点用它 agents.resume，CopilotKit 自身不会带这个字段。
  assert.equal(JSON.parse(captured.args.body).sessionId, 'sess-42');
  assert.equal(JSON.parse(captured.args.body).threadId, 't1');
  const text = await new Response(res.body).text();
  assert.equal(text, 'data: A\n\ndata: B\n\n');
});

test('createIpcFetch: invoke 失败让响应流报错，不静默返回空', async () => {
  class FakeChannel {
    constructor(cb) {
      this.cb = cb;
    }
  }
  const ipcFetch = createIpcFetch({
    invoke: async () => {
      throw new Error('AG-UI 转发失败');
    },
    Channel: FakeChannel,
    machineId: 'srv-1',
  });
  const res = await ipcFetch('https://x/__dsh-pocket/agui/run', { body: '{}' });
  await assert.rejects(() => new Response(res.body).text(), /AG-UI 转发失败/);
});
