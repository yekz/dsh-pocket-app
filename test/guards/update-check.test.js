// 检查更新：取数失败不能被误报成「已是最新版本」。
//
// 真机现象：本机 0.3.222、线上 0.3.224，点「检查更新」却提示「已是最新版本」。
// 根因是 bridge 只回 {"info": null}：取数失败与「确实没更新」是同一个形状，
// 接收端无法区分，只能一律按「没更新」显示。修法是回结构化结果，把失败原因带给 UI。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

const bridge = read('app/src-tauri/src/native_bridge.rs');
const shell = read('app/src-tauri/android/native/NativeShell.kt');
const dialog = read('app/src-tauri/android/native/UpdateDialog.kt');
const actions = read('app/src-tauri/android/native/ShellActions.kt');
const settings = read('app/src-tauri/android/native/SettingsView.kt');
const drawer = read('app/src-tauri/android/native/DrawerView.kt');

test('bridge 的 CheckUpdate 回 ok/error 结构，失败时 info 不再伪装成「没更新」', () => {
  const at = bridge.indexOf('Method::CheckUpdate =>');
  assert.notEqual(at, -1, '要找得到 CheckUpdate 分支');
  const branch = bridge.slice(at, at + 320);
  assert.match(branch, /"ok"/, '结果要带 ok 标记');
  assert.match(branch, /"error"/, '失败要带原因');
  assert.doesNotMatch(bridge, /json!\(\{ "info": crate::fetch_update_info\(\) \}\)/, '旧的裸 info 形状不能再出现');
});

test('Rust 取数函数返回带原因的结果，空地址与网络失败各给一句人话', () => {
  const lib = read('app/src-tauri/src/lib.rs');
  assert.match(lib, /fn fetch_update_info_result\(\) -> Result<serde_json::Value, String>/, '要有带错误原因的取数函数');
  assert.match(lib, /还没配更新服务器/, '空地址要有明确原因');
  assert.match(lib, /取更新清单失败|更新清单读取失败|更新清单格式错误/, '网络与解析失败各给原因');
  // 后台轮询仍只要 Option，不能因为签名变化就断掉。
  assert.match(lib, /fetch_update_info\(\)/, '旧的 Option 包装仍供后台轮询使用');
});

test('Kotlin 有结果类型，失败原因能传到 UI', () => {
  assert.match(dialog, /data class UpdateResult\(/, '更新检查结果要有独立类型');
  assert.match(dialog, /val error: String/, '结果要带失败原因');
  assert.match(actions, /fun checkUpdate\(done: \(UpdateDialog\.UpdateResult\) -> Unit\)/, 'ShellActions 签名要换成结果类型');
});

test('NativeShell 解析 ok/error，失败时不再当作无更新', () => {
  const at = shell.indexOf('override fun checkUpdate(');
  const body = shell.slice(at, shell.indexOf('\n  }', at));
  assert.match(body, /optBoolean\("ok"/, '要读 ok 标记');
  assert.match(body, /UpdateResult\(/, '要构造带状态的结果');
  assert.match(body, /optString\("error"/, '失败原因要从 bridge 读出来');
});

test('设置页与抽屉：失败提示原因，只有真的没更新才说已是最新', () => {
  const s = settings.slice(settings.indexOf('shell.checkUpdate {'), settings.indexOf('\n    }', settings.indexOf('shell.checkUpdate {')));
  assert.match(s, /!result\.ok/, '设置页要判失败');
  assert.match(s, /检查失败/, '失败要给原因，不许说已是最新');
  assert.match(s, /已是最新版本/, '真的没更新才说已是最新');

  const d = drawer.slice(drawer.indexOf('shell.checkUpdate {'), drawer.indexOf('\n    }', drawer.indexOf('shell.checkUpdate {')));
  assert.match(d, /!result\.ok/, '抽屉要判失败');
  assert.match(d, /检查失败/, '抽屉失败也要给原因');
});
