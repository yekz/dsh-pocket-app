import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// 会话绑定单一权威源：点侧边栏会话时，本地页把 {serverId, sessionId}
// 一次性同步报给 Kotlin 壳，顶栏立即重画，不等 2 秒一轮的会话快照。
// 快照只做冷启动兜底，不再充当「当前是哪台/哪条」的权威。

test('点会话瞬间把 serverId+sessionId 同步报给 Kotlin 顶栏', () => {
  const main = read('app/src/main.js');
  assert.match(
    main,
    /noteTarget\?\.\(/,
    'openChatView 要把当前机器+会话报给原生壳',
  );

  // MainActivity 由 tools/patch-android-gradle.mjs 的模板整文件生成，
  // 桥接方法必须改模板，否则下次 init + patch 会冲掉。
  const patch = read('tools/patch-android-gradle.mjs');
  assert.match(
    patch,
    /fun noteTarget\(serverId: String, sessionId: String\)/,
    'MainActivity 要有 noteTarget 这个 JS 桥',
  );
  assert.match(
    patch,
    /noteCurrentTarget\(serverId, sessionId\)/,
    '桥要把两个 id 转给 NativeShell',
  );

  const shell = nativeSource();
  assert.match(shell, /fun noteCurrentTarget\(/, 'NativeShell 要有统一入口');
  assert.match(
    shell,
    /fun noteCurrentTarget\([\s\S]{0,400}currentServerId\s*=\s*serverId/,
    '入口要设置 currentServerId（顶栏平台图标靠它）',
  );
  assert.match(
    shell,
    /fun noteCurrentTarget\([\s\S]{0,400}currentSessionId\s*=\s*sessionId/,
    '入口要设置 currentSessionId（顶栏标题靠它）',
  );
  assert.match(
    shell,
    /fun noteCurrentTarget\([\s\S]{0,500}renderTopBar\(\)/,
    '入口要立即重画顶栏，不等快照',
  );
});
