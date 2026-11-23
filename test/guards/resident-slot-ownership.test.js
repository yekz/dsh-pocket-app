import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

// 2026-11-19 真机三连：点 A 的会话最后打开 B / 切过去卡死几秒后闪退 / 网页模式显示本地骨架。
// 根因都出自「槽位 A 借用 Tauri 主 WebView」与「回调没有序号」。这组守卫钉住三件事：
// 1) 两个槽位都由池自建，主 WebView 不再被任何机器占用；
// 2) openResident 的回包必须带序号，过期回包直接丢弃；
// 3) 渲染进程被系统回收时要自己兜住，不能默认杀进程。

const pool = readFileSync('app/src-tauri/android/native/ResidentWebViewPool.kt', 'utf8');
const shell = nativeSource();

test('两个槽位都由池自建 WebView，主 WebView 不再当机器页用', () => {
  assert.match(pool, /private val slotViews = arrayOfNulls<WebView>\(2\)/, '槽位视图必须由池持有');
  assert.match(pool, /private fun ensureSlotViewLocked\(slot: Int\)/, '缺建槽位视图的入口');
  assert.doesNotMatch(pool, /val view = if \(slot == 1\) secondaryView else mainWebView/,
    '不能再按「A 槽就是主 WebView」取视图');
});

test('渲染进程被系统回收时要兜住，不让默认行为杀进程', () => {
  assert.match(pool, /override fun onRenderProcessGone/, '缺 WebViewClient 的渲染进程回收回调');
  assert.match(pool, /onRenderProcessGone[\s\S]{0,1500}?return true/, '必须 return true 才算接住');
  assert.match(pool, /renderer 进程被回收/, '要写清这条日志的用途');
});

test('注入脚本严格按槽位取视图，取不到就放弃', () => {
  assert.match(pool, /val slot = entries\[machine\]\?\.slot \?: return/, '取不到槽位就放弃');
  assert.match(pool, /slotViews\.getOrNull\(slot\)/, '视图必须按槽位取');
  assert.doesNotMatch(pool, /entries\[machine\]\?\.slot \?: -1[\s\S]{0,120}mainWebView/,
    'evaluate 不得回退到主 WebView');
});

test('过期的开会话回包必须丢弃，否则会打开上一台电脑的会话', () => {
  assert.match(shell, /private var openSeq = 0/, '缺请求序号');
  assert.match(shell, /val seq = \+\+openSeq/, '每次点击都要取得新序号');
  assert.match(shell, /if \(seq != openSeq\) return@runOnUiThread/, '回调要校验序号后再动手');
});

test('主 WebView 在池页显示时让位，避免两层页面同时跑', () => {
  assert.match(pool, /mainWebView\?\.visibility = View\.INVISIBLE/, '显示池页时要藏主 WebView');
  assert.match(pool, /mainWebView\?\.visibility = View\.VISIBLE/, '回到本地页时要还原主 WebView');
});

test('崩溃前先留证据：未捕获异常写进应用内日志', () => {
  // 真机闪退时界面全没了，日志面板也打不开。栈必须先落盘，重启才查得到。
  assert.match(shell, /private fun installCrashLog\(\)/, '壳要有崩溃日志安装');
  assert.match(shell, /Thread\.setDefaultUncaughtExceptionHandler/, '要接管默认处理器');
  assert.match(shell, /未捕获异常 \$\{thread\.name\}/, '日志要带线程名与异常');
  assert.match(shell, /previous\?\.uncaughtException\(thread, error\)/, '写完要交回默认处理，不改变崩溃语义');
  assert.match(shell, /installCrashLog\(\)\s*\n\s*\}/, 'init 里要装上');
});
