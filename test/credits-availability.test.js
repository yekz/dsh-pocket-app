import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hasPlugin } from '../lib/plugin-rev.mjs';
import { createCreditsHub } from '../lib/credits.mjs';

test('hasPlugin 按包名判安装，不靠页面状态', () => {
  const dir = join(tmpdir(), `dsh-credits-install-${process.pid}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'dsh-connect-credits'), { recursive: true });
  writeFileSync(join(dir, 'dsh-connect-credits', 'package.json'), JSON.stringify({ name: 'dsh-connect-credits', version: '1.0.0' }));
  assert.equal(hasPlugin('dsh-connect-credits', dir), true);
  assert.equal(hasPlugin('dsh-connect-other', dir), false);
  rmSync(dir, { recursive: true, force: true });
});

test('积分插件未安装时不取数，快照明确标记 not-installed', async () => {
  let calls = 0;
  const hub = createCreditsHub({
    dshPort: 3080,
    launchToken: () => 'tok',
    installed: () => false,
    fetch: async () => { calls += 1; throw new Error('不应取数'); },
  });
  const snap = await hub.snapshot();
  assert.equal(calls, 0, '未安装时不得请求连接器路由');
  assert.equal(snap.pluginInstalled, false);
  assert.equal(snap.status, 'not-installed');
  assert.deepEqual(snap.groups, []);
});

test('App 右栏在插件未安装时不画积分区，也不显示空态说明', () => {
  const src = readFileSync(new URL('../app/src-tauri/android/native/RightDrawerView.kt', import.meta.url), 'utf8');
  assert.match(src, /pluginInstalled/, '右栏读安装标记');
  assert.match(src, /if \(!pluginInstalled\)/, '未安装时走独立分支');
});
