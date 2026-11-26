// 原生进行中状态同步守卫（先红）：本地 busy 变化必须即刷顶栏，权威快照 running 必须回灌聊天页。
// 静态守卫只能钉接线：真正的显示时序靠模拟器上打开一条已在跑的会话验收。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const bodyOf = (source, signature) => {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const end = source.indexOf('\n  }', start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
};

const actions = () => readNative('ShellActions.kt');
const shell = () => readNative('NativeShell.kt');
const top = () => readNative('TopBarView.kt');
const chat = () => readNative('NativeChatView.kt');

test('ShellActions 提供 busy 变化回调，壳据此即刷顶栏', () => {
  assert.match(actions(), /fun onChatBusyChanged\(busy: Boolean\)/, '视图能报 busy 变化');
  assert.match(shell(), /override fun onChatBusyChanged\(busy: Boolean\)/, '壳必须实现回调');
  const method = bodyOf(shell(), 'override fun onChatBusyChanged(');
  assert.match(method, /chatBusy = busy/, '壳是 chatBusy 的唯一写入点');
  assert.match(method, /topBar\?\.setBusy\(busy\)/, '只刷呼吸点，不重算整条顶栏');
});

test('顶栏窄 setter 与 render 共用一份呼吸点逻辑', () => {
  const src = top();
  const setter = bodyOf(src, 'fun setBusy(busy: Boolean)');
  assert.match(setter, /livePulse\.visibility/, 'setter 管显隐');
  assert.match(setter, /livePulse\.setRunning\(busy\)/, 'setter 管动画启停');
  const render = bodyOf(src, 'fun render(');
  assert.match(render, /setBusy\(shell\.chatBusy\)/, 'render 走同一个 setter');
  assert.doesNotMatch(render, /livePulse\.visibility/, 'render 不再另写一份显隐');
});

test('聊天页 busy 变化走壳回调，markLive 与 close 都收口', () => {
  const src = chat();
  const setBusy = bodyOf(src, 'private fun setBusy(');
  assert.match(setBusy, /shell\.onChatBusyChanged\(next\)/, 'busy 变化立刻通知壳');
  assert.match(setBusy, /updateSendButton/, '发送/停止键照旧跟着刷');
  const markLive = bodyOf(src, 'private fun markLive(');
  assert.match(markLive, /setBusy\(true\)/, 'markLive 走统一入口');
  assert.doesNotMatch(markLive, /shell\.chatBusy\s*=/, 'markLive 不再绕过 setBusy 直写');
  const close = bodyOf(src, 'fun close()');
  assert.match(close, /setBusy\(false\)/, '关页清 busy，下次打开不继承旧态');
});

test('本地已收尾时忽略迟到快照，避免跑完又亮停止键', () => {
  const src = chat();
  const sync = bodyOf(src, 'fun syncRunning(');
  assert.match(sync, /localTerminal/, '收尾闸门挡住旧快照');
  const finish = bodyOf(src, 'private fun finishTurn(');
  assert.match(finish, /localTerminal = true/, 'turn/end 落终态');
  const abort = bodyOf(src, 'private fun abort(');
  assert.match(abort, /localTerminal = true/, '用户停止也落终态');
  const setBusy = bodyOf(src, 'private fun setBusy(');
  assert.match(setBusy, /if \(next\) localTerminal = false/, '新一轮开始开闸');
  const show = bodyOf(src, 'fun show()');
  assert.match(show, /localTerminal = false/, '换会话进页开闸');
});

test('快照 running 回灌聊天页，打开已在跑的会话立即亮停止键', () => {
  const src = chat();
  const sync = bodyOf(src, 'fun syncRunning(');
  assert.match(sync, /row\.running/, '认快照的权威运行态');
  assert.match(sync, /setBusy\(true\)/, '运行中就把本地态补齐');
  assert.match(sync, /shell\.currentSessionId/, '只认当前会话');
  const show = bodyOf(src, 'fun show()');
  assert.match(show, /syncRunning\(shell\.sessionRow\(target\)\)/, '进页当场补态，不等下一份快照');
  const impl = shell();
  const calls = (impl.match(/chatView\?\.syncRunning\(/g) || []).length;
  assert.ok(calls >= 2, '会话事件路与主动拉取路都要回灌，实测 needs 2 处');
});
