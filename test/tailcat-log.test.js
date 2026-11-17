// 回归：DSH 宿主传入的 logger 是 console 风格对象（info/warn/error），不是函数。
// tailcat 消费方曾把对象当 log(...) 调用，助手一报 error 就抛 TypeError 打挂整个 host。
// 覆盖：会话的 error 事件路径（真实崩溃点）+ forwarder 的出错路径，各测函数/对象两种形态。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

import { createTailcatSession } from '../lib/tailcat-session.mjs';
import { createTailcatForwarder } from '../lib/tailcat-forwarder.mjs';

/** 模拟 ctx.logger：只有 info/warn/error，不能被当函数调用。 */
function objectLogger() {
  const lines = [];
  return {
    lines,
    info: (m) => { lines.push(`info:${m}`); },
    warn: (m) => { lines.push(`warn:${m}`); },
    error: (m) => { lines.push(`error:${m}`); },
  };
}

/** 模拟只有 log 方法的对象（console.log-only 形态），覆盖 info 缺失时的兜底。 */
function logOnlyObject() {
  const lines = [];
  return { lines, log: (m) => { lines.push(`log:${m}`); } };
}

function makeSession(log) {
  let store = {};
  return createTailcatSession({
    readState: () => store,
    writeState: (patch) => { store = { ...store, ...patch }; },
    host: {
      status: () => ({ available: true, running: true, ready: true, address: 'tcAAAA', restarts: 0 }),
      start() {}, pair() {}, cancelPairing() {}, setAllowed() {}, ack() {},
      async close() {},
    },
    resolveBinary: () => '/nonexistent',
    log,
  });
}

/** 让 forwarder 的上游连接确定 ECONNREFUSED，触发转发错误里的 log(...)。 */
async function runForwarderFailure(log) {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const deadPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const fwd = createTailcatForwarder({ upstreamPort: () => deadPort, log });
  const port = await fwd.start();
  assert.ok(port > 0, '落脚代理应正常监听');

  await new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/' }, (res) => {
      res.resume();
      res.on('end', resolve);
    });
    req.on('error', resolve);
    req.setTimeout(2000, () => { req.destroy(); resolve(); });
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  fwd.close();
}

test('会话：log 是 console 风格对象时，助手 error 事件不抛异常且进日志', () => {
  const logger = objectLogger();
  const session = makeSession(logger);
  assert.doesNotThrow(
    () => session._event({ event: 'error', code: 'handshake-failed' }),
    '对象 logger 不能被当函数调用',
  );
  assert.ok(
    logger.lines.some((line) => line.includes('handshake-failed')),
    '错误内容必须落到对象 logger 的方法里',
  );
});

test('会话：log 是函数时保持原样可用', () => {
  const seen = [];
  const session = makeSession((m) => seen.push(m));
  assert.doesNotThrow(() => session._event({ event: 'error', code: 'boom' }));
  assert.ok(seen.some((m) => m.includes('boom')));
});

test('会话：log 是只有 log 方法的对象时也进日志', () => {
  const logger = logOnlyObject();
  const session = makeSession(logger);
  assert.doesNotThrow(() => session._event({ event: 'error', code: 'console-only' }));
  assert.ok(logger.lines.some((m) => m.includes('console-only')));
});

test('会话：不传 log 时，助手 error 事件也不抛异常', () => {
  const session = createTailcatSession({
    readState: () => ({}),
    writeState: () => {},
    host: {
      status: () => ({ available: true, running: true, ready: true, address: '', restarts: 0 }),
      start() {}, pair() {}, cancelPairing() {}, setAllowed() {}, ack() {},
      async close() {},
    },
    resolveBinary: () => '/nonexistent',
  });
  assert.doesNotThrow(() => session._event({ event: 'error', code: 'no-logger' }));
});

test('落脚代理：log 是对象时，转发错误路径不抛异常且进日志', async () => {
  const logger = objectLogger();
  await runForwarderFailure(logger);
  assert.ok(
    logger.lines.some((line) => line.includes('隧道转发失败')),
    '转发错误必须落到对象 logger，且不能抛异常打挂进程',
  );
});

test('落脚代理：log 是函数时，转发错误路径不抛异常且进日志', async () => {
  const seen = [];
  await runForwarderFailure((m) => seen.push(m));
  assert.ok(seen.some((m) => m.includes('隧道转发失败')));
});

test('落脚代理：log 是只有 log 方法的对象时，转发错误也进日志', async () => {
  const logger = logOnlyObject();
  await runForwarderFailure(logger);
  assert.ok(logger.lines.some((m) => m.includes('隧道转发失败')));
});

