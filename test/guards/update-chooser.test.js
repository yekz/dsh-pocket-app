// 更新入口走浏览器选择器，普通外链仍走系统默认。
//
// GitHub Release 的 APK 直链带两次跨域 302 + Content-Disposition: attachment，
// 在部分 ROM 上系统默认浏览器角色被绕过，更新误开 Chrome。
// 用户选择：更新时弹 Intent.createChooser，让用户自己选浏览器；会话里的普通
// http(s) 外链保持 openExternal（系统默认），避免每次点链接都弹选择器。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const NATIVE = resolve(ROOT, 'app/src-tauri/android/native');
const DIALOG = readFileSync(resolve(NATIVE, 'UpdateDialog.kt'), 'utf8');
const SHELL = readFileSync(resolve(NATIVE, 'NativeShell.kt'), 'utf8');
const ACTIONS = readFileSync(resolve(NATIVE, 'ShellActions.kt'), 'utf8');

test('更新弹窗调用 chooser，而不是直接 openExternal', () => {
  const at = DIALOG.indexOf('button(GeneratedStrings.t("立即更新")');
  assert.ok(at !== -1, '更新弹窗必须有「立即更新」按钮');
  const body = DIALOG.slice(at, at + 500);
  assert.ok(
    body.includes('shell.openExternalChooser(info.url)'),
    '立即更新必须调用 openExternalChooser 弹浏览器选择器',
  );
  assert.ok(
    !body.includes('shell.openExternal('),
    '立即更新不能再直接调 openExternal：那是系统默认，绕不过 Chrome',
  );
});

test('chooser 只在更新入口，普通外链仍走系统默认', () => {
  assert.ok(
    ACTIONS.includes('fun openExternalChooser(url: String)'),
    'ShellActions 必须声明 openExternalChooser',
  );
  const at = SHELL.indexOf('override fun openExternal(');
  assert.ok(at !== -1, 'NativeShell 必须保留 openExternal');
  const tail = SHELL.slice(at, at + 300);
  assert.ok(
    !tail.includes('createChooser'),
    'openExternal 不得弹 chooser：普通外链必须保持系统默认行为',
  );
  const chooserAt = SHELL.indexOf('override fun openExternalChooser(');
  assert.ok(chooserAt !== -1, 'NativeShell 必须实现 openExternalChooser');
  const chooserBody = SHELL.slice(chooserAt, chooserAt + 900);
  assert.ok(
    chooserBody.includes('Intent.createChooser'),
    'chooser 实现必须真的调用 Intent.createChooser',
  );
  assert.ok(
    chooserBody.includes('Intent.ACTION_VIEW') && chooserBody.includes('Uri.parse(url)'),
    'chooser 发出的仍是 ACTION_VIEW + 原 url，不改链接、不加 setPackage',
  );
  assert.ok(
    !chooserBody.includes('setPackage'),
    'chooser 不得写死任何浏览器包名',
  );
});
