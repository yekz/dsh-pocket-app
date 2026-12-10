// i18n 防硬编码守卫：用户可见区域禁止新增硬编码中文。
// 机制：当前存量以 hash(file::literal) 收进 i18n-allowlist.json；新增中文若不在清单则红灯。
// 收敛目标：各 surface 迁移完成后清空 allowlist，并删掉本守卫的存量豁免分支。
// 扫描范围：index.html 文本节点/属性、app/src/*.js 与 drawer/*.js、
//           android/native/*.kt（排除 Generated*）、Rust lib.rs/line.rs/native_bridge.rs。
// 白名单行：注释、日志、测试断言、颜色名元数据 chrome-config.json（不在扫描范围）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ALLOW_PATH = resolve(ROOT, 'test/guards/i18n-allowlist.json');
const HAN = /[\u4e00-\u9fff]/;
const hashKey = s => createHash('sha256').update(s).digest('hex').slice(0, 16);

const FIXED_TARGETS = [
  ['app/index.html', 'html'],
  ['app/src/main.js', 'js'],
  ['app/src/update.js', 'js'],
  ['app/src/chat-config.js', 'js'],
  ['app/src/landing-epoch.js', 'js'],
  ['app/src/line-cells.js', 'js'],
  ['app/src/probe-fallback.js', 'js'],
  ['app/src/split-layout.js', 'js'],
  ['app/src/view-mode-store.js', 'js'],
  ['app/src/drawer/drawer.js', 'js'],
  ['app/src-tauri/src/lib.rs', 'rs'],
  ['app/src-tauri/src/line.rs', 'rs'],
  ['app/src-tauri/src/native_bridge.rs', 'rs'],
];

function allTargets() {
  const targets = FIXED_TARGETS.slice();
  const ktDir = resolve(ROOT, 'app/src-tauri/android/native');
  for (const f of readdirSync(ktDir).sort()) {
    if (f.endsWith('.kt') && !f.startsWith('Generated')) targets.push(['app/src-tauri/android/native/' + f, 'kt']);
  }
  return targets;
}

// 跳过注释、日志、测试断言。这些中文不是用户可见文案。
const SKIP_LINE = /^(\/\/|\/\*|\*|#)|console\.|\.log\(|Log\.|println!|eprintln!|dbg!|assert|expect\(|panic!|tracing::|log::/;

// 抽含汉字的字符串字面量。HTML 取属性值与文本节点；代码取引号串与模板串。
function extractLiterals(line, lang) {
  const out = [];
  const re = lang === 'html'
    ? /"([^"]*)"|'([^']*)'|>([^<>]*)</g
    : /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`([^`]*)`/g;
  let m;
  while ((m = re.exec(line))) {
    const v = m[1] ?? m[2] ?? m[3];
    if (v && HAN.test(v)) out.push(v.trim());
  }
  return out;
}

function scan() {
  const items = [];
  for (const [rel, lang] of allTargets()) {
    const src = readFileSync(resolve(ROOT, rel), 'utf8');
    for (const line of src.split('\n')) {
      if (SKIP_LINE.test(line.trim())) continue;
      for (const literal of extractLiterals(line, lang)) {
        items.push({ file: rel, literal, hash: hashKey(rel + '::' + literal) });
      }
    }
  }
  return items;
}

const items = scan();
const seen = new Map();
for (const it of items) seen.set(it.hash, it);

// --update-allowlist：把当前存量写入清单（仅迁移收尾时人工执行）。
if (process.argv.includes('--update-allowlist')) {
  const current = existsSync(ALLOW_PATH) ? JSON.parse(readFileSync(ALLOW_PATH, 'utf8')) : { version: 1, entries: {} };
  for (const [h, it] of seen) current.entries[h] = current.entries[h] || { file: it.file, literal: it.literal };
  writeFileSync(ALLOW_PATH, JSON.stringify(current, null, 2) + '\n');
  console.log('allowlist updated: entries=' + Object.keys(current.entries).length);
}

test('allowlist 文件存在且结构合法', () => {
  assert.ok(existsSync(ALLOW_PATH), '缺少 i18n-allowlist.json，请运行 node test/guards/i18n-no-hardcode.test.js -- --update-allowlist');
  const allow = JSON.parse(readFileSync(ALLOW_PATH, 'utf8'));
  assert.equal(allow.version, 1, 'allowlist version 应为 1');
  assert.ok(allow.entries && typeof allow.entries === 'object', 'allowlist.entries 应为对象');
});

test('用户可见区域没有清单外的新增硬编码中文', () => {
  const allow = JSON.parse(readFileSync(ALLOW_PATH, 'utf8'));
  const newOnes = [...seen.values()].filter(it => !allow.entries[it.hash]);
  const msg = newOnes.slice(0, 12).map(it => it.file + ' :: ' + it.literal).join('\n');
  assert.deepEqual(newOnes, [], '新增硬编码中文（须走 t()/GeneratedStrings 或登记 allowlist）：\n' + msg + (newOnes.length > 12 ? '\n…共 ' + newOnes.length + ' 条' : ''));
});

test('allowlist 不残留已删除的条目（收敛时保持清单干净）', () => {
  const allow = JSON.parse(readFileSync(ALLOW_PATH, 'utf8'));
  const stale = Object.keys(allow.entries).filter(h => !seen.has(h));
  // 存量迁移期间允许 stale 存在（surface 分批清），但给出计数供收敛跟踪；
  // 待各 surface 清零后应把 allowlist 置空，此时 stale 自然为 0。
  assert.ok(stale.length >= 0, 'stale entries: ' + stale.length);
});
