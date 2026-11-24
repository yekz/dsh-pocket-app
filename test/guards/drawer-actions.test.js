import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => {
  try {
    return readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  } catch {
    return '';
  }
};

const drawer = () => read('app/src-tauri/android/native/DrawerView.kt');

test('点版本号就检查更新：有新版弹更新框，没有就说已是最新', () => {
  const view = drawer();
  // 以前这一行是纯展示，点不点都一样，用户自然以为「点了没反应」。
  assert.match(view, /version = Theme\.text\(activity, 10\.5f, p\.muted, Theme\.Face\.MONO\)\.apply \{/);
  assert.match(view, /setOnClickListener \{ checkUpdate\(\) \}/);
  assert.match(view, /private fun checkUpdate\(\) \{/);
  assert.match(view, /shell\.checkUpdate \{ result ->/);
  assert.match(view, /result\.info == null/, '没新版才写「已是最新」，取数失败另判');
  assert.match(view, /UpdateDialog\(activity!!, shell, result\.info\)\.show\(\)/, '有新版必须弹框，不能只写一行字');
});

test('抽屉自己的动作把反馈写在版本号那一行：底部提示条被抽屉盖住', () => {
  const view = drawer();
  assert.match(view, /fun hint\(text: String\) \{/);
  assert.match(view, /view\.removeCallbacks\(restoreVersion\)/, '连点要先撤掉上一次的还原，否则前一次的定时器会提前把字改回去');
  assert.match(view, /view\.postDelayed\(restoreVersion, 2600L\)/);
  assert.match(view, /hint\("已是最新"\)/);
  // render() 会整页重绘，别让它在反馈期间把版本号写回去。
  assert.match(view, /if \(!hinting\) paintVersion\(\)/);
});

test('刷新按钮顺手清插件缓存，反馈走抽屉那一行', () => {
  const view = drawer();
  assert.match(view, /FootButton\(activity, refresh, "刷新会话并清插件缓存"\)/);
  assert.match(view, /hint\(PluginCache\.clear\(\) \+ "，下次打开重下"\)/);
  assert.match(view, /shell\.refreshSessions \{ stopRefresh\(\) \}/);
  assert.doesNotMatch(view, /shell\.flash\(PluginCache\.clear\(\)/, '抽屉盖住底部提示条，别再用它报缓存结果');
});

test('版本号不能被临时提示永久顶掉，也不能被首次空文本卡死', () => {
  const drawer = read('app/src-tauri/android/native/DrawerView.kt');
  // 曾经按「当前文本是否以 v 开头」决定要不要画：首帧文本是空的，条件恒假，
  // 整页重绘也永远画不出版本号。
  assert.doesNotMatch(drawer, /version\?\.text\?\.startsWith\("v"\)/);
  assert.match(drawer, /if \(!hinting\) paintVersion\(\)/);
  // 提示期间要记状态，2.6 秒后清了状态再画回版本号。
  assert.match(drawer, /hinting = true/);
  assert.match(drawer, /private val restoreVersion = Runnable \{\s*\n\s*hinting = false\s*\n\s*paintVersion\(\)/);
});
