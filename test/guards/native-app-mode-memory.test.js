// 模式清单守卫：清单只从宿主来，App 侧只缓存，不内置模式名。
// 断链症状是「芯片又显示原生」「新建浮窗里没有模式」，编译与老守卫不会发现。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const memory = read('app/src-tauri/android/native/NativeModeMemory.kt');
const caps = read('lib/native/capabilities.mjs');
const shell = nativeSource();

test('模式缓存按机器分桶，同步到就落盘', () => {
  assert.match(memory, /getSharedPreferences\(PREFS/, '模式清单要写 SharedPreferences');
  assert.match(memory, /root\.put\(serverId/, '按机器 id 分桶，别把 A 电脑的模式给 B 电脑');
  assert.match(memory, /if \(fresh\.modes\.isNotEmpty\(\)\) remember\(/, '同步成功立刻落盘');
});

test('每个 App 进程每台机器只懒同步一次', () => {
  assert.match(memory, /private val synced = HashSet<String>\(\)/);
  assert.match(memory, /synchronized\(synced\) \{ synced\.add\(serverId\) \}/);
  assert.match(memory, /if \(!first && sessionId\.isEmpty\(\)\) \{\s*done\(cached\)/s, '清单重复触发只读缓存');
});

test('模式名去掉「模式」二字，但只在显示层去', () => {
  assert.match(memory, /removeSuffix\("模式"\)/, '显示名去后缀');
  assert.doesNotMatch(caps, /removeSuffix\('模式'\)/, '端点保留宿主原始名称，别在数据层改名');
});

// 网页端模式面板的 5 段完整文案；宿主只给 design 带描述，其余内置 preset 由 App 兜底。
const WEB_DESCRIPTIONS = [
  '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
  '做网页、App 界面、小程序、海报、幻灯片、图表（思维导图、路线图、架构图）：标准模式的全部工具，加上设计技能和右侧「设计工作台」实时预览。',
  '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
  'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
  '用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
];

test('内置 preset 缺描述时补网页端文案，宿主描述优先', () => {
  assert.match(memory, /builtInDescriptions/, '要有内置 preset 的中文兜底文案');
  for (const text of WEB_DESCRIPTIONS) {
    assert.ok(memory.includes(text), `缺少网页端文案：${text.slice(0, 12)}`);
  }
  assert.match(memory, /hostDesc\.ifEmpty/, '宿主给了描述时优先用宿主的，自定义 preset 不被覆盖');
});

test('能力端点提供宿主级 modes.list', () => {
  assert.match(caps, /'modes\.list'/, 'action 要进白名单');
  assert.match(caps, /remoteExportList\(\)/, '清单从宿主 agentPresets 取');
  assert.match(caps, /action !== 'modes\.list'/, '没有 sessionId 也要能拉清单');
});

test('聊天页模式芯片与新建浮窗都接了模式缓存', () => {
  const chat = read('app/src-tauri/android/native/NativeChatView.kt');
  assert.match(chat, /NativeModeMemory\.syncOnce\(/, '进会话触发懒同步');
  assert.match(chat, /NativeModeMemory\.shortName\(/, '芯片显示去掉后缀的模式名');
  assert.doesNotMatch(chat, /noteToolMode\(/, '不许再按工具名猜模式');
  assert.match(shell, /applyCurrentMode\(/, '新建会话回来要刷新芯片');
});
