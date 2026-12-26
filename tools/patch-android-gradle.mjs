#!/usr/bin/env node
/**
 * app/src-tauri/gen/android 是 Tauri 生成的目录，且被 .gitignore 排除：
 * 每次 `tauri android init` 或 `tauri android build` 重新生成后，下面几处
 * 本地定制都会丢失，直接构建会得到一个「debug 签名 + 局域网 http 打不开 +
 * 旧式图标底与无夜间图标」的包。这个脚本幂等地把它们补回去（npm run android 的
 * preandroid 会自动先跑一次）。
 *
 *   node ../tools/patch-android-gradle.mjs
 *
 * 定制项：
 *  1. build.gradle.kts 增加 release signingConfig（keystore 与密码走环境变量，
 *     默认 $HOME/.dsh/pocket-app.keystore + pocketdev，不随仓库走）。
 *  2. release buildType 使用该签名，并放行明文 http（局域网入口是 http://）。
 *  3. 图标资源：几何 P 的 foreground 矢量图、values / values-night 两套颜色、
 *     mipmap / mipmap-night 两套旧式启动图标，系统切深色时自动换图。
 *  4. AndroidManifest.xml 补局域网 / 网络状态权限（Android 17 起必需）与通知权限
 *     POST_NOTIFICATIONS（Android 13 起必需，不声明就永远拿不到通知权限）。
 *  5. MainActivity.kt 整文件覆写：局域网权限请求 + 横屏模式（强制方向、桌面 UA、
 *     PocketOrientation JS 桥）+ 通知通道与 PocketNotify JS 桥 + 状态栏配色跟随 Theme。
 *     同一份内容也在 gen/ 里的实体文件中。
 *  6. proguard-dshpocket.pro：保住横屏 / 通知 JS 桥的 @JavascriptInterface 方法不被 R8 删改。
 *  7. res/drawable/ic_pocket_notify.xml：通知栏小图标（纯白铃铛剪影）。
 *  8. build.gradle.kts 依赖块注入 CameraX + ZXing：扫码添加走原生相机预览与解码。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensurePermissions, ensureServiceDeclaration, ensureWindowSoftInputMode } from './manifest-permissions.mjs';
import { writeAndroidResources } from './make-icon.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, '..', 'app');
const genDir = join(appDir, 'src-tauri', 'gen', 'android', 'app');

if (!existsSync(genDir)) {
  console.warn('[patch-android] 还没有 android 工程，先跑 npx tauri android init');
  process.exit(0);
}

// Native settings must be able to display notices before a WebView exists.
const licensesDir = join(genDir, 'src', 'main', 'assets', 'licenses');
mkdirSync(licensesDir, { recursive: true });
for (const name of ['NOTICES.txt', 'RUST-NOTICES.txt']) {
  writeFileSync(join(licensesDir, name), readFileSync(join(appDir, 'src-tauri', 'licenses', name)));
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

// so 默认未压缩存储（AGP 8+ 的 jniLibs.useLegacyPackaging=false），5.9 MB 的 .so 原样进包。
// 打开压缩后 zlib 能压到约 2.8 MB，省约 3 MB 下载量；代价是首次安装要解压，nativeLibraryDir 多占一份。
// 幂等：只在 release 块插一次，debug 块已有 packaging 配置不动。
if (!gradle.includes('useLegacyPackaging')) {
  gradle = gradle.replace(
    'signingConfig = signingConfigs.getByName("release")',
    'signingConfig = signingConfigs.getByName("release")\n            packaging {\n                // so 压缩存储：省约 3 MB 下载量，代价是首次安装解压\n                jniLibs.useLegacyPackaging = true\n            }',
  );
}

// 只打包 arm64-v8a：真机全是 arm64，x86_64 的 .so 是 cargo 交叉编译带进来的，
// 用户用不到还白占一半体积。用 abiFilters 从源头挡掉，别靠手工删 gen 目录
// （preandroid 重铺会把它带回来）。
if (!gradle.includes('abiFilters')) {
  gradle = gradle.replace(
    '    defaultConfig {',
    '    defaultConfig {\n        ndk {\n            // 真机全是 arm64；x86_64 用不到，白占体积\n            abiFilters += listOf("arm64-v8a")\n        }',
  );
}

// 扫码添加走原生 CameraX + ZXing 内嵌解码：页面那份 jsQR 在原生首屏被 WebView
// 盖住，弹不出相机。gen 被 .gitignore 排除且 tauri android init 会重建，
// 依赖必须在这里注入，否则每次 init 后扫码就编译不过。marker 保证幂等。
const QR_SCAN_DEPS_MARKER = '// dsh-pocket:qr-scan-deps';
const QR_SCAN_DEPS = `${QR_SCAN_DEPS_MARKER}
    implementation("androidx.camera:camera-camera2:1.3.4")
    implementation("androidx.camera:camera-lifecycle:1.3.4")
    implementation("androidx.camera:camera-view:1.3.4")
    implementation("com.google.zxing:core:3.5.3")`;
if (!gradle.includes(QR_SCAN_DEPS_MARKER) && gradle.includes('dependencies {')) {
  gradle = gradle.replace('dependencies {', `dependencies {\n${QR_SCAN_DEPS}`);
}

if (gradle !== original) {
  writeFileSync(gradlePath, gradle);
  console.log('[patch-android] build.gradle.kts 已补上 release 签名与明文 http 放行');
} else {
  console.log('[patch-android] build.gradle.kts 已是目标状态');
}

// 图标必须由 make-icon.mjs 的同一份几何生成，避免脚本与母版各写一套颜色。
// values-night 与 mipmap-night-* 让系统切深色时自动换图，不需要运行时改图标。
const resDir = join(genDir, 'src', 'main', 'res');
const iconChanges = writeAndroidResources(resDir);
console.log(
  iconChanges > 0
    ? `[patch-android] 图标资源已同步（${iconChanges} 个文件更新）`
    : '[patch-android] 图标资源已是目标状态',
);

// ---------- 局域网 / 网络状态 / 通知权限 ----------
// Android 17（API 37）起，targetSdk >= 37 的应用默认**不能**访问局域网：探测
// 192.168.x.x、连 LAN 上的 DSH 都被系统静默拦掉（公网隧道却照常），表现就是
// 「网页能开、App 内网一直不通」。Android 13（API 33）起通知也是运行时权限。
//
// 规则与踩过的坑都在 tools/manifest-permissions.mjs；这里只负责读写文件，
// 拿回来的 missing 非空就必须抛错（早先按 CAMERA 锚点 replace 静默漏掉四条权限，
// 脚本却打印「已声明」，安装包里只有 INTERNET）。
const manifestPath = join(genDir, 'src', 'main', 'AndroidManifest.xml');
if (existsSync(manifestPath)) {
  const manifest = readFileSync(manifestPath, 'utf8');
  const { xml, missing, added } = ensurePermissions(manifest);
  if (missing.length) {
    throw new Error(`[patch-android] 这些权限没能写进 AndroidManifest.xml：${missing.join('、')} —— 模板结构变了，先确认再继续`);
  }
  // 权限给了还不够：前台服务必须在 <application> 里声明，且带 dataSync 类型。
  const svc = ensureServiceDeclaration(xml, { name: '.NotifyKeepAliveService', type: 'dataSync' });
  // 输入法遮挡输入框：MainActivity 不声明 windowSoftInputMode 时 WebView 默认 adjustPan
  // （键盘弹起只平移窗口，输入框照样被盖）。adjustResize 让窗口随键盘缩小。
  const softInput = ensureWindowSoftInputMode(svc.xml);
  const finalXml = softInput.xml;
  if (finalXml !== manifest) writeFileSync(manifestPath, finalXml);
  for (const perm of added) console.log(`[patch-android] AndroidManifest 已声明 ${perm}`);
  if (svc.added) console.log('[patch-android] AndroidManifest 已声明 NotifyKeepAliveService 前台服务');
  if (softInput.added) console.log('[patch-android] MainActivity 已声明 adjustResize，键盘弹起时窗口会缩小');
  if (!added.length && !svc.added && !softInput.added) console.log('[patch-android] AndroidManifest 权限与服务已是目标状态');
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
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.yekz.dshpocket.native.ExitTracker
import com.yekz.dshpocket.native.NativeShell
import com.yekz.dshpocket.native.NativeShellBridge
import com.yekz.dshpocket.native.NativeStateStore
import com.yekz.dshpocket.native.NotifyPrefs
import com.yekz.dshpocket.native.Theme
import com.yekz.dshpocket.native.WebViewConfigurator
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicInteger

// 后台保活前台服务的常亮通知。渠道单独一条（IMPORTANCE_LOW，不打断用户），
// 与五条事件通知渠道分开：用户关掉某类事件提醒，不该把保活通知也一起关掉。
private const val KEEPALIVE_CHANNEL_ID = "dsh_pocket_keepalive"
private const val KEEPALIVE_CHANNEL_NAME = "后台通知保活"
private const val KEEPALIVE_NOTIFY_ID = 2001

/**
 * 后台保活前台服务。
 * wry 在 onPause 里停掉 WebView 的 JS 定时器，MainActivity 用 resumeTimers() 立刻开回来；
 * 但进程被 Doze / ROM 冻结后，定时器拿不到 CPU，仍然弹不出通知。
 * 这个服务只做一件事：把进程钉在「前台」优先级上不被冻结，让页面里那个 4 秒轮询
 * 和 PocketNotify 原生桥能一直工作。它不持有 WebView 引用，不跟 Activity 生命周期互相拽着。
 */
