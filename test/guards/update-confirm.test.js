// 更新必须显式确认（方案 C）：不能一点「更新到 vX」就静默装 npm latest。
// 背景：自更新直接装最新版 = npm 账号失守即本机失守（安全审计「中」）。
// 守卫钉住「按钮开确认框、确认框才调 RPC」这条链，防止后续合并把确认层拆掉。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');

test('更新按钮先开确认框，确认框的确认按钮才真正调 runUpdate', () => {
  const ui = read('client/index.jsx');
  assert.match(ui, /const \[updateConfirmOpen, setUpdateConfirmOpen\] = useState\(false\)/, '要有确认框状态');
  assert.match(ui, /onClick: \(\) => setUpdateConfirmOpen\(true\)/, '更新按钮要开确认框');
  const banner = ui.slice(ui.indexOf('更新提示'), ui.indexOf('手机 App'));
  assert.doesNotMatch(banner, /onClick: runUpdate/, '横幅按钮不许直接触发更新');
  assert.match(ui, /updateConfirmOpen && updateInfo \? h\('div'/, '要有确认弹框');
  assert.match(ui, /setUpdateConfirmOpen\(false\); runUpdate\(\)/, '只有确认框的确认按钮才调 runUpdate');
  assert.match(ui, /fmt\(t, 'updateConfirmBody'/, '确认框要预览版本号');
});

test('更新确认文案 zh / en 都齐全', () => {
  const loc = read('client/pocket-locales.js');
  for (const key of ['updateConfirmTitle', 'updateConfirmBody', 'updateConfirmWarn']) {
    const re = new RegExp("'" + key + "': '[^']+'", 'g');
    const hits = loc.match(re) || [];
    assert.ok(hits.length >= 2, key + ' 要有 zh / en 两条，实际 ' + hits.length);
  }
});
