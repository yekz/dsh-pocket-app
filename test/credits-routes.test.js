// 合并后的关键词 / 主题路由：GET 读权威副本、POST 覆盖写、坏输入拒绝。
// 直接给 mountCreditsRoutes() 一个假 ctx 拿路由处理器，走真实 HTTP 语义（req 流 + res 写头）。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';

import { CREDITS_KEYWORDS_PATH, CREDITS_THEME_PATH, mountCreditsRoutes } from '../lib/credits-routes.mjs';
import { KEYWORDS_REL } from '../lib/native/capabilities.mjs';

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'pocket-keywords-'));
process.on('exit', () => rmSync(process.env.DSH_HOME, { recursive: true, force: true }));

/** 捕获 webServer 注册的路由，返回 (path, method, body) => {status, json} 的调用器。 */
function routesFromHost() {
  const routes = new Map();
  const ctx = {
    logger: { info() {}, warn() {} },
    webServer: {
      register(route) {
        routes.set(route.path, route.handler);
        return () => {};
      },
    },
  };
  const dispose = mountCreditsRoutes(ctx, { log() {}, warn() {} });
  process.on('exit', () => dispose?.());
  return async (path, method, body) => {
    const handler = routes.get(path);
    if (!handler) throw new Error(`route not registered: ${path}`);
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
    req.method = method;
    let status = 0;
    let text = '';
    await new Promise((resolve) => {
      handler(req, {
        writeHead(code) { status = code; },
        end(payload) { text = payload; resolve(); },
      });
    });
    return { status, json: text ? JSON.parse(text) : null };
  };
}

const call = routesFromHost();

test('路由路径属于 dsh-pocket，不再指向旧插件命名空间', () => {
  assert.equal(CREDITS_KEYWORDS_PATH, '/plugins/dsh-pocket/keywords');
  assert.equal(CREDITS_THEME_PATH, '/plugins/dsh-pocket/theme');
});

test('没配置过时 GET 返回 404，客户端据此退回本机缓存', async () => {
  const result = await call(CREDITS_KEYWORDS_PATH, 'GET');
  assert.equal(result.status, 404);
});

test('POST 收四组开关+词表，多余组与字段被丢掉', async () => {
  const result = await call(CREDITS_KEYWORDS_PATH, 'POST', JSON.stringify({
    groups: [
      { on: true, words: 'V4.1', junk: 'x' },
      { on: false, words: 'free, 免费' },
      { words: 'flash' },
      { on: true, words: 'Claude' },
      { on: true, words: 'should disappear' },
    ],
  }));
  assert.equal(result.status, 200);
  assert.equal(result.json.ok, true);
  assert.deepEqual(result.json.groups.map((group) => group.words), ['V4.1', 'free, 免费', 'flash', 'Claude']);
  assert.equal(result.json.groups[1].on, false);
});

test('写盘后再 GET 拿到同一份（跨 origin 共享的就是这个文件）', async () => {
  const result = await call(CREDITS_KEYWORDS_PATH, 'GET');
  assert.equal(result.status, 200);
  assert.deepEqual(result.json.groups.map((group) => group.words), ['V4.1', 'free, 免费', 'flash', 'Claude']);
  const file = join(process.env.DSH_HOME, KEYWORDS_REL);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).groups, result.json.groups);
});

test('坏输入不覆盖已有配置', async () => {
  const missing = await call(CREDITS_KEYWORDS_PATH, 'POST', JSON.stringify({ nope: true }));
  assert.equal(missing.status, 400);
  const broken = await call(CREDITS_KEYWORDS_PATH, 'POST', '{ not json');
  assert.equal(broken.status, 400);
  const result = await call(CREDITS_KEYWORDS_PATH, 'GET');
  assert.deepEqual(result.json.groups.map((group) => group.words), ['V4.1', 'free, 免费', 'flash', 'Claude']);
});

test('其它方法 405', async () => {
  const result = await call(CREDITS_KEYWORDS_PATH, 'PUT');
  assert.equal(result.status, 405);
});

test('主题路由只读，返回补丁状态而不是报错', async () => {
  const result = await call(CREDITS_THEME_PATH, 'GET');
  assert.equal(result.status, 200);
  assert.equal(result.json.package, 'dsh-claude-style');
  assert.ok(result.json.now, '状态里带 now 段');
});
