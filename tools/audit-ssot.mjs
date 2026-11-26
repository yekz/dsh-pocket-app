// 全仓漂移审计：重复事实、派生测试计数、退役组件引用。
// 规则来自 contracts/domains/linkage.json，脚本不硬编码事实清单。
// 默认输出报告；--strict 按 contracts/audit-baseline.json 棘轮拦截新增项。
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { loadContract } from './contract.mjs';
import { isDirectRun } from './gen-contracts.mjs';

export { isDirectRun } from './gen-contracts.mjs';

const SKIP = new Set(['node_modules', '.git', 'dist', 'target', 'gen', 'generated']);
const CODE_DIRS = ['lib', 'bin', 'client', 'server', 'app/src', 'app/src-tauri/src', 'app/src-tauri/android/native', 'tools'];
const CODE_EXT = /\.(mjs|js|jsx|ts|tsx|rs|kt|sh|conf)$/;

const DERIVED_RE = /(?<![\w.])\d{2,4}\+?\s*(?:passed|个测试|项测试|tests?|例)\b/gi;

function signature(f) {
  return JSON.stringify([
    f.kind,
    f.fact ?? '',
    f.file ?? '',
    f.hit ?? '',
    [...(f.locations ?? [])].sort(),
  ]);
}

export function scanSources(contract, files) {
  const findings = [];
  const current = new Set(contract.currentDocs ?? []);

  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [key, value] of Object.entries(contract.facts ?? {})) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const needle = String(value);
    if (needle.length < 4) continue;
    // 只认常量定义处。散文里的解释、生成物里的副本都不算漂移。
    const symbol = key.split('.').slice(1).join('_').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
    const name = typeof value === 'number' ? symbol : '[A-Za-z_$][\\w$]*';
    const pattern = new RegExp(`(?:const|val|let)\\s+${name}\\s*(?::[^=]+)?=\\s*['"\`]?${escape(needle)}`, 'g');
    const locations = [];
    for (const [path, content] of files) {
      if (path.startsWith('contracts/') || path.startsWith('test/') || path.includes('/generated/')) continue;
      if (content.includes('GEN:BLOCK contract') || current.has(path)) continue;
      if (pattern.test(content)) locations.push(path);
      pattern.lastIndex = 0;
    }
    if (locations.length > 1) {
      findings.push({ kind: 'duplicate-fact', fact: key, value: needle, locations });
    }
  }

  for (const [path, content] of files) {
    if (!current.has(path)) continue;
    for (const match of content.matchAll(DERIVED_RE)) {
      findings.push({ kind: 'derived-number', file: path, hit: match[0].trim() });
    }
    for (const retired of contract.retiredComponents ?? []) {
      if (content.includes(retired)) {
        findings.push({ kind: 'retired-component', file: path, hit: retired });
      }
    }
  }
  return findings;
}

export function compareWithBaseline(findings, baseline = []) {
  const known = new Set((baseline ?? []).map(signature));
  return findings.filter((f) => !known.has(signature(f)));
}

function walk(dir, root, out) {
  let entries;
  try { entries = readdirSync(join(root, dir)); } catch { return out; }
  for (const name of entries) {
    const rel = `${dir}/${name}`;
    const abs = join(root, rel);
    let stat;
    try { stat = statSync(abs); } catch { continue; }
    if (stat.isDirectory()) {
      if (!SKIP.has(name)) walk(rel, root, out);
    } else if (CODE_EXT.test(name)) {
      out.push([rel, readFileSync(abs, 'utf8')]);
    }
  }
  return out;
}

function collect(root) {
  const files = [];
  for (const dir of CODE_DIRS) walk(dir, root, files);
  for (const doc of loadContract(root).currentDocs ?? []) {
    try { files.push([doc, readFileSync(join(root, doc), 'utf8')]); } catch { /* 文档缺失不阻断 */ }
  }
  return new Map(files);
}

function baselinePath(root) {
  return join(root, 'contracts/audit-baseline.json');
}

export function main(root = process.cwd(), argv = process.argv.slice(2)) {
  const contract = loadContract(root);
  const findings = scanSources(contract, collect(root));
  const baselineFile = baselinePath(root);
  let baseline = [];
  try { baseline = JSON.parse(readFileSync(baselineFile, 'utf8')); } catch { /* 首次运行即全新增 */ }

  if (argv.includes('--update-baseline')) {
    writeFileSync(baselineFile, `${JSON.stringify(findings, null, 2)}\n`, 'utf8');
    console.log(`audit: 基线已更新，登记 ${findings.length} 项`);
    return;
  }

  const novel = compareWithBaseline(findings, baseline);
  const payload = { total: findings.length, novel: novel.length, baseline: baseline.length, findings, novelFindings: novel };
  if (argv.includes('--json')) console.log(JSON.stringify(payload, null, 2));
  else {
    console.log(`audit: 已知 ${baseline.length} 项，当前 ${findings.length} 项，新增 ${novel.length} 项`);
    for (const f of novel) console.log(`  [${f.kind}] ${f.fact ?? f.file}: ${f.hit ?? f.locations.join(', ')}`);
  }
  if (argv.includes('--strict') && novel.length > 0) process.exitCode = 1;
}

if (isDirectRun(process.argv[1], import.meta.url)) {
  main(process.cwd());
}
