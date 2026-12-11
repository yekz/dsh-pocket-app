// session-shadow-rail 守卫：影子条必须与抽屉「进行中」逐行同源几何。
//
// 用户 2026-12-07 定稿：位置＝会话页左缘竖缝（抽屉打开、竖屏 push 模式）；
// B 呼吸 4dp；只读不跳转；跑过待处理入条；每格 top/height 取抽屉真实绘制行，
// 不从公式重算，任务分格与子代理树不再往下切段。
// 复杂行案例：带 4 行子树的会话段高 120dp，只带任务条的会话段高 38dp。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const NATIVE = resolve(ROOT, 'app/src-tauri/android/native');
const read = (name) => readFileSync(resolve(NATIVE, name), 'utf8');

const SHADOW_FILE = 'SessionShadowView.kt';
let shadow;
try { shadow = read(SHADOW_FILE); } catch { shadow = ''; }
const DRAWER = read('DrawerView.kt');
const SHELL = read('NativeShell.kt');
const LEDGER = read('SessionLedger.kt');

test('影子条是独立 View，不把点击转发到 openSession（只读）', () => {
  assert.ok(/class SessionShadowView/.test(shadow), '缺少 SessionShadowView.kt 类');
  assert.ok(!shadow.includes('openSession'), '影子条只读，不允许出现 openSession 跳转');
  assert.ok(!shadow.includes('setOnClickListener'), '影子条不可点，不允许挂点击监听');
  assert.ok(!shadow.includes('performClick'), '影子条不可点，不允许转发点击');
});

test('影子条几何来自抽屉发布的真实行框，不是自己算公式', () => {
  assert.ok(shadow.includes('ActiveRowGeometry'), '影子条必须消费抽屉发布的 ActiveRowGeometry');
  assert.ok(
    DRAWER.includes('getLocationOnScreen') && DRAWER.includes('ActiveRowGeometry'),
    'DrawerView 必须布局后测量每行屏幕 y 并发布 ActiveRowGeometry',
  );
  for (const n of ['28f', '38f', 'ACTIVE_DP', 'ACTIVE_TASK_DP', 'ACTIVE_TREE_DP']) {
    assert.ok(!shadow.includes(n), '影子条不得自己重算行高常数：' + n);
  }
  // 真机 2026-12-07 踩过：activeList.post{} 在布局前量到 height=0，
  // 影子条画成两段合并色块。必须等 OnLayoutChangeListener 再 post 到下一帧量。
  assert.ok(
    DRAWER.includes('addOnLayoutChangeListener') && DRAWER.includes('activeList.post'),
    '行几何必须在布局回调后延迟一帧测量，不能用 render 里的 post 直接量（height=0）',
  );
  assert.ok(
    DRAWER.includes('listed !== activeListed'),
    '布局回调滞后于下一次 render 时，旧列表不得覆盖新几何',
  );
});

test('段集合与抽屉同源 activeSessions()，含跑过待处理灰轨', () => {
  assert.ok(DRAWER.includes('shell.activeSessions()'), '抽屉的段集合来自 activeSessions()');
  assert.ok(shadow.includes('SessionState'), '影子条按会话状态上色');
  assert.ok(
    LEDGER.includes('wasEngaged') && LEDGER.includes('wasActioned'),
    '账本必须保留跑过待处理判定',
  );
  assert.ok(
    shadow.includes('lineStrong') || shadow.includes('SessionState.IDLE'),
    '跑过待处理（IDLE 但在进行中区）必须画成灰轨',
  );
});

test('影子条挂在正文同层、吃同一份 translationX，随抽屉推开一起平移', () => {
  assert.ok(
    SHELL.includes('shadowView') && SHELL.includes('SessionShadowView'),
    'NativeShell 必须挂载 SessionShadowView',
  );
  const shiftAt = SHELL.indexOf('private fun applyShift');
  assert.ok(shiftAt >= 0, '缺少 applyShift');
  const shiftBody = SHELL.slice(shiftAt, shiftAt + 900);
  const targetsLine = shiftBody.split('\n').find((l) => l.includes('val targets'));
  assert.ok(targetsLine && targetsLine.includes('shadowView'), 'applyShift 的 targets 必须含 shadowView');
});

