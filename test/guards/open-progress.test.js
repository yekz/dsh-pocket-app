import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * 打开会话的进度层。
 *
 * 这一层存在的理由是一条链路两截：点了会话先要探测与验密码（本地页还在，能画），
 * 然后跨机器要导航、等页面启动、再点开会话（本地页已经没了，只有原生层能画）。
 * 所以进度必须由 Rust 逐步推、由 Kotlin 一层全屏视图画，任何一截接不上，
 * 用户看到的就是「点了以后几秒钟没有任何反应」。
 *
 * 这些断言钉的是「每一步都有人报、每一段都有人画」，不是像素。
 */

const root = new URL('../../', import.meta.url);
// 缺文件时给空串而不是抛：文件还没建时每条断言各自红，报错信息才指得出缺什么。
const read = (p) => {
  try {
    return readFileSync(new URL(p, root), 'utf8');
  } catch {
    return '';
  }
};

const sink = read('app/src-tauri/android/native/NativeShellSink.kt');
const shell = read('app/src-tauri/android/native/NativeShell.kt');
const overlay = read('app/src-tauri/android/native/OpenProgressOverlay.kt');
const lib = read('app/src-tauri/src/lib.rs');

test('原生事件表里有「打开进度」这一条', () => {
  assert.match(sink, /const val KIND_OPEN_PROGRESS = "openProgress"/, '事件 kind 必须与 Rust 的 push_event 一致');
  assert.match(
    shell,
    /NativeShellSink\.KIND_OPEN_PROGRESS -> applyOpenProgress\(payloadJson\)/,
    '壳必须在 onEvent 里把这条事件分发给进度层',
  );
});

test('进度层是全屏一层，能自己收尾（含硬兜底）', () => {
  assert.match(overlay, /class OpenProgressOverlay\(private val activity: Activity\) : FrameLayout\(activity\)/);
  assert.match(overlay, /fun begin\(server: String, session: String\)/, '要有开场入口');
  assert.match(overlay, /fun stage\(stage: String, text: String\)/, '要能逐步推进');
  assert.match(overlay, /fun finish\(\)/, '要能收尾');
  assert.match(overlay, /const val HARD_STOP_MS = 15_000L/, '必须有硬兜底：没有它，丢了收尾事件就把页面永久盖死');
  // 层级：面板挂载在 PanelController，进度层在 NativeShell.mount 里最后加进 host，才盖得住它们
  const atPanels = shell.indexOf('panels.attach(this)');
  const atOverlay = shell.indexOf('OpenProgressOverlay(activity)');
  assert.ok(atPanels > 0 && atOverlay > atPanels, '进度层必须加在面板挂载之后，否则被别的层盖住');
});

test('点开会话先铺进度层，失败要把结论写出来', () => {
  assert.match(
    shell,
    /openProgress\?\.begin\(nameOfServer\(serverId\), titleOfSession\(serverId, sessionId\)\)/,
    '导航前就要起层：导航一走本地页的标题就取不到了',
  );
  assert.match(shell, /openProgress\?\.fail\(why\)/, '连电脑都没找到这类失败走不到导航，得由调用方写结论');
  assert.match(shell, /fun nameOfServer\(serverId: String\): String/, '要能从快照/地址簿取电脑名');
  assert.match(shell, /fun titleOfSession\(serverId: String, sessionId: String\): String/, '要能取会话标题');
});

test('Rust 把每一步都报出来：探测、密码、换目标、导航、页面、点开会话', () => {
  // 没有 queue：点了之后第一步就是探测，再单写一行「收到点击」只是多一行噪音。
  for (const stage of ['connect', 'probe', 'pin', 'switch', 'navigate', 'boot', 'open', 'done']) {
    assert.match(lib, new RegExp(`report_open_progress\\([^)]*"${stage}"`), `缺少 stage=${stage} 的上报`);
  }
  // 两条通道都要发：网页侧那条给还在本地列表页的旧路径用，JNI 那条给原生层用
  assert.match(lib, /native_bridge::push_event\("openProgress", &payload\)/);
  assert.match(lib, /app\.emit\("pocket:\/\/open-progress", payload\)/);
});

test('页面已在中继上时不导航，也要收尾（否则遮罩等一件不会发生的事）', () => {
  assert.match(lib, /"done", "页面已在中继上，只换线路"/);
  assert.match(lib, /"done", "页面已打开"/, '没有待办会话时页面加载完就该撤');
});

test('步骤行只写进度，标题行只写会话名（同一句话不写两遍）', () => {
  assert.doesNotMatch(overlay, /current\.text = text/, '进度写在步骤行里；副标题再写一遍，用户会当成两条信息');
  assert.match(overlay, /private val subtitle = Theme\.text\(activity, 13\.5f, p\.ink2\)/);
  assert.match(overlay, /subtitle\.text = if \(session\.isBlank\(\)\) "" else session/);
});

test('耗时一律写毫秒', () => {
  assert.match(overlay, /private fun millis\(ms: Long\): String = "\$\{ms\} ms"/, '秒的小数位会把 0.4 秒和 4 秒写成同一量级');
  assert.doesNotMatch(overlay, /%.1f s/, '不许再留秒的格式');
  assert.match(overlay, /foot\.text = "已用 \$\{millis\(now - startedAt\)\}"/);
});

test('同一个 stage 连着报只更新文案，不重复插行', () => {
  assert.match(overlay, /last != null && last\.stage == stage -> \{/, '探测会连着报「内网不通，改试公网」这类中间态');
  assert.match(overlay, /if \(stage == STAGE_OPEN\) main\.postDelayed\(\{ finish\(\) \}, OPEN_GRACE_MS\)/);
  assert.match(overlay, /if \(stage == STAGE_DONE \|\| stage == STAGE_FAIL\)/);
});

test('同一台电脑里切会话不铺进度层：页面不换，遮罩只是闪一下', () => {
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  // 跨机器才导航，才值得盖一层；同机器注入几百毫秒就完，闪一下比不加还吵。
  assert.match(shell, /val crossMachine = serverId != currentServerId/);
  assert.match(shell, /if \(crossMachine\) openProgress\?\.begin\(/);
  const overlay = read('app/src-tauri/android/native/OpenProgressOverlay.kt');
  assert.match(overlay, /fun stage\(stage: String, text: String\) \{\s*\n\s*if \(startedAt <= 0L\) return/,
    '没 begin 过就收不到 stage，避免同机器切会话时被 Rust 的进度事件点亮');
});

test('总用时右对齐', () => {
  const overlay = read('app/src-tauri/android/native/OpenProgressOverlay.kt');
  assert.match(overlay, /private val foot = Theme\.text\(activity, 11f, p\.faint, Theme\.Face\.MONO\)\.apply \{\s*\n\s*gravity = Gravity\.END/);
});

test('连通那一步写「当前网络：」，不再写「不探测」', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(rust, /report_open_progress\(app, "connect", format!\("当前网络：\{label\}"\)\)/);
  assert.doesNotMatch(rust, /不探测，直接用/);
});
