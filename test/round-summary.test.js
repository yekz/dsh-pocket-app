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
  assert.equal(out.summary.steps, null);
  assert.equal(out.summary.tokPerSecond, null);
  assert.equal(out.summary.firstTokenAvgMs, null);
  assert.equal(out.summary.modelMs, null);
  assert.equal(out.summary.toolMs, null);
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
    { name: 'b.css', path: '/tmp/b.css', turn: 7, source: 'delivered', size: null },
    { name: 'old.png', path: '/tmp/old.png', turn: 5, source: 'delivered', size: 99 },
  ];
  const out = summarize()({ turn: assistantTurn(), artifacts, turnNo: 7 });
  assert.equal(out.summary.round, 7);
  assert.deepEqual(out.summary.artifacts.map((a) => a.name), ['a.html', 'b.css']);
  assert.equal(out.summary.artifacts[1].size, null);
});

test('本轮产物只收 present 交付文件，文件变更留在右抽屉', () => {
  const artifacts = [
    { name: 'present.html', path: '/tmp/present.html', turn: 7, source: 'delivered', size: 12 },
    { name: 'changed.css', path: '/tmp/changed.css', turn: 7, source: 'changed', size: 30 },
    { name: 'unknown.txt', path: '/tmp/unknown.txt', turn: 7, size: 5 },
  ];
  const out = summarize()({ turn: assistantTurn(), artifacts, turnNo: 7 });
  assert.deepEqual(out.summary.artifacts.map((a) => a.name), ['present.html'],
    '只有 present 交付文件进总结卡，changed 与无来源标记的不进');
});

test('统计口径与旧悬浮卡一致：thoughtCount/toolCount 直接透传', () => {
  const out = summarize()({ turn: assistantTurn({ thoughts: 4, tools: 9 }), artifacts: [] });
  assert.equal(out.summary.thoughts, 4);
  assert.equal(out.summary.tools, 9);
});

test('步骤按本轮 step/end 计数，不含其它轮', () => {
  const events = [
    { type: 'turn/start', time: 1000, data: { turn: 7 } },
    { type: 'step/start', time: 1100, data: { turn: 7, step: 1 } },
    { type: 'step/end', time: 1200, data: { turn: 7, step: 1 } },
    { type: 'step/start', time: 1300, data: { turn: 7, step: 2 } },
    { type: 'step/end', time: 1400, data: { turn: 7, step: 2 } },
    { type: 'step/end', time: 1500, data: { turn: 8, step: 1 } },
  ];
  const out = summarize()({ turnNo: 7, turn: assistantTurn({ turn: 7 }), events });
  assert.equal(out.summary.round, 7);
  assert.equal(out.summary.steps, 2);
});

test('输出速度按本轮解码 token 总量除以解码总时长，不平均各步速度', () => {
  const events = [
    { type: 'turn/start', time: 900, data: { turn: 7 } },
    { type: 'step/start', time: 1000, data: { turn: 7, step: 1 } },
    { type: 'assistant/attempt', time: 1600, data: { turn: 7, step: 1, stream: [
      { type: 'text-chunks', time0: 1500, dt: [], texts: ['首'] },
    ] } },
    { type: 'assistant/message', time: 2500, data: { turn: 7, step: 1, stream: [], usage: { outputTokens: 10 } } },
    { type: 'step/end', time: 2600, data: { turn: 7, step: 1 } },
    { type: 'step/start', time: 3000, data: { turn: 7, step: 2 } },
    { type: 'assistant/message', time: 3700, data: { turn: 7, step: 2, stream: [
      { type: 'chunk', time: 3200, chunk: { type: 'text-delta', text: '次' } },
    ], usage: { outputTokens: 20 } } },
    { type: 'step/end', time: 3800, data: { turn: 7, step: 2 } },
  ];
  const out = summarize()({ turnNo: 7, turn: assistantTurn({ turn: 7 }), events });
  assert.equal(out.summary.tokPerSecond, 20);
});

