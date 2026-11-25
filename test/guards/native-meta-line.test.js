// 线路读数归位：原生模式放统计行，网页模式回顶栏。
// 统计行文案缩写：缓存 → 缓，上下文 → 文。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative, nativeSource } from '../helpers/native-source.js';

const chat = () => readNative('NativeChatView.kt');
const top = () => readNative('TopBarView.kt');

test('顶栏按视图模式隐藏/显示线路 meta', () => {
  const src = top();
  assert.match(src, /bootstrap\.viewMode\s*==\s*"native"/, '顶栏要认原生模式');
  assert.match(src, /meta\.visibility/, 'meta 可见性随模式切换');
});

test('统计行带线路延时与实时网速', () => {
  const src = chat();
  assert.match(src, /lineReadout\(\)/, '统计行要取线路读数');
  assert.match(src, /LineRelay\.bytesPerSecond\(\)/, '网速来自统一读数');
  assert.match(src, /metaTick/, '网速要定时刷新，不能等 2.5s 统计轮询');
});

test('统计行缓存用全称，上下文数字已删只留圆环', () => {
  assert.doesNotMatch(chat(), /"上下文 " \+/, '统计行不再写上下文');
  const src = chat();
  assert.match(src, /"缓存 " \+/, '缓存恢复全称');
  assert.doesNotMatch(src, /"缓 " \+/, '不再用缓缩写');
  assert.doesNotMatch(src, /append\("文 "\)/, '文 前缀已删，占比只用圆环');
});

test('原生模式统计行不再可点切回网页模式', () => {
  const block = /composerMeta = Theme\.text\(activity[\s\S]{0,600}?\n    \}/.exec(chat())?.[0];
  assert.ok(block, '找不到统计行定义块');
  assert.doesNotMatch(block, /toggleViewMode|setOnClickListener|isClickable|isFocusable/,
    '统计行只显示读数，模式切换入口留在顶栏');
});

test('工具名 bash/pwsh 显示为脚本', () => {
  const src = nativeSource();
  assert.match(src, /"bash" -> "脚本"/);
  assert.match(src, /"pwsh" -> "脚本"/);
});
