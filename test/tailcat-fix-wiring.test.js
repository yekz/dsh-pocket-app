// H-6：装配层 start() 的 started 闩锁必须在关掉开关时清零。
//
// 现场：index.js 的 tailcatSetEnabled(true) 先写开关再调 tailcat.start()，
// 而 setEnabled(false) 只停会话、不清 started，于是再打开时 start() 被吞掉。
// 这里用注入的两件零件观测「有没有真的重新装配并启动会话」，不碰真实端口与二进制。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountTailcat } from '../lib/tailcat-wiring.mjs';

function makeRig() {
  const forwarders = [];
  const sessions = [];
  const wiring = mountTailcat({
    upstreamPort: () => 3081,
    readState: () => ({}),
    writeState: () => true,
    log: () => {},
    createForwarder: () => {
      const f = {
        starts: 0,
        closed: false,
        async start() { this.starts += 1; return 31234; },
        close() { this.closed = true; },
      };
      forwarders.push(f);
      return f;
    },
    createSession: (opts) => {
      const s = {
        opts,
        starts: 0,
        enabled: [],
        stopped: false,
        start() { this.starts += 1; },
        setEnabled(on) { this.enabled.push(on); },
        status: () => ({ available: true, enabled: true, running: false, ready: false, address: '', paired: 0, error: null }),
        pairingIdentity: () => '',
        openPairingWindow: () => Promise.resolve(null),
        enroll: () => Promise.resolve(null),
        setAllowed: () => [],
        async stop() { this.stopped = true; },
      };
      sessions.push(s);
      return s;
    },
  });
  return { wiring, forwarders, sessions };
}

test('H-6：关掉开关后再 start()，闩锁已清零，必须重新装配并启动会话', async () => {
  const { wiring, sessions } = makeRig();
  try {
    await wiring.start();
    assert.equal(sessions.length, 1, '首次 start 装一个会话');
    assert.equal(sessions[0].starts, 1, '首会话必须 start()');

    wiring.setEnabled(false);
    assert.deepEqual(sessions[0].enabled, [false], '关掉必须传递给会话');

    await wiring.start();
    assert.equal(sessions.length, 2, 'disable 必须清掉 started，否则第二次 start 被吞');
    assert.equal(sessions[1].starts, 1, '新会话必须真的 start()，助手才会被拉起');
  } finally {
    await wiring.close();
  }
});

test('H-6：close() 之后 start() 仍能重新装配，闩锁不残留', async () => {
  const { wiring, sessions } = makeRig();
  await wiring.start();
  await wiring.close();
  await wiring.start();
  assert.equal(sessions.length, 2, 'close 后应能再起一次');
  await wiring.close();
});
