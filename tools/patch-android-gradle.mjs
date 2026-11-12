#!/usr/bin/env node
/**
 * app/src-tauri/gen/android 是 Tauri 生成的目录，且被 .gitignore 排除：
 * 每次 `tauri android init` 或 `tauri android build` 重新生成后，下面两处
 * 本地定制都会丢失，直接构建会得到一个「debug 签名 + 局域网 http 打不开 +
 * 白色自适应图标底」的包。这个脚本幂等地把它们补回去。
 *
 *   node ../tools/patch-android-gradle.mjs
 *
 * 定制项：
 *  1. build.gradle.kts 增加 release signingConfig（keystore 与密码走环境变量，
 *     默认 $HOME/.dsh/pocket-app.keystore + pocketdev，不随仓库走）。
 *  2. release buildType 使用该签名，并放行明文 http（局域网入口是 http://）。
 *  3. res/values/ic_launcher_background.xml 底色改成图标奶油色 #F2F3EE。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, '..', 'app');
const genDir = join(appDir, 'src-tauri', 'gen', 'android', 'app');

if (!existsSync(genDir)) {
  console.warn('[patch-android] 还没有 android 工程，先跑 npx tauri android init');
  process.exit(0);
}

const gradlePath = join(genDir, 'build.gradle.kts');
let gradle = readFileSync(gradlePath, 'utf8');
const original = gradle;

const SIGNING_BLOCK = `    // dsh-pocket:release-signing —— 自用签名，密码走环境变量，keystore 不进仓库
    signingConfigs {
        create("release") {
            val store = System.getenv("POCKET_KEYSTORE") ?: System.getProperty("user.home") + "/.dsh/pocket-app.keystore"
            storeFile = file(store)
            storePassword = System.getenv("POCKET_KEYSTORE_PASS") ?: "pocketdev"
            keyAlias = System.getenv("POCKET_KEY_ALIAS") ?: "pocket"
            keyPassword = System.getenv("POCKET_KEY_PASS") ?: "pocketdev"
        }
    }
`;

if (!gradle.includes('signingConfigs {') && gradle.includes('    buildTypes {')) {
  gradle = gradle.replace('    buildTypes {', `${SIGNING_BLOCK}    buildTypes {`);
}

const releaseMarker = 'getByName("release") {';
if (!gradle.includes('signingConfig = signingConfigs.getByName("release")')) {
  const idx = gradle.indexOf(releaseMarker);
  if (idx !== -1) {
    const insertAt = idx + releaseMarker.length;
    gradle =
      gradle.slice(0, insertAt) +
      `\n            // 局域网入口是 http://，release 也必须放行明文，否则手机上连不上内网\n            manifestPlaceholders["usesCleartextTraffic"] = "true"\n            signingConfig = signingConfigs.getByName("release")` +
      gradle.slice(insertAt);
  }
} else if (!gradle.includes('usesCleartextTraffic')) {
  gradle = gradle.replace(
    'signingConfig = signingConfigs.getByName("release")',
    'manifestPlaceholders["usesCleartextTraffic"] = "true"\n            signingConfig = signingConfigs.getByName("release")',
  );
}

if (gradle !== original) {
  writeFileSync(gradlePath, gradle);
  console.log('[patch-android] build.gradle.kts 已补上 release 签名与明文 http 放行');
} else {
  console.log('[patch-android] build.gradle.kts 已是目标状态');
}

const valuesDir = join(genDir, 'src', 'main', 'res', 'values');
if (existsSync(valuesDir)) {
  mkdirSync(valuesDir, { recursive: true });
  const colorPath = join(valuesDir, 'ic_launcher_background.xml');
  const wanted = `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_background">#F2F3EE</color>
</resources>
`;
  const current = existsSync(colorPath) ? readFileSync(colorPath, 'utf8') : '';
  if (current !== wanted) {
    writeFileSync(colorPath, wanted);
    console.log('[patch-android] 自适应图标底色已设为 #F2F3EE');
  } else {
    console.log('[patch-android] 自适应图标底色已正确');
  }
}

// ---------- 局域网访问权限（Android 17 / API 37 起强制） ----------
// Android 17 起，targetSdk >= 37 的应用默认**不能**访问局域网：探测 192.168.x.x、
// 连 LAN 上的 DSH 都会被系统拦掉（公网隧道却正常），表现就是「内网一直不通」。
// 需要在清单里声明 ACCESS_LOCAL_NETWORK，并在运行时向用户请求一次。
const manifestPath = join(genDir, 'src', 'main', 'AndroidManifest.xml');
if (existsSync(manifestPath)) {
  let manifest = readFileSync(manifestPath, 'utf8');
  if (!manifest.includes('ACCESS_LOCAL_NETWORK')) {
    manifest = manifest.replace(
      '    <uses-permission android:name="android.permission.CAMERA" />',
      '    <uses-permission android:name="android.permission.CAMERA" />\n' +
        '    <!-- Android 17+：不声明这条，应用就访问不了局域网里的电脑 -->\n' +
        '    <uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK" />',
    );
    writeFileSync(manifestPath, manifest);
    console.log('[patch-android] AndroidManifest 已声明 ACCESS_LOCAL_NETWORK');
  } else {
    console.log('[patch-android] AndroidManifest 已声明 ACCESS_LOCAL_NETWORK');
  }

  // 判断「现在是不是连着 Wi-Fi」要用 navigator.connection.type，
  // WebView 里这个值要求应用持有 ACCESS_NETWORK_STATE（查 Wi-Fi 细节再要 ACCESS_WIFI_STATE）。
  // 两条都是安装期权限，不会弹窗。
  for (const perm of ['ACCESS_NETWORK_STATE', 'ACCESS_WIFI_STATE']) {
    const tag = `android.permission.${perm}`;
    if (manifest.includes(tag)) continue;
    manifest = manifest.replace(
      '    <uses-permission android:name="android.permission.CAMERA" />',
      '    <uses-permission android:name="android.permission.CAMERA" />\n' +
        `    <uses-permission android:name="${tag}" />`,
    );
    console.log(`[patch-android] AndroidManifest 已声明 ${perm}`);
  }
  writeFileSync(manifestPath, manifest);
}

const mainActivityPath = join(genDir, 'src', 'main', 'java', 'com', 'yekz', 'dshpocket', 'MainActivity.kt');
if (existsSync(dirname(mainActivityPath))) {
  const activity = `package com.yekz.dshpocket

import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // 内容区不铺到系统栏下面：否则页面从屏幕最顶端开始画，左上角的侧边栏按钮
    // 会被状态栏的时间/信号压住，既看不见也点不到。让系统让出状态栏高度即可。
    WindowCompat.setDecorFitsSystemWindows(window, true)
    requestLocalNetworkPermission()
  }

  /**
   * Android 17（API 37）起，targetSdk >= 37 的应用默认访问不了局域网：
   * 探测 192.168.x.x、连内网 DSH 都会被系统静默拦掉，而走公网隧道却正常。
   * 这里在启动时向用户要一次权限；拒绝的话应用仍能用公网地址。
   */
  private fun requestLocalNetworkPermission() {
    if (Build.VERSION.SDK_INT < 37) return
    val permission = "android.permission.ACCESS_LOCAL_NETWORK"
    val granted = ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED
    if (!granted) {
      ActivityCompat.requestPermissions(this, arrayOf(permission), LOCAL_NETWORK_REQUEST)
    }
  }

  private companion object {
    const val LOCAL_NETWORK_REQUEST = 4801
  }
}
`;
  const currentActivity = existsSync(mainActivityPath) ? readFileSync(mainActivityPath, 'utf8') : '';
  if (currentActivity !== activity) {
    writeFileSync(mainActivityPath, activity);
    console.log('[patch-android] MainActivity 已加局域网权限请求');
  } else {
    console.log('[patch-android] MainActivity 已是目标状态');
  }
}
