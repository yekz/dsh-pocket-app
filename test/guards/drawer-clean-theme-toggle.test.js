import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const D = 'app/src-tauri/android/native/';
const drawer = () => read(D + 'DrawerView.kt');
const glyphs = () => read(D + 'Glyphs.kt');
const shellActions = () => read(D + 'ShellActions.kt');

/** 取一个具名方法/函数的函数体，避免固定字符窗口随注释漂移。 */
function body(source, signature) {
  const at = source.indexOf(signature);
  assert.ok(at >= 0, `找不到 ${signature}`);
  const open = source.indexOf('{', at);
  const close = source.indexOf('\n  }', open);
  assert.ok(close > open, `${signature} 没有找到函数体结尾`);
  return source.slice(open, close);
}

test('清理按钮沿用刷新动作，但图标和标签都换成清理语义', () => {
  const view = drawer();
  const g = glyphs();
  assert.match(g, /class Clean\(/, 'Glyphs 要有新的清理图标，不复用旋转刷新箭头');
  assert.match(view, /cleanGlyph\s*=\s*Glyphs\.Clean\(/, '抽屉底栏用清理图标');
  assert.match(view, /FootButton\(activity, clean, "清理缓存并刷新会话"\)/, '标签改成清理语义');
  assert.match(view, /PluginCache\.clear\(\)/, '清理仍清插件缓存');
  assert.match(view, /shell\.refreshSessions/, '清理仍重拉会话');
  // 下拉手势仍用旧刷新图标：它不是清理按钮，别混成同一个语义。
  assert.match(view, /pullGlyph\s*=\s*Glyphs\.Refresh\(/, '下拉反馈继续用刷新箭头');
});

test('清理按钮旁边有日夜切换按钮，图标随当前明暗变化', () => {
  const view = drawer();
  const g = glyphs();
  assert.match(g, /class ThemeToggle\(/, 'Glyphs 要有独立的日夜图标');
  assert.match(view, /themeGlyph\s*=\s*Glyphs\.ThemeToggle\(/, '底栏要有日夜图标');
  assert.match(view, /FootButton\(activity, theme, "切换日夜主题"\)/, '底栏要有日夜按钮');
  assert.match(view, /fun toggleTheme\(\)/, '抽屉要有切换主题入口');
  assert.match(view, /setMode\(/, '切换后要换图标形态');
});

test('手动主题只切原生壳，不下发网页或持久化偏好', () => {
  const view = drawer();
  const section = body(view, 'fun toggleTheme()');
  assert.match(section, /Theme\.setOverride\(/, '手动切换要写进程内覆盖');
  assert.match(section, /shell\.applyTheme\(\)/, '只让原生壳重挂，不碰 WebView');
  assert.doesNotMatch(section, /prefs\.edit\(\)/, '手动选择不持久化');
  assert.doesNotMatch(section, /eval\(|loadUrl\(|setDefaultNightMode/, '不下发网页，也不改系统 uiMode');
});

test('系统日夜变化立即接管：清除手动覆盖并重挂', () => {
  const patch = read('tools/patch-android-gradle.mjs');
  const onConfig = body(patch, 'override fun onConfigurationChanged(newConfig: Configuration)');
  const remount = body(patch, 'fun applyTheme()');
  assert.match(onConfig, /Theme\.clearOverride\(\)/, '系统变化要清掉手动覆盖');
  assert.match(onConfig, /lastNight = night/, '系统变化要更新基准');
  assert.match(onConfig, /applyTheme\(\)/, '系统变化要重挂');
  assert.match(remount, /shell\?\.unmount\(\)/, '换主题要拆旧壳');
  assert.match(remount, /installNativeShell\(web\)/, '拆完要重挂');
});

test('主题切换经 ShellActions 暴露，不把 Activity 强转扩散到视图', () => {
  const actions = shellActions();
  const view = drawer();
  assert.match(actions, /fun applyTheme\(\)/, '壳要暴露重挂入口');
  assert.match(view, /shell\.applyTheme\(\)/, '抽屉只调窄接口');
});

test('网页兜底抽屉同步换清理图标并加日夜按钮', () => {
  const html = read('app/index.html');
  const js = read('app/src/main.js');
  const css = read('app/src/style.css');
  assert.match(html, /id="drawerClean"/, '网页兜底抽屉要有清理按钮');
  assert.match(html, /id="drawerTheme"/, '网页兜底抽屉要有日夜按钮');
  assert.doesNotMatch(html, /M21 12a9 9 0 1 1-2\.64-6\.36/, '旧刷新箭头不再当清理图标');
  assert.match(js, /drawerClean.*addEventListener|addEventListener\(.*drawerClean/, '清理按钮要接线');
  assert.match(js, /drawerTheme.*addEventListener|addEventListener\(.*drawerTheme/, '日夜按钮要接线');
  assert.match(css, /html\[data-theme-override=/, '手动主题用 html 属性覆盖');
  assert.match(css, /@media \(prefers-color-scheme: dark\)/, '系统主题仍是默认来源');
});
