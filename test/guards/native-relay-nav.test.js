// 原生数据请求不得被当成页面导航（先红）。
// 真机现象：native/stream|history|stats|queue 每条都走 refreshTarget → 同步 navState
// + settings.json 磁盘读 + shared 锁，每 2.5s 轮询付一次，首字节延迟被放大。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const relay = readNative('LineRelay.kt');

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

test('isNav 把原生数据端点排除在导航之外', () => {
  const body = bodyOf(relay, 'private fun isNav(head: Head): Boolean');
  assert.match(body, /\/__dsh-pocket\/native\//, '必须命中原生端点前缀，否则 continueTarget 每拍都同步进桥');
  assert.match(body, /return false/, '命中原生端点直接返回 false，不走 refreshTarget');
});

test('原生端点排除写在兜底路径判定之前', () => {
  const body = bodyOf(relay, 'private fun isNav(head: Head): Boolean');
  const nativeAt = body.indexOf('/__dsh-pocket/native/');
  const fallbackAt = body.indexOf("!p.contains('.')");
  assert.ok(nativeAt >= 0 && fallbackAt >= 0, '两处判定都要在');
  assert.ok(nativeAt < fallbackAt, '原生端点必须在兜底判定之前排除，否则仍被兜底判成导航');
});
