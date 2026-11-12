#!/usr/bin/env node
/**
 * app/src-tauri/gen/android 是 Tauri 生成的目录，且被 .gitignore 排除：
 * 每次 `tauri android init` 或 `tauri android build` 重新生成后，下面几处
 * 本地定制都会丢失，直接构建会得到一个「debug 签名 + 局域网 http 打不开 +
 * 白色自适应图标底」的包。这个脚本幂等地把它们补回去（npm run android 的
 * preandroid 会自动先跑一次）。
 *
 *   node ../tools/patch-android-gradle.mjs
 *
 * 定制项：
 *  1. build.gradle.kts 增加 release signingConfig（keystore 与密码走环境变量，
 *     默认 $HOME/.dsh/pocket-app.keystore + pocketdev，不随仓库走）。
 *  2. release buildType 使用该签名，并放行明文 http（局域网入口是 http://）。
 *  3. res/values/ic_launcher_background.xml 底色改成图标奶油色 #F2F3EE。
 *  4. AndroidManifest.xml 补局域网 / 网络状态权限（Android 17 起必需）。
 *  5. MainActivity.kt 整文件覆写：局域网权限请求 + 横屏模式（强制方向、桌面 UA、
 *     PocketOrientation JS 桥）。同一份内容也在 gen/ 里的实体文件中。
 *  6. proguard-dshpocket.pro：保住横屏 JS 桥的 @JavascriptInterface 方法不被 R8 删改。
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
  // 与 gen/ 里的实体 MainActivity.kt 保持逐字一致：局域网权限 + 横屏模式。
  // 改这个文件里的 Kotlin 时，务必同时改下面的模板，否则下次 init + patch 会冲掉。
  const activity = `package com.yekz.dshpocket

import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : TauriActivity() {
  /**
   * 横屏模式：强制横屏 + 把 WebView 的 UA 换成桌面 UA，让远程 DSH 出电脑版页面。
   * null = 还没切换过（跟随系统，保持旧版行为）；true = 横屏；false = 竖屏。
   * 状态存 SharedPreferences，重启后保持；由远程页底栏的「横竖屏」按钮切换。
   */
  @Volatile private var landscapeMode: Boolean? = null
  private var webView: WebView? = null
  private var defaultUserAgent: String? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
    landscapeMode = if (prefs.contains(KEY_LANDSCAPE)) prefs.getBoolean(KEY_LANDSCAPE, false) else null
    applyOrientation()
    requestLocalNetworkPermission()
  }

  /**
   * wry 在「初次导航之前」回调 setWebView → onWebViewCreate（与 WebView 同一个主线程）。
   * 此刻改 UA 会直接作用于首屏，addJavascriptInterface 也必须在页面加载前注册，
   * 注入的底栏脚本才拿得到 window.PocketOrientation。
   */
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView
    defaultUserAgent = webView.settings.userAgentString
    applyUserAgent()
    webView.addJavascriptInterface(OrientationBridge(), "PocketOrientation")
  }

  private fun applyOrientation() {
    requestedOrientation = when (landscapeMode) {
      true -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
      false -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
      else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED   // null：跟随系统，保持旧版行为
    }
  }

  private fun applyUserAgent() {
    val wv = webView ?: return
    wv.settings.userAgentString =
      if (landscapeMode == true) DESKTOP_UA else (defaultUserAgent ?: wv.settings.userAgentString)
  }

  /**
   * 切换方向 + UA 后重载。光换 UA 不够：DSH 的手机版/电脑版是按**视口宽度 + 媒体查询**
   * 决定的（手机横屏 900px 左右仍然落在它的移动断点里），所以重载时顺带把
   * dsh-pocket 的布局开关写进 URL（插件读 ?dsh-layout=desktop|mobile 优先）。
   */
  private fun applyMode() {
    applyOrientation()
    applyUserAgent()
    val wv = webView ?: return
    val url = wv.url
    if (url.isNullOrEmpty()) { wv.reload(); return }
    val layout = when (landscapeMode) {
      true -> "desktop"
      false -> "mobile"
      else -> null
    }
    wv.loadUrl(if (layout == null) url else withLayout(url, layout))
  }

  /** 把 ?dsh-layout=xxx 换成目标值：去掉旧的同名参数，再拼到查询串末尾。 */
  private fun withLayout(url: String, layout: String): String {
    val hash = url.indexOf('#').takeIf { it >= 0 }?.let { url.substring(it) } ?: ""
    val noHash = if (hash.isEmpty()) url else url.substring(0, url.length - hash.length)
    val q = noHash.indexOf('?')
    val base = if (q >= 0) noHash.substring(0, q) else noHash
    val query = if (q >= 0) noHash.substring(q + 1) else ""
    val kept = query.split('&').filter { it.isNotEmpty() && !it.startsWith("dsh-layout=") }
    val merged = (kept + "dsh-layout=" + layout).joinToString("&")
    return base + "?" + merged + hash
  }

  /** 暴露给注入底栏的原生桥。方法跑在 WebView 的 JavaBridge 线程，UI 操作须 post 回主线程。 */
  inner class OrientationBridge {
    @JavascriptInterface
    fun isLandscape(): Boolean = landscapeMode == true

    @JavascriptInterface
    fun toggle() {
      runOnUiThread {
        val next = !(landscapeMode ?: false)
        landscapeMode = next
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_LANDSCAPE, next).apply()
        applyMode()
      }
    }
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
    const val PREFS = "dsh_pocket"
    const val KEY_LANDSCAPE = "landscape"
    // 不含 Android / Mobile：远程 DSH 据此按桌面浏览器出电脑版布局
    const val DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
  }
}
`;
  const currentActivity = existsSync(mainActivityPath) ? readFileSync(mainActivityPath, 'utf8') : '';
  if (currentActivity !== activity) {
    writeFileSync(mainActivityPath, activity);
    console.log('[patch-android] MainActivity 已写入（局域网权限 + 横屏模式）');
  } else {
    console.log('[patch-android] MainActivity 已是目标状态');
  }
}

// ---------- 横屏 JS 桥的 R8 keep 规则 ----------
// release 开了 R8（optimization.enable），@JavascriptInterface 方法默认会被裁掉或改名，
// 那样底栏的「横竖屏」按钮点了就没反应。build.gradle.kts 用 fileTree("**/*.pro") 收集
// 本目录下所有 .pro，所以放一个独立文件即可，不必改 Tauri 自动生成的 proguard-wry.pro。
const proguardPath = join(genDir, 'proguard-dshpocket.pro');
// 写法照抄 Tauri 自动生成的 proguard-wry.pro 里保 Ipc 桥那一段（同项目 R8 已验证有效）。
const proguard = `# dsh-pocket 横屏模式：保住 PocketOrientation 这个 JS 桥（R8 会裁 @JavascriptInterface 方法）
-keep class com.yekz.dshpocket.MainActivity$OrientationBridge {
  public <init>(...);
  @android.webkit.JavascriptInterface public <methods>;
}
`;
const currentProguard = existsSync(proguardPath) ? readFileSync(proguardPath, 'utf8') : '';
if (currentProguard !== proguard) {
  writeFileSync(proguardPath, proguard);
  console.log('[patch-android] 已写 proguard-dshpocket.pro（横屏 JS 桥 keep）');
} else {
  console.log('[patch-android] proguard-dshpocket.pro 已是目标状态');
}
