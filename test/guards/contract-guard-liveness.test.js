// 守卫的守卫：漂移审计必须真的能抓到漂移，基线棘轮必须只拦新增项。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareWithBaseline, scanSources } from '../../tools/audit-ssot.mjs';

const contract = {
  facts: {
    'protocol.logoutPath': '/__dsh-pocket/logout',
    'protocol.layoutStorageKey': 'dsh-pocket.layout',
  },
  retiredComponents: ['lib/tunnel.mjs'],
  currentDocs: ['README.md'],
};

test('审计抓到代码里的重复字面量', () => {
  const files = new Map([
    ['lib/a.mjs', "const A = '/__dsh-pocket/logout';"],
    ['app/x.kt', 'const val A = "/__dsh-pocket/logout"'],
  ]);
  const findings = scanSources(contract, files);
  assert.ok(findings.some((f) => f.kind === 'duplicate-fact' && f.fact === 'protocol.logoutPath'), '应报重复事实');
});

test('审计抓到当前态文档的派生测试计数与退役组件', () => {
  const files = new Map([
    ['README.md', '跑完得到 42 passed。旧实现见 lib/tunnel.mjs。'],
  ]);
  const findings = scanSources(contract, files);
  assert.ok(findings.some((f) => f.kind === 'derived-number'), '应报派生计数');
  assert.ok(findings.some((f) => f.kind === 'retired-component'), '应报退役组件');
});

test('基线只拦新增项，不拦已登记项', () => {
  const old = [{ kind: 'duplicate-fact', fact: 'protocol.logoutPath', locations: ['a', 'b'] }];
  const same = [{ kind: 'duplicate-fact', fact: 'protocol.logoutPath', locations: ['a', 'b'] }];
  const added = [...same, { kind: 'derived-number', file: 'README.md', hit: '42 passed' }];
  assert.deepEqual(compareWithBaseline(same, old), []);
  assert.equal(compareWithBaseline(added, old).length, 1);
});
