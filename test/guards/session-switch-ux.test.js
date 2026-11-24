import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nativeSource } from '../helpers/native-source.js';

/**
 * 切机器 / 新建会话那一下的三件事：
 *
 * 1. 新建会话在会话列表里只能显示标题，不能显示 `session-<uuid>`——DSH 在会话有
 *    第一条消息前不给标题，直接把 id 画出来等于把内部标识泄给用户。
 * 2. 同一台电脑里切会话不铺进度层。判据是「这次点击会不会换页面」，Kotlin 用
 *    `currentServerId` 比；任何一条链路忘了更新它，之后所有同机点击都会被当成
 *    跨机器，遮罩就一直闪。
 * 3. 换电脑时页面必须重新取一次文档。两台电脑共用同一个回环源，文档地址完全
 *    相同；不换地址，WebView 会拿上一台留下的 HTML，里面的插件 `rev` 是上一台的，
 *    新那台对过期 rev 回空 body，页面报 `HTML did not preload …`。
 */

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try {
    return readFileSync(new URL(p, root), 'utf8');
  } catch {
    return '';
  }
};

const shell = nativeSource();
const drawer = read('app/src-tauri/android/native/DrawerView.kt');
const relay = read('app/src-tauri/android/native/LineRelay.kt');
const lib = read('app/src-tauri/src/lib.rs');
const web = read('app/src/main.js');

/** 截出某个 Kotlin 函数的函数体：从签名到缩进两格的收尾括号。 */
const kotlinFn = (source, signature) => {
  const at = source.indexOf(signature);
  if (at < 0) return '';
  const end = source.indexOf('\n  }\n', at);
  return end < 0 ? source.slice(at) : source.slice(at, end + 4);
};

test('新建会话成功后要记下「当前在哪台电脑」，否则之后同机切会话都被当成跨机器', () => {
  const body = kotlinFn(shell, 'fun newSession(');
  assert.ok(body, '要有 newSession');
  assert.match(
    body,
    /currentServerId\s*=\s*serverId/,
    '新建成功后不更新 currentServerId，下一次同机切会话仍会铺进度层',
  );
});

test('新建会话与切会话走同一条导航路径，一次性参数对新会话同样生效', () => {
  // 两者都落到 connect_to，导航地址统一在这里加 dsh-pocket-nav；只要不在 Kotlin
  // 里各写一套导航，新会话就不会漏掉防陈旧文档的那一层。
  assert.match(lib, /fn new_session_inner\(/, '要有新建会话的入口');
  const fn = lib.slice(lib.indexOf('fn new_session_inner('));
  // 原生模式不加载网页，走插件端点拿 id，不能为了建会话把页面导航一遍；
  // 网页模式仍与切会话共用 connect_to 的导航权威与防陈旧参数。
  const nativeBranch = fn.slice(0, fn.indexOf('let (label'));
  assert.doesNotMatch(nativeBranch, /connect_to\(/, '原生模式建会话不走导航');
  assert.match(fn, /connect_to\(/, '网页模式新建会话也走 connect_to，别自己拼导航');
  assert.doesNotMatch(shell.slice(shell.indexOf('fun newSession('), shell.indexOf('fun newSession(') + 2000),
    /dropStalePageCache\(\)/, '新建会话不许整片清缓存');
});

test('没有标题的会话显示「新会话」，不显示 session-<uuid>', () => {
  assert.match(drawer, /private fun displayTitle\(/, '标题要有兜底函数，别在两处各写一遍 takeIf');
  assert.match(drawer, /"新会话"/, '兜底文案是「新会话」');
  // 不允许再出现「标题为空就拿 id」的写法
  assert.doesNotMatch(drawer, /session\.title\.takeIf \{ it\.isNotEmpty\(\) \} \?: session\.id/);
  assert.match(web, /新会话/, '网页侧抽屉同一条兜底');
});

test('每次导航的地址带一次性参数，页面不会复用上一台的文档', () => {
  assert.match(lib, /NAV_BUST_PARAM: &str = "dsh-pocket-nav"/, '导航地址要带各自的标记');
  assert.match(lib, /NAV_BUST_PARAM\}=\{bust\}/, '标记要带单调序号，否则「同一个地址」还是会命中旧文档');
  // 这个参数只给 WebView 认，不能进上游：否则上游会当成两种不同的请求
  assert.match(relay, /dsh-pocket-nav/, '中继转发前要把它摘掉');
});

test('同机切会话不铺进度层，跨机器才铺', () => {
  assert.match(shell, /val crossMachine = serverId != currentServerId/);
  assert.match(shell, /if \(crossMachine\) openProgress\?\.begin\(/);
});

test('补开会话的重试窗口要盖住中继冷启动（插件包十几秒）', () => {
  // 实测：走中继时页面 boot 要十几秒，旧的 20 秒窗口在网络差一点时先放弃，
  // 结果就是「第一次点击停在首页，第二次才进会话」。
  const js = lib.slice(lib.indexOf('fn open_session_js('), lib.indexOf('fn open_session_js(') + 3000);
  assert.match(js, /left = 200/, '窗口要够宽（300ms × 200 = 60s）');
  assert.match(js, /ticks = 200 - left/, '轮次计算要跟着改');
});
