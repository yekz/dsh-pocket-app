// ADR-011 · 服务解析单源守卫：宿主服务解析只在 lib/native/service.mjs 的 serviceOf 实现。
// 它吞掉 ctx.get(name) 与 ctx[name] 两道 inject 异常，取不到回 null，由调用方降级。
// lib 根层的 live / archive / sessions 三个端点必须复用这一份，不得各写无保护版本。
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
const CONSUMERS = ['lib/live.mjs', 'lib/archive.mjs', 'lib/sessions.mjs'];

// 动态导入让行为测试在结构守卫红态下也能逐条执行。
let servicePromise;
function serviceModule() {
  if (!servicePromise) {
    servicePromise = import(new URL('../../lib/native/service.mjs', import.meta.url).href);
  }
  return servicePromise;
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
  test(`${file} 从 ./native/service.mjs 导入 serviceOf`, () => {
    assert.match(
      read(file),
      /^import\s*\{[^}]*\bserviceOf\b[^}]*\}\s*from\s*['"]\.\/native\/service\.mjs['"]/m,
      `${file} 必须 import { serviceOf } from './native/service.mjs'，引号风格不限`,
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
    assert.doesNotMatch(
      read(file),
      /\b(?:const|let|var)\s+svc\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>/,
      `${file} 不得内联 const svc = (name) => {...}，允许 const svc = serviceOf(ctx)`,
    );
  });
}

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
