// 原生 SSE / 回环中继四项审计修复的源码守卫（H-18 ~ H-21）。
// 本仓没有 JVM，行为靠源码结构钉住：每个用例只锁一个失败模式。
// H-18: B 槽导航误关 A 槽连接；H-19: 旧机器 seq 游标跨重启；
// H-20: 服务端 seq 归零后新帧被去重丢弃；H-21: 干净 EOF 触发空转重连。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const relay = () => read('app/src-tauri/android/native/LineRelay.kt');
const stream = () => read('app/src-tauri/android/native/NativeStreamClient.kt');

/** 取一个两格缩进的 Kotlin 成员函数体，避免断言串到下一个函数。 */
const bodyOf = (source, signature) => {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const end = source.indexOf('\n  }', start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
};

test('H-18 B 槽导航只断拥有该连接的中继，不误关 A 槽 SSE 与上游', () => {
  const src = relay();
  const flush = bodyOf(src, 'fun maybeFlushDropAfterNav(');
  assert.ok(flush, '要有 maybeFlushDropAfterNav 入口');
  assert.match(flush, /dropAfterNavOnOwner\(currentClient\)/,
    '断连要收敛到单一 owning 实例');
  assert.doesNotMatch(flush, /defaultInstance\.dropConnectionsExcept\(/,
    '不许对默认 A 实例无条件断连：B 槽导航会关掉 A 槽全部 SSE/WS/上游');
  assert.doesNotMatch(flush, /instances\.values\.forEach/,
    '不许遍历所有实例断连：会误关其它槽位的连接');

  const owner = bodyOf(src, 'private fun dropAfterNavOnOwner(');
  assert.ok(owner, '要有按归属选实例的入口');
  assert.match(owner, /owns\(currentClient\)/, '选实例要按 currentClient 的归属判定');
  assert.match(owner, /dropConnectionsExcept\(currentClient\)/, '在 owning 实例上排除当前导航连接');
  assert.match(src, /fun owns\(client: java\.net\.Socket\): Boolean/,
    'RelayInstance 要能判断一条页面连接是否属于自己');
});

test('H-19 stop 与换端口都清续传游标，旧机器的 seq 不带到下一台', () => {
  const src = stream();
  const stop = bodyOf(src, 'fun stop()');
  assert.match(stop, /lastEventId\s*=\s*null/,
    '停止时清游标：机器重启后 seq 从 1 数，旧游标会跳掉全部回放帧');
  const start = bodyOf(src, 'fun start(port: Int)');
  assert.match(start, /this\.port\s*!=\s*port[\s\S]{0,160}lastEventId\s*=\s*null/,
    '端口变化（换机器/换槽位）也要清游标');
  assert.match(src, /setRequestProperty\("Last-Event-ID"/, '同一台重连仍要带游标续传');
});

test('H-20 服务端 seq 换代后清掉去重水位，重启新帧不再被当重复丢掉', () => {
  const src = stream();
  const loop = bodyOf(src, 'private fun loop(gen: Int)');
  assert.match(loop, /lastPostedSeq\s*=\s*0L/,
    '干净 EOF 后重连要清掉去重水位，否则 seq 从 1 数时新帧全被丢');
  const once = src.slice(src.indexOf('private fun connectOnce('), src.indexOf('private fun postState('));
  assert.match(once, /sentCursor/, '连接时要记下本次发出的续传游标');
  assert.match(once, /seq\s*<=\s*sentCursor/, '帧号不大于游标说明服务端换了代次');
  assert.match(once, /lastPostedSeq\s*=\s*0L/, '换代时立刻清掉去重水位');
});

test('H-21 正常 EOF 也后台等待再重连，connect→EOF 不许空转', () => {
  const src = stream();
  const loop = bodyOf(src, 'private fun loop(gen: Int)');
  const happy = loop.slice(loop.indexOf('try {'), loop.indexOf('} catch'));
  assert.ok(happy, 'loop 要有 try 正常出口');
  assert.match(happy, /Thread\.sleep\(RECONNECT_DELAY_MS\)/,
    '正常 EOF 返回后也要 sleep，否则连上即关会无延迟空转');
  assert.match(src, /RECONNECT_DELAY_MS\s*=\s*\d+L/, '要有具名的重连延迟常量');
});
