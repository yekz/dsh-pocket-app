// 断线 / 重启恢复（issue：关掉或重启 dsh web 后 pocket 静默死亡）：
// 代理跑在 dsh web 进程内，关/重启 dsh web 时代理一起死 → 页面里的 WS/SSE 全断；
// 重启后 sessionKey / launchToken 都变，旧 cookie 全失效，SPA 的 /api 与 WS 401 原样透传，
// 页面停在全 401 僵死，既不自恢复也没提示。
//
// 修法：代理暴露一个免鉴权的本地短路端点 /__dsh-pocket/health，回当前进程 epoch；
// 注入到页面的脚本每 ~5s 探一次：
//   - 探不到 → 顶部横幅「DSH 已断开或正在重启…」（持续离线提示重新扫码）
//   - epoch 与页面注入时不同 → location.reload()（落到密码页重新认证）
//   - epoch 相同 → 隐藏横幅
//
// 这里守三层：① shouldReload 纯判定；② 脚本在 node:vm 模拟浏览器里的行为；
// ③ 代理集成（health 免鉴权 / 不转发上游 / 注入 / epoch 变则整体 ETag 变）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { runInNewContext } from 'node:vm';

import {
  HEALTH_PATH,
  RECOVERY_MARK,
  shouldReload,
  recoveryScript,
} from '../lib/recovery.mjs';

// ---------------------------------------------------------------------------
// ① 纯判定
// ---------------------------------------------------------------------------

test('shouldReload：两边 epoch 都非空且不等才重载', () => {
  assert.equal(shouldReload('a', 'a'), false, '同一进程不重载');
  assert.equal(shouldReload('a', 'b'), true, '进程换了要重载');
  assert.equal(shouldReload('', 'b'), false, '页面没带 epoch 不重载（避免误判）');
  assert.equal(shouldReload('a', ''), false, '服务端没带 epoch 不重载（CLI/老版本兼容）');
  assert.equal(shouldReload('', ''), false, '都为空不重载');
  assert.equal(shouldReload(null, undefined), false, 'null/undefined 不重载');
});

// ---------------------------------------------------------------------------
// ② 脚本本体 + vm 行为
// ---------------------------------------------------------------------------

function scriptBody(epoch) {
  const html = recoveryScript(epoch);
  assert.match(html, /<script[^>]*>[\s\S]*<\/script>/, '产出完整 script 标签');
  return html.match(/<script[^>]*>([\s\S]*)<\/script>/)[1];
}

test('recoveryScript：带判重标记、HEALTH_PATH 与当前 epoch', () => {
  const html = recoveryScript('epoch-ABC');
  assert.ok(html.includes(RECOVERY_MARK), '带注入判重标记');
  assert.ok(html.includes(HEALTH_PATH), '内嵌 health 端点路径');
  assert.ok(html.includes('epoch-ABC'), '内嵌当前进程 epoch');
  assert.ok(html.includes('__dshPocketRecovery'), '幂等 guard');
});

/** 在 vm 里执行注入脚本，返回可观测句柄。
 *  responses: 每次 fetch 依次消费的响应（{ok, body} 或 'fail'）；
 *  用 setImmediate 冲刷 Node 微任务队列后再断言。 */
async function runRecovery(epoch, { responses = [], dateNow = 100000 } = {}) {
  const js = scriptBody(epoch);
  const fetched = [];
  const banner = {
    id: '', textContent: '',
    style: { display: 'none', cssText: '' },
    setAttribute(k, v) { this[k] = v; },
  };
  let created = false;
  const document = {
    hidden: false,
    getElementById: (id) => (created ? banner : null),
    createElement: () => { created = true; return banner; },
    body: { appendChild() {} },
    documentElement: { appendChild() {} },
    addEventListener() {},
  };
  let reloads = 0;
  const location = { reload() { reloads++; } };
  let tickFn = null;
  /** 脚本必须向共用调度器注册（lib/poller.mjs），而不是自己起 setInterval。 */
  const scheduled = [];
  const self = {
    __dshPocketPoll: (ms, fn) => {
      scheduled.push(ms);
      tickFn = fn;
      return () => { tickFn = null; };
    },
  };
  const queue = responses.slice();
  const fetchImpl = (url) => {
    fetched.push(url);
    const r = queue.shift();
    if (r === 'fail') return Promise.reject(new Error('offline'));
    const body = r?.body ?? { ok: true, epoch };
    return Promise.resolve({ ok: r?.ok ?? true, json: () => Promise.resolve(body) });
  };
  const ctx = {
    self, document, location,
    fetch: fetchImpl,
    setInterval: (fn) => { tickFn = fn; return 1; },
    clearInterval() {},
    Date: { now: () => dateNow },
    console,
  };
  runInNewContext(js, ctx);
  const flush = () => new Promise((r) => setImmediate(r));
  await flush();
  return {
    ctx, fetched, banner, scheduled,
    reloads: () => reloads,
    tick: async (next) => { if (next !== undefined) queue.push(next); tickFn?.(); await flush(); },
  };
}

test('recovery 脚本：启动即探一次 health（同域相对路径）', async () => {
  const r = await runRecovery('e1');
  assert.equal(r.fetched.length, 1, '启动探一次');
  assert.match(r.fetched[0], new RegExp(`^${HEALTH_PATH.replace('/', '\\/')}\\?_=`), '带 cache-buster');
});

