// 覆盖率守卫：基线只有一份（tools/coverage-baseline.json），
// docs/testing/测试体系.md §5 里的数字必须与它一致——否则读文档的人会拿旧数字判断红灯。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const baseline = JSON.parse(readFileSync(`${root}tools/coverage-baseline.json`, 'utf8'));
const doc = readFileSync(`${root}docs/testing/测试体系.md`, 'utf8');

test('覆盖率基线三项都是 0–100 的百分数', () => {
  for (const key of ['line', 'branch', 'functions']) {
    const value = baseline[key];
    assert.equal(typeof value, 'number', `基线缺 ${key}`);
    assert.ok(value > 0 && value <= 100, `基线 ${key} 越界：${value}`);
    assert.equal(Math.round(value * 100), value * 100, `基线 ${key} 最多两位小数：${value}`);
  }
});

test('测试体系 §5 的基线数字与 coverage-baseline.json 一致', () => {
  const found = doc.match(/行\s*([\d.]+)%\s*\/\s*分支\s*([\d.]+)%\s*\/\s*函数\s*([\d.]+)%/);
  assert.ok(found, '测试体系 §5 必须写出「行 x% / 分支 x% / 函数 x%」');
  assert.deepEqual(
    found.slice(1).map(Number),
    [baseline.line, baseline.branch, baseline.functions],
    '文档与基线漂了：改一处就同步另一处（基线用 tools/cov-baseline.mjs --update 生成）'
  );
});
