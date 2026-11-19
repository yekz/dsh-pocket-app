import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 广播 action 有两处定义：MainActivity（patch 模板里）与 mumu 工具。
// 改一处忘了另一处，hook 就会静默发到不存在的 action —— 守卫钉住两端一致。
const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const patch = read('tools/patch-android-gradle.mjs');
const activity = read('app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/MainActivity.kt');
const { BROADCAST_ACTIONS } = await import('../../tools/mumu.mjs');

const ACTIONS = {
  navstate: 'ACTION_NAVSTATE',
  open: 'ACTION_OPEN',
  uistate: 'ACTION_UISTATE',
  crashtest: 'ACTION_CRASHTEST',
  crashpage: 'ACTION_CRASHPAGE',
};

test('mumu hook 的五个 action 与 MainActivity 常量完全一致', () => {
  for (const [key, constName] of Object.entries(ACTIONS)) {
    const re = new RegExp(`${constName}\\s*=\\s*"([^"]+)"`);
    const inPatch = patch.match(re);
    const inActivity = activity.match(re);
    assert.ok(inPatch, `patch 模板里要有 ${constName}`);
    assert.ok(inActivity, `MainActivity.kt 里要有 ${constName}`);
    assert.equal(inPatch[1], BROADCAST_ACTIONS[key], `${constName} 与 mumu 工具不一致`);
    assert.equal(inActivity[1], BROADCAST_ACTIONS[key], `${constName} 与 MainActivity 实体不一致`);
  }
});

test('mumu.cmd 已退化为薄封装，逻辑只在 tools/mumu.mjs', () => {
  let cmd = '';
  try {
    cmd = readFileSync('E:\\android-dev\\bin\\mumu.cmd', 'utf8');
  } catch {
    return; // 仓库外文件不存在时跳过：工具本身可入库、可独立使用。
  }
  assert.match(cmd, /mumu\.mjs/, 'cmd 必须转调 tools/mumu.mjs');
  const lines = cmd.split(/\r?\n/).filter((l) => /^\s*if \/i "%~1"/.test(l));
  assert.ok(lines.length <= 2, `cmd 里不应再有一堆子命令分派，实测 ${lines.length} 条`);
});
