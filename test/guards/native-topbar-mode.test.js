// native-topbar-mode 守卫：原生顶栏只在「原生模式 + 竖屏」出现。
//
// 网页模式的正文是完整 DSH 网页，它自带顶栏；原生顶栏是盖在 WebView 之上的 View，
// 留着就会占掉顶部高度把网页顶栏压住。切回原生的入口在抽屉底部，不依赖这颗顶栏。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SHELL = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/NativeShell.kt'), 'utf8');

test('顶栏可见性把网页模式一并判掉，不只看横竖屏', () => {
  const at = SHELL.indexOf('private fun topBarVisibility()');
  assert.ok(at !== -1, 'NativeShell.kt 必须有 topBarVisibility()');
  const body = SHELL.slice(at, at + 400);
  assert.ok(body.includes('isLandscape()'), '横屏仍然要收起顶栏');
  assert.ok(
    body.includes('viewMode != "native"'),
    '网页模式必须收起原生顶栏，否则它会盖住 DSH 网页自己的顶栏',
  );
});

test('所有顶栏显隐都走同一个判据，没有旁路直接设 VISIBLE', () => {
  // 只认赋值（`topBar?.visibility = ...`），`== View.VISIBLE` 那种只读判断不算旁路。
  const assignments = SHELL.match(/topBar\?\.visibility\s*=(?!=)\s*[^\n]+/g) || [];
  assert.ok(assignments.length > 0, '应当存在顶栏显隐赋值');
  for (const line of assignments) {
    assert.ok(
      line.includes('topBarVisibility()'),
      '顶栏显隐必须经 topBarVisibility()，不允许旁路写死：' + line.trim(),
    );
  }
});

test('切回原生的入口在抽屉底部，不依赖顶栏', () => {
  const drawer = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/DrawerView.kt'), 'utf8');
  assert.ok(
    drawer.includes('shell.toggleViewMode()'),
    '抽屉底部必须有模式切换键：顶栏在网页模式收起后，它是唯一入口',
  );
});