test('recovery 脚本：epoch 相同 → 不重载、横幅隐藏', async () => {
  const r = await runRecovery('e1', { responses: [{ ok: true, body: { ok: true, epoch: 'e1' } }] });
  assert.equal(r.reloads(), 0, '同进程不重载');
  assert.equal(r.banner.style.display, 'none', '横幅不显示');
});

test('recovery 脚本：epoch 变了 → location.reload()（落到密码页重新认证）', async () => {
  const r = await runRecovery('e1', { responses: [{ ok: true, body: { ok: true, epoch: 'e2' } }] });
  assert.equal(r.reloads(), 1, '进程换了自动重载');
});

test('recovery 脚本：探不到（代理随 dsh web 一起死）→ 显示断开横幅', async () => {
  const r = await runRecovery('e1', { responses: ['fail'], dateNow: 100000 });
  assert.equal(r.reloads(), 0, '断开期间不重载（重载只会拿到连接错误）');
  assert.equal(r.banner.style.display, 'block', '横幅可见');
  assert.match(r.banner.textContent, /断开|重启/, '提示已断开/正在重启');
});

test('recovery 脚本：持续离线超过 15s → 提示重新扫码', async () => {
  const r = await runRecovery('e1', { responses: ['fail'], dateNow: 100000 });
  // 第二次 tick 时把「当前时间」推过 15s：脚本用 Date.now() 判定持续时长
  r.ctx.Date.now = () => 100000 + 16000;
  await r.tick('fail');
  assert.match(r.banner.textContent, /重新扫码/, '长时间连不上要给出可操作提示');
});

test('recovery 脚本：恢复后横幅自动隐藏', async () => {
  const r = await runRecovery('e1', { responses: ['fail'], dateNow: 100000 });
  assert.equal(r.banner.style.display, 'block');
  await r.tick({ ok: true, body: { ok: true, epoch: 'e1' } });
  assert.equal(r.banner.style.display, 'none', '连回来后横幅消失');
  assert.equal(r.reloads(), 0);
});

// ---------------------------------------------------------------------------
// ③ 代理集成
// ---------------------------------------------------------------------------

/** 假上游：带 ETag 的 HTML，用于整体 ETag / 304 验证；记录命中次数。 */
async function fakeUpstream() {
  const hits = { n: 0 };
  const server = createServer((_req, res) => {
    hits.n++;
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      etag: '"up-v1"',
    });
    res.end('<!doctype html><html><head><title>dsh</title></head><body>x</body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, hits, close: () => new Promise((r) => server.close(r)) };
}

const startProxy = async (up, extra = {}) => {
  const { createPocketProxy, DEFAULT_INJECT } = await import('../lib/proxy.mjs');
  return createPocketProxy({
    port: 0,
    host: '127.0.0.1',
    upstream: { host: '127.0.0.1', port: up.port },
    injectHtml: DEFAULT_INJECT,
    ...extra,
  });
};

test('代理：health 端点免鉴权（旧 cookie 失效页也能探到）、不转发上游', async () => {
  const up = await fakeUpstream();
  const proxy = await startProxy(up, {
    processEpoch: 'epoch-A',
    // 故意开认证且不带任何 cookie / token：health 必须在 auth 之前短路
    auth: { getToken: () => '12345678', isProtected: () => true, sessionKey: 'sk-test' },
  });
  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}${HEALTH_PATH}`);
    assert.equal(res.status, 200, '不被 401 拦下');
    assert.deepEqual(await res.json(), { ok: true, epoch: 'epoch-A' });
    assert.equal(up.hits.n, 0, 'health 是本地短路，不进上游');
    assert.match(res.headers.get('cache-control') ?? '', /no-store/, '不做缓存');
  } finally {
    await proxy.close();
    await up.close();
  }
});

test('代理：恢复脚本注入 HTML，且带上当前进程 epoch', async () => {
  const up = await fakeUpstream();
  const proxy = await startProxy(up, { processEpoch: 'epoch-A' });
  try {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/`, { headers: { Accept: 'text/html' } });
    const html = await res.text();
    assert.match(html, /data-dsh-pocket-recovery="1"/, '恢复脚本已注入');
    assert.match(html, /data-dsh-pocket-polyfill="1"/, 'polyfill 仍在');
    assert.match(html, /epoch-A/, '页面拿到了当前 epoch');
  } finally {
    await proxy.close();
    await up.close();
  }
});

test('代理：进程 epoch 变了 → 整体 ETag 变，旧标签不再命中 304', async () => {
  const up = await fakeUpstream();
  const p1 = await startProxy(up, { processEpoch: 'epoch-A' });
  let etag;
  try {
    const res = await fetch(`http://127.0.0.1:${p1.port}/`, { headers: { Accept: 'text/html' } });
    etag = res.headers.get('etag');
    assert.ok(etag, '首次响应就要有整体 ETag');
  } finally {
    await p1.close();
  }
  const p2 = await startProxy(up, { processEpoch: 'epoch-B' });
  try {
    const res2 = await fetch(`http://127.0.0.1:${p2.port}/`, {
      headers: { Accept: 'text/html', 'If-None-Match': etag },
    });
    assert.equal(res2.status, 200, '重启后不能复用旧页（否则 reload 拿到 304 老脚本）');
    assert.notEqual(res2.headers.get('etag'), etag, 'epoch 变了整体标签必须变');
  } finally {
    await p2.close();
    await up.close();
  }
});
