// 契约生成器：从 contracts/domains/*.json 生成 JS / Kotlin 常量。
// 生成物禁手改。改事实只改域文件，然后跑 npm run gen:contracts。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadContract, symbolOf } from './contract.mjs';

const HEADER = () => [
  '// GEN:BLOCK contract — 禁手改。事实源：contracts/domains/*.json',
  '// 生成命令：npm run gen:contracts；新鲜度守卫：test/guards/contract-freshness.test.js',
  '',
].join('\n');

function codeFacts(contract) {
  return Object.entries(contract.facts).filter(([key]) => !key.startsWith('linkage.'));
}

function jsValue(value) {
  if (Array.isArray(value)) return `Object.freeze([${value.map((v) => JSON.stringify(v)).join(', ')}])`;
  return JSON.stringify(value);
}

function kotlinValue(value) {
  if (Array.isArray(value)) return `listOf(${value.map((v) => JSON.stringify(v)).join(', ')})`;
  if (typeof value === 'number') return String(value);
  return JSON.stringify(value);
}

function renderJs(contract) {
  const lines = [HEADER()];
  for (const [key, value] of codeFacts(contract)) {
    lines.push(`export const ${symbolOf(key)} = ${jsValue(value)};`);
  }
  return `${lines.join('\n')}\n`;
}

function renderKotlin(contract) {
  const lines = [HEADER(), 'object GeneratedContracts {'];
  for (const [key, value] of codeFacts(contract)) {
    const modifier = Array.isArray(value) ? 'val' : 'const val';
    const type = Array.isArray(value) ? '' : (typeof value === 'number' ? ': Int' : ': String');
    lines.push(`  ${modifier} ${symbolOf(key)}${type} = ${kotlinValue(value)}`);
  }
  lines.push('}', '');
  return lines.join('\n');
}

export function renderAll(contract) {
  const js = renderJs(contract);
  return {
    'lib/generated/contracts.mjs': js,
    // client 不得 import lib，由同一契约生成 client 自己的副本。
    'client/contracts.generated.js': js,
    'app/src-tauri/android/native/GeneratedContracts.kt': renderKotlin(contract),
  };
}

export function checkFresh(root = process.cwd()) {
  const contract = loadContract(root);
  const stale = [];
  for (const [rel, content] of Object.entries(renderAll(contract))) {
    let actual = null;
    try { actual = readFileSync(join(root, rel), 'utf8'); } catch { /* 缺文件即过期 */ }
    if (actual !== content) stale.push(rel);
  }
  return stale;
}

export function main(root = process.cwd(), { check = false } = {}) {
  if (check) {
    const stale = checkFresh(root);
    if (stale.length) {
      console.error(`生成物过期：${stale.join(', ')}。跑 npm run gen:contracts。`);
      process.exitCode = 1;
    } else {
      console.log('contract: 三端生成物与契约源一致');
    }
    return;
  }
  for (const [rel, content] of Object.entries(renderAll(loadContract(root)))) {
    const target = join(root, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    console.log(`contract: 写入 ${rel}`);
  }
}

/** 直接执行判定：argv[1] 在 Windows 含反斜杠，先归一化成 '/' 再比。 */
export function isDirectRun(argv1, metaUrl) {
  if (!argv1) return false;
  return metaUrl === new URL(`file://${argv1.replace(/\\/g, '/')}`).href;
}

if (isDirectRun(process.argv[1], import.meta.url)) {
  main(process.cwd(), { check: process.argv.includes('--check') });
}
