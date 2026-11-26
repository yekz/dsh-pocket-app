// M-11 / M-12 先红：真实 cordis ctx 对未 inject 的服务抛异常，
// 不是返回 null。本地自写的 serviceOf 没吞异常，代码里的 fallback 全是死代码。
// 这里钉住能力和团队端点取不到服务时仍走各自的兜底与错误码。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createCapabilitiesHandler, NATIVE_CAPABILITIES_PATH } from '../lib/native/capabilities.mjs';
import { readTeamState, setTeamState, enableTeamForSession } from '../lib/native/team.mjs';

/** ctx.get 对所有名字抛 inject 错（宿主没把服务列入 inject 清单）。 */
function throwingGetCtx() {
  return {
    get: (name) => { throw new Error(`cannot get property "${name}" without inject`); },
  };
}

/** cordis 的 Proxy 形态：get 方法可读，但 ctx[name] 属性访问同样抛 inject 错。 */
function throwingProxyCtx() {
  return new Proxy({ get: () => undefined }, {
    get(target, prop) {
      if (prop === 'get') return target.get;
      throw new Error(`cannot get property "${String(prop)}" without inject`);
    },
  });
}

async function post(handler, input) {
  let status = 0;
  let body = '';
  const res = {
    writeHead(s) { status = s; },
    write(chunk) { body += chunk; },
    end(chunk) { if (chunk) body += chunk; },
  };
  const req = {
    url: NATIVE_CAPABILITIES_PATH,
    method: 'POST',
    async *[Symbol.asyncIterator]() { yield JSON.stringify(input); },
  };
  await handler.handleRequest(req, res);
  const dataLine = String(body).split(/\r?\n/).find((line) => line.startsWith('data: '));
  return { status, data: dataLine ? JSON.parse(dataLine.slice(6)) : null };
}

test('capabilities: 服务全未注入时网关不可用回 gateway-unavailable，不漏 inject 异常', async () => {
  const handler = createCapabilitiesHandler(throwingGetCtx());
  const { data } = await post(handler, { action: 'commands.list', sessionId: 's1' });
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'gateway-unavailable', '取不到 typertGateway 必须走编码兜底');
});

test('capabilities: cordis Proxy 属性访问抛错时也回 gateway-unavailable', async () => {
  const handler = createCapabilitiesHandler(throwingProxyCtx());
  const { data } = await post(handler, { action: 'commands.list', sessionId: 's1' });
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'gateway-unavailable');
});

test('team: 服务全未注入时读状态回 unavailable，不抛 inject 异常', async () => {
  assert.deepEqual(
    await readTeamState(throwingGetCtx(), 's1'),
    { available: false, enabled: false },
    '宿主没装团队服务的兜底必须生效',
  );
});

test('team: cordis Proxy 属性访问抛错时写开关回 team-unavailable', async () => {
  await assert.rejects(
    setTeamState(throwingProxyCtx(), 's1', true),
    (err) => err.code === 'team-unavailable',
    '取不到 agentTeams 必须走编码兜底',
  );
});

test('team: 服务全未注入时新会话默认开启静默跳过', async () => {
  assert.deepEqual(
    await enableTeamForSession(throwingGetCtx(), 's1'),
    { available: false, enabled: false },
  );
});
