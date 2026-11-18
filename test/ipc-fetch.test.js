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
    // Tauri v2 的 Channel.onmessage 收到的是载荷本身（ArrayBuffer / Response），
    // 不是 { data } 包装。这里照真实语义直接把载荷交给回调。
    emit(payload) {
      this.cb(payload);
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

test('createIpcFetch: Tauri 大块载荷是 Response，需 await arrayBuffer 后按序拼装', async () => {
  const logs = [];
  // Tauri 对 >=1024 字节的块走 fetch 通道，onmessage 收到 Response 对象。
  // Rust 桥每次 read 4096 字节，这正是真机上的实际情况。
  const mkResponse = (text) => new Response(new TextEncoder().encode(text));
  class FakeChannel {
    constructor(cb) { this.cb = cb; }
    emit(payload) { this.cb(payload); }
  }
  const ipcFetch = createIpcFetch({
    invoke: async (_cmd, args) => {
      args.onChunk.emit(mkResponse('data: FIRST\n\n'));
      args.onChunk.emit(mkResponse('data: SECOND\n\n'));
      return null;
    },
    Channel: FakeChannel,
    machineId: 'srv-1',
    log: (level, msg) => logs.push(`[${level}] ${msg}`),
  });
  const res = await ipcFetch('https://x/__dsh-pocket/agui/run', { body: '{}' });
  const text = await new Response(res.body).text();
  assert.equal(text, 'data: FIRST\n\ndata: SECOND\n\n', 'Response 载荷要解出字节且保持顺序');
  assert.match(logs.join(' | '), /回传首批/, '首批字节要写日志');
});

test('createIpcFetch: 各阶段写分级日志，release WebView 吞 console 时仍可诊断', async () => {
  const logs = [];
  const log = (level, msg) => logs.push(`[${level}] ${msg}`);
  class FakeChannel {
    constructor(cb) { this.cb = cb; }
    emit(data) { this.cb({ data }); }
  }
  const ipcFetch = createIpcFetch({
    invoke: async (_cmd, args) => {
      args.onChunk.emit(new TextEncoder().encode('data: hi\n\n'));
      return null;
    },
    Channel: FakeChannel,
    machineId: 'srv-9',
    sessionId: 'sess-9',
    log,
  });
  const res = await ipcFetch('https://x/__dsh-pocket/agui/run', { body: '{"messages":[]}' });
  await new Response(res.body).text();
  const joined = logs.join(' | ');
  assert.match(joined, /ipc-fetch/, '日志带模块前缀，方便在日志页筛选');
  assert.match(joined, /srv-9/, '日志带机器 id，定位是否绑到空机器');
  assert.match(joined, /__dsh-pocket\/agui\/run/, '日志带 path');
  assert.match(joined, /pocket_fetch_stream/, '日志带 invoke 的命令名');
  assert.match(joined, /\[info\]/, '正常节点是 info 等级');
});

test('createIpcFetch: 机器 id 为空时 log 明确报出来，不静默抛', async () => {
  const logs = [];
  const ipcFetch = createIpcFetch({
    invoke: async () => null,
    Channel: class {},
    machineId: '',
    log: (level, msg) => logs.push(`[${level}] ${msg}`),
  });
  await assert.rejects(
    () => ipcFetch('https://x/__dsh-pocket/agui/run', { body: '{}' }),
    /没有选中的电脑/,
  );
  const joined = logs.join(' | ');
  assert.match(joined, /没有选中的电脑|machineId.*空|id.*空/, '空 id 要写进日志');
  assert.match(joined, /\[error\]/, '空 id 是 error 等级');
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
