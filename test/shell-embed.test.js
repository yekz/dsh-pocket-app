// 嵌入模式（iframe 池）纯逻辑的验收用例。
// 这块决定「切机器要不要重载」，算错就会当着用户的面白屏，所以单独钉住。

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allowedOriginsOf,
  embedKey,
  embedSrc,
  parseEmbedMessage,
  pickEmbed,
  pickEmbedUrl,
  planEmbeds,
  embedProxySrc,
  proxyEmbedTargets,
} from '../app/src/shell-embed.js';

const srv = (over = {}) => ({
  id: 's1',
  name: 'Mac',
  lanUrl: 'http://192.168.1.5:3081',
  lanPin: '1111',
  wanUrl: '',
  wanPin: '',
  ...over,
});

test('embedKey 优先用 id，没有 id 才退回地址', () => {
  assert.equal(embedKey(srv()), 's1');
  assert.equal(embedKey(srv({ id: '' })), 'http://192.168.1.5:3081');
  assert.equal(embedKey(null), '');
});

test('pickEmbedUrl 内网优先，其次公网，都不通返回 null', () => {
  assert.equal(pickEmbedUrl(srv(), { lanOk: true, wanOk: true }), 'http://192.168.1.5:3081');
  assert.equal(
    pickEmbedUrl(srv({ wanUrl: 'https://x.example.com' }), { lanOk: false, wanOk: true }),
    'https://x.example.com',
  );
  assert.equal(pickEmbedUrl(srv(), { lanOk: false, wanOk: false }), null);
  assert.equal(pickEmbedUrl(srv(), null), null);
});

test('pickEmbed 的密码必须跟着选中的那条线走', () => {
  const both = srv({ wanUrl: 'https://x.example.com', wanPin: '9999' });
  assert.deepEqual(pickEmbed(both, { lanOk: true, wanOk: true }), {
    url: 'http://192.168.1.5:3081',
    pin: '1111',
  });
  // 内网不通时走公网，必须带上公网自己的密码（拿内网密码会停在登录页）
  assert.deepEqual(pickEmbed(both, { lanOk: false, wanOk: true }), {
    url: 'https://x.example.com',
    pin: '9999',
  });
  // 内网通但内网地址空：不能据 lanOk 去配内网密码
  assert.deepEqual(pickEmbed(srv({ lanUrl: '' }), { lanOk: true, wanOk: false }), null);
  assert.equal(pickEmbed(srv(), null), null);
});

test('embedSrc 用 ?token= 换 cookie，且不重复加', () => {
  assert.equal(embedSrc('http://h:3081', '1 2'), 'http://h:3081?token=1%202');
  assert.equal(embedSrc('http://h:3081/', '12'), 'http://h:3081/?token=12');
  assert.equal(embedSrc('http://h:3081/?a=1', '12'), 'http://h:3081/?a=1&token=12');
  assert.equal(embedSrc('http://h:3081/?token=old', 'new'), 'http://h:3081/?token=old');
  assert.equal(embedSrc('', '12'), '');
  assert.equal(embedSrc('http://h:3081', ''), 'http://h:3081');
});

test('planEmbeds 只建缺的，已在池里的不重建', () => {
  const plan = planEmbeds([{ id: 'a', usedAt: 1 }], 'a', 3, [
    { id: 'a', usedAt: 1 },
    { id: 'b', usedAt: 2 },
  ]);
  assert.deepEqual(plan.create, ['b']);
  assert.deepEqual(plan.keep, ['a']);
  assert.deepEqual(plan.destroy, []);
});

test('planEmbeds 超容量时回收最久未用的，但绝不回收当前页', () => {
  const plan = planEmbeds(
    [
      { id: 'a', usedAt: 1 },
      { id: 'b', usedAt: 2 },
      { id: 'c', usedAt: 3 },
    ],
    'c',
    2,
    [
      { id: 'a', usedAt: 1 },
      { id: 'b', usedAt: 2 },
      { id: 'c', usedAt: 3 },
    ],
  );
  assert.deepEqual(plan.destroy, ['a'], '最久未用的 a 先走');
  assert.deepEqual(plan.create, []);

  // 就算 active 是最旧的也不许扔
  const keepActive = planEmbeds(
    [
      { id: 'old', usedAt: 1 },
      { id: 'new', usedAt: 9 },
    ],
    'old',
    1,
    [
      { id: 'old', usedAt: 1 },
      { id: 'new', usedAt: 9 },
    ],
  );
  assert.equal(keepActive.destroy.includes('old'), false);
});

