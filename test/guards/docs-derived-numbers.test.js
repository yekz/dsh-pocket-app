// 当前态文档守卫：退役组件不得写成现行实现，测试读数不得写死成数字。
//
// 历史方案稿与历史审计是快照，不在本守卫范围内；审计稿提到退役组件时必须带
// 「已删除 / 已退役 / 不再存在」这类判据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const linesOf = (p) => read(p).split('\n');

const CURRENT_DOCS = [
  'AGENTS.md',
  'README.md',
  'README.en.md',
  'docs/testing/测试体系.md',
  'docs/开发/本地联调.md',
  'docs/待办.md',
  'docs/方案/2026-11-24-最后一轮提示卡.md',
  'docs/方案/2026-11-18-插件包缓存.md',
  'docs/方案/2026-11-17-网络心跳与诊断面板.md',
  'docs/审计/2026-11-25-单源漂移深度审计.md',
];

// 审计稿写「S2 的旧说法里有 cloudflared」是证据，不是把组件当现行实现。
const RETIRED_MARK = /已退役|已删除|已移除|已从源码消失|不再|旧文案|MISS|历史快照/;

// 业务数字（端口、HTTP 状态、源码行数）不是测试读数。
// 新增豁免必须写清业务含义，避免这里变成随便塞数字的免罪牌。
const BUSINESS_NUMBERS = new Set([
  '8790/8791', '502/404', '401/403', '404/503',
  '2674/2607', '2848/4204',
  '30 / 28', '24 / 30', '90 / 73', '10 / 66', '74 / 74', '48 / 68', '218/730',
]);

// 他人条目本轮不动（lead 分配），不拿本守卫替他人收口。
const WAIVED = new Set(['docs/待办.md:24', 'docs/待办.md:35']);

function badLines(predicate) {
  const bad = [];
  for (const p of CURRENT_DOCS) {
    for (const [i, line] of linesOf(p).entries()) {
      if (WAIVED.has(`${p}:${i + 1}`)) continue;
      const hit = predicate(line);
      if (hit) bad.push(`${p}:${i + 1}: ${hit}`);
    }
  }
  return bad;
}

test('当前态文档不把 cloudflared 写成现行组件', () => {
  const bad = badLines((line) => (/cloudflared/i.test(line) && !RETIRED_MARK.test(line)) ? line.trim() : '');
  assert.deepEqual(bad, [], `当前态文档不得把 cloudflared 写成现行组件：\n${bad.join('\n')}`);
});

test('当前态文档不把 lib/tunnel.mjs 写成现行模块', () => {
  const bad = badLines((line) => (line.includes('lib/tunnel.mjs') && !RETIRED_MARK.test(line)) ? line.trim() : '');
  assert.deepEqual(bad, [], `lib/tunnel.mjs 已不存在，文档不得引用为现行模块：\n${bad.join('\n')}`);
});

test('当前态文档不写死派生测试读数（passed / N/M / 项 / 例）', () => {
  const bad = badLines((line) => {
    const hits = [
      ...(line.match(/\b\d{2,4}\+?\s*(?:passed|failed|tests?)\b/g) ?? []),
      ...(line.match(/(?<![\w./-])\d{2,4}\s*\/\s*\d{2,4}(?![\w./-])/g) ?? []),
    ].filter((h) => !BUSINESS_NUMBERS.has(h) && !BUSINESS_NUMBERS.has(h.replace(/\s+/g, '')));
    if (/(?:测试|用例|守卫|passed|failed|npm|check|全绿|通过|绿)/i.test(line)) {
      hits.push(...(line.match(/(?<![\w.])\d{2,4}\s*(?:项|例)(?![\w])/g) ?? []));
    }
    return hits.length ? hits.join(' | ') : '';
  });
  assert.deepEqual(bad, [], `测试数量是派生事实，文档只写「跑 npm test」：\n${bad.join('\n')}`);
});