class NotifyKeepAliveService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    if (Build.VERSION.SDK_INT >= 26) {
      val mgr = getSystemService(NotificationManager::class.java) ?: return
      if (mgr.getNotificationChannel(KEEPALIVE_CHANNEL_ID) == null) {
        val c = NotificationChannel(KEEPALIVE_CHANNEL_ID, KEEPALIVE_CHANNEL_NAME, NotificationManager.IMPORTANCE_LOW)
        c.description = "让任务通知在后台和锁屏也能送达"
        mgr.createNotificationChannel(c)
      }
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // 必须在 onStartCommand 里尽快 startForeground（Android 8+ 有 5 秒窗口），否则系统直接崩。
    val open = Intent(this, MainActivity::class.java).apply {
      // 不能用 flags = ...：onStartCommand 的 flags 参数在这里遮蔽了 Intent.flags（val 不能重赋值）。
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val pending = PendingIntent.getActivity(
      this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val note = NotificationCompat.Builder(this, KEEPALIVE_CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_pocket_notify)
      .setContentTitle("DSH Pocket 正在后台保持通知可达")
      .setContentText("点开回到应用")
      .setOngoing(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setContentIntent(pending)
      .build()
    startForeground(KEEPALIVE_NOTIFY_ID, note)
    // 不用 START_STICKY：Android 12 (bionic FORTIFY) 在 startForeground 写通知 prefs 时
    // 可能 abort（模拟的三星环境实测反复崩溃），STICKY 会让「崩溃→系统拉起→再崩」无限循环，
    // 期间 App 根本没法用。改成 NOT_STICKY 后崩溃一次就停，用户可重新打开；通知在 App 存活期间仍可达。
    return START_NOT_STICKY
  }
}

class MainActivity : TauriActivity() {
  /** 判定成横向滑动的最小位移。小于它只当点击手抖。 */
  private val SWIPE_SLOP_DP = 10f
  /** 右滑返回：起手落在屏幕左缘这一带，横移过阈值才收页。 */
  private val SWIPE_BACK_EDGE_DP = 40f
  private val SWIPE_BACK_DP = 96f

  /**
   * 横屏模式：强制横屏 + 把 WebView 的 UA 换成桌面 UA，让远程 DSH 出电脑版页面。
   * null = 还没切换过（跟随系统，保持旧版行为）；true = 横屏；false = 竖屏。
   * 状态存 SharedPreferences，重启后保持；由远程页底栏的「横竖屏」按钮切换。
   */
  @Volatile private var landscapeMode: Boolean? = null
  private var webView: WebView? = null
  private var defaultUserAgent: String? = null
  private val notifyId = AtomicInteger(1000)
  /** 抽屉开关只读壳的状态：Activity 不再存第二份镜像，避免返回键清错那一份。 */
  private val drawerOpen: Boolean get() = shell?.isDrawerOpen() == true
  /** 右侧积分面板同理，唯一状态在壳里。 */
  private val rightDrawerOpen: Boolean get() = shell?.isRightDrawerOpen() == true
  /** Activity 级状态家。日夜切换不重建 Activity，重挂壳时这个实例保留。 */
  private var stateStore: NativeStateStore? = null
  /** 左边缘那条透明接管条：系统手势区里的触摸根本到不了 WebView，只能原生先接。 */
  private var edgeStrip: View? = null
  private var edgeStartX = 0f
  private var edgeStartY = 0f
  private var edgeTracking = false
  private var backHandler: OnBackPressedCallback? = null
  /** 原生壳：顶栏、抽屉、设置全在它上面画，WebView 只留远程 DSH 页。 */
  private var shell: NativeShell? = null
  /** 上一次见到的系统日夜状态：用来判断 uiMode 有没有真的变。 */
  private var lastNight = false
  /**
   * 可编程验证广播（NAVSTATE / UISTATE 等）专用线程。
   *
   * 这些接收器默认跑在主线程。真机实测：主线程被 WebView 长任务占住时，广播排在
   * 队列里五分钟都不派发（dumpsys activity broadcasts 里 dispatchClockTime 还是 1970），
   * 于是 navstate.json / uistate.json 迟迟不落盘，diag 报缺文件。把它们放到独立
   * HandlerThread，诊断通道就不受 UI 卡顿牵连。
   */
  private val diagThread = android.os.HandlerThread("dsh-diag").apply { start() }
  private val diagHandler = android.os.Handler(diagThread.looper)
  /**
   * 画布手势的起点与归属。左右滑动在 Activity 这一层就判定并接管，
   * 页面（WebView）只在判定成纵向时继续收事件。
   */
  private var swipeStartX = 0f
  private var swipeStartY = 0f
  private var swipeTook = false
  private var swipeBack = false
  private var swipeSide = 0
  private var swipeInPanel = false
  /** 页面报上来的「这一指落在横向可滚元素里」：那种横向不该被画布手势吃掉。 */
  @Volatile private var swipeLocked = false

  /** 全屏覆盖页（表格查看器 / 代码查看器）打开时，左右抽屉手势一律让位。 */
  private fun overlayPageOpen(): Boolean = shell?.overlayPageOpen() == true

  /**
   * 可编程验证钩子：adb 发一条广播，同步读 Rust 的 NavTarget 权威快照并落盘。
   *
   * 真机上「切电脑点 A 打开 B」这类竞态用截图抓不到（uiautomator 又因界面动画拿不到节点）。
   * 这条通道把结构化 JSON 写到应用私有目录，adb root 直接 cat 就能核对「权威/派生/回执」
   * 是否一致，切 A→B→A 全靠它验收，不靠肉眼看截图。
   *   adb shell am broadcast -a com.yekz.dshpocket.NAVSTATE
   *   adb shell cat /data/data/com.yekz.dshpocket/files/navstate.json
   */
  private val navStateReceiver = object : android.content.BroadcastReceiver() {
    override fun onReceive(context: android.content.Context, intent: Intent) {
      val out = NativeShellBridge.callSync("shell.navState", "{}")
      try {
        java.io.File(filesDir, "navstate.json").writeText(out)
      } catch (e: Throwable) {
        android.util.Log.w("DshPocket", "navstate dump failed: " + e.message)
      }
    }
  }

  /**
   * 可编程验证钩子：adb 直接点名「打开某台电脑的某条会话」，不靠点坐标。
   *
   * 模拟器里点抽屉行依赖坐标，界面一改版就点空；验收「切电脑第一次点击就进会话」
   * 这类时序时必须可重复。用法：
   *   adb shell am broadcast -a com.yekz.dshpocket.OPEN --es server s18e... --es session session-...
   */
  private val openSessionReceiver = object : android.content.BroadcastReceiver() {
    override fun onReceive(context: android.content.Context, intent: Intent) {
      val server = intent.getStringExtra("server").orEmpty()
      val session = intent.getStringExtra("session").orEmpty()
      if (server.isEmpty() || session.isEmpty()) return
      runOnUiThread { shell?.openSession(server, session) }
    }
  }

  /** 可编程验证钩子：把壳的当前状态落盘，adb 直接 cat，不用截图。 */
  private val uiStateReceiver = object : android.content.BroadcastReceiver() {
    override fun onReceive(context: android.content.Context, intent: Intent) {
      val out = try {
        shell?.debugState() ?: "{}"
      } catch (e: Throwable) {
        "error: " + (e.message ?: "unknown")
      }
      try {
        java.io.File(filesDir, "uistate.json").writeText(out)
      } catch (e: Throwable) {
        android.util.Log.w("DshPocket", "uistate dump failed: " + e.message)
      }
    }
  }

  /** 验收钩子：直接打开崩溃记录页，验收不必依赖点坐标找设置入口。 */
  private val crashPageReceiver = object : android.content.BroadcastReceiver() {
    override fun onReceive(context: android.content.Context, intent: Intent) {
      runOnUiThread { shell?.openCrashes() }
    }
  }

  /** 验收钩子：故意在主线程抛一次未捕获异常，用来验证「崩溃记录」真的能抓到。 */
  private val crashTestReceiver = object : android.content.BroadcastReceiver() {
    override fun onReceive(context: android.content.Context, intent: Intent) {
      throw RuntimeException("崩溃记录自检（广播触发）")
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // NavTarget 可编程验证钩子：读权威快照落盘，真机靠它验收切电脑时序，不看截图。
    // 挂 diagHandler（独立线程），别跟主线程 WebView 长任务抢队列——否则广播五分钟不派发。
    try {
      registerReceiver(navStateReceiver, android.content.IntentFilter(ACTION_NAVSTATE), null, diagHandler)
    } catch (e: Throwable) {
      android.util.Log.w("DshPocket", "navstate receiver failed: " + e.message)
    }
    // 可编程验证：点名开会话 + 落当前状态，验收切电脑时序不依赖坐标与截图。
    // 只有 NAVSTATE（JNI 同步取权威，会阻塞）走 diagHandler；其余碰 WebView / UI 的留主线程。
    try {
      // Android 14 起非系统广播必须显式声明导出标志，否则 registerReceiver 抛
      // IllegalArgumentException，四个调试钩子一起失效（真机上广播 result=0）。
      val flags = android.content.Context.RECEIVER_EXPORTED
      registerReceiver(openSessionReceiver, android.content.IntentFilter(ACTION_OPEN), flags)
      // UISTATE 读 WebView.url，必须在主线程；它只是纯 Kotlin 读，不阻塞。
      registerReceiver(uiStateReceiver, android.content.IntentFilter(ACTION_UISTATE), flags)
      registerReceiver(crashTestReceiver, android.content.IntentFilter(ACTION_CRASHTEST), flags)
      registerReceiver(crashPageReceiver, android.content.IntentFilter(ACTION_CRASHPAGE), flags)
    } catch (e: Throwable) {
      android.util.Log.w("DshPocket", "debug receiver failed: " + e.message)
    }
    // 不调用 enableEdgeToEdge()。原生顶栏由 NativeShell 挂在 WebView 之上；
    // 系统栏高度由 MainActivity 的 applyBarsPadding 与 applyStatusBarTheme 处理，
    // Android 15 起系统强制 edge-to-edge，留边统一走 ViewCompat 的 insets 回调。
    super.onCreate(savedInstanceState)
    ExitTracker.init(applicationContext)
    val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
    landscapeMode = if (prefs.contains(KEY_LANDSCAPE)) prefs.getBoolean(KEY_LANDSCAPE, false) else null
    applyOrientation()
    applyImmersive(landscapeMode == true)
    createNotifyChannels()
    startKeepAlive()
    requestLocalNetworkPermission()
    lastNight = isNightMode()
  }

  /**
   * 画布手势：整个屏幕的左右滑动先由 App 判定，判定成横向才接管，页面从此收不到 move。
   *
   * 页面在 WebView 里量 clientX，而拖动期正文自己也在平移（applyShift），手指走一份
   * 只读到半份——发涩、半路停住、松手回弹都是这么来的。这里用 rawX（屏幕坐标）算位移，
   * 与正文平移无关，判定一次就接管到底，页面连滚都不用滚。
   *
   * 判定成纵向就原样透传，滚动、点击、缩放全不受影响。
   */
  override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
    val s = shell ?: return super.dispatchTouchEvent(ev)
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        swipeTook = false
        swipeBack = false
        swipeSide = 0
        // 锁横滑只对当前这一手有效：页面在下面 super 分发时才上报，上 Y 手的残留
        // 必须在这里清掉。不清的话，一次落在横向可滚元素里的起手会把后面所有滑动
        // 一起锁死——表现就是「滑一阵忽然整屏不响应」。
        swipeLocked = false
        swipeStartX = ev.rawX
        swipeStartY = ev.rawY
        // 动画被打断或某个分支中途返回时，开合布尔会和真实位移对不上：明明关着却
        // 当成开着，往那个方向滑什么也不动。起手按真实位移对齐一次。
        s.syncPanelVisibility()
        // 面板开着时，落在面板自己身上的触摸归面板（它能滚），不算画布手势。
        swipeInPanel = s.touchesPanel(ev.rawX, ev.rawY)
        // 全屏覆盖页打开时左缘条让位：它既挡抽屉手势，也不该抢查看器的触摸。
        edgeStrip?.visibility = if (drawerOpen || rightDrawerOpen || overlayPageOpen()) View.GONE else View.VISIBLE
      }
      MotionEvent.ACTION_MOVE -> {
        val dx = ev.rawX - swipeStartX
        val dy = ev.rawY - swipeStartY
        // 二级页与文件查看器先认右滑返回：这一手要收页，不能拿去开抽屉。
        // 判据问壳，页面不自己存布尔；阈值与返回键共用一份，避免两条路分叉。
        if (!swipeBack && !swipeLocked && ev.pointerCount == 1 && s.swipeBackPageOpen() &&
          swipeStartX <= SWIPE_BACK_EDGE_DP * resources.displayMetrics.density &&
          dx > SWIPE_SLOP_DP * resources.displayMetrics.density &&
          dx > kotlin.math.abs(dy) * 1.5f
        ) {
          swipeBack = true
          cancelWebViewTouch(ev)
        }
        if (swipeBack) return true
        if (!swipeTook) {
          // 全屏覆盖页（表格/代码查看器）打开时，右滑返回之上不再接管抽屉手势。
          // 位置必须在右滑返回判定之后：先让这一手有机会收页，再禁抽屉。
          if (overlayPageOpen()) return super.dispatchTouchEvent(ev)
          if (swipeLocked || ev.pointerCount > 1) return super.dispatchTouchEvent(ev)
          val slop = SWIPE_SLOP_DP * resources.displayMetrics.density
          if (Math.abs(dx) <= slop || Math.abs(dx) <= Math.abs(dy) * 1.5f) {
            return super.dispatchTouchEvent(ev)
          }
          val side = s.panelSideFor(dx)
          // 指头落在已经拉开的板上：只放行「把它推回去」这一个方向，其余交回面板
          // （面板里要能上下滚、也能横向滚自己的内容）。整块面板一刀锁死的话，
          // 用户从面板里往回滑就没有任何反应。
          if (swipeInPanel && !s.panelPushesBack(side, dx)) return super.dispatchTouchEvent(ev)
          if (side == 0) return super.dispatchTouchEvent(ev)
          swipeSide = side
          swipeTook = true
          cancelWebViewTouch(ev)
        }
        if (swipeSide < 0) s.dragBy(Math.round(dx).toInt()) else s.dragPanelRightBy(dx)
        return true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (swipeBack) {
          val dx = ev.rawX - swipeStartX
          // 取消时不收页：手指被系统抢走就停在原状。
          if (ev.actionMasked == MotionEvent.ACTION_UP &&
            dx > SWIPE_BACK_DP * resources.displayMetrics.density
          ) {
            s.handleBack()
          }
          swipeBack = false
          swipeLocked = false
          return true
        }
        if (swipeTook) {
          val dx = ev.rawX - swipeStartX
          // 取消时按 0 传：停在原状，不因为手指被系统抢走就顺手关掉面板。
          s.settleByDrag(swipeSide, if (ev.actionMasked == MotionEvent.ACTION_CANCEL) 0f else dx)
          swipeTook = false
          swipeSide = 0
          swipeLocked = false
          return true
        }
        // 没接管过也清一次：落点在原生栏上时页面收不到 touchstart，没人来复位。
        swipeLocked = false
      }
    }
    return super.dispatchTouchEvent(ev)
  }

