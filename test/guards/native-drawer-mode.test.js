import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// 原生模式点会话不许回网页：Kotlin 原生抽屉/通知的会话点击原先把所有会话都交给
// shell.openSession（无条件远程整页导航），绕过了本地页 pickSession 里的模式判断。
// 修复：三处点击统一走 openSessionInMode——native 模式经 JS 桥让本地页开聊天页，
// web 模式才保留原远程导航。这里钉住分流链，防止任何一处回退。

const DRAWER = 'app/src-tauri/android/native/DrawerView.kt';
const NOTICE = 'app/src-tauri/android/native/SessionNoticeDialog.kt';
const SHELL = 'app/src-tauri/android/native/NativeShell.kt';
const MAIN = 'app/src/main.js';

test('原生抽屉两处会话点击走 openSessionInMode，不再直接远程导航', () => {
  const drawer = read(DRAWER);
  const inMode = drawer.match(/openSessionInMode\(serverId, session\.id\)/g) ?? [];
  assert.equal(
    inMode.length,
    2,
    'DrawerView 两处会话点击都应调 openSessionInMode（当前进行中列表 + 会话列表）',
  );
  assert.doesNotMatch(
    drawer,
    /shell\.openSession\(serverId, session\.id\)/,
    '抽屉里不许再有直接远程导航的会话点击',
  );
});

test('跑完通知的「查看」按钮也走 openSessionInMode', () => {
  const notice = read(NOTICE);
  assert.match(
    notice,
    /openSessionInMode\(serverId, session\.id\)/,
    '通知「查看」点会话也要按模式分流',
  );
  assert.doesNotMatch(
    notice,
    /shell\.openSession\(serverId, session\.id\)/,
    '通知里不许再有直接远程导航',
  );
});

test('NativeShell.openSessionInMode 按模式分流：native 直接报目标，web 走远程', () => {
  const shell = read(SHELL);
  assert.match(shell, /fun openSessionInMode\(serverId: String, sessionId: String\)/, '要有模式分流统一入口');
  assert.match(
    shell,
    /fun openSessionInMode\([\s\S]{0,300}bootstrap\.viewMode\s*==\s*"native"/,
    '入口要读模式权威 bootstrap.viewMode',
  );
  assert.match(
    shell,
    /fun openSessionInMode\([\s\S]{0,1000}noteCurrentTarget\(serverId, sessionId\)/,
    'native 分支直接报目标，不 eval 页面桥',
  );
  assert.match(
    shell,
    /fun openSessionInMode\([\s\S]{0,1200}openSession\(serverId, sessionId\)/,
    'web 分支保留原远程导航',
  );
});

test('本地页暴露 __pocketOpenChatView 全局函数供原生桥调用', () => {
  const main = read(MAIN);
  assert.match(
    main,
    /window\.__pocketOpenChatView\s*=/,
    '本地页要暴露 __pocketOpenChatView 给 Kotlin evalScript 调',
  );
  assert.match(
    main,
    /window\.__pocketOpenChatView[\s\S]{0,200}openChatView\(/,
    '桥函数要真正打开本地聊天页',
  );
});