test('planEmbeds 容量至少为 1，脏数据不抛错', () => {
  const plan = planEmbeds(null, null, 0, null);
  assert.deepEqual(plan, { keep: [], create: [], destroy: [] });
  const one = planEmbeds([], null, 0, [{ id: 'x', usedAt: 0 }]);
  assert.deepEqual(one.create, ['x'], '容量 0 按 1 处理：总得有地方显示');
});

test('parseEmbedMessage 只认白名单来源，且类型与字段都要对', () => {
  const ok = parseEmbedMessage(
    { origin: 'http://192.168.1.5:3081', payload: { type: 'pocket-open-session', sessionId: 's-1' } },
    ['http://192.168.1.5:3081'],
  );
  assert.deepEqual(ok, { type: 'open-session', sessionId: 's-1', origin: 'http://192.168.1.5:3081' });

  const badOrigin = parseEmbedMessage(
    { origin: 'https://evil.example', payload: { type: 'pocket-open-session', sessionId: 's-1' } },
    ['http://192.168.1.5:3081'],
  );
  assert.equal(badOrigin, null, '没在白名单里的来源必须拒绝');

  const noAllow = parseEmbedMessage(
    { origin: 'http://192.168.1.5:3081', payload: { type: 'pocket-open-session', sessionId: 's-1' } },
    [],
  );
  assert.equal(noAllow, null, '白名单为空时默认拒绝');

  assert.equal(parseEmbedMessage({ origin: 'http://a', payload: { type: 'pocket-open-session' } }, ['http://a']), null);
  assert.equal(parseEmbedMessage(null, ['http://a']), null);
  assert.equal(parseEmbedMessage({ origin: 'http://a', payload: { type: 'nope' } }, ['http://a']), null);
});

test('parseEmbedMessage 认切机器消息', () => {
  const msg = parseEmbedMessage(
    { origin: 'http://192.168.1.5:3081', payload: { type: 'pocket-switch-machine', machineId: 's2' } },
    ['http://192.168.1.5:3081'],
  );
  assert.deepEqual(msg, {
    type: 'switch-machine',
    machineId: 's2',
    origin: 'http://192.168.1.5:3081',
  });
});

test('allowedOriginsOf 去掉路径、去重、跳过填歪的地址', () => {
  assert.deepEqual(allowedOriginsOf(srv()), ['http://192.168.1.5:3081']);
  assert.deepEqual(
    allowedOriginsOf(srv({ wanUrl: 'https://x.example.com/path', lanUrl: 'http://192.168.1.5:3081/p' })),
    ['http://192.168.1.5:3081', 'https://x.example.com'],
  );
  assert.deepEqual(allowedOriginsOf(srv({ lanUrl: '不是地址', wanUrl: '' })), []);
  assert.deepEqual(allowedOriginsOf(null), []);
});

test('embedProxySrc 只接受合法端口，输出同 site 的 127.0.0.1 地址', () => {
  assert.equal(embedProxySrc(39123), 'http://127.0.0.1:39123/');
  assert.equal(embedProxySrc('39123'), 'http://127.0.0.1:39123/');
  assert.equal(embedProxySrc(0), '', '端口 0 表示还没分配，不能拼出可用地址');
  assert.equal(embedProxySrc(-1), '');
  assert.equal(embedProxySrc(65536), '');
  assert.equal(embedProxySrc('abc'), '');
  assert.equal(embedProxySrc(undefined), '');
});

test('proxyEmbedTargets 只给拿到反代端口的机器建 iframe', () => {
  const targets = proxyEmbedTargets(
    [
      srv({ id: 'a', name: 'A' }),
      srv({ id: 'b', name: 'B', lanUrl: '', wanUrl: 'https://b.example.com' }),
      srv({ id: 'c', name: 'C' }),
    ],
    { a: 39001, b: 0 },
  );
  assert.deepEqual(targets.map((t) => t.id), ['a'], '没有内网 http 线路 / 没有端口的不进池');
  assert.equal(targets[0].src, 'http://127.0.0.1:39001/');
  assert.equal(targets[0].port, 39001);
  assert.deepEqual(proxyEmbedTargets(null, { a: 1 }), []);
});

test('allowedOriginsOf 额外放行反代来源，且去重', () => {
  assert.deepEqual(allowedOriginsOf(srv(), 'http://127.0.0.1:39001'), [
    'http://127.0.0.1:39001',
    'http://192.168.1.5:3081',
  ]);
  assert.deepEqual(allowedOriginsOf(srv(), 'http://127.0.0.1:39001', 'http://127.0.0.1:39001'), [
    'http://127.0.0.1:39001',
    'http://192.168.1.5:3081',
  ]);
  assert.deepEqual(allowedOriginsOf(srv({ lanUrl: '不是地址' }), '不是来源'), []);
});
