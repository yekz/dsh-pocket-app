
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const native = (name) => readFileSync(fileURLToPath(new URL('../../app/src-tauri/android/native/' + name, import.meta.url)), 'utf8');
const bodyOf = (src, start, end) => {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, '找不到函数体：' + start);
  return src.slice(a, b);
};

test('Orca 只读会话不触发完成/等待/失败提醒与系统通知', () => {
  const ledger = native('SessionLedger.kt');
  const body = bodyOf(ledger, 'private fun alertSignature(', 'private fun noticeKindOf(');
  assert.match(body, /if \(session\.readOnly \|\| session\.orchestrated\) return null/, '只读/Orca 会话的提醒签名必须为空，primeAlerts 与 maybeAlert 都会跳过');
});

test('Android 只读会话：解析字段、虚拟组无加号、输入区各入口拦截', () => {
  const models = native('Models.kt');
  assert.match(models, /readOnly = Json\.bool\(o, "readOnly"\)/);
  assert.match(models, /orchestrated = Json\.bool\(o, "orchestrated"\)/);
  const drawer = native('DrawerView.kt');
  assert.match(drawer, /ws\.id != "__orca_orchestrated__"/);
  assert.match(drawer, /!session\.running && !session\.readOnly/);
  const chat = native('NativeChatView.kt');
  assert.match(chat, /private fun applyReadOnly\(next: Boolean\)/);
  for (const guard of ['private fun send()', 'private fun abort()', 'private fun openAttachSheet(', 'private fun openPermissionSheet()', 'private fun openModeSheet()', 'private fun openModelSheet()', 'private fun selectModel(']) {
    const fn = bodyOf(chat, guard, '\n  }');
    assert.match(fn, /readOnlySession/, guard + ' 必须有只读门');
  }
});