  /**
   * 接管时要先把页面已经起手的那一段收掉。
   *
   * 不补这一下，WebView 会以为手指还在，继续跟着滚，表现成抽屉在动、正文也在动。
   */
  private fun cancelWebViewTouch(ev: MotionEvent) {
    val cancel = MotionEvent.obtain(ev)
    cancel.action = MotionEvent.ACTION_CANCEL
    super.dispatchTouchEvent(cancel)
    cancel.recycle()
  }

  /**
   * 系统日夜切换。AndroidManifest 的 configChanges 里带着 uiMode，Activity 不会重建，
   * 原生壳的调色板就会一直停在旧主题（抽屉还是白的，或者反过来）。
   * 这里把整套壳拆掉重挂一遍：重建比给每个 View 逐个换色可靠，切换本身也不频繁。
   */
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    val night = (newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    if (night == lastNight) return
    lastNight = night
    // 手动切换只管本次：系统日夜一变就撤销手动覆盖，重新跟随系统。
    Theme.clearOverride()
    applyTheme()
  }

  /**
   * 重挂原生壳：系统日夜变化与抽屉里的手动切换共用这一条路。
   * 拆掉旧壳再装一遍，比逐个 View 换色可靠；WebView 与其页面不动。
   */
  fun applyTheme() {
    applyStatusBarTheme()
    val web = webView ?: return
    shell?.unmount()
    shell = null
    installNativeShell(web)
  }

