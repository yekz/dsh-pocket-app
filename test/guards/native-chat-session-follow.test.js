// 原生聊天页「底栏统计跟随当前会话」守卫。
// 真机现象：壳换了目标会话后，统计轮询按新会话取数、又被 renderedSessionId 判据丢掉，
// 底栏永久停在旧会话读数上（5 轮 138 步 / 201 tok/s），而宿主已是 6 轮 139 步 / 201.2。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource, readNative } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const chatView = nativeSource();

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('统计轮询每拍先对齐壳的目标会话', () => {
  // 轮询调度已抽到 ChatSessionController；stats/queue/card 合成一条 tick，对齐判定在 tick 内。
  const ctrl = readFileSync(new URL('../../app/src-tauri/android/native/ChatSessionController.kt', import.meta.url), 'utf8');
  const body = bodyOf(ctrl, 'private val pollTick');
  assert.ok(body.includes('syncFromShell()'), '轮询要先对齐会话，否则换会话后读数永久冻结');
  assert.match(body, /if \(syncFromShell\(\)\) return/, '已切换时本次 tick 不再补排，避免重复定时器');
});

test('syncFromShell 换会话时走重置与重连', () => {
  // 判定已抽到 ChatSessionController，View 只留薄转发。双边断言：View 验委派，控制器验副作用。
  assert.match(chatView, /private fun syncFromShell\(\): Boolean = session\.syncFromShell\(\)/,
    'View 把换会话判定委派给会话控制器');
  // 控制器命中切换后由回调执行清屏与重连，见控制器的 onSessionSwitched 注入。
  const controller = readFileSync(new URL('../../app/src-tauri/android/native/ChatSessionController.kt', import.meta.url), 'utf8');
  assert.ok(controller.includes('onSessionSwitched()'), '控制器命中切换要回调 View 做重置与重连');
  assert.ok(controller.includes('sessionIdOf()'), '目标会话由窄端口提供，不直持整个壳');
  assert.ok(
    /onSessionSwitched\s*=\s*\{\s*resetForSession\(\);\s*connect\(\)/.test(chatView),
    'View 注入的回调里：换会话先清旧画面，再重连流与历史',
  );
});

test('断线重连成功后重启统计轮询', () => {
  const body = bodyOf(chatView, 'private fun onState(');
  assert.ok(body.includes('enterWave2()'), '重连成功要推进 WAVE2 恢复轮询，否则统计停在重连前');
});

// ---- 本地已发快照归属会话控制器：换会话不能把上一会话的消息与图片带回新会话 ----

const controller = readFileSync(new URL('../../app/src-tauri/android/native/ChatSessionController.kt', import.meta.url), 'utf8');

test('pendingLocal 归会话控制器，View 不再自持', () => {
  // 边界断言：必须读具体文件，nativeSource() 拼了全部 kt，会把控制器的声明也算进来。
  const viewOnly = readNative('NativeChatView.kt');
  assert.ok(!viewOnly.includes('private val pendingLocal'),
    'NativeChatView 不该再声明 pendingLocal：它是会话状态，换会话要跟身份一起清');
  assert.match(controller, /data class PendingLocal\(/, '控制器要有本地已发快照类型（id + 文本 + 图片）');
  assert.match(controller, /private val pendingLocal = ArrayList<PendingLocal>\(\)/, '控制器持有快照队列');
  assert.match(controller, /fun addPending\(/, '发送时按 requestId 记一份快照');
  assert.match(controller, /fun pendingFor\(/, '帧按 requestId 认领本地快照');
  assert.match(controller, /fun isDrawn\(/, '已上屏的帧跳过');
  assert.match(controller, /fun peekPending\(/, '历史重画只读快照，不取走');
  assert.match(controller, /fun clearPending\(\)/, '换会话清掉全部快照');
});

test('换会话与关页都清掉本地快照', () => {
  const reset = bodyOf(controller, 'fun resetTiming()');
  assert.match(reset, /pendingLocal\.clear\(\)/, 'resetTiming 要清本地快照：换会话不能把上一会话的消息带过去');
});

test('三处异步回调共用一个会话判据', () => {
  assert.match(controller, /fun belongsTo\(sessionId: String\): Boolean/, '控制器要有统一判据');
  const belongs = bodyOf(controller, 'fun belongsTo(sessionId: String): Boolean');
  assert.ok(belongs.includes('sessionId == renderedSessionId'), '判据就是「取数时的会话仍是当前画面会话」');

  const loadHistory = bodyOf(chatView, 'private fun loadHistory()');
  assert.match(loadHistory, /session\.belongsTo\(sessionId\)/, '历史回调要判会话，否则上一会话的历史会画进新会话');

  const loadStats = bodyOf(chatView, 'private fun loadStats()');
  assert.match(loadStats, /session\.belongsTo\(sessionId\)/, '统计回调走同一判据');

  const loadQueue = bodyOf(chatView, 'private fun loadQueue()');
  assert.match(loadQueue, /session\.belongsTo\(sessionId\)/, '排队回调走同一判据');
});
