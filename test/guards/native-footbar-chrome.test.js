// 原生模式底栏守卫：冷启动与横竖屏切换后，两端抽屉键与横屏键都要保持隐藏。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';
const root = new URL('../../', import.meta.url);
const foot = readFileSync(new URL('app/src-tauri/android/native/FootBarView.kt', root), 'utf8');
const shell = nativeSource();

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

test('底栏记住原生模式，横竖屏切换不把两端按键改回可见', () => {
  assert.match(foot, /private var nativeChromeHidden = false/, '要有原生模式状态位');
  const setter = bodyOf(foot, 'fun setNativeChrome(');
  assert.match(setter, /nativeChromeHidden = hidden/, '设置时记住状态');
  assert.match(setter, /applyChromeVisibility()/, '统一走可见性收口');
  const applyLayout = bodyOf(foot, 'private fun applyLayout(');
  assert.doesNotMatch(applyLayout, /left\.visibility = VISIBLE/, '布局切换不得直接恢复左端按键');
  const visible = bodyOf(foot, 'private fun applyChromeVisibility(');
  assert.match(visible, /nativeChromeHidden \|\| landscape/, '左端在横屏或原生模式都隐藏');
  assert.match(visible, /right\.visibility = if \(nativeChromeHidden\)/, '右端在原生模式隐藏');
});

test('冷启动 bootstrap 到齐后强制原生并刷新顶栏与设置面板', () => {
  const start = shell.indexOf('bootstrap = if (viewModeToggledThisSession)');
  assert.notEqual(start, -1, 'bootstrap 赋值点（强制原生）');
  const after = shell.slice(start, start + 900);
  assert.match(after, /parsed\.copy\(viewMode = "native"\)/, '未点过切换时冷启动强制原生');
  assert.match(after, /renderTopBar\(\)/, '顶栏按新模式重画');
  assert.match(after, /panels\.renderSettings\(\)/, '设置面板跟着刷新');
  assert.doesNotMatch(after, /setNativeChrome\(/, '底栏已移除，不再收口两端按键');
});