  private fun isNightMode(): Boolean =
    (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

  /**
   * 状态栏的纸面、窗口底色与图标明暗都跟主题走。
   *
   * 窗口带 DRAWS_SYSTEM_BAR_BACKGROUNDS，不设这两个值时状态栏透明，系统画的白色图标
   * 直接透在浅色纸面上——真机上就是顶部时间/信号/电量整条消失，深色模式却正常。
   * 只用 Theme 的 paper 与 isDark 作出处，别在主题资源里再写一份颜色。
   *
   * 窗口底色和状态栏一起写。顶栏深色背景是「纸色 → 透明」的渐变，透明端透出窗口底色；
   * 窗口底色由启动时的主题资源解析一次，configChanges 带 uiMode 时 Activity 不重建，
   * 系统日夜切换与抽屉里的手动翻面都不会重新解析它。不在这里重写，深色顶栏就画在
   * 启动时的浅色窗口上，下缘是一条白带，白色标题压在白底上读不出来。
   */
  private fun applyStatusBarTheme() {
    window.statusBarColor = Theme.palette(this).paper
    window.setBackgroundDrawable(ColorDrawable(Theme.palette(this).paper))
    WindowCompat.getInsetsController(window, window.decorView)
      ?.isAppearanceLightStatusBars = !Theme.isDark(this)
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
    // 前台标记：前台由对话框提醒，后台才发系统通知（见 NativeShell.maybeAlert）。
    shell?.setForeground(true)
    // 回前台 bump gen 重连 SSE 订阅（页面 visibilitychange 在原生视图下不落本地页）。
    shell?.setPollingPaused(false)
    if (webView == null) window.decorView.post { findWebView(window.decorView)?.let { bindWebView(it) } }
    // 边距按当前系统栏重算一遍：转屏、进出全屏之后 insets 会变。
    window.decorView.post { applyBarsPaddingNow() }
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
    shell?.setForeground(false)
    // 后台收掉所有 SSE 长连接；回前台由 onResume 按新 gen 重连。
    shell?.setPollingPaused(true)
    // 记最后活跃时间：进程被系统杀 / SIGSEGV 没有堆栈时，至少知道几点还在用。
    ExitTracker.markBackground()
  }

  /** 用户主动退出才算「正常」，被系统杀不会走这里，残留的运行标记即异常退出。 */
  override fun onDestroy() {
    if (isFinishing) ExitTracker.markNormalExit()
    // diag 线程随 Activity 收尾，别让它在退出后空转。
    diagThread.quit()
    shell?.unmount()
    shell = null
    stateStore?.clear()
    stateStore = null
    super.onDestroy()
  }

  /** 系统内存紧张：让常驻池回收除当前外的页，避免进程被整个杀掉。 */
  override fun onLowMemory() {
    super.onLowMemory()
    shell?.onLowMemory()
  }

  /**
   * 通知权限刚被允许时，onCreate 已经跑过、那时还没权限所以没拉起保活服务。
   * 在这里补一次：拿到 POST_NOTIFICATIONS 就立刻常驻，别的请求一律交回父类。
   */
  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode != NOTIFY_REQUEST) return
    val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
    if (granted) startKeepAlive()
  }

  /**
   * Android 15 起 targetSdk≥35 强制 edge-to-edge，setDecorFitsSystemWindows 不再生效：
   * WebView 铺满整屏，页面里的 env(safe-area-inset-*) 又是 0，状态栏就压在顶栏文字上。
   * 这里按系统栏实际高度给 WebView 留边，本地页与远程页一起解决。
   */
  private fun applyBarsPadding(view: View, insets: WindowInsetsCompat) {
    // WebView 的 setPadding 不搬内容（内容层自己铺满），只能改外边距：
    // 视口真的缩掉一块，顶栏才真的落到状态栏下面。
    val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
    // 键盘弹起时 ime() 给出键盘高度。取系统栏与键盘的较大值，不能相加：
    // manifest 已声明 adjustResize，窗口会随键盘缩小，相加等于扣两次，
    // 输入框上方会多出一块空白。键盘收起时 ime.bottom=0，沿用系统栏高度。
    val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
    val bottom = maxOf(bars.bottom, ime.bottom)
    val lp = view.layoutParams as? ViewGroup.MarginLayoutParams ?: return
    if (lp.topMargin == bars.top && lp.bottomMargin == bottom) return
    lp.topMargin = bars.top
    lp.bottomMargin = bottom
    view.layoutParams = lp
  }

  /** 把当前系统栏高度直接用到 WebView 上（不依赖 insets 回调的时机）。 */
  private fun applyBarsPaddingNow() {
    val wv = webView ?: return
    val insets = ViewCompat.getRootWindowInsets(window.decorView) ?: return
    applyBarsPadding(wv, insets)
  }

  private fun bindWebView(view: WebView) {
    if (webView === view) return
    webView = view
    defaultUserAgent = view.settings.userAgentString
    // 允许页面自己决定布局宽度：横屏时壳物理收窄 WebView 的 layoutParams.width，
    // 页面按 device-width 自己重排（见 NativeShell.applyLandscapeFrame），而不是手机 2x 拉伸。
    view.settings.useWideViewPort = true
    // overview 缩放会让整页先按缩小后的尺寸低分辨率栅格化再拉伸（文字发虚）。
    // 横屏视口由物理窄化决定、initial-scale 固定 1，不靠 overview 兜底，这里必须关掉。
    view.settings.loadWithOverviewMode = false
    applyUserAgent()
    view.addJavascriptInterface(OrientationBridge(), "PocketOrientation")
    // Android WebView 没有 Web Notification API（没有 Notification 构造器、
    // showNotification 也不弹系统通知），页面侧那条腿在 App 里必然是哑的。
    // 注入脚本探测到这个桥时改走它，通知才有地方弹。
    view.addJavascriptInterface(NotifyBridge(), "PocketNotify")
    // 抽屉开关状态由页面回报（window.PocketUI.setDrawerOpen）：
    // 返回键要据此先收抽屉，左边缘接管条在抽屉打开时要让路。
    view.addJavascriptInterface(UiBridge(), "PocketUI")
    // Android 15 对 targetSdk 35 强制 edge-to-edge：WebView 铺满整块屏幕，
    // 页面里的 env(safe-area-inset-*) 又拿到 0，于是状态栏直接压在顶栏文字上。
    // 用系统栏的实际高度给 WebView 留边——这样本地页和远程页一起解决，
    // 不需要每一页各自算一遍（远程页不是我们的，改不了它）。
    ViewCompat.setOnApplyWindowInsetsListener(view) { v, insets ->
      applyBarsPadding(v, insets)
      insets
    }
    view.post { ViewCompat.requestApplyInsets(view) }
    installBackHandler()
    installEdgeStrip()
    installNativeShell(view)
    // 常驻 WebView 池要按主页同样的方式配置自建页（三座桥是 MainActivity 的 inner class）。
    shell?.configureResidentPool(WebViewConfigurator { v -> bindResidentWebView(v) })
  }

  /** 自建的常驻 WebView（B 槽）走与主页相同的初始化，但不接管主页的边缘条/返回键。 */
  private fun bindResidentWebView(view: WebView) {
    view.settings.useWideViewPort = true
    view.settings.loadWithOverviewMode = false
    view.settings.javaScriptEnabled = true
    view.settings.domStorageEnabled = true
    view.settings.userAgentString = defaultUserAgent ?: view.settings.userAgentString
    view.addJavascriptInterface(OrientationBridge(), "PocketOrientation")
    view.addJavascriptInterface(NotifyBridge(), "PocketNotify")
    view.addJavascriptInterface(UiBridge(), "PocketUI")
    ViewCompat.setOnApplyWindowInsetsListener(view) { v, insets ->
      applyBarsPadding(v, insets)
      insets
    }
    view.post { ViewCompat.requestApplyInsets(view) }
  }

  /**
   * 原生层叠在 WebView 之上。走的是和边缘接管条同一条路：
   * window.decorView 是 FrameLayout，后加的 View 在上面。
   *
   * WebView 由 wry 自己塞进 decorView 并铺满，所以这里不动它，只挂自己的层。
   */
  private fun installNativeShell(view: WebView) {
    clearStaleWebCache(view)
    // 原生顶栏 / 工作区抽屉 / 设置页由 NativeShell 挂在 WebView 之上：
    // NATIVE_CHROME_ENABLED 当前为 true，这道开关放行，页面只负责画内容。
    if (!NATIVE_CHROME_ENABLED) return
    val decor = window.decorView as? ViewGroup ?: return
    val kept = shell
    if (kept != null) {
      kept.attachWebView(view)
      return
    }
    val created = NativeShell(this, decor, stateStore ?: NativeStateStore().also { stateStore = it })
    created.mount()
    created.attachWebView(view)
    shell = created
  }

  /**
   * 换包之后 WebView 可能还捧着上一版 index.html：它的 URL 没变（http://tauri.localhost/），
   * 本地资源协议不强制重验证，于是重新装好、点开还是旧界面——代码明明改了、屏幕纹丝不动，
   * 日志也干净，最容易被当成「改了没生效」。版本号变了就清一次缓存。
   */
  @Suppress("DEPRECATION")
  private fun clearStaleWebCache(view: WebView) {
    val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
    val code = try {
      packageManager.getPackageInfo(packageName, 0).versionCode
    } catch (e: Exception) {
      return
    }
    if (prefs.getInt(KEY_ASSET_VERSION_CODE, 0) == code) return
    view.clearCache(true)
    prefs.edit().putInt(KEY_ASSET_VERSION_CODE, code).apply()
  }

  /**
   * 返回键：抽屉开着就收抽屉，否则交回系统默认行为（退页面/退 App）。
   */
  private fun installBackHandler() {
    if (backHandler != null) return
    val cb = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        // 原生层的返回优先级：设置页 → 抽屉 → 交回系统。
        if (shell?.handleBack() == true) {
          edgeStrip?.visibility = View.VISIBLE
          return
        }
        // 右侧积分面板是覆盖式的一层，压在抽屉之上：先收它。
        if (rightDrawerOpen) {
          shell?.markRightDrawer(false)
          webView?.evaluateJavascript("window.__pocketCloseRightDrawer && window.__pocketCloseRightDrawer()", null)
          return
        }
        if (drawerOpen) {
          edgeStrip?.visibility = View.VISIBLE
          webView?.evaluateJavascript("window.__pocketCloseDrawer && window.__pocketCloseDrawer()", null)
          return
        }
        // 不是抽屉：关掉自己再派发，否则系统返回会被这个回调永久吞掉。
        isEnabled = false
        onBackPressedDispatcher.onBackPressed()
        isEnabled = true
      }
    }
    onBackPressedDispatcher.addCallback(this, cb)
    backHandler = cb
  }

  /**
   * 左边缘接管条：Android 的系统返回手势占据最左约 20dp，落在那一带的按下事件
   * 被系统吃掉，页面里的 touchstart 永远收不到——这就是「屏幕中间能滑、贴边滑不动」。
   * 做法是在窗口最上层铺一条窄的透明 View，先接住这一带的触摸：
   * 横向拖动够长就开抽屉，纵向拖动直接放行。
   */
  private fun installEdgeStrip() {
    val decor = window.decorView as? ViewGroup ?: return
    val old = edgeStrip
    if (old != null && old.parent === decor) {
      old.visibility = if (drawerOpen) View.GONE else View.VISIBLE
      return
    }
    if (old != null) (old.parent as? ViewGroup)?.removeView(old)
    val width = (EDGE_STRIP_DP * resources.displayMetrics.density).toInt().coerceAtLeast(1)
    val strip = View(this)
    strip.setBackgroundColor(Color.TRANSPARENT)
    strip.setOnTouchListener { _, ev -> handleEdgeTouch(ev) }
    strip.visibility = if (drawerOpen || overlayPageOpen()) View.GONE else View.VISIBLE
    decor.addView(
      strip,
      FrameLayout.LayoutParams(width, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.START),
    )
    strip.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ -> applyEdgeExclusion(v) }
    strip.post { applyEdgeExclusion(strip) }
    edgeStrip = strip
  }

  /**
   * 只铺一条 View 还不够：系统手势区里的按下事件根本不投递给 App（被系统拿去起返回手势），
   * 所以必须把这一段从「系统手势区」里排除出去。Android 对每条边最多只认
   * systemGestureExclusionLimit 那么多高度（通常 200dp），所以排除区取竖直居中一条带，
   * 正好落在拇指自然滑动的高度；带外的边缘仍然是系统的返回手势。
   */
  private fun applyEdgeExclusion(strip: View) {
    val density = resources.displayMetrics.density
    val edgeWidth = (EDGE_STRIP_DP * density).toInt().coerceAtLeast(1)
    val bandWant = (EDGE_BAND_DP * density).toInt().coerceAtLeast(1)
    val height = minOf(strip.height, bandWant)
    if (height <= 0) return
    val top = ((strip.height - height) / 2).coerceAtLeast(0)
    val rect = android.graphics.Rect(0, top, edgeWidth, top + height)
    strip.systemGestureExclusionRects = listOf(rect)
    val accepted = strip.systemGestureExclusionRects
    android.util.Log.i(
      "DshPocket",
      "edge-exclusion want=" + edgeWidth + "x" + height + "@" + top + " accepted=" + accepted.size,
    )
  }

  private fun handleEdgeTouch(ev: MotionEvent): Boolean {
    // 全屏覆盖页打开时左缘条完全让位：这一带交给查看器自己滚或右滑返回。
    if (overlayPageOpen()) return false
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        edgeStartX = ev.rawX
        edgeStartY = ev.rawY
        edgeTracking = true
        return true
      }
      MotionEvent.ACTION_MOVE -> {
        if (!edgeTracking) return true
        val dx = ev.rawX - edgeStartX
        val dy = ev.rawY - edgeStartY
        val trigger = EDGE_OPEN_DP * resources.displayMetrics.density
        if (dx > trigger && kotlin.math.abs(dx) > kotlin.math.abs(dy) * 1.5f) {
          edgeTracking = false
          openDrawerFromEdge()
        } else if (kotlin.math.abs(dy) > trigger) {
          // 明显是纵向手势：不再当抽屉用，交还给系统/页面去滚。
          edgeTracking = false
        }
        return true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        edgeTracking = false
        return true
      }
    }
    return false
  }

  private fun openDrawerFromEdge() {
    // 抽屉已经是原生层了，不再往页面里喊话。
    shell?.openDrawer()
  }

  /**
   * 原生横滚元素（图片条、查看器图片带）与页面共用的一把锁。
   * 页面通过 UiBridge.lockSwipe 转进来，原生视图直接调这里；只有一份字段。
   */
  fun lockSwipe(locked: Boolean) {
    swipeLocked = locked
  }

  /** 页面回报抽屉开关：抽屉一开，边缘条就让路，否则它会挡住抽屉自己的左边缘。 */
  inner class UiBridge {
    /**
     * 远程页仍会回报抽屉开关（它自己那份立面在桌面端还活着）。
     * 这里转给原生抽屉，保证「页面说开了」和「原生真的开了」不会打架。
     */
    @JavascriptInterface
    fun setDrawerOpen(open: Boolean) {
      runOnUiThread {
        val s = shell
        if (s == null) {
          edgeStrip?.visibility = if (open) View.GONE else View.VISIBLE
          return@runOnUiThread
        }
        if (open) s.openDrawer() else s.closeDrawer()
        edgeStrip?.visibility = if (s.isDrawerOpen()) View.GONE else View.VISIBLE
      }
    }

    /**
     * 页面跟着手指实时报位移：抽屉是原生 View，页面自己那份 transform 推不动它。
     * 每帧一次 JS→Java 调用，比在页面里写 style 还便宜。
     */
    @JavascriptInterface
    fun drawerDrag(dx: Int) {
      runOnUiThread { shell?.dragBy(dx) }
    }

    /**
     * 页面说这一指落在横向可滚的元素里（代码块、表格）：那一手的横向留给页面。
     * 必须在 ACTION_DOWN 那一刻同步报，等移动了再报就晚了——壳已经接管。
     */
    @JavascriptInterface
    fun lockSwipe(locked: Boolean) {
      this@MainActivity.lockSwipe(locked)
    }

    /** 松手：过阈值就展开，否则回弹。 */
    @JavascriptInterface
    fun drawerSettle(open: Boolean) {
      runOnUiThread {
        val s = shell ?: return@runOnUiThread
        s.settle(open)
        edgeStrip?.visibility = if (drawerOpen) View.GONE else View.VISIBLE
      }
    }

    /**
     * 本地页的「选择电脑」按钮：原生壳接管抽屉时转给它。
     * 返回 true 表示「这一下我接了」，页面就别再自己开那份被藏起来的抽屉；
     * 返回 false（原生壳没挂，见 NATIVE_CHROME_ENABLED）则由页面自己开。
     */
    @JavascriptInterface
    fun openDrawer(): Boolean {
      val s = shell ?: return false
      runOnUiThread {
        s.openDrawer()
        edgeStrip?.visibility = View.GONE
      }
      return true
    }

    /** 同上：设置页也只有原生这一份。 */
    @JavascriptInterface
    fun openSettings() {
      runOnUiThread { shell?.openSettings() }
    }

    /**
     * 页面点「立即更新」直接起系统下载器。
     *
     * 早先页面是导航回本地页的更新入口，再让原生弹一次对话框——同一件事问两遍。
     * 这里只把直链交给 openExternal（ACTION_VIEW），安装仍由系统的未知来源确认把关。
     */
    @JavascriptInterface
    fun update(url: String): Boolean {
      if (url.isBlank()) return false
      runOnUiThread { shell?.openExternal(url) }
      return true
    }

    /**
     * 右侧积分面板开关：面板自己画在页面里，这里只记状态并让原生顶栏/底栏让位。
     * 页面随后用 window.__pocketChrome 拿到状态栏/导航栏的像素高度。
     */
    @JavascriptInterface
    fun setRightDrawerOpen(open: Boolean) {
      runOnUiThread {
        shell?.markRightDrawer(open)
        // 面板开着时左边缘那条接管条要让开，否则贴边滑动会被它吃掉。
        edgeStrip?.visibility = if (open || drawerOpen) View.GONE else View.VISIBLE
      }
    }

    /**
     * 兼容旧页面：网页版面板还不认识 [rightOpen] 时，仍由它自己喊「藏顶底栏」。
     * 新页面不调这个——面板是原生的，顶底栏跟着位移。
     */
    @JavascriptInterface
    fun setChromeHidden(hidden: Boolean) {
      runOnUiThread { shell?.setChromeHidden(hidden) }
    }

    /**
     * 右侧抽屉（现在装的是积分面板）由原生画：页面只负责三件事——开、关、
     * 拖动时报「露出来多宽」，外加把整份快照推过来。手势与数据口径都留在页面，
     * 是因为那两样桌面端也要用，搬一次就多一份要同步的代码。
     */
    @JavascriptInterface
    fun rightOpen() {
      runOnUiThread {
        shell?.openRightDrawer()
        edgeStrip?.visibility = View.GONE
      }
    }

    @JavascriptInterface
    fun rightClose() {
      runOnUiThread {
        shell?.closeRightDrawer()
        edgeStrip?.visibility = if (drawerOpen) View.GONE else View.VISIBLE
      }
    }

    /** 拖动期页面每帧报一次「露出来多宽」，原生跟着挪；不报就停在 0，不会半开。 */
    @JavascriptInterface
    fun rightDrag(px: Int) {
      runOnUiThread { shell?.dragRight(px) }
    }

    @JavascriptInterface
    fun rightSettle(open: Boolean) {
      runOnUiThread {
        val s = shell ?: return@runOnUiThread
        s.settleRight(open)
        edgeStrip?.visibility = if (rightDrawerOpen || drawerOpen) View.GONE else View.VISIBLE
      }
    }

    /**
     * 页面在起手那一刻问一次「哪块板现在是开着的」，两位字符串：左,右（'1' 开 / '0' 关）。
     * 底栏 ☰、左缘接管条、返回键、以及原生侧的互斥都绕开页面直接开关面板，
     * 页面那份 isOpen / rOpen 不知道。两份一岔开就表现成「两块板同时露出来」，
     * 或者「页面以为某块开着、滑动被当成往回收，滑中间毫无反应」。
     */
    @JavascriptInterface
    fun panelState(): String {
      val s = shell ?: return "00"
      return (if (s.isDrawerOpen()) "1" else "0") + (if (s.isRightDrawerOpen()) "1" else "0")
    }

    /**
     * 页面报「现在看的是哪条会话」。壳只在点开会话时才记这条，于是直连、
     * 切机器、或在宿主里自己切过会话之后，底栏进度一直空着。
     */
    @JavascriptInterface
    fun noteSession(id: String) {
      runOnUiThread { shell?.notePageSession(id) }
    }

    /**
     * 本地聊天页点会话瞬间回报机器 + 会话：顶栏立即重画，不等快照。
     * 只报变化由 NativeShell.noteCurrentTarget 去重。
     */
    @JavascriptInterface
    fun noteTarget(serverId: String, sessionId: String) {
      runOnUiThread { shell?.noteCurrentTarget(serverId, sessionId) }
    }

    /**
     * 本地页把一条分级日志写进电脑侧 native_log（日志页可见）。
     * release WebView 吞 console，这是真机上拿到 ipc-fetch 诊断的唯一通道。
     * 异步上报、失败不影响页面；参数用 JSON 传递 level 与 message。
     */
    @JavascriptInterface
    fun logWrite(level: String, message: String) {
      val body = JSONObject().put("level", level).put("message", message).toString()
      NativeShellBridge.submit("shell.logWrite", body)
    }

    /** 整份快照（JSON 字符串，空串＝空态）。页面每 2 秒比一次 at，变了才推。 */
    @JavascriptInterface
    fun rightSet(json: String) {
      runOnUiThread { shell?.renderRight(json) }
    }

    /** 扫码添加：页面里那份 jsQR 已经能用，原生只负责把窗口让出来。 */
    @JavascriptInterface
    fun scanAdd() {
      runOnUiThread { this@MainActivity.scanAdd() }
    }
  }

  /**
   * 扫码添加：页面里那份 jsQR 一直在（app/src/main.js 的 startScan），
   * 原生设置页只把这一下转过去，别在 Kotlin 里再引一个二维码库。
   */
  fun scanAdd() {
    runOnUiThread {
      webView?.evaluateJavascript("window.__pocketScanAdd && window.__pocketScanAdd()", null)
    }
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
      applyStatusBarTheme()
    }
  }

  /**
   * 原生设置页的「屏幕方向」入口。和底栏那颗方向键、OrientationBridge 走同一条路：
   * 写进 SharedPreferences 再 applyMode()，布局参数与 UA 一起跟着切。
   */
  fun setLandscape(on: Boolean) {
    landscapeMode = on
    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_LANDSCAPE, on).apply()
    applyMode()
  }

  fun isLandscape(): Boolean = landscapeMode == true

  private fun applyMode() {
    applyOrientation()
    applyImmersive(landscapeMode == true)
    window.decorView.post { applyBarsPaddingNow() }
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
    // 括号不能省：kept 是 List，kept + "dsh-layout=" + layout 会先把 "dsh-layout=" 当成
    // 一个元素、再把 layout 当成另一个元素追加，拼出 ?dsh-layout=&desktop 这种两段参数。
    val merged = (kept + ("dsh-layout=" + layout)).joinToString("&")
    return base + "?" + merged + hash
  }

  /** 暴露给注入底栏的原生桥。方法跑在 WebView 的 JavaBridge 线程，UI 操作须 post 回主线程。 */
  inner class OrientationBridge {
    @JavascriptInterface
    fun isLandscape(): Boolean = landscapeMode == true

    @JavascriptInterface
    fun toggle() {
      runOnUiThread { setLandscape(!(landscapeMode ?: false)) }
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
        createNotifyChannels()
        prefs.edit().putBoolean(KEY_NOTIFY_ASKED, true).apply()
        ActivityCompat.requestPermissions(
          this@MainActivity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFY_REQUEST,
        )
      }
    }

    /**
     * 真正弹通知。返回是否投递成功，脚本据此判断要不要再退回别的通道。
     *
     * [kind] 是事件类型（ask / plan / approval / done / error），决定走哪个通知渠道：
     * Android 的「通知类别」就是渠道，用户在系统设置里能逐类静音，我们的设置页
     * 那组「按事件类型」开关才有意义。旧版脚本只传两个参数，缺省按 done 处理。
     */
    @JavascriptInterface
    fun post(title: String, body: String, kind: String?): Boolean {
      if (!notificationsUsable()) return false
      // 通知是 App 级偏好：总开关或该类关掉就不弹，和连着哪台电脑无关。
      if (!NotifyPrefs.shouldPost(this@MainActivity, kind)) return false
      return try {
        val channel = channelOf(kind)
        createNotifyChannel(channel)
        val intent = Intent(this@MainActivity, MainActivity::class.java).apply {
          flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = PendingIntent.getActivity(
          this@MainActivity, 0, intent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(this@MainActivity, channel.id)
          .setSmallIcon(R.drawable.ic_pocket_notify)
          .setContentTitle(title.ifBlank { "DSH Pocket" })
          .setContentText(body)
          .setStyle(NotificationCompat.BigTextStyle().bigText(body))
          .setAutoCancel(true)
          .setPriority(channel.priority)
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

  /**
   * 事件类型 → 通知渠道。渠道名就是用户在系统设置里看到的「通知类别」，
   * 所以名字要写人话（「等你回答」而不是 ask）。五类一律 HIGH：用户要求任务完成
   * 也弹横幅，不能只悄悄进通知栏；逐类静音交给系统设置里的渠道开关。
   */
  private fun channelOf(kind: String?): NotifyChannel = when (kind) {
    "ask" -> NotifyChannel(CHANNEL_ASK, CHANNEL_ASK_NAME, CHANNEL_ASK_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH)
    "plan" -> NotifyChannel(CHANNEL_PLAN, CHANNEL_PLAN_NAME, CHANNEL_PLAN_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH)
    "approval" -> NotifyChannel(CHANNEL_APPROVAL, CHANNEL_APPROVAL_NAME, CHANNEL_APPROVAL_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH)
    "error" -> NotifyChannel(CHANNEL_ERROR, CHANNEL_ERROR_NAME, CHANNEL_ERROR_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH)
    "done" -> NotifyChannel(CHANNEL_DONE, CHANNEL_DONE_NAME, CHANNEL_DONE_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH)
    else -> NotifyChannel(CHANNEL_DONE, CHANNEL_DONE_NAME, CHANNEL_DONE_DESC, NotificationManager.IMPORTANCE_HIGH, NotificationCompat.PRIORITY_HIGH)
  }

  /**
   * 建一条渠道（幂等）。Android 不允许原地改已建渠道的重要度：老版本 done 是
   * DEFAULT，升级后 importance 改了也不生效。这里对比已有渠道，重要度不符就
   * 删掉重建，否则老用户装完新版还是不弹横幅。
   */
  private fun createNotifyChannel(channel: NotifyChannel) {
    if (Build.VERSION.SDK_INT < 26) return
    val mgr = getSystemService(NotificationManager::class.java) ?: return
    val existing = mgr.getNotificationChannel(channel.id)
    if (existing != null && existing.importance != channel.importance) {
      mgr.deleteNotificationChannel(channel.id)
    } else if (existing != null) return
    val c = NotificationChannel(channel.id, channel.name, channel.importance)
    c.description = channel.desc
    mgr.createNotificationChannel(c)
  }

  /** 一次性把五条渠道都建出来：系统设置里要先有类别，用户才能逐类关。 */
  private fun createNotifyChannels() {
    for (kind in arrayOf("ask", "plan", "approval", "done", "error")) createNotifyChannel(channelOf(kind))
  }

  /**
   * 拉起常驻前台服务：只有通知权限已经拿到（或被拒过、系统不会再弹框）时才拉。
   * 没权限时拉一个只显示「后台保活」通知的服务毫无意义，反而惹人烦。
   */
  private fun startKeepAlive() {
    val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
    val usable = notificationsUsable()
    val asked = prefs.getBoolean(KEY_NOTIFY_ASKED, false)
    if (!usable && !(Build.VERSION.SDK_INT >= 33 && asked)) return
    try {
      ContextCompat.startForegroundService(this, Intent(this, NotifyKeepAliveService::class.java))
    } catch (e: Throwable) {
      // 部分 ROM 禁止自启前台服务，失败就退回 onPause 的 resumeTimers()，不至于崩溃。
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

  /** 一条通知渠道的全部定义（id / 系统设置里显示的名字 / 重要度）。 */
  private data class NotifyChannel(
    val id: String,
    val name: String,
    val desc: String,
    val importance: Int,
    val priority: Int,
  )

  // companion object 不能 private：通知设置页（NotifyStatus）要读下面的 CHANNEL_* 常量，
  // 渠道 id 只有这一处定义（SSOT），设页不再抄一份字符串。
  companion object {
    // 系统返回手势占最左约 20dp，接管条要盖住它才收得到事件。
    // 24dp 只能蹭着最边上划，拇指常常落在条外面被系统吃掉；32dp 覆盖习惯的落点。
    const val EDGE_STRIP_DP = 32.0
  /** 原生顶栏 / 抽屉 / 设置页是否接管页面：true = 原生壳挂上，页面只画内容。 */
  const val NATIVE_CHROME_ENABLED = true
    const val EDGE_BAND_DP = 200.0
    /** adb 可编程验证：发这条广播读 NavTarget 权威快照，见 navStateReceiver。 */
    const val ACTION_NAVSTATE = "com.yekz.dshpocket.NAVSTATE"
    /** 点名打开某台电脑的某条会话（extras: server / session）。 */
    const val ACTION_OPEN = "com.yekz.dshpocket.OPEN"
    /** 落当前壳状态到 files/uistate.json。 */
    const val ACTION_UISTATE = "com.yekz.dshpocket.UISTATE"
    const val ACTION_CRASHTEST = "com.yekz.dshpocket.CRASHTEST"
    const val ACTION_CRASHPAGE = "com.yekz.dshpocket.CRASHPAGE"
    // 横拖超过这个距离就算「要开抽屉」。原来 24dp，划短了不动；14dp 大约是指腹抖一下的幅度。
    const val EDGE_OPEN_DP = 14.0
    const val LOCAL_NETWORK_REQUEST = 4801
    const val NOTIFY_REQUEST = 4802
    const val PREFS = "dsh_pocket"
    const val KEY_LANDSCAPE = "landscape"
    const val KEY_ASSET_VERSION_CODE = "asset_version_code"
    const val KEY_NOTIFY_ASKED = "notify_asked"
    // 五条通知渠道：Android 的「通知类别」就是渠道，用户在系统设置里能逐类静音，
    // 我们的设置页「按事件类型」那一组才有对应物。名字写人话，别写 kind 常量。
    const val CHANNEL_ASK = "dsh_pocket_ask"
    const val CHANNEL_ASK_NAME = "等你回答"
    const val CHANNEL_ASK_DESC = "Agent 停下来等你的回答时提醒"
    const val CHANNEL_PLAN = "dsh_pocket_plan"
    const val CHANNEL_PLAN_NAME = "计划评审"
    const val CHANNEL_PLAN_DESC = "Agent 提交了计划，等你批准后继续"
    const val CHANNEL_APPROVAL = "dsh_pocket_approval"
    const val CHANNEL_APPROVAL_NAME = "待审批"
    const val CHANNEL_APPROVAL_DESC = "某个工具要你批准才能执行"
    const val CHANNEL_DONE = "dsh_pocket_done"
    const val CHANNEL_DONE_NAME = "任务完成"
    const val CHANNEL_DONE_DESC = "Agent 跑完了任务"
    const val CHANNEL_ERROR = "dsh_pocket_error"
    const val CHANNEL_ERROR_NAME = "任务失败"
    const val CHANNEL_ERROR_DESC = "任务失败或被终止"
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

// ---------- 原生壳 Kotlin 源码 ----------
// gen/ 整个目录在 gitignore 里（tauri 会重新生成），所以原生壳的 Kotlin 不能只活在 gen 里：
// 源文件放在 app/src-tauri/android/native/（入库），每次 patch 逐字拷进 gen。
// 改这些文件请改源目录，改 gen 里的会被这次拷贝冲掉。
const nativeSrcDir = join(appDir, 'src-tauri', 'android', 'native');
const nativeDstDir = join(genDir, 'src', 'main', 'java', 'com', 'yekz', 'dshpocket', 'native');
if (existsSync(nativeSrcDir)) {
  mkdirSync(nativeDstDir, { recursive: true });
  const wanted = readdirSync(nativeSrcDir).filter((f) => f.endsWith('.kt'));
  let copied = 0;
  for (const name of wanted) {
    const from = join(nativeSrcDir, name);
    const to = join(nativeDstDir, name);
    const body = readFileSync(from, 'utf8');
    if (!existsSync(to) || readFileSync(to, 'utf8') !== body) {
      writeFileSync(to, body);
      copied += 1;
    }
  }
  // 源目录里没有的（改过名、删过）从 gen 里清掉，否则旧类会和新的并存。
  for (const name of readdirSync(nativeDstDir)) {
    if (!name.endsWith('.kt')) continue;
    if (!wanted.includes(name)) rmSync(join(nativeDstDir, name), { force: true });
  }
  console.log(`[patch-android] 原生壳 Kotlin 同步完成（${wanted.length} 个文件，其中 ${copied} 个更新）`);
  // i18n 目录按语言拆成独立 object（规避 JVM 64KB 方法上限），同样逐字同步。
  const catSrc = join(nativeSrcDir, 'i18ncatalog');
  const catDst = join(nativeDstDir, 'i18ncatalog');
  if (existsSync(catSrc)) {
    mkdirSync(catDst, { recursive: true });
    const catWanted = readdirSync(catSrc).filter((f) => f.endsWith('.kt'));
    let catCopied = 0;
    for (const name of catWanted) {
      const from = join(catSrc, name);
      const to = join(catDst, name);
      const body = readFileSync(from, 'utf8');
      if (!existsSync(to) || readFileSync(to, 'utf8') !== body) { writeFileSync(to, body); catCopied += 1; }
    }
    for (const name of readdirSync(catDst)) {
      if (!name.endsWith('.kt')) continue;
      if (!catWanted.includes(name)) rmSync(join(catDst, name), { force: true });
    }
    console.log(`[patch-android] i18n 目录同步完成（${catWanted.length} 个文件，其中 ${catCopied} 个更新）`);
  }
}

// ---------- 原生字面资源 ----------
// 网页端的 woff2 只能给 CSS 用，Android 的 Typeface.createFromAsset 只认 ttf。
// 静态实例从 design/app-v3/fonts 的可变字体烤出，字重锁成 400 / 600（见 fonts/README.md）。
// 源目录与 Kotlin 源同在 android/，这样字体与读它的代码一起进 git，不会被 gen 清理冲掉。
const fontSrcDir = join(appDir, 'src-tauri', 'android', 'fonts');
const fontDstDir = join(genDir, 'src', 'main', 'assets', 'fonts');
if (existsSync(fontSrcDir)) {
  mkdirSync(fontDstDir, { recursive: true });
  const wanted = readdirSync(fontSrcDir).filter((f) => f.endsWith('.ttf'));
  let copied = 0;
  for (const name of wanted) {
    const from = join(fontSrcDir, name);
    const to = join(fontDstDir, name);
    const body = readFileSync(from);
    if (!existsSync(to) || !readFileSync(to).equals(body)) {
      writeFileSync(to, body);
      copied += 1;
    }
  }
  for (const name of readdirSync(fontDstDir)) {
    if (!name.endsWith('.ttf') || wanted.includes(name)) continue;
    rmSync(join(fontDstDir, name), { force: true });
  }
  console.log(`[patch-android] 原生字体同步完成（${wanted.length} 个文件，其中 ${copied} 个更新）`);
}

// ---------- vendored tailcat-kotlin 源码 ----------
// tailcat-kotlin 未发布到 Maven Central，只能 vendor 源码（来源与裁剪见源目录 PROVENANCE.md）。
// 它保留上游的 io/tailcat 包路径与目录层级，所以这里递归整棵拷进 gen 的 src/main/java。
// 源目录里删掉的文件也要从 gen 清掉，否则旧类会和新的并存导致编译冲突。
const tailcatSrcDir = join(appDir, 'src-tauri', 'android', 'tailcat');
const tailcatDstDir = join(genDir, 'src', 'main', 'java');
function listKotlinFiles(root, prefix = '') {
  if (!existsSync(root)) return [];
  const found = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...listKotlinFiles(join(root, entry.name), rel));
    else if (entry.name.endsWith('.kt')) found.push(rel);
  }
  return found;
}
if (existsSync(tailcatSrcDir)) {
  const wanted = listKotlinFiles(join(tailcatSrcDir, 'io'));
  let copied = 0;
  for (const rel of wanted) {
    const from = join(tailcatSrcDir, 'io', rel);
    const to = join(tailcatDstDir, 'io', rel);
    mkdirSync(dirname(to), { recursive: true });
    const body = readFileSync(from, 'utf8');
    if (!existsSync(to) || readFileSync(to, 'utf8') !== body) {
      writeFileSync(to, body);
      copied += 1;
    }
  }
  const wantedSet = new Set(wanted.map((rel) => `io/${rel}`));
  for (const rel of listKotlinFiles(join(tailcatDstDir, 'io'))) {
    if (!wantedSet.has(`io/${rel}`)) rmSync(join(tailcatDstDir, 'io', rel), { force: true });
  }
  console.log(`[patch-android] tailcat Kotlin 同步完成（${wanted.length} 个文件，其中 ${copied} 个更新）`);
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
# dsh-pocket 原生壳：Rust 侧反射调 NativeShellSink.onEvent，R8 改名字就找不到方法。
# NativeShellBridge.call 是 native 方法，类名被改则 JNI 符号对不上，App 直接起不来。
-keep class com.yekz.dshpocket.native.NativeShellSink {
  public static void onEvent(java.lang.String, java.lang.String);
}
-keep class com.yekz.dshpocket.native.NativeShellBridge {
  native <methods>;
}
# dsh-pocket 抽屉状态：保住 PocketUI 这个 JS 桥（返回键与边缘条靠它同步）
-keep class com.yekz.dshpocket.MainActivity$UiBridge {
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
