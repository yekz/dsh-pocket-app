// SSOT 文档口径守卫：钉住 ARCHITECTURE §5 归属表与 contracts/domains/*.json 的一致性。
//
// ADR-005 之后：已契约化事实的唯一出处必须指向契约源或生成物，不再写成 lib 常量。
// 暂未契约化的事实（COOKIE_MAX_AGE、代理重试策略）仍留在归属表里，防止有人删掉而不补契约。
// AGENTS.md 铁律 3 只保留总纲并指向 ARCHITECTURE §5，不再下「端口、路径、端点名写入 contracts」的绝对断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const protocol = JSON.parse(read('contracts/domains/protocol.json'));
const pin = JSON.parse(read('contracts/domains/pin.json'));
const architecture = read('docs/ARCHITECTURE.md');
const agents = read('AGENTS.md');

// 取顶层键与 ports.* / limits.* 等嵌套键。契约键改名时守卫先红，避免事实悄悄消失。
function contractKeys(obj, prefix = '') {
  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    const nested = value && typeof value === 'object' && !Array.isArray(value)
      ? contractKeys(value, path)
      : [];
    return [path, ...nested];
  });
}

const protocolKeys = new Set(contractKeys(protocol));
const pinKeys = new Set(contractKeys(pin));

// 只取 §5 标题与下一个 ## 标题之间的归属表，别处的同名字样不算归属。
function sectionFive() {
  const heading = '## 5. SSOT';
  const start = architecture.indexOf(heading);
  assert.notEqual(start, -1, 'ARCHITECTURE.md 缺少 "## 5. SSOT" 标题');
  const rest = architecture.slice(start + heading.length);
  const next = rest.search(/\n##\s/);
  return next === -1 ? rest : rest.slice(0, next);
}

const ssotSection = sectionFive();

const rows = ssotSection.split('\n')
  .map((line) => line.trim())
  .filter((line) => line.startsWith('|'))
  .map((line) => line.slice(1, -1).split('|').map((cell) => cell.trim()))
  .filter((cells) => cells.length >= 2 && !/^[-:\s]+$/.test(cells[0]));

// 命中「契约源 / contracts/ / 生成物 / generated」即视为契约出处；措辞微调不误报。
const CONTRACT_SOURCE = /contracts\/|生成物|generated|契约源/i;
// 只拦「唯一出处就是 lib/xxx」这类与契约直接冲突的断言，不拦把 lib 写成消费方。
const LIB_ONLY_SOURCE = /唯一(?:出处|真源)[^。；\n]{0,24}(?:就是|是|为)\s*`?lib[\/ ]/;

function sourceCell({ concepts = [], keys = [] }, label) {
  // 先按概念名定位行；keys 只在概念没命中时兜底。否则「PIN_RE」这类键会误命中
  // 被 ADR-005 明确标为「暂未契约化」的行。
  let hits = rows.filter((cells) => concepts.some((re) => re.test(cells[0])));
  if (hits.length === 0) hits = rows.filter((cells) => keys.some((re) => cells.some((cell) => re.test(cell))));
  assert.ok(hits.length > 0, `ARCHITECTURE §5 归属表缺少「${label}」对应的行`);
  return hits.map((cells) => cells[1] ?? '');
}

function assertContractSource(fact, probe) {
  const sources = sourceCell(probe, fact.label);
  for (const source of sources) {
    assert.match(source, CONTRACT_SOURCE,
      `归属表把「${fact.key}」写成 lib 常量；唯一出处应为契约源或生成物，实际为：${source}`);
    assert.doesNotMatch(source, LIB_ONLY_SOURCE,
      `归属表把「${fact.key}」断言为 lib 常量唯一出处，与契约冲突：${source}`);
  }
}

// 铁律 3 从「3. **SSOT」起，到下一条编号铁律止。
function ironLawThree() {
  const lines = agents.split('\n');
  const start = lines.findIndex((line) => /^3\.\s+\*\*SSOT/.test(line));
  assert.notEqual(start, -1, 'AGENTS.md 缺少铁律 3（SSOT）段落');
  const end = lines.findIndex((line, i) => i > start && /^\d+\.\s+\*\*/.test(line));
  return lines.slice(start, end === -1 ? start + 1 : end).join('\n');
}

const iron3 = ironLawThree();

test('契约顶层键与 ports/limits 嵌套键齐全', () => {
  for (const key of ['rpcChannel', 'logoutPath', 'layoutStorageKey', 'tokenCookie',
    'ports', 'limits', 'previewExtensions', 'allowedMethods', 'hopByHop']) {
    assert.ok(protocolKeys.has(key), `protocol.json 缺少顶层键 ${key}`);
  }
  for (const key of ['ports.upstream', 'ports.proxy', 'ports.relayBusy', 'ports.relayControl']) {
    assert.ok(protocolKeys.has(key), `protocol.json 缺少嵌套键 ${key}`);
  }
  for (const key of ['limits.nativeImageBase64Max', 'limits.sseHeartbeatMs',
    'limits.relayHeartbeatMs', 'limits.pongTimeoutMs', 'limits.tunnelBufferMax',
    'limits.httpPendingMax', 'limits.maxConcurrentStreams', 'limits.maxUploadBytes']) {
    assert.ok(protocolKeys.has(key), `protocol.json 缺少嵌套键 ${key}`);
  }
  for (const key of ['minLength', 'maxLength', 'generatedLength', 'alphabet']) {
    assert.ok(pinKeys.has(key), `pin.json 缺少键 ${key}`);
  }
});

test('归属表把 tokenCookie 标为契约源或生成物', () => {
  assertContractSource(
    { key: 'protocol.json tokenCookie', label: 'cookie 名' },
    { keys: [/\btokenCookie\b/i, /\bTOKEN_COOKIE\b/, /dsh_pocket_token/] });
});

test('归属表把 ports.upstream 标为契约源或生成物', () => {
  assertContractSource(
    { key: 'protocol.json ports.upstream', label: '上游地址' },
    { concepts: [/^上游/], keys: [/ports\.upstream/i, /\bDEFAULT_UPSTREAM\b/, /127\.0\.0\.1:3080/] });
});

test('归属表把 ports.proxy 标为契约源或生成物', () => {
  assertContractSource(
    { key: 'protocol.json ports.proxy', label: '代理端口' },
    { concepts: [/^代理.*端口/], keys: [/ports\.proxy/i, /3081/] });
});

test('归属表把 PIN 长度上下界标为契约源或生成物', () => {
  assertContractSource(
    { key: 'pin.json minLength/maxLength', label: '自动 PIN 长度与字符表' },
    { concepts: [/^自动\s*PIN/, /^PIN\s*(?:长度|上下界|范围)/],
      keys: [/pin\.minLength/i, /pin\.maxLength/i, /MIN_LENGTH/, /MAX_LENGTH/] });
});

test('归属表把 PIN 自动长度与字符表标为契约源或生成物', () => {
  assertContractSource(
    { key: 'pin.json generatedLength/alphabet', label: '自动 PIN 长度与字符表' },
    { concepts: [/^自动\s*PIN/, /字符表/],
      keys: [/pin\.generatedLength/i, /pin\.alphabet/i, /\bPIN_LENGTH\b/, /\bPIN_ALPHABET\b/] });
});

test('铁律 3 不再把端口路径端点名写成绝对的契约断言', () => {
  assert.doesNotMatch(iron3,
    /端口[、,，][^\n]{0,60}端点名[^\n]{0,120}写入\s*`?contracts/,
    '铁律 3 仍含 round 5 之前的旧措辞「端口、路径、端点名……写入 contracts 并生成」');
});

