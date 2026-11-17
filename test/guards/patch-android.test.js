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
  const calls = src.match(/\b(ensurePermissions|declaredPermissions|ensureServiceDeclaration|ensureWindowSoftInputMode|REQUIRED_PERMISSIONS)\b/g) ?? [];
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

// 输入法遮挡输入框：manifest 要在 MainActivity 声明 adjustResize，键盘弹起时窗口才缩小。
// 只改 insets 不改 manifest 不生效（默认 adjustPan 不缩窗口），所以必须真的接线调用。
test('patch-android 把 adjustResize 写进 MainActivity', () => {
  assert.match(
    src,
    /ensureWindowSoftInputMode\(/,
    'patch-android 必须调用 ensureWindowSoftInputMode 给 activity 声明 adjustResize',
  );
});

// 只打包 arm64：真机都是 arm64，x86_64 的 .so 是 cargo 交叉编译带进来的，
// 用户用不到还白占一半 APK 体积。abiFilters 必须写进 patch 脚本，否则
// preandroid 重铺 build.gradle.kts 后 x86_64 又会混进来。
test('patch-android 用 abiFilters 把 APK 限制在 arm64-v8a', () => {
  assert.match(src, /abiFilters/, 'patch-android 必须给 build.gradle.kts 写 abiFilters 只留 arm64');
  assert.match(
    src,
    /abiFilters\s*\+=?\s*listOf\(\s*["']arm64-v8a["']\s*\)/,
    'abiFilters 的值只能是 arm64-v8a，不能把 x86_64 也放进来',
  );
});

// 方案 B：WebView 用 bottomMargin 让位键盘，但 adjustResize 已经把窗口缩小了。
// 若把 ime.bottom 直接加到 bars.bottom 上就是双重扣减，输入框上方会多出一块空白。
// 正确姿势是两者取较大值：键盘收起时 ime.bottom=0 用系统栏高度，弹出时用键盘高度。
test('applyBarsPadding 取系统栏与键盘 insets 的较大值，避免双重扣减', () => {
  assert.match(src, /WindowInsetsCompat\.Type\.ime\(\)/, '要读 ime() insets 才知道键盘高度');
  assert.match(
    src,
    /maxOf\s*\(\s*bars\.bottom\s*,/,
    'bottomMargin 必须取 bars.bottom 与 ime.bottom 的较大值（maxOf），不能相加（相加 = adjustResize + ime 双重扣减）',
  );
});

// 用户要求「任务完成」也弹横幅（原来 done 走 DEFAULT 只进通知栏）。
// 渠道重要度决定会不会弹横幅，done 必须升到 HIGH，和 ask/plan/approval/error 一致。
test('任务完成 done 渠道用 IMPORTANCE_HIGH，弹横幅', () => {
  assert.match(
    src,
    /"done"\s*->\s*NotifyChannel\(CHANNEL_DONE,[^\n]*IMPORTANCE_HIGH,[^\n]*PRIORITY_HIGH\)/,
    'done 渠道必须 HIGH 重要度 + HIGH 优先级，才会像其它事件一样抬头弹通知',
  );
});

// Android 的 NotificationChannel 一旦创建，重要度就无法再改。老用户升级前 done 是
// DEFAULT，只在 channelOf 里改 importance 不生效（createNotifyChannel 幂等直接返回）。
// 必须检测已有渠道重要度不符时删除重建，否则升级装完还是不弹，用户会以为没修。
test('已有渠道重要度变了就删除重建，老用户升级后也能弹', () => {
  assert.match(
    src,
    /existing\.importance\s*!=\s*channel\.importance/,
    '要对比已有渠道的重要度与目标值，不一致才重建',
  );
  assert.match(
    src,
    /deleteNotificationChannel\(channel\.id\)/,
    '重要度不符时删除旧渠道，才能按新 importance 重建（系统不允许原地改）',
  );
});