test('首 token 平均只含有首 token 的步，步内重试不覆盖首个时间', () => {
  const events = [
    { type: 'turn/start', time: 900, data: { turn: 7 } },
    { type: 'step/start', time: 1000, data: { turn: 7, step: 1 } },
    { type: 'assistant/attempt', time: 1600, data: { turn: 7, step: 1, stream: [
      { type: 'text-chunks', time0: 1500, dt: [], texts: ['首'] },
    ] } },
    { type: 'assistant/attempt', time: 1900, data: { turn: 7, step: 1, stream: [
      { type: 'text-chunks', time0: 1800, dt: [], texts: ['重试'] },
    ] } },
    { type: 'assistant/message', time: 2500, data: { turn: 7, step: 1, stream: [], usage: { outputTokens: 10 } } },
    { type: 'step/end', time: 2600, data: { turn: 7, step: 1 } },
    { type: 'step/start', time: 3000, data: { turn: 7, step: 2 } },
    { type: 'assistant/message', time: 5000, data: { turn: 7, step: 2, stream: [
      { type: 'text-chunks', time0: 4500, dt: [], texts: ['次'] },
    ], usage: { outputTokens: 20 } } },
    { type: 'step/end', time: 5100, data: { turn: 7, step: 2 } },
    { type: 'step/start', time: 6000, data: { turn: 7, step: 3 } },
    { type: 'step/end', time: 6500, data: { turn: 7, step: 3 } },
  ];
  const out = summarize()({ turnNo: 7, turn: assistantTurn({ turn: 7 }), events });
  assert.equal(out.summary.firstTokenAvgMs, 1000);
});

test('首 token 识别压缩流的 dt 重建时间与带名称的工具调用', () => {
  const events = [
    { type: 'turn/start', time: 900, data: { turn: 7 } },
    { type: 'step/start', time: 1000, data: { turn: 7, step: 1 } },
    { type: 'assistant/message', time: 2000, data: { turn: 7, step: 1, stream: [
      { type: 'text-chunks', time0: 1100, dt: [20, 30], texts: ['', '', 'x'] },
    ], usage: { outputTokens: 1 } } },
    { type: 'step/end', time: 2100, data: { turn: 7, step: 1 } },
    { type: 'step/start', time: 3000, data: { turn: 7, step: 2 } },
    { type: 'assistant/message', time: 4000, data: { turn: 7, step: 2, stream: [
      { type: 'tool-call-chunks', time0: 3500, dt: [], args: [''], id: 'c1', name: 'read' },
    ], usage: { outputTokens: 1 } } },
    { type: 'step/end', time: 4100, data: { turn: 7, step: 2 } },
  ];
  const out = summarize()({ turnNo: 7, turn: assistantTurn({ turn: 7 }), events });
  assert.equal(out.summary.firstTokenAvgMs, 325);
});

test('模型用时只累加组装出消息的步，取消步不计时', () => {
  const events = [
    { type: 'turn/start', time: 900, data: { turn: 7 } },
    { type: 'step/start', time: 1000, data: { turn: 7, step: 1 } },
    { type: 'assistant/message', time: 2500, data: { turn: 7, step: 1, stream: [], usage: { outputTokens: 10 } } },
    { type: 'step/end', time: 2600, data: { turn: 7, step: 1 } },
    { type: 'step/start', time: 4000, data: { turn: 7, step: 2 } },
    { type: 'assistant/message', time: 6000, data: { turn: 7, step: 2, stream: [], usage: { outputTokens: 20 } } },
    { type: 'step/end', time: 6100, data: { turn: 7, step: 2 } },
    { type: 'step/start', time: 7000, data: { turn: 7, step: 3 } },
    { type: 'step/end', time: 8000, data: { turn: 7, step: 3 } },
  ];
  const out = summarize()({ turnNo: 7, turn: assistantTurn({ turn: 7 }), events });
  assert.equal(out.summary.modelMs, 3500);
});

