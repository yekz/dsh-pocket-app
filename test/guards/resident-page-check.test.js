'use strict';
/**
 * 常驻池必须核对「那个 WebView 现在装的到底是不是这台电脑的页面」。
 *
 * 现象（真机 0.3.174）：右上角显示「原生」＝当前是网页模式，页面却停在原生聊天页的
 * 骨架屏「正在打开会话…」，一直不动。
 *
 * 根因：槽位 A 复用 Tauri 的主 WebView，而主 WebView 同时被本地页（会话列表、
 * 设置、原生聊天）借用。切到原生模式时主 WebView 被导航到本地页；切回网页模式若
 * 拿不到缓存 URL，主 WebView 仍停在本地页。此时池子的 entries 里还记着这台机器
 * 「已常驻」，于是 openResident 跳过 loadIntoSlot、直接 activate 显示主 WebView——
 * 显示出来的是本地聊天骨架，注入的 open_session_js 也打在错的页面上，永远等不到
 * [data-conversation-session]，骨架就钉在屏幕上。
 *
 * 判据：池子对外必须能回答「这台机器现在真的在它自己的回环地址上吗」，且
 * openResident 用它决定要不要 loadIntoSlot。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
function read(p) {
  try {
    return readFileSync(new URL(p, root), 'utf8');
  } catch {
    return '';
  }
}

const pool = read('app/src-tauri/android/native/ResidentWebViewPool.kt');
const shell = nativeSource();

test('常驻池能回答「这台机器现在真的在它自己的回环地址上」', () => {
  assert.match(
    pool,
    /fun isOnMachine\(/,
    '池子必须提供 isOnMachine：只看 entries 里有没有登记是不够的，主 WebView 会被本地页借走',
  );
  assert.match(pool, /startsWith\(/, '判据是当前 URL 以这台机器的回环地址开头');
});

test('判据取这台机器自己的中继实例地址，不写死 127.0.0.1:47821', () => {
  assert.match(
    pool,
    /LineRelay\.forMachine\(machine\)/,
    '地址必须按机器取，A/B 两个槽位地址不同',
  );
  assert.doesNotMatch(
    pool,
    /startsWith\("http:\/\/127\.0\.0\.1:47821"\)/,
    '不许写死 A 槽地址，否则 B 槽永远判不在自己页上',
  );
});

test('openResident 用「真的在页上」决定要不要重新加载', () => {
  assert.match(
    shell,
    /pool\.isOnMachine\(/,
    'openResident 必须核对页面是否还是这台机器的，否则会把借走的本地页当常驻页显示出来',
  );
  assert.match(
    shell,
    /if \(!onPage\)/,
    '不在自己页上就一定要 loadIntoSlot，不能靠 wasResident 跳过',
  );
});
