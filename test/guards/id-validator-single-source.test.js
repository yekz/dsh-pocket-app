// ADR-010 · ID 校验单源守卫：合法性校验只在 lib/id-validator.mjs 的 isValidId 实现，
// archive.mjs 与 native-new-session.mjs 的三个具名导出保留为薄包装，调用点与老守卫零改动。
// 边界外：lib/native/cancel.mjs 等其它校验不属于本 ADR，本守卫不检查它们。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
// 共享模块尚未落地时读成空串，让每条断言给出中文失败信息，而不是抛 ENOENT。
const read = (p) => (existsSync(`${root}/${p}`) ? readFileSync(`${root}/${p}`, 'utf8') : '');

const SHARED = 'lib/id-validator.mjs';
const CONSUMERS = ['lib/archive.mjs', 'lib/native-new-session.mjs'];
const WRAPPERS = [
  { file: 'lib/archive.mjs', fn: 'validSessionId' },
  { file: 'lib/native-new-session.mjs', fn: 'validWorkspaceId' },
  { file: 'lib/native-new-session.mjs', fn: 'validAgentPreset' },
];

// 动态导入让结构守卫在共享模块缺席时也能逐条执行并报出中文失败信息。
let validatorPromise;
function validator() {
  if (!validatorPromise) {
    validatorPromise = import(new URL('../../lib/id-validator.mjs', import.meta.url).href);
  }
  return validatorPromise;
}

/** 取 export function <name>(<param>) 的花括号函数体；取不到返回 null。 */
function exportedFunction(src, name) {
  const def = new RegExp(`export\\s+function\\s+${name}\\s*\\(\\s*([\\w$]+)\\s*\\)\\s*\\{`);
  const m = def.exec(src);
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = start; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return { param: m[1], body: src.slice(start + 1, i) };
    }
  }
  return null;
}

/** 去注释与空白，容忍缩进、换行和不同引号风格，避免误报。 */
function normalize(body) {
  return body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/\s+/g, '');
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('ADR-010 的共享模块 lib/id-validator.mjs 必须存在', () => {
  assert.ok(existsSync(`${root}/${SHARED}`), `${SHARED} 必须存在（ID 校验单源的唯一实现）`);
});

test('共享模块具名导出 isValidId', () => {
  assert.match(
    read(SHARED),
    /export\s+(?:async\s+)?function\s+isValidId\s*\(|export\s+(?:const|let|var)\s+isValidId\b|export\s*\{[^}]*\bisValidId\b[^}]*\}/,
    `${SHARED} 必须具名导出 isValidId`,
  );
});

test('共享模块具名导出 MAX_ID_LENGTH', () => {
  assert.match(
    read(SHARED),
    /export\s+(?:const|let|var)\s+MAX_ID_LENGTH\b|export\s*\{[^}]*\bMAX_ID_LENGTH\b[^}]*\}/,
    `${SHARED} 必须具名导出 MAX_ID_LENGTH`,
  );
});

test('MAX_ID_LENGTH 的声明值为 200', () => {
  assert.match(read(SHARED), /\bMAX_ID_LENGTH\b\s*=\s*200\b/, 'MAX_ID_LENGTH 必须等于历史三份函数里的长度上限 200');
});

test('MAX_ID_LENGTH 的运行时值为 200', async () => {
  const { MAX_ID_LENGTH } = await validator();
  assert.equal(MAX_ID_LENGTH, 200, '运行时 MAX_ID_LENGTH 必须等于 200');
});

for (const file of CONSUMERS) {
  test(`${file} 从 ./id-validator.mjs 导入 isValidId`, () => {
    assert.match(
      read(file),
      /\bimport\s*\{[^}]*\bisValidId\b[^}]*\}\s*from\s*['"]\.\/id-validator\.mjs['"]/,
      `${file} 必须 import { isValidId } from './id-validator.mjs'，引号风格不限`,
    );
  });
}

for (const { file, fn } of WRAPPERS) {
  test(`${file} 保留具名导出 ${fn}`, () => {
    assert.match(
      read(file),
      new RegExp(`export\\s+function\\s+${fn}\\s*\\(`),
      `${file} 必须保留 export function ${fn} 形式（wiring 守卫要求）`,
    );
  });
}

for (const { file, fn } of WRAPPERS) {
  test(`${fn} 函数体只是 return isValidId 的薄包装`, () => {
    const parsed = exportedFunction(read(file), fn);
    assert.ok(parsed, `${file} 必须保留 export function ${fn}(...) 形式`);
    assert.match(
      normalize(parsed.body),
      new RegExp(`^returnisValidId\\(${escapeRe(parsed.param)}\\);?$`),
      `${fn} 函数体必须只有 return isValidId(${parsed.param});，不得夹带别的逻辑`,
    );
  });
}

test('三个包装函数体都不重复完整校验逻辑', () => {
  for (const { file, fn } of WRAPPERS) {
    const parsed = exportedFunction(read(file), fn);
    assert.ok(parsed, `${file} 必须保留 export function ${fn}(...) 形式`);
    assert.doesNotMatch(
      normalize(parsed.body),
      /(?:\.length\b|\btypeof\b|\/\[|\bRegExp\b|\.test\()/,
      `${fn} 不得在函数体内重复长度、类型或正则校验，只能委托 isValidId`,
    );
  }
});

test('isValidId 接受普通可见字符串', async () => {
  const { isValidId } = await validator();
  assert.equal(isValidId('session-abc123'), true, '普通可见字符串必须判为合法');
});

test('isValidId 拒绝空字符串', async () => {
  const { isValidId } = await validator();
  assert.equal(isValidId(''), false, '空字符串必须判为不合法');
});

test('isValidId 接受长度正好 200 的字符串', async () => {
  const { isValidId } = await validator();
  assert.equal(isValidId('a'.repeat(200)), true, '长度正好 200 的字符串必须判为合法');
});

test('isValidId 拒绝长度 201 的字符串', async () => {
  const { isValidId } = await validator();
  assert.equal(isValidId('a'.repeat(201)), false, '长度 201 的字符串必须判为不合法');
});

test('isValidId 拒绝含控制字符的字符串', async () => {
  const { isValidId } = await validator();
  for (const ch of ['\u0000', '\u001f', '\n', '\u007f']) {
    assert.equal(isValidId(`a${ch}b`), false, `含控制字符 ${JSON.stringify(ch)} 的字符串必须判为不合法`);
  }
});

test('isValidId 拒绝非字符串输入', async () => {
  const { isValidId } = await validator();
  for (const value of [123, null, undefined, {}, ['a']]) {
    assert.equal(isValidId(value), false, `非字符串输入 ${String(value)} 必须判为不合法`);
  }
});

test('本守卫的消费方名单只有 ADR-010 的两个文件', () => {
  assert.deepEqual(
    CONSUMERS,
    ['lib/archive.mjs', 'lib/native-new-session.mjs'],
    '消费方名单必须恰好是这两个文件，新增成员要先更新 ADR-010',
  );
});

test('lib/native/cancel.mjs 不属于 ID 校验单源名单', () => {
  assert.equal(
    CONSUMERS.includes('lib/native/cancel.mjs'),
    false,
    'cancel.mjs 的其它校验在 ADR-010 边界外，不得纳入本守卫名单',
  );
});
