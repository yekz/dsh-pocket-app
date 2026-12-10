// 更新弹窗必须把下载地址明摆出来，并给一键复制。
//
// chooser 修的是「点立即更新用哪个浏览器」，但用户要先能看清、复制这个地址：
// 某些 ROM 上 chooser 候选里没有夸克，用户只能复制网址自己去夸克打开。
// 本守卫钉住三件事：地址可见、复制按钮存在、复制走系统剪贴板且提示「已复制」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DIALOG = readFileSync(
  resolve(ROOT, 'app/src-tauri/android/native/UpdateDialog.kt'),
  'utf8',
);

test('更新弹窗显示 info.url 下载地址', () => {
  assert.ok(
    /text\s*=\s*info\.url/.test(DIALOG),
    '弹窗必须把 info.url 作为 TextView 的 text 显示，不能只藏在按钮点击里',
  );
});

test('更新弹窗有「复制链接」按钮', () => {
  assert.ok(
    DIALOG.includes('button(GeneratedStrings.t("复制链接")'),
    '必须提供「复制链接」按钮',
  );
});

test('复制链接写入系统剪贴板并提示已复制', () => {
  const at = DIALOG.indexOf('button(GeneratedStrings.t("复制链接")');
  assert.ok(at !== -1, '先要有复制按钮才能验证复制行为');
  assert.ok(
    DIALOG.slice(at, at + 200).includes('copyLink(info.url)'),
    '复制按钮必须把 info.url 交给 copyLink',
  );
  const methodAt = DIALOG.indexOf('private fun copyLink(');
  assert.ok(methodAt !== -1, '必须有 copyLink 方法');
  const body = DIALOG.slice(methodAt, methodAt + 500);
  assert.ok(
    body.includes('ClipData.newPlainText') && body.includes('url'),
    'copyLink 必须把 url 写进 ClipData',
  );
  assert.ok(
    body.includes('已复制'),
    '复制成功后必须给出可见反馈',
  );
});
