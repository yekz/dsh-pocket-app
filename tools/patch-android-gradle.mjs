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
 *  4. AndroidManifest.xml 补局域网 / 网络状态权限（Android 17 起必需）与通知权限
 *     POST_NOTIFICATIONS（Android 13 起必需，不声明就永远拿不到通知权限）。
 *  5. MainActivity.kt 整文件覆写：局域网权限请求 + 横屏模式（强制方向、桌面 UA、
 *     PocketOrientation JS 桥）+ 通知通道与 PocketNotify JS 桥。
 *     同一份内容也在 gen/ 里的实体文件中。
 *  6. proguard-dshpocket.pro：保住横屏 / 通知 JS 桥的 @JavascriptInterface 方法不被 R8 删改。
 *  7. res/drawable/ic_pocket_notify.xml：通知栏小图标（纯白铃铛剪影）。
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

  // Android 13（API 33）起通知是运行时权限：清单里不声明 POST_NOTIFICATIONS，
  // 系统连「要不要允许通知」这个框都不会给，请求直接返回拒绝 ——
  // 表现就是「任务通知一条都不弹」。声明了才有申请的机会。
  if (!manifest.includes('android.permission.POST_NOTIFICATIONS')) {
    manifest = manifest.replace(
      '    <uses-permission android:name="android.permission.CAMERA" />',
      '    <uses-permission android:name="android.permission.CAMERA" />\n' +
        '    <!-- Android 13+：不声明就永远拿不到通知权限，任务通知一条都弹不出来 -->\n' +
        '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
    );
    console.log('[patch-android] AndroidManifest 已声明 POST_NOTIFICATIONS');
  } else {
    console.log('[patch-android] AndroidManifest 已声明 POST_NOTIFICATIONS');
  }
  writeFileSync(manifestPath, manifest);
}

// ---------- 通知栏小图标 ----------
// 系统只取 alpha 通道上色（颜色由 fillColor 决定、实际只用剪影），
// 所以必须是一条纯白单色 path；放 mipmap 里那个彩色启动图标当 smallIcon 会糊成一团。
const drawableDir = join(genDir, 'src', 'main', 'res', 'drawable');
if (existsSync(join(genDir, 'src', 'main', 'res'))) {
  mkdirSync(drawableDir, { recursive: true });
  const notifyIconPath = join(drawableDir, 'ic_pocket_notify.xml');
  const notifyIcon = `<?xml version="1.0" encoding="utf-8"?>
<!-- 通知栏小图标：必须是纯白剪影（系统只取 alpha 通道上色），这里画一个铃铛 -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M12,2c-0.83,0 -1.5,0.67 -1.5,1.5v1.02C7.7,5.24 6,7.72 6,10.5v4.2l-1.5,1.8v1h15v-1l-1.5,-1.8v-4.2c0,-2.78 -1.7,-5.26 -4.5,-5.98V3.5C13.5,2.67 12.83,2 12,2zM12,22c1.1,0 2,-0.9 2,-2h-4C10,21.1 10.9,22 12,22z" />
</vector>
`;
  const currentIcon = existsSync(notifyIconPath) ? readFileSync(notifyIconPath, 'utf8') : '';
  if (currentIcon !== notifyIcon) {
    writeFileSync(notifyIconPath, notifyIcon);
    console.log('[patch-android] 已写通知栏小图标 ic_pocket_notify.xml');
  } else {
    console.log('[patch-android] 通知栏小图标已是目标状态');
  }
}

