// 守卫：tools/patch-android-gradle.mjs 是 `npm run android` 的 preandroid，
// 它一旦引用未导入的符号，打包会在第一步就 ReferenceError（2026-11-14 实际踩过：
// 51242be 加了 ensurePermissions 调用却没加 import，0.3.59 的安卓包直接构建不出来）。
// 这里按「调用 → 必须 import」锁住，避免同类漏改再进构建才暴露。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const srcPath = fileURLToPath(new URL('../../tools/patch-android-gradle.mjs', import.meta.url));
const src = readFileSync(srcPath, 'utf8');

test('patch-android 调用的列表权限函数必须从 manifest-permissions 导入', () => {
  const calls = src.match(/\b(ensurePermissions|declaredPermissions|ensureServiceDeclaration|REQUIRED_PERMISSIONS)\b/g) ?? [];
  const used = new Set(calls.filter((name) => !/^\s*\/\//.test(name)));
  assert.ok(used.size > 0, 'patch-android 应当用 manifest-permissions 的规则表处理清单权限');

  const importLine = src.match(/import\s*\{([^}]*)\}\s*from\s*['"]\.\/manifest-permissions\.mjs['"]/);
  assert.ok(importLine, 'patch-android 必须 import tools/manifest-permissions.mjs');
  for (const name of used) {
    assert.ok(
      new RegExp(`\\b${name}\\b`).test(importLine[1]),
      `patch-android 用到 ${name} 却没从 manifest-permissions 导入，preandroid 会抛 ReferenceError`,
    );
  }
});

test('patch-android 遇到权限没写进清单时直接报错，不打印「已声明」', () => {
  assert.match(
    src,
    /if\s*\(\s*missing\.length\s*\)\s*\{\s*throw new Error/,
    '模板结构变了导致权限漏写时必须抛错停下构建',
  );
});

test('前台保活服务在模板里成类、拉起、且带 dataSync 声明', () => {
  // 进程被 Doze / ROM 冻结后，页面的 4 秒通知轮询拿不到 CPU —— 前台服务是唯一的解。
  // 三处缺一不可：Manifest 声明（上面 ensureServiceDeclaration）、Kotlin 服务类、onCreate 拉起。
  assert.match(src, /class NotifyKeepAliveService\s*:\s*Service\(\)/, 'MainActivity 模板里要有保活服务类');
  assert.match(src, /startForeground\s*\(KEEPALIVE_NOTIFY_ID/, '服务必须在 5 秒窗口内 startForeground，否则崩');
  assert.match(src, /START_STICKY/, '系统回收后要自动重建常驻服务');
  assert.match(src, /startKeepAlive\s*\(\)/, 'onCreate 要拉起保活服务');
  assert.match(
    src,
    /ContextCompat\.startForegroundService\(this, Intent\(this, NotifyKeepAliveService::class\.java\)\)/,
    'Android 8+ 必须用 startForegroundService，普通 startService 会抛 IllegalStateException',
  );
  assert.match(src, /\.NotifyKeepAliveService/, 'Manifest 里声明的服务名要与 Kotlin 类对上');
  assert.match(src, /['"]dataSync['"]/, 'Android 14+ 的 dataSync 前台服务类型必须声明');
});
