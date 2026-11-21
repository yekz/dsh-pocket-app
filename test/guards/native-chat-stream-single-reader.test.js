// 原生聊天 SSE 单读者守卫：真机实测两个 native-stream 线程同时读同一条流，
// 每帧被 post 两次 → 逐字正文短语级交错重复。根因是 stop()/start() 复用共享 stopped 标志的复活竞态。
// 本仓无 JVM，行为靠源码结构 + MuMu 真机验证；这里钉住「代次隔离 + 帧 id 单调去重」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const stream = readFileSync(new URL('app/src-tauri/android/native/NativeStreamClient.kt', root), 'utf8');

const bodyOf = (source, signature) => {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const end = source.indexOf('\n  }', start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
};

test('SSE 有代次字段隔离每次 start，杜绝旧 reader 复活', () => {
  assert.ok(stream.includes('@Volatile private var generation: Int = 0'), '要有具名代次字段');
  const start = bodyOf(stream, 'fun start(port: Int)');
  const stop = bodyOf(stream, 'fun stop()');
  assert.ok(start.includes('generation++'), '每次 start 必须递增代次');
  assert.ok(stop.includes('generation++'), '每次 stop 必须递增代次，让在途 reader 立即过期');
});

test('reader 循环与连接都按代次守卫，过期线程不再读也不再 post', () => {
  assert.ok(stream.includes('private fun loop(gen: Int)'), 'loop 要接收并校验代次');
  assert.ok(stream.includes('private fun connectOnce(gen: Int)'), 'connectOnce 要接收并校验代次');
  assert.ok(stream.includes('gen != generation'), '循环判据要含代次比对，不能只看 stopped');
});

test('帧按 SSE id 单调去重，重复投递不再二次 append', () => {
  assert.ok(stream.includes('@Volatile private var lastPostedSeq'), '要有单调帧游标字段');
  const pf = stream.slice(stream.indexOf('private fun postFrame'));
  assert.ok(pf.includes('toLongOrNull'), 'postFrame 要把 id 解析成数字');
  assert.ok(pf.includes('lastPostedSeq'), 'postFrame 要按游标去重');
});
