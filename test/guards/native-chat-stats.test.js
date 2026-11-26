// 原生底栏统计接线守卫：NativeChatView 必须从 /native/stats 投影端点取四项统计。
// Kotlin 行为靠 MuMu 真机验证；这里钉住接线与格式形状。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const chat = readNative('NativeChatView.kt');
const stream = read('app/src-tauri/android/native/NativeStreamClient.kt');
const bodyOf = (src, sig) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  const e = src.indexOf('\n  }', s);
  return e < 0 ? src.slice(s) : src.slice(s, e);
};

test('NativeStreamClient 定义并拉取 stats 端点', () => {
  assert.ok(/NATIVE_STATS_PATH\s*=\s*"\/__dsh-pocket\/native\/stats"/.test(stream), 'stats 路径要是具名常量');
  assert.ok(/fun fetchStats\(/.test(stream), '要有 fetchStats 方法');
});

test('NativeChatView 连接后拉取真实投影统计', () => {
  assert.ok(chat.includes('fetchStats('), '必须调 fetchStats');
  const c = bodyOf(chat, 'private fun connect()');
  assert.ok(c.includes('loadStats(') || chat.includes('loadStats('), '连接流程要触发统计加载');
});

test('updateMeta 读投影字段，不再读 usage.contextWindow', () => {
  const m = bodyOf(chat, 'private fun updateMeta()');
  assert.ok(m.length > 0, 'updateMeta 必须存在');
  assert.ok(/turns|steps/.test(m), '要显示轮数/步数');
  assert.ok(m.includes('tokPerSecond'), 'tok/s 取投影字段');
  assert.ok(m.includes('cacheHitPercent'), '缓存命中取投影字段');
  assert.ok(m.includes('contextPercent'), '上下文占用取投影字段');
  assert.doesNotMatch(m, /u\.opt(L|Double|String)\("contextWindow"/, '不得再从 usage 变量算 contextWindow（SSE 从不带这个字段）');
});

test('updateMeta 把首 token 平均并进统计行', () => {
  const m = bodyOf(chat, 'private fun updateMeta()');
  assert.ok(m.length > 0, 'updateMeta 必须存在');
  assert.ok(m.includes('ttftAverageMs'), '统计行要读端点折出的 TTFT 字段');
  assert.ok(/TTFT/.test(m), '统计行要有 TTFT 标签，不能只画数值');
  assert.match(m, /if \([^)]*ttft[^)]*\)/, '缺 TTFT 时要跳过这一段，不能画 0');
});

test('TTFT 排在统计行第二项，读数不带「秒」字', () => {
  const m = bodyOf(chat, 'private fun updateMeta()');
  const parts = m.match(/val parts = listOf\(([^)]*)\)/);
  assert.ok(parts, '统计行应有一处 listOf 拼装');
  const cells = parts[1].split(',').map((cell) => cell.trim());
  assert.deepEqual(cells.slice(0, 3), ['count', 'ttftText', 'speed'], 'TTFT 要紧跟轮步，排在第二项');
  assert.doesNotMatch(m, /formatFirstTokenAvg\(/, '统计行不能复用总结卡带「秒」字的格式化');
  const fmt = bodyOf(chat, 'private fun formatTtft(');
  assert.ok(fmt.length > 0, '统计行要有独立的紧凑格式化');
  assert.doesNotMatch(fmt, /秒/, '紧凑格式化不写「秒」字');
});

test('统计周期性刷新，随会话推进更新步数', () => {
  // 轮询调度已抽到 ChatSessionController，tick 取数经 onStatsTick 回调留在本页。
  const ctrl = readNative('ChatSessionController.kt');
  assert.ok(/private var statsPoll: Runnable\? = null/.test(ctrl), '要有 statsPoll 轮询句柄字段');
  assert.ok(/STATS_POLL_MS\s*=/.test(ctrl), '轮询间隔要是具名常量');
  assert.ok(/POLL_TICK_MS\s*=/.test(ctrl), '统一 tick 周期要是具名常量');
  assert.ok(/fun startAllPolls\(/.test(ctrl), '要有一处起齐三条轮询');
  assert.ok(/fun stopAllPolls\(/.test(ctrl), '要有一处停掉三条轮询');
  const sp = bodyOf(ctrl, 'private val pollTick');
  assert.ok(/onStatsTick\(\)/.test(sp), '统一 tick 经统计回调刷新统计');
  assert.ok(/STATS_POLL_MS\s*\/\s*POLL_TICK_MS/.test(sp), '统计按 STATS_POLL_MS 换算成拍数触发');
  assert.ok(/postDelayed\(this, POLL_TICK_MS\)/.test(sp), '统一 tick 按 POLL_TICK_MS 重排');
  assert.ok(/onStatsTick = \{[^}]*loadStats\(\)/.test(chat), '本页把 loadStats 注入为统计 tick（允许在途门外层）');
  const c = bodyOf(chat, 'fun connect()');
  assert.ok(/startStatsPoll\(\)/.test(c), '就绪后要启动统计轮询');
  const cl = bodyOf(chat, 'fun close()');
  assert.ok(/stopStatsPoll\(\)/.test(cl), 'close 要停掉统计轮询');
  const rs = bodyOf(chat, 'private fun resetForSession()');
  assert.ok(/stopStatsPoll\(\)/.test(rs), '换会话要停掉统计轮询');
});

test('统计首波与轮询在就绪后立刻启动，不等 SSE CONNECTED', () => {
  // /native/stats 是本机短路端点，读宿主投影不需要 SSE 长连。把它留在 WAVE2
  // 会让 SSE 退避 500ms→15s 期间统计行一直「等待统计」，这是本次提速的根因。
  const c = bodyOf(chat, 'fun connect()');
  assert.ok(c.length > 0, '要找到 connect 切片');
  assert.match(c, /loadStats\(\)/, 'connect 就绪后要立即拉一次统计');
  assert.match(c, /startStatsPoll\(\)/, 'connect 就绪后要立即起统计轮询');
  const w2 = bodyOf(chat, 'private fun loadWave2()');
  assert.doesNotMatch(w2, /loadStats\(\)/, 'WAVE2 不得重复拉统计');
  assert.doesNotMatch(w2, /startStatsPoll\(\)/, 'WAVE2 不得重复起统计轮询');
});
