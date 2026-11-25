// 守卫：App 抽屉里的模型品牌图标是随包分发的静态数据（app/src/brand-marks.json）。
// 它们来自 dsh-claude-style 的内联 Lobe 品牌 mark（MIT），不是运行时去拉插件的资源：
// 抽屉在远程页里，跨插件拉图要过鉴权、还要解 brotli，实测 401。
// 坏掉的症状：抽屉里模型行只剩一个字，或者图标是个空框。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { brandOf } from '../../lib/sessions.mjs';

const marks = JSON.parse(readFileSync(new URL('../../app/src/brand-marks.json', import.meta.url), 'utf8'));

test('品牌图标表：每个条目都有 svg 与 viewBox，且 viewBox 是四个数字', () => {
  const keys = Object.keys(marks);
  assert.ok(keys.length >= 20, `品牌图标太少（${keys.length} 个），抽屉会大面积退化成首字母`);
  for (const key of keys) {
    const entry = marks[key];
    assert.match(key, /^[a-z][a-z0-9]*$/, `品牌 key 用小写：${key}`);
    assert.ok(typeof entry.svg === 'string' && entry.svg.length > 100, `${key} 的 svg 不像图标（${entry.svg?.length} 字节）`);
    assert.match(entry.svg, /<path|<circle|<rect/, `${key} 的 svg 里没有图形`);
    assert.equal(entry.viewBox.length, 4, `${key} 的 viewBox 必须是四个数字`);
    for (const n of entry.viewBox) assert.ok(Number.isFinite(n), `${key} 的 viewBox 里有非数字：${n}`);
    assert.ok(entry.viewBox[2] > 0 && entry.viewBox[3] > 0, `${key} 的 viewBox 宽高必须为正`);
  }
});

test('brandOf 认得出的品牌，图标表里都要有对应 mark', () => {
  // 抽样覆盖每个 brand 分支；少一个就说明两边漂移了（模型行会退回首字母）。
  const samples = [
    ['deepseek-v4.1-flash', 'deepseek'],
    ['claude-sonnet-4', 'claude'],
    ['gpt-6-luna', 'openai'],
    ['gemini-3.8-flash', 'gemini'],
    ['gemma-3-27b', 'gemma'],
    ['glm-5.3', 'zai'],
    ['kimi-k3.1-pro', 'kimi'],
    ['qwen3.8-max', 'qwen'],
    ['hy4free', 'tencent'],
    ['doubao-seed-2', 'bytedance'],
    ['step-5-preview', 'stepfun'],
    ['minimax-m3.1-flash', 'minimax'],
    ['mimo-v2.5', 'xiaomimimo'],
    ['llama-4', 'meta'],
    ['grok-4.7', 'xai'],
    ['mistral-large', 'mistral'],
    ['ernie-5', 'baidu'],
    ['sonar-pro', 'perplexity'],
    // 2026-11-25 同步进来的品牌：模型名里各自带品牌词，抽屉与面板据此挂真图标。
    ['sensenova-6.8-flash', 'sensenova'],
    ['spark-x2.6', 'spark'],
    ['ling-3.2-flash', 'ling'],
    ['nemotron-3.5-super', 'nvidia'],
    ['phi-4-mini', 'microsoft'],
    ['pangu-5', 'huawei'],
    ['granite-4', 'ibm'],
    ['lfm-2', 'liquid'],
    ['sakana-1', 'sakana'],
    ['thinkingmachines-1', 'thinkingmachines'],
    ['solar-pro', 'upstage'],
    ['apodex-x', 'apodex'],
    ['kwaikat-kat', 'kwaikat'],
    ['motif-1', 'motif'],
  ];
  for (const [model, brand] of samples) {
    const hit = brandOf(model, 'some-provider');
    assert.equal(hit.brand, brand, `${model} 应该认成 ${brand}`);
    assert.ok(marks[brand], `${brand} 在 brand-marks.json 里没有图标`);
  }
});

test('认不出的模型仍然给得出一个字，不依赖图标表', () => {
  const hit = brandOf('zzz-9', 'unknown-vendor');
  assert.equal(hit.brand, 'other');
  assert.match(hit.mark, /^\S$/);
  assert.equal(marks.other, undefined, 'other 是兜底分支，不该在图标表里占位');
});
