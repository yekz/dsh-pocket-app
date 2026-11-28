// ADR-011 / ADR-012 · 服务解析单源守卫：宿主服务解析只在 lib/native/service.mjs 的 serviceOf 实现。
// 它吞掉 ctx.get(name) 与 ctx[name] 两道 inject 异常，取不到回 null，由调用方降级。
// 六个端点（live / archive / sessions / index / web-rpc / native-new-session）必须复用这一份，
// 不得各写无保护版本。
// 边界外：native/service.mjs 的 gatewayOf 里取 connection 的 try/catch 属另一语义，
// 本守卫只数 serviceOf 函数体里的两处保护。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
// 共享模块缺席时读成空串，让每条断言给出中文失败信息，而不是抛 ENOENT。
const read = (p) => (existsSync(`${root}/${p}`) ? readFileSync(`${root}/${p}`, 'utf8') : '');

const SHARED = 'lib/native/service.mjs';
const CONSUMERS = [
  'lib/live.mjs',
  'lib/archive.mjs',
  'lib/sessions.mjs',
  'lib/index.js',
  'lib/web-rpc.js',
  'lib/native-new-session.mjs',
];
// lib/ 下的端点从 './native/service.mjs' 导入；lib/native/ 下的从 './service.mjs' 导入。
// CONSUMERS 全在 lib 根层，共享模块位于 lib/native/service.mjs，正确路径只有一条。
const SHARED_IMPORT_PATHS = ['./native/service.mjs'];
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 全局正则：一次数出同一文件里所有内联 svc，index.js 有两处也要报全。
const INLINE_SVC = /\b(?:const|let|var)\s+svc\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>/g;

// 动态导入让行为测试在结构守卫红态下也能逐条执行。
let servicePromise;
function serviceModule() {
  if (!servicePromise) {
    servicePromise = import(new URL('../../lib/native/service.mjs', import.meta.url).href);
  }
  return servicePromise;
}

/** cordis ctx 形态：get 抛 inject 错，未列入 inject 清单的属性访问也抛。 */
function throwingCtx() {
  return new Proxy({
    get: (name) => { throw new Error(`cannot get property "${name}" without inject`); },
    webServer: undefined,
  }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      throw new Error(`cannot get property "${String(prop)}" without inject`);
    },
  });
}

/** 只去掉注释，保留代码里的花括号结构，便于按花括号配提取函数体。 */
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/** 取 export function <name>(...) 的花括号函数体；取不到返回空串。 */
function exportedFunctionBody(src, name) {
  const def = new RegExp(`\\b(?:export\\s+)?function\\s+${name}\\s*\\([^)]*\\)\\s*\\{`);
  const clean = stripComments(src);
  const m = def.exec(clean);
  if (!m) return '';
  const start = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = start; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '{') depth += 1;
    else if (ch === '}' && --depth === 0) return clean.slice(start + 1, i);
  }
  return '';
}

