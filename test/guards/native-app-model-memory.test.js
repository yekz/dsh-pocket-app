// 上次模型记忆在 App 侧：按机器 id 存 SharedPreferences，新建会话后调既有 models.select 生效。
// 只做源码守卫；行为靠真机验收。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const source = nativeSource();
const chat = readNative('NativeChatView.kt');
const shell = readNative('NativeShell.kt');

const bodyOf = (text, sig) => {
  const start = text.indexOf(sig);
  assert.ok(start > -1, `找不到 ${sig}`);
  const end = text.indexOf('\n  }', start);
  return end < 0 ? text.slice(start) : text.slice(start, end);
};

test('App 有按机器分桶的模型记忆存储', () => {
  const memory = readNative('NativeModelMemory.kt');
  assert.match(memory, /getSharedPreferences\(PREFS/);
  assert.match(memory, /root\.put\(serverId/, '按机器 id 分桶，不能全局一份');
  assert.match(memory, /fun last\(/);
  assert.match(memory, /fun remember\(/);
});

test('模型弹层点选成功后写记忆', () => {
  const select = bodyOf(chat, 'private fun selectModel(');
  assert.match(select, /NativeModelMemory\.remember\(/);
  assert.match(select, /shell\.currentServerId/);
});

test('新建会话后调既有 models.select 应用记忆', () => {
  const apply = bodyOf(chat, 'fun applyRememberedModel(');
  assert.match(apply, /NativeModelMemory\.last\(/);
  assert.match(apply, /"action", "models\.select"/);
  const newSession = bodyOf(shell, 'override fun newSession(');
  assert.match(newSession, /chatView\?\.applyRememberedModel\(/);
});

test('应用过的会话不被宿主默认 current 覆盖芯片', () => {
  const load = bodyOf(chat, 'private fun loadCurrentModel(');
  assert.match(load, /rememberedAppliedSessionId/, '回读时要有本机选择的判据');
  assert.match(load, /applyModelLabel\(/, '仍保留宿主默认路径的芯片更新');
});

test('切会话按会话投影显示各自的模型，不用宿主全局默认', () => {
  const models = readNative('Models.kt');
  assert.match(models, /data class ModelTag\([^)]*provider/, '会话行要带 provider');
  assert.match(models, /provider = Json\.str\(m, "provider"\)/);
  const load = bodyOf(chat, 'private fun loadCurrentModel(');
  assert.match(load, /sessionModelTag\(sessionId\)/, '优先读会话自己的模型');
  assert.match(load, /sessionPicks\[sessionId\]/, '本进程点选过的会话优先于快照');
  const helper = bodyOf(chat, 'private fun sessionModelTag(');
  assert.match(helper, /shell\.sessionRow\(/, '壳提供全量会话投影查询');
  const iface = readNative('ShellActions.kt');
  assert.match(iface, /fun sessionRow\(/);
});

test('不新增监听面或新端点', () => {
  assert.ok(!source.includes('native-last-model'), 'Kotlin 侧不引用插件侧旧状态');
});