test('工具调用用时按 callId 配对累加，未匹配与其它轮不计', () => {
  const events = [
    { type: 'turn/start', time: 900, data: { turn: 7 } },
    { type: 'tool/call', time: 2000, data: { turn: 7, step: 1, callId: 'c1', name: 'read' } },
    { type: 'tool/call', time: 4000, data: { turn: 7, step: 2, callId: 'c2', name: 'bash' } },
    { type: 'tool/result', time: 3500, data: { turn: 7, step: 1, message: { source: { callId: 'c1' } } } },
    { type: 'tool/result', time: 6000, data: { turn: 7, step: 2, message: { source: { callId: 'c2' } } } },
    { type: 'tool/call', time: 6500, data: { turn: 7, step: 2, callId: 'missing', name: 'wait' } },
    { type: 'tool/call', time: 100, data: { turn: 8, step: 1, callId: 'other', name: 'read' } },
    { type: 'tool/result', time: 900, data: { turn: 8, step: 1, message: { source: { callId: 'other' } } } },
  ];
  const out = summarize()({ turnNo: 7, turn: assistantTurn({ turn: 7 }), events });
  assert.equal(out.summary.toolMs, 3500);
});

test('旧日志真人消息不带 turn 时，按后续权威事件识别本轮起点', () => {
  const events = [
    { type: 'user/message', time: 900, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '旧日志问题' }] } },
    { type: 'step/start', time: 1000, data: { turn: 7, step: 1 } },
    { type: 'assistant/message', time: 2000, data: { turn: 7, step: 1, stream: [
      { type: 'text-chunks', time0: 1500, dt: [], texts: ['答'] },
    ], usage: { outputTokens: 10 } } },
    { type: 'step/end', time: 2100, data: { turn: 7, step: 1 } },
  ];
  const out = summarize()({ turnNo: 7, turn: assistantTurn({ turn: 7 }), events });
  assert.equal(out.summary.steps, 1);
  assert.equal(out.summary.tokPerSecond, 20);
  assert.equal(out.summary.firstTokenAvgMs, 500);
  assert.equal(out.summary.modelMs, 1000);
});

test('完全没有权威 turn 的旧日志按真人消息序号归属本轮', () => {
  const events = [
    { type: 'user/message', time: 900, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '旧日志问题' }] } },
    { type: 'step/start', time: 1000, data: { step: 1 } },
    { type: 'assistant/message', time: 2000, data: { step: 1, stream: [
      { type: 'text-chunks', time0: 1500, dt: [], texts: ['答'] },
    ], usage: { outputTokens: 10 } } },
    { type: 'step/end', time: 2100, data: { step: 1 } },
  ];
  const out = summarize()({ turnNo: 1, turn: assistantTurn(), events });
  assert.equal(out.summary.round, 1);
  assert.equal(out.summary.steps, 1);
  assert.equal(out.summary.tokPerSecond, 20);
  assert.equal(out.summary.firstTokenAvgMs, 500);
  assert.equal(out.summary.modelMs, 1000);
});

test('事件窗口缺本轮起点时六项指标全部为 null，不把半窗当整轮', () => {
  const events = [
    { type: 'step/start', time: 1000, data: { turn: 7, step: 3 } },
    { type: 'assistant/message', time: 2000, data: { turn: 7, step: 3, stream: [
      { type: 'text-chunks', time0: 1500, dt: [], texts: ['半窗'] },
    ], usage: { outputTokens: 10 } } },
    { type: 'step/end', time: 2100, data: { turn: 7, step: 3 } },
  ];
  const out = summarize()({ turnNo: 7, turn: assistantTurn({ turn: 7 }), events });
  assert.equal(out.summary.round, null, '半窗不能把猜测的轮号当完整统计');
  for (const field of ['steps', 'tokPerSecond', 'firstTokenAvgMs', 'modelMs', 'toolMs']) {
    assert.equal(out.summary[field], null, field + ' 缺起点时必须为空');
  }
});

test('无权威 turn 的半窗也不显示猜测轮号', () => {
  const events = [
    { type: 'step/start', time: 1000, data: { step: 3 } },
    { type: 'assistant/message', time: 2000, data: { step: 3, stream: [
      { type: 'text-chunks', time0: 1500, dt: [], texts: ['半窗'] },
    ], usage: { outputTokens: 10 } } },
    { type: 'step/end', time: 2100, data: { step: 3 } },
  ];
  const out = summarize()({ turnNo: 1, turn: assistantTurn(), events });
  assert.equal(out.summary.round, null);
  assert.equal(out.summary.steps, null);
});