/** 取函数体里每个 try { ... } 的受保护代码；花括号配对，不靠非贪婪正则猜边界。 */
function tryBodies(body) {
  const out = [];
  const re = /\btry\s*\{/g;
  let m;
  while ((m = re.exec(body))) {
    const start = m.index + m[0].length - 1;
    let depth = 0;
    let end = start;
    for (; end < body.length; end += 1) {
      if (body[end] === '{') depth += 1;
      else if (body[end] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (end >= body.length) return out;
    out.push(body.slice(start + 1, end));
    re.lastIndex = end + 1;
  }
  return out;
}

test('共享 serviceOf 函数体恰好有两处 try 和两处 catch', () => {
  const body = exportedFunctionBody(read(SHARED), 'serviceOf');
  assert.ok(body, `${SHARED} 必须有可检查的 export function serviceOf 函数体`);
  const clean = stripComments(body);
  assert.equal((clean.match(/\btry\s*\{/g) ?? []).length, 2, 'serviceOf 必须恰好两处 try：一处包 ctx.get，一处包属性访问');
  assert.equal(
    (clean.match(/\bcatch\s*(?:\([^)]*\))?\s*\{/g) ?? []).length,
    2,
    'serviceOf 必须恰好两处 catch：两道 inject 异常都要吞掉',
  );
});

test('共享 serviceOf 的两处 try 分别保护 ctx.get 与 ctx[name]', () => {
  const bodies = tryBodies(stripComments(exportedFunctionBody(read(SHARED), 'serviceOf')));
  assert.equal(bodies.length, 2, 'serviceOf 必须有两段受 try 保护的代码');
  assert.match(bodies[0], /\bctx\.get\s*\(/, '第一处 try 必须包住 ctx.get(name)');
  const propertyAccess = /ctx\s*\?\.\s*\[\s*name\s*\]|ctx\s*\[\s*name\s*\]/;
  assert.match(bodies[1], propertyAccess, '第二处 try 必须包住 ctx[name] 属性访问');
});

for (const file of CONSUMERS) {
  test(`${file} 从共享模块导入 serviceOf`, () => {
    const src = read(file);
    const imported = SHARED_IMPORT_PATHS.some((p) => new RegExp(
      `^import\\s*\\{[^}]*\\bserviceOf\\b[^}]*\\}\\s*from\\s*['"]${escapeRegExp(p)}['"]`, 'm',
    ).test(src));
    assert.ok(
      imported,
      `${file} 必须 import { serviceOf } from './native/service.mjs'（lib 根层消费方），引号风格不限`,
    );
  });
}

for (const file of CONSUMERS) {
  test(`${file} 不再本地定义 function serviceOf`, () => {
    assert.doesNotMatch(
      read(file),
      /\bfunction\s+serviceOf\s*\(/,
      `${file} 不得保留本地 function serviceOf，必须 import 共享实现`,
    );
  });
}

for (const file of CONSUMERS) {
  test(`${file} 不再内联 const svc = (name) => 解析`, () => {
    const hits = read(file).match(INLINE_SVC) ?? [];
    assert.equal(
      hits.length,
      0,
      `${file} 不得内联 const svc = (name) => {...}（查到 ${hits.length} 处），允许 const svc = serviceOf(ctx)`,
    );
  });
}

test('lib/native-new-session.mjs 不再裸 ctx.get(sessionController)，改用 serviceOf(ctx)', () => {
  const src = read('lib/native-new-session.mjs');
  const bareGet = /\bctx\s*\?\.\s*get\s*\(\s*['"]sessionController['"]\s*\)|\bctx\.get\s*\(\s*['"]sessionController['"]\s*\)/.test(src);
  assert.equal(
    bareGet,
    false,
    'native-new-session 不得裸调 ctx.get(sessionController)，cordis 未 inject 时会抛异常',
  );
  const viaServiceOf = /\bserviceOf\s*\(\s*ctx\s*\)\s*\(\s*['"]sessionController['"]\s*\)/.test(src)
    || (/\bconst\s+svc\s*=\s*serviceOf\s*\(\s*ctx\s*\)/.test(src)
      && /\bsvc\s*\(\s*['"]sessionController['"]\s*\)/.test(src));
  assert.ok(viaServiceOf, 'native-new-session 必须通过 serviceOf(ctx) 解析 sessionController');
});

test('ctx.get 抛 inject 异常时共享 serviceOf 回 null 而不抛', async () => {
  const { serviceOf } = await serviceModule();
  const ctx = { get: (name) => { throw new Error(`cannot get property "${name}" without inject`); } };
  assert.equal(serviceOf(ctx)('someService'), null, 'get 抛错后必须回 null，不能漏 inject 异常');
});

test('Proxy ctx[name] 抛 inject 异常时共享 serviceOf 回 null 而不抛', async () => {
  const { serviceOf } = await serviceModule();
  const ctx = new Proxy({ get: () => undefined }, {
    get(target, prop) {
      if (prop === 'get') return target.get;
      throw new Error(`cannot get property "${String(prop)}" without inject`);
    },
  });
  assert.equal(serviceOf(ctx)('someService'), null, '属性访问抛错后必须回 null，不能漏 inject 异常');
});

test('正常 ctx 下共享 serviceOf 返回注入的服务', async () => {
  const { serviceOf } = await serviceModule();
  const ctx = { get: (name) => ({ name }) };
  assert.deepEqual(serviceOf(ctx)('someService'), { name: 'someService' }, '正常解析结果必须与原实现等价');
});

test('throwing ctx 下 hostArtifactsSource 走空兜底，不漏 inject 异常', async () => {
  const { hostArtifactsSource } = await import(new URL('../../lib/index.js', import.meta.url).href);
  const source = hostArtifactsSource(throwingCtx());
  assert.equal(
    await source.resolveCurrentSession(),
    '',
    '取不到 sessionController 时必须回空会话 id，不能让 inject 异常冒泡',
  );
  assert.equal(
    await source.loadChangesSummary('s1', 1),
    null,
    '取不到 workspaceChanges 时必须回 null，不能让 inject 异常冒泡',
  );
});

test('throwing ctx 下原生建会话回 controller-unavailable，不漏 inject 异常', async () => {
  const { createNewSessionHandler, NEW_SESSION_PATH } = await import(
    new URL('../../lib/native-new-session.mjs', import.meta.url).href
  );
  let status = 0;
  let body = '';
  const res = {
    writeHead(s) { status = s; },
    end(chunk) { body += String(chunk ?? ''); },
  };
  const req = {
    url: NEW_SESSION_PATH,
    method: 'POST',
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ workspaceId: 'ws-1' })); },
  };
  await createNewSessionHandler({ ctx: throwingCtx() }).handleRequest(req, res);
  assert.equal(status, 503, '取不到 sessionController 必须回 503，不能让 inject 异常冒泡');
  assert.deepEqual(
    JSON.parse(body),
    { ok: false, error: 'controller-unavailable' },
    '必须走既有编码兜底，不冒充建会话成功',
  );
});

/** 桌面探测段落：const isDesktop 定义前后，含服务解析与 Electron 特征判断。 */
function desktopProbeBlock(src) {
  const marker = src.indexOf('const isDesktop');
  assert.ok(marker >= 0, 'lib/index.js 必须有 const isDesktop 桌面探测段落');
  const end = src.indexOf('if (isDesktop)', marker);
  assert.ok(end > marker, 'lib/index.js 桌面探测段落必须以 if (isDesktop) 收口');
  return src.slice(Math.max(0, marker - 700), end);
}

/** 裸调 ctx.get?.('name')，容忍引号与空格；同时覆盖 ctx.get('name') 形态。 */
const bareGetOf = (name) => new RegExp(
  `\\bctx\\s*\\??\\.\\s*get\\s*(?:\\?\\.)?\\s*\\(\\s*['"]${name}['"]\\s*\\)`
);

test('lib/index.js 桌面探测不裸调 ctx.get 取服务', () => {
  const src = stripComments(read('lib/index.js'));
  assert.ok(src, '必须能读到 lib/index.js 源码');
  for (const name of ['desktopProfiles', 'desktopPnpm']) {
    assert.equal(
      bareGetOf(name).test(src),
      false,
      `lib/index.js 不得裸调 ctx.get?.('${name}')：cordis 未 inject 时会抛异常`,
    );
  }
  assert.match(
    desktopProbeBlock(src),
    /\bserviceOf\s*\(\s*ctx\s*\)/,
    '桌面探测段落必须通过 serviceOf(ctx) 解析 desktopProfiles / desktopPnpm',
  );
});

test('serviceOf 取不到服务返回 null 而不是 undefined', async () => {
  const { serviceOf } = await serviceModule();
  assert.equal(
    serviceOf({})('desktopProfiles'),
    null,
    '空 ctx 取不到 desktopProfiles 必须回 null，不能回 undefined',
  );
});

test('桌面探测判据用 !== null 而不是 !== undefined', () => {
  const probe = desktopProbeBlock(stripComments(read('lib/index.js')));
  const offsets = ['desktopProfiles', 'desktopPnpm'].map((n) => probe.indexOf(n)).filter((i) => i >= 0);
  assert.ok(offsets.length > 0, '桌面探测段落必须出现 desktopProfiles 或 desktopPnpm');
  const criterion = probe.slice(Math.min(...offsets));
  assert.match(criterion, /!==\s*null/, '桌面探测服务判据必须用 !== null：serviceOf 取不到回 null');
  assert.doesNotMatch(criterion, /!==\s*undefined/, '桌面探测服务判据不得沿用 !== undefined');
});
