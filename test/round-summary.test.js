// 会话总结卡片的纯聚合：本轮耗时 / 思考 / 工具 / Top5 / token 四项 / 产物。
// 测试先红：模块还不存在。缺省一律 null，不编造 0（与 session-stats 同口径）。
import test from 'node:test';
import assert from 'node:assert/strict';

let mod;
try { mod = await import('../lib/round-summary.mjs'); } catch { mod = null; }

const summarize = () => {
  assert.ok(mod, 'lib/round-summary.mjs 必须存在');
  return mod.summarizeRound;
};

/** 造一个 deriveTurns 形状的 assistant turn（字段来源见 docs/方案/2026-11-24-会话总结卡片.md）。 */
function assistantTurn(overrides = {}) {
  return {
    role: 'assistant', text: '答', time: 1000,
    thoughts: 2, tools: 3,
    blocks: [],
    usage: null,
    ...overrides,
  };
}

function toolBlock(name, startMs, endMs, kind = 'tool') {
  return { kind, name, text: '', startMs, endMs };
}

test('无数据时所有字段为 null，空数组不是编造的 0', () => {
  const out = summarize()({ turn: assistantTurn({ thoughts: 0, tools: 0 }), artifacts: [] });
  assert.equal(out.ok, true);
  assert.equal(out.summary.thoughts, 0, '真的零思考是 0，不是 null');
  assert.equal(out.summary.tools, 0);
  assert.equal(out.summary.durationMs, null, '没有时间源 → null');
  assert.equal(out.summary.tokens.total, null, '没有 usage → null，不写 0');
  assert.equal(out.summary.tokens.hitPercent, null);
  assert.deepEqual(out.summary.top, []);
  assert.deepEqual(out.summary.artifacts, []);
});

test('token 四项口径 = input+cacheRead+cacheWrite+output，命中率只按输入三项算', () => {
  const out = summarize()({
    turn: assistantTurn({
      usage: { inputTokens: 100, cacheReadTokens: 200, cacheWriteTokens: 50, outputTokens: 40 },
    }),
    artifacts: [],
  });
  assert.deepEqual(out.summary.tokens, {
    input: 100, cacheRead: 200, cacheWrite: 50, output: 40,
    total: 390, hitPercent: 200 / 350 * 100,
  });
});

test('多 step 的多份 usage 累加到本轮', () => {
  const out = summarize()({
    turn: assistantTurn({ usages: [
      { inputTokens: 100, outputTokens: 10 },
      { inputTokens: 50, cacheReadTokens: 20, outputTokens: 5 },
    ] }),
    artifacts: [],
  });
  assert.equal(out.summary.tokens.input, 150);
  assert.equal(out.summary.tokens.output, 15);
  assert.equal(out.summary.tokens.total, 185);
});

test('耗时 = 最后 usage 时间或最后 block endMs 减用户消息时间', () => {
  const t = assistantTurn({
    time: 1000,
    startedAt: 1000,
    usage: { inputTokens: 10, outputTokens: 5, at: 4500 },
    blocks: [toolBlock('读取', 1500, 3000), toolBlock('搜索', 3100, 4400)],
  });
  const out = summarize()({ turn: t, artifacts: [] });
  assert.equal(out.summary.durationMs, 3500);
  assert.equal(out.summary.endedAt, 4500);
});

test('Top5 按工具块耗时降序，取满 5 个，无 endMs 的块不进榜', () => {
  const blocks = [
    toolBlock('读取 A', 0, 1000), toolBlock('搜索 B', 0, 3000),
    toolBlock('编辑 C', 0, 2000), toolBlock('命令 D', 0, 500),
    toolBlock('工具 E', 0, 2500), toolBlock('截图 F', 0, 1500),
    toolBlock('未结束 G', 0, 0),
  ];
  const out = summarize()({ turn: assistantTurn({ blocks }), artifacts: [] });
  assert.deepEqual(out.summary.top.map((x) => x.name), ['搜索 B', '工具 E', '编辑 C', '截图 F', '读取 A']);
  assert.ok(!out.summary.top.some((x) => x.name === '未结束 G'), 'endMs=0 不进榜');
});

test('产物按 turn 过滤，size 缺失为 null，查看/下载信息齐全', () => {
  const artifacts = [
    { name: 'a.html', path: '/tmp/a.html', turn: 7, source: 'delivered', size: 12 },
    { name: 'b.css', path: '/tmp/b.css', turn: 7, source: 'changed', size: null },
    { name: 'old.png', path: '/tmp/old.png', turn: 5, source: 'delivered', size: 99 },
  ];
  const out = summarize()({ turn: assistantTurn(), artifacts, turnNo: 7 });
  assert.equal(out.summary.round, 7);
  assert.deepEqual(out.summary.artifacts.map((a) => a.name), ['a.html', 'b.css']);
  assert.equal(out.summary.artifacts[1].size, null);
});

test('统计口径与旧悬浮卡一致：thoughtCount/toolCount 直接透传', () => {
  const out = summarize()({ turn: assistantTurn({ thoughts: 4, tools: 9 }), artifacts: [] });
  assert.equal(out.summary.thoughts, 4);
  assert.equal(out.summary.tools, 9);
});
