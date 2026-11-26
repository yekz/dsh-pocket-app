// M-25: LineRelay 实例被 LRU 淘汰时，stop() 只关 server 与页面侧 socket。
// 阻塞在上游 read 的线程唤不醒，上游连接与其读线程一起泄漏。
// 这里钉住「stop 必须走完整断连」，断连入口本身要关 link 两端与残留上游。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(
  new URL('../../app/src-tauri/android/native/LineRelay.kt', import.meta.url),
  'utf8',
);

function method(signature) {
  const start = src.indexOf(`fun ${signature}`);
  assert.notEqual(start, -1, `找不到 ${signature}`);
  const brace = src.indexOf('{', start);
  return src.slice(start, src.indexOf('\n  }', brace));
}

test('M-25 stop 淘汰实例时要连上游一起断，不能只关页面侧', () => {
  const stop = method('stop()');
  assert.ok(
    /dropConnections\(\)/.test(stop) || (/closeBoth\(/.test(stop) && /liveUpstreams/.test(stop)),
    'stop 必须断掉 link 两端并关闭残留 upstream',
  );
  const drop = method('dropConnections()');
  assert.match(drop, /closeBoth\(link\)/, '断连入口要按 link 关双端');
  assert.match(drop, /liveUpstreams\.toList\(\)/, '断连入口要关掉未挂在 link 上的残留上游');
});