const mainActivityPath = join(genDir, 'src', 'main', 'java', 'com', 'yekz', 'dshpocket', 'MainActivity.kt');
if (existsSync(dirname(mainActivityPath))) {
  // 与 gen/ 里的实体 MainActivity.kt 保持逐字一致：局域网权限 + 横屏模式。
  // 改这个文件里的 Kotlin 时，务必同时改下面的模板，否则下次 init + patch 会冲掉。
  const activity = `package com.yekz.dshpocket

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.util.concurrent.atomic.AtomicInteger

class MainActivity : TauriActivity() {
  /**
   * 横屏模式：强制横屏 + 把 WebView 的 UA 换成桌面 UA，让远程 DSH 出电脑版页面。
   * null = 还没切换过（跟随系统，保持旧版行为）；true = 横屏；false = 竖屏。
   * 状态存 SharedPreferences，重启后保持；由远程页底栏的「横竖屏」按钮切换。
   */
  @Volatile private var landscapeMode: Boolean? = null
  private var webView: WebView? = null
  private var defaultUserAgent: String? = null
  private val notifyId = AtomicInteger(1000)

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
    landscapeMode = if (prefs.contains(KEY_LANDSCAPE)) prefs.getBoolean(KEY_LANDSCAPE, false) else null
    applyOrientation()
    applyImmersive(landscapeMode == true)
    createNotifyChannel()
    requestLocalNetworkPermission()
  }

  /**
   * wry 在「初次导航之前」回调 setWebView → onWebViewCreate（与 WebView 同一个主线程）。
   * 此刻改 UA 会直接作用于首屏，addJavascriptInterface 也必须在页面加载前注册，
   * 注入的底栏脚本才拿得到 window.PocketOrientation。
   */
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    bindWebView(webView)
  }

  /**
   * 不能只等 onWebViewCreate：这条回调在部分 Tauri/wry 版本上并不会来，
   * 那样 webView 一直是 null —— UA 没换、重载也没发生，表现就是「横屏没走电脑 UA」。
   * 所以在 onResume 里再去视图树里找一遍，找到就补上绑定。
   */
  override fun onResume() {
    super.onResume()
    if (webView == null) window.decorView.post { findWebView(window.decorView)?.let { bindWebView(it) } }
  }

  /**
   * wry 的 onPause 会调 mWebView.onPause()，那会把 WebView 的 JS 定时器一起停掉。
   * 停掉之后页面里那个 4 秒一次的轮询就不跑了，任务跑完也弹不出通知 ——
   * 而「App 在后台时收到通知」恰恰是唯一有意义的时候。
   * 所以这里在父类暂停之后把定时器再开回来：页面继续轮询，原生桥继续投递。
   */
  override fun onPause() {
    super.onPause()
    webView?.resumeTimers()
  }

  private fun bindWebView(view: WebView) {
    if (webView === view) return
    webView = view
    defaultUserAgent = view.settings.userAgentString
    // 允许页面自己决定布局宽度：配合注入的 <meta viewport content="width=1280">，
    // 横屏才是真正的桌面版渲染（等价 Chrome「请求桌面网站」），而不是手机 2x 拉伸。
    view.settings.useWideViewPort = true
    // overview 缩放会让整页先按缩小后的尺寸低分辨率栅格化再拉伸（文字发虚）。
    // 桌面视口用 useWideViewPort + 精确 initial-scale 自己算，这里必须关掉。
    view.settings.loadWithOverviewMode = false
    applyUserAgent()
    view.addJavascriptInterface(OrientationBridge(), "PocketOrientation")
    // Android WebView 没有 Web Notification API（没有 Notification 构造器、
    // showNotification 也不弹系统通知），页面侧那条腿在 App 里必然是哑的。
    // 注入脚本探测到这个桥时改走它，通知才有地方弹。
    view.addJavascriptInterface(NotifyBridge(), "PocketNotify")
  }

  /** 深度优先找第一个 WebView（Tauri 的 RustWebView 继承自 android.webkit.WebView）。 */
  private fun findWebView(node: android.view.View): WebView? {
    if (node is WebView) return node
    if (node is android.view.ViewGroup) {
      for (index in 0 until node.childCount) {
        val found = findWebView(node.getChildAt(index))
        if (found != null) return found
      }
    }
    return null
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
  /**
   * 横屏要全屏：系统状态栏（时间/电量那条）直接隐藏，页面从屏幕最顶端开始画。
   * 竖屏恢复状态栏。用 transient bars，用户从边缘下滑仍能临时唤出系统栏。
   */
  private fun applyImmersive(landscape: Boolean) {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    if (landscape) {
      WindowCompat.setDecorFitsSystemWindows(window, false)
      controller.systemBarsBehavior =
        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.statusBars())
    } else {
      controller.show(WindowInsetsCompat.Type.statusBars())
      WindowCompat.setDecorFitsSystemWindows(window, true)
    }
  }

  private fun applyMode() {
    applyOrientation()
    applyImmersive(landscapeMode == true)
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
   * 暴露给注入脚本的通知桥（window.PocketNotify）。
   * 注入脚本按「页面有没有 Notification API」优先，其次才用这个桥；
   * Android WebView 里前者恒为 null，所以 App 内的通知实际全走这里。
   *
   * 只负责「弹一条系统通知」这一件事：通知内容由服务端 session/event 生成，
   * 页面侧照旧轮询 dsh-pocket 的通知端点，桥只做最后一步投递。
   */
  inner class NotifyBridge {
    /** 'granted' | 'denied' | 'default' | 'unsupported' */
    @JavascriptInterface
    fun permission(): String {
      if (!notificationsUsable()) {
        // 13 以前没有运行时权限，这里只可能是「系统里整体关掉了通知」
        if (Build.VERSION.SDK_INT < 33) return "denied"
        val asked = getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(KEY_NOTIFY_ASKED, false)
        return if (asked) "denied" else "default"
      }
      return "granted"
    }

    /** 弹一次系统权限框。Android 的对话框是异步的，JS 侧拿不到回调，只能之后轮询 permission()。 */
    @JavascriptInterface
    fun requestPermission() {
      runOnUiThread {
        if (notificationsUsable()) return@runOnUiThread
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        val asked = prefs.getBoolean(KEY_NOTIFY_ASKED, false)
        val permissionGranted = Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(
          this@MainActivity, Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        // 权限拿到了 / 已经被拒过一次 —— 这两种情况 Android 都不会再弹框，
        // 只能把用户送到系统的应用通知设置里自己开，不然点了按钮毫无反应。
        if (Build.VERSION.SDK_INT < 33 || permissionGranted || asked) {
          openNotificationSettings()
          return@runOnUiThread
        }
        prefs.edit().putBoolean(KEY_NOTIFY_ASKED, true).apply()
        ActivityCompat.requestPermissions(
          this@MainActivity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFY_REQUEST,
        )
      }
    }

    /** 真正弹通知。返回是否投递成功，脚本据此判断要不要再退回别的通道。 */
    @JavascriptInterface
    fun post(title: String, body: String): Boolean {
      if (!notificationsUsable()) return false
      return try {
        createNotifyChannel()
        val intent = Intent(this@MainActivity, MainActivity::class.java).apply {
          flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = PendingIntent.getActivity(
          this@MainActivity, 0, intent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(this@MainActivity, CHANNEL_ID)
          .setSmallIcon(R.drawable.ic_pocket_notify)
          .setContentTitle(title.ifBlank { "DSH Pocket" })
          .setContentText(body)
          .setStyle(NotificationCompat.BigTextStyle().bigText(body))
          .setAutoCancel(true)
          .setPriority(NotificationCompat.PRIORITY_HIGH)
          .setContentIntent(pending)
          .build()
        NotificationManagerCompat.from(this@MainActivity).notify(notifyId.incrementAndGet(), n)
        true
      } catch (e: Throwable) {
        false
      }
    }
  }

  /** 有权限 + 用户在系统里没整体关掉通知，才是真能弹。 */
  private fun notificationsUsable(): Boolean {
    if (Build.VERSION.SDK_INT >= 33) {
      val granted = ContextCompat.checkSelfPermission(
        this, Manifest.permission.POST_NOTIFICATIONS,
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) return false
    }
    return NotificationManagerCompat.from(this).areNotificationsEnabled()
  }

  /**
   * 跳到系统的「本应用通知设置」。Android 的权限框一旦被拒就不再弹，
   * 之后想开只能由用户自己去系统里点——没有这条路，设置页那个按钮就是个死按钮。
   */
  private fun openNotificationSettings() {
    try {
      val intent = if (Build.VERSION.SDK_INT >= 26) {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
      } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
          .setData(android.net.Uri.parse("package:" + packageName))
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      startActivity(intent)
    } catch (e: Throwable) {
      try {
        startActivity(
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
            .setData(android.net.Uri.parse("package:" + packageName))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
      } catch (ignored: Throwable) {
      }
    }
  }

  private fun createNotifyChannel() {
    if (Build.VERSION.SDK_INT < 26) return
    val mgr = getSystemService(NotificationManager::class.java) ?: return
    if (mgr.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_HIGH)
    channel.description = CHANNEL_DESC
    mgr.createNotificationChannel(channel)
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
    const val NOTIFY_REQUEST = 4802
    const val PREFS = "dsh_pocket"
    const val KEY_LANDSCAPE = "landscape"
    const val KEY_NOTIFY_ASKED = "notify_asked"
    const val CHANNEL_ID = "dsh_pocket_task"
    const val CHANNEL_NAME = "任务通知"
    const val CHANNEL_DESC = "Agent 完成任务、任务失败终止、或等你回答时提醒"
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
# dsh-pocket 任务通知：保住 PocketNotify 这个 JS 桥
-keep class com.yekz.dshpocket.MainActivity$NotifyBridge {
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
