// L-4 先红：capabilities 端点用 raw += chunk，每个 Buffer 各自解码。
// UTF-8 多字节字符被 TCP 拆到两个 chunk 时会各自变成 U+FFFD，
// 中文命令 / 提问参数传到宿主就被改坏。这里钉住要按字节累积后一次性解码。

import test from 'node:test';
import assert from 'node:assert/strict';

import { NATIVE_CAPABILITIES_PATH, createCapabilitiesHandler } from '../lib/native/capabilities.mjs';

function readRes() {
  let body = '';
  let status = 0;
  return {
    writeHead(s) { status = s; },
    write(c) { body += c; },
    end(c) { if (c) body += c; },
    result() { return { status, body }; },
  };
}

function resultOf(body) {
  const line = String(body).split(/\r?\n/).find((l) => l.startsWith('data: '));
  return line ? JSON.parse(line.slice(6)) : null;
}

/** 把 body 在第一个汉字中间切开，制造跨 chunk 的多字节字符。 */
function splitAtChineseChar(body, character) {
  const marker = Buffer.from(character, 'utf8');
  const at = body.indexOf(marker);
  assert.ok(at >= 0, '夹具里必须有汉字');
  const cut = at + 1; // 三字节汉字的首字节留在上一片，后两字节落到下一片
  return [body.subarray(0, cut), body.subarray(cut)];
}

function handlerCapturing(captured) {
  const gateway = {
    invoke: async (request) => {
      captured.push(request);
      return { result: { ok: true, value: {} } };
    },
  };
  return createCapabilitiesHandler({ get: (name) => (name === 'typertGateway' ? gateway : null) });
}

const LINE = '切换模型';

test('单 chunk 中文参数原样交给宿主（对照组）', async () => {
  const captured = [];
  const handler = handlerCapturing(captured);
  const res = readRes();
  const req = {
    url: NATIVE_CAPABILITIES_PATH,
    method: 'POST',
    async *[Symbol.asyncIterator]() {
      yield JSON.stringify({ action: 'commands.execute', sessionId: 's1', line: LINE });
    },
  };
  await handler.handleRequest(req, res);
  const { status, body } = res.result();
  assert.equal(status, 200);
  assert.equal(resultOf(body).ok, true);
  assert.equal(captured[0].args.line, LINE);
});

test('汉字被拆到两个 chunk 时仍原样交给宿主，不出现 U+FFFD', async () => {
  const captured = [];
  const handler = handlerCapturing(captured);
  const body = Buffer.from(JSON.stringify({ action: 'commands.execute', sessionId: 's1', line: LINE }), 'utf8');
  const chunks = splitAtChineseChar(body, LINE[0]);
  const res = readRes();
  const req = {
    url: NATIVE_CAPABILITIES_PATH,
    method: 'POST',
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
  await handler.handleRequest(req, res);
  const { status, body: out } = res.result();
  assert.equal(status, 200, '乱码不该把合法 action 打成 invalid-input');
  assert.equal(resultOf(out).ok, true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].args.line, LINE, '跨分片汉字必须原样传给宿主，不能变成 U+FFFD');
  assert.ok(!captured[0].args.line.includes('\uFFFD'));
});
