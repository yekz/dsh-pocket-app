// H-9 / H-10：助手进程的 spawn error 处理，与每次 launch 现读身份。
//
// 假助手用 emit() 手动触发 error / exit，不 spawn 真二进制。backoffMs 缩短退避，
// 让重启在毫秒级发生；生产仍用 BACKOFF_MS。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTailcatHost } from '../lib/tailcat-host.mjs';

const CLIENT = `nodekey:${'c'.repeat(64)}`;
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

function makeProc(writes) {
  const handlers = {};
  return {
    handlers,
    stdin: {
      writable: true,
      write: (s) => writes.push(JSON.parse(s)),
      end() { handlers.exit?.(0); },
      on() {},
    },
    stdout: { setEncoding() {}, on(ev, fn) { handlers[`out:${ev}`] = fn; } },
    on(ev, fn) { handlers[ev] = fn; },
    once(ev, fn) { handlers[ev] = fn; },
    kill() {},
    exitCode: null,
    emit: (ev, arg) => handlers[ev]?.(arg),
  };
}

function makeRig(overrides = {}) {
  const writes = [];
  const procs = [];
  const host = createTailcatHost({
    resolve: () => '/fake/helper',
    spawn: () => {
      const proc = makeProc(writes);
      procs.push(proc);
      return proc;
    },
    backoffMs: [1, 1],
    ...overrides,
  });
  return { host, writes, procs };
}

test('H-9： spawn 报 error 时清掉 child 并安排退避重启', async () => {
  const { host, procs } = makeRig();
  host.start();
  assert.equal(host.status().running, true, 'spawn 成功后应在跑');

  procs[0].emit('error', new Error('spawn ENOENT'));

  assert.equal(host.status().running, false, '失败的进程不能再当作在跑');
  assert.equal(host.status().restarts, 1, 'error 必须像 exit 一样安排重启');
  await tick();
  assert.equal(procs.length, 2, '退避后应重新 spawn');
  assert.equal(host.status().running, true);
  await host.close();
});

test('H-10：助手崩溃重启时现读身份与白名单，不复用首帧的旧值', async () => {
  let state = 'state-A';
  let allowed = [];
  const { host, writes, procs } = makeRig({
    readLaunchState: () => ({ state, allowedClients: allowed }),
  });
  host.start();
  assert.equal(writes[0].state, 'state-A', '首帧应带当时的落盘身份');

  // 助手首帧之后落盘了新身份（persist），并新增了一台手机。
  state = 'state-B';
  allowed = [CLIENT];
  procs[0].emit('exit');
  await tick();

  assert.equal(writes.length, 2, '退出后应重启并再写一帧');
  assert.equal(writes[1].state, 'state-B', '重启必须带最新身份，否则配对过的手机全掉线');
  assert.deepEqual(writes[1].allowedClients, allowed, '重启必须带最新白名单');
  await host.close();
});

test('H-9： close() 清掉退避定时器，spawn error 不再触发重启', async () => {
  const { host, procs } = makeRig();
  host.start();
  await host.close();
  procs[0].emit('error', new Error('spawn ENOENT'));
  await tick();
  assert.equal(procs.length, 1, '已关闭的助手不能再被拉起');
});
