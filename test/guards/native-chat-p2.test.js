// P2 守卫：原生聊天连接层骨架。
// 本仓无 JVM，Kotlin 逻辑靠 MuMu 真机验证；这里只钉住「结构存在且接线正确」。
// 改动这些文件前先读 docs/superpowers/specs/2026-11-20-native-chat-data-plane-design.md §7。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};

const streamClient = read('app/src-tauri/android/native/NativeStreamClient.kt');
const chatView = nativeSource();
const shell = nativeSource();

test('SSE 客户端连回环口固定路径，不自带 PIN，带 Last-Event-ID 续传', () => {
  // 鉴权由 LineRelay 补 ?token=、proxy 统一 authCheck；Kotlin 只认路径与回环口。
  assert.match(streamClient, /const val STREAM_PATH = "\/__dsh-pocket\/native\/stream"/);
  assert.match(streamClient, /LineRelay|relayPort|47821/, '要连 LineRelay 回环口，端口从壳读取');
  assert.match(streamClient, /Last-Event-ID/, '重连要带续传游标');
  assert.match(streamClient, /HttpURLConnection/, '用 JDK 自带客户端，不装新依赖');
  assert.match(streamClient, /BufferedReader/, '按行读 SSE');
  assert.doesNotMatch(streamClient, /\?token=/, '不自己拼 PIN');
});

test('SSE 客户端按 SSE 协议拆行：id / event / data 双行，data: 后留一个空格', () => {
  assert.match(streamClient, /startsWith\("id:"\)/);
  assert.match(streamClient, /startsWith\("event:"\)/);
  assert.match(streamClient, /startsWith\("data:"\)/);
  assert.match(streamClient, /substring\(5\)\.removePrefix\(" "\)/, '按 SSE 规范剥掉 data: 后单个空格');
});

test('聊天 View 继承 FrameLayout 并持有 ShellActions', () => {
  // activity 必须是构造属性（private val），否则类方法里访问不到，真机编译会报 Unresolved reference。
  assert.match(chatView, /class NativeChatView\(private val activity: Activity, private val shell: ShellActions\)\s*:\s*FrameLayout\(activity\)/);
});

test('NativeShell 挂聊天 View，返回键按 Z 序先收二级面板', () => {
  assert.match(shell, /NativeChatView\(/, '要实例化聊天 View');
  const back = shell.slice(shell.indexOf('fun handleBack()'));
  const chatPos = back.indexOf('chatView?.open');
  assert.ok(chatPos > 0, 'handleBack 要引用聊天 View');
  const panelsPos = back.indexOf('panels.handleBack()');
  assert.ok(panelsPos > 0 && panelsPos < chatPos, '二级面板盖在聊天页之上，返回键先收面板');
});

test('SSE 客户端按 port 选回环 IP，不写死 127.0.0.1', () => {
  // 真机实测：LineRelay 绑 127.0.0.2:47821 / 127.0.0.3:47822；127.0.0.1:47821 是 Connection refused。
  assert.doesNotMatch(chatView, /host\s*=\s*"127\.0\.0\.1"/, '聊天 View 不再传死 127.0.0.1');
  assert.match(streamClient, /hostFor\(/, '客户端按 port 推导回环 IP');
  assert.match(streamClient, /RELAY_IP_A/, 'A 槽用 127.0.0.2');
  assert.match(streamClient, /RELAY_IP_B/, 'B 槽用 127.0.0.3');
});