test('铁律 3 指向 ARCHITECTURE §5 归属表', () => {
  assert.match(iron3, /ARCHITECTURE\s*§?\s*5|归属表/,
    '铁律 3 必须指向 ARCHITECTURE §5 归属表');
});

test('归属表保留 COOKIE_MAX_AGE 的暂未契约化事实', () => {
  assert.match(ssotSection, /COOKIE_MAX_AGE/,
    'ADR-005 标为「暂未契约化」的 COOKIE_MAX_AGE 在归属表中消失，且未见补进契约');
});

test('归属表保留代理重试策略的暂未契约化事实', () => {
  assert.match(ssotSection, /重试|顺延|retry/i,
    'ADR-005 标为「暂未契约化」的代理重试/端口顺延策略在归属表中消失，且未见补进契约');
});

test('归属表声称来自契约的键必须在契约 JSON 中真实存在', () => {
  const allKeys = new Set([...protocolKeys, ...pinKeys]);
  const claimed = [];
  for (const cells of rows) {
    const source = cells[1] ?? '';
    if (!/contracts\/domains\//.test(source)) continue;
    // 取出处列里 `contracts/domains/xxx.json` 后续的反引号键名（点号路径或顶层键）。
    for (const m of source.matchAll(/contracts\/domains\/\w+\.json`\s*([`\w.]+)/g)) {
      for (const token of m[1].split(/[`\s、/]+/).filter(Boolean)) claimed.push(token);
    }
  }
  assert.ok(claimed.length > 0, '归属表应至少有一条声称来自契约的键');
  const missing = claimed.filter((k) => !allKeys.has(k) && ![...allKeys].some((full) => full.endsWith('.' + k)));
  assert.deepEqual(missing, [], `归属表声称来自契约但契约里没有的键：\n${missing.join('\n')}`);
});
