// ADR-014 · 数值清洗助手单源守卫：finite / nonNegative 的唯一实现在 lib/numeric.mjs，
// lib/native/session-stats.mjs 与 lib/round-summary.mjs 删除本地副本，改 import 共享实现。
// 边界外：round-summary 的 count 是 floor 语义且只此一处，不属于本守卫的清洗助手名单。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
const read = (p) => (existsSync(`${root}/${p}`) ? readFileSync(`${root}/${p}`, 'utf8') : '');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const SHARED = 'lib/numeric.mjs';
// ADR-014 的迁移名单恰好两个消费方；session-stats 只业务调用 nonNegative，
// 故只导入它（finite 由 nonNegative 内部使用），round-summary 两者都用。
const CONSUMERS = [
  { file: 'lib/native/session-stats.mjs', specifier: '../numeric.mjs', helpers: ['nonNegative'] },
  { file: 'lib/round-summary.mjs', specifier: './numeric.mjs', helpers: ['finite', 'nonNegative'] },
];
const HELPERS = ['finite', 'nonNegative'];

// 动态导入让行为用例在共享模块缺席时也报出中文失败信息，而不是抛 ENOENT。
let numericPromise;
async function numeric() {
  assert.ok(existsSync(`${root}/${SHARED}`), `${SHARED} 必须存在（数值清洗单源的唯一实现）`);
  if (!numericPromise) {
    numericPromise = import(new URL('../../lib/numeric.mjs', import.meta.url).href);
  }
  return numericPromise;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const localDef = (name) => new RegExp(`(?:function\\s+${name}\\s*\\(|(?:const|let|var)\\s+${name}\\s*=)`);
const namedExport = (name) => new RegExp(
  `export\\s+(?:async\\s+)?function\\s+${name}\\b|export\\s+(?:const|let|var)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`,
);

test('ADR-014 的共享模块 lib/numeric.mjs 必须存在', () => {
  assert.ok(existsSync(`${root}/${SHARED}`), `${SHARED} 必须存在（数值清洗单源的唯一实现）`);
});

test('lib/numeric.mjs 具名导出 finite', () => {
  assert.match(read(SHARED), namedExport('finite'), `${SHARED} 必须具名导出 finite`);
});

test('lib/numeric.mjs 具名导出 nonNegative', () => {
  assert.match(read(SHARED), namedExport('nonNegative'), `${SHARED} 必须具名导出 nonNegative`);
});

for (const { file, specifier, helpers } of CONSUMERS) {
  for (const name of helpers) {
    test(`${file} 从 ${specifier} 导入 ${name}`, () => {
      const pattern = new RegExp(`\\bimport\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"]${escapeRe(specifier)}['"]`);
      assert.match(read(file), pattern, `${file} 必须 import { ${name} } from '${specifier}'`);
    });
  }
}

for (const { file } of CONSUMERS) {
  for (const name of HELPERS) {
    test(`${file} 不再本地定义 ${name}`, () => {
      assert.doesNotMatch(
        stripComments(read(file)),
        localDef(name),
        `${file} 不得保留本地 ${name} 定义，必须改用 lib/numeric.mjs 的具名导出`,
      );
    });
  }
}

test('lib/round-summary.mjs 仍保留本地 count', () => {
  assert.match(
    read('lib/round-summary.mjs'),
    /function\s+count\s*\(/,
    'count 是 round-summary 专属的 floor 语义，不在 ADR-014 名单，不得随 finite/nonNegative 一起删除',
  );
});

test('lib/round-summary.mjs 的 count 继续用 Math.floor 取整', () => {
  assert.match(read('lib/round-summary.mjs'), /Math\.floor\s*\(/, 'count 必须继续用 Math.floor 取整，语义不得改变');
});

test('finite 把 null 折成 null', async () => {
  const { finite } = await numeric();
  assert.equal(finite(null), null, 'finite(null) 必须返回 null，不能折成 0');
});

test('finite 把 undefined 折成 null', async () => {
  const { finite } = await numeric();
  assert.equal(finite(undefined), null, 'finite(undefined) 必须返回 null，不能折成 0');
});

test('finite 把 NaN 折成 null', async () => {
  const { finite } = await numeric();
  assert.equal(finite(NaN), null, 'finite(NaN) 必须返回 null');
});

test('finite 把 Infinity 折成 null', async () => {
  const { finite } = await numeric();
  assert.equal(finite(Infinity), null, 'finite(Infinity) 必须返回 null');
});

test('finite 把数字字符串转成数字', async () => {
  const { finite } = await numeric();
  assert.equal(finite('42'), 42, "finite('42') 必须返回数字 42");
});

test('finite 保留负数', async () => {
  const { finite } = await numeric();
  assert.equal(finite(-1), -1, 'finite(-1) 必须返回 -1，负数由 nonNegative 负责拦截');
});

test('nonNegative 把负数折成 null', async () => {
  const { nonNegative } = await numeric();
  assert.equal(nonNegative(-1), null, 'nonNegative(-1) 必须返回 null');
});

test('nonNegative 保留 0', async () => {
  const { nonNegative } = await numeric();
  assert.equal(nonNegative(0), 0, 'nonNegative(0) 必须返回 0，0 是测到的真值');
});

test('nonNegative 把数字字符串转成数字', async () => {
  const { nonNegative } = await numeric();
  assert.equal(nonNegative('7'), 7, "nonNegative('7') 必须返回数字 7");
});