test('进行中区清空时影子条 geometry 也清空，不残留旧段', () => {
  assert.ok(
    shadow.includes('rows.isEmpty()') && shadow.includes('geometry = emptyList()'),
    'publishRows 收到空列表必须清空 geometry，否则点完会话后旧段残留',
  );
});

test('影子条与抽屉共用同一份进行中集合，不再有离线例外', () => {
  assert.ok(
    shadow.includes('shell.activeSessions()'),
    '影子条必须读抽屉同一份 activeSessions()，不另设 shadowSessions',
  );
  assert.ok(!shadow.includes('shadowSessions'), '影子条不得再调用 shadowSessions');
  assert.ok(!SHELL.includes('shadowSessions'), 'NativeShell 不得再保留影子条专属集合');
  assert.ok(!LEDGER.includes('includeOffline'), 'SessionLedger 不得再保留离线例外的重载');
});

test('抽屉明确发布空行后影子条不回退自排段', () => {
  const pubAt = shadow.indexOf('fun publishRows');
  const pubBody = shadow.slice(pubAt, shadow.indexOf('private fun applyVisibility', pubAt));
  assert.ok(
    pubBody.includes('selfGeometry = emptyList()'),
    'publishRows 收到空列表必须同时清掉自排段',
  );
  assert.ok(
    !shadow.includes('geometry.ifEmpty { selfGeometry }'),
    '显隐与绘制不得各自回退自排段，空发布后必须收起',
  );
});

test('兜底排段从底边反推，底栏与下边距来自抽屉常量', () => {
  assert.ok(shadow.includes('DrawerView.FOOT_DP'), '底栏高度必须用抽屉常量');
  assert.ok(shadow.includes('DrawerView.ACTIVE_GAP_DP'), '进行中区下边距必须用抽屉常量');
  assert.ok(shadow.includes('navigationBars()'), '从底部反推要扣掉系统手势区');
  assert.ok(shadow.includes('heightPixels'), '底边基准是屏幕高度');
  assert.ok(!shadow.includes('108f'), '兜底不再用顶部 108dp 魔法值');
});

test('影子条是会话页常驻状态视图，不依赖抽屉开合', () => {
  const visAt = shadow.indexOf('private fun applyVisibility');
  const visBody = shadow.slice(visAt, shadow.indexOf('override fun onDraw', visAt));
  assert.ok(!visBody.includes('isDrawerOpen'), 'applyVisibility 不得依赖 isDrawerOpen；抽屉收起后必须仍在');
  assert.ok(!shadow.includes('viewMode'), '显隐不依赖 viewMode：网页模式会话页也要显示状态');
  assert.ok(shadow.includes('isLandscape'), '横屏不画');
  assert.ok(!shadow.includes('chatOpen'), '显隐不依赖 chatOpen：网页模式会话页也要显示状态');
  assert.ok(shadow.includes('View.GONE'), '影子条必须有 GONE 收口');
});

test('段高算法是共享纯函数：抽屉与影子条都调它，不各算一遍', () => {
  assert.ok(
    /activeRowDp\(/.test(DRAWER) && DRAWER.includes('activeRowDp(session)'),
    'DrawerView 必须用 activeRowDp 算行高',
  );
  assert.ok(
    shadow.includes('activeRowDp'),
    '影子条也必须用 activeRowDp 自查，抽屉没开过时才能自己排段',
  );
  assert.ok(
    /internal fun activeRowDp/.test(DRAWER) || /fun activeRowDp/.test(DRAWER),
    'activeRowDp 必须是文件级共享函数',
  );
});
