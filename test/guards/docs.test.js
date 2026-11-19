// 文档守卫：链接可用、分类命名合规、待办只留未完成且状态合法。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const docs = walk(join(root, 'docs')).filter((f) => f.endsWith('.md'));
const mdFiles = [join(root, 'AGENTS.md'), join(root, 'README.md'), join(root, 'README.en.md'), ...docs];

test('AGENTS.md 存在且是入口文档', () => {
  const f = join(root, 'AGENTS.md');
  assert.ok(existsSync(f), 'AGENTS.md 是工程契约的唯一入口');
  assert.match(readFileSync(f, 'utf8'), /^# AGENTS\.md/m);
});

test('所有相对 markdown 链接都指向真实存在的文件或目录', () => {
  const bad = [];
  for (const f of mdFiles) {
    const src = readFileSync(f, 'utf8');
    const re = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      let href = m[1];
      if (/^(https?:|mailto:|#|\/\/)/.test(href)) continue;
      href = href.split('#')[0];
      if (!href) continue;
      let target;
      try {
        target = resolve(dirname(f), decodeURIComponent(href));
      } catch {
        bad.push(`${relative(root, f)}: 无法解析 ${m[1]}`);
        continue;
      }
      if (!existsSync(target)) bad.push(`${relative(root, f)}: ${m[1]}`);
    }
  }
  assert.deepEqual(bad, [], `失效的文档链接：\n${bad.join('\n')}`);
});

test('docs 下每个 markdown 都有且只有一个一级标题', () => {
  const bad = [];
  for (const f of docs) {
    const body = readFileSync(f, 'utf8').replace(/```[\s\S]*?```/g, '');
    const h1 = body.match(/^# .+$/gm) ?? [];
    if (h1.length !== 1) bad.push(`${relative(root, f)}: 一级标题 ${h1.length} 个`);
  }
  assert.deepEqual(bad, [], `每个文档需要一个 # 标题：\n${bad.join('\n')}`);
});

test('方案与安全分类的文件名带 YYYY-MM-DD- 前缀', () => {
  const bad = [];
  for (const dir of ['方案', '安全']) {
    for (const f of walk(join(root, 'docs', dir)).filter((x) => x.endsWith('.md'))) {
      const name = relative(join(root, 'docs', dir), f);
      if (!/^\d{4}-\d{2}-\d{2}-.+\.md$/.test(name)) bad.push(`docs/${dir}/${name}`);
    }
  }
  assert.deepEqual(bad, [], `按日期命名：\n${bad.join('\n')}`);
});

test('待办状态只允许四种，且不出现「已完成」', () => {
  const f = join(root, 'docs', '待办.md');
  const src = readFileSync(f, 'utf8');
  const tableLines = src.split('\n').filter((l) => l.startsWith('|'));
  assert.ok(!tableLines.some((l) => l.includes('已完成')), '待办只留未完成，完成后删除该行');
  const allowed = new Set(['未开始', '进行中', '受阻', '搁置']);
  const bad = [];
  for (const line of src.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim());
    // 列：空 | 添加时间 | 状态 | 待办 | 说明 | 空
    const status = cells[2];
    if (!status || /^-+$/.test(status) || status === '状态') continue;
    if (!allowed.has(status)) bad.push(`${status} ← ${line.slice(0, 80)}`);
  }
  assert.deepEqual(bad, [], `非法待办状态：\n${bad.join('\n')}`);
});

test('每条待办都写清判据，日期是 YYYY-MM-DD', () => {
  const src = readFileSync(join(root, 'docs', '待办.md'), 'utf8');
  const bad = [];
  for (const line of src.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim());
    // 列：空 | 添加时间 | 状态 | 待办 | 说明 | 空
    const added = cells[1];
    if (!added || /^-+$/.test(added) || added === '添加时间') continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(added)) bad.push(`日期格式 ${added}`);
    if (!(cells[4] ?? '').includes('判据')) bad.push(`缺判据：${cells[3]?.slice(0, 40)}`);
  }
  assert.deepEqual(bad, [], `待办行不合格（现象 + 定位 + 判据）：\n${bad.join('\n')}`);
});

test('会话产物的设计文档与实现计划都在仓库里', () => {
  for (const rel of [
    'docs/superpowers/specs/2026-11-19-artifacts-design.md',
    'docs/superpowers/plans/2026-11-19-artifacts.md',
  ]) {
    assert.ok(existsSync(join(root, rel)), `缺 ${rel}：产物方案的权威源必须随源码入库`);
  }
});
