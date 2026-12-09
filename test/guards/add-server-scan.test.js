// add-server-scan 守卫：扫码添加走原生相机 + ZXing 解码 + Pairing 回填。
//
// 原生首屏盖着 WebView，页面里的 jsQR 弹不出相机。旧实现只弹「暂不可用」，
// 等于这颗按钮是死的。守卫钉住四件事：scan() 不再是死路、成功路径回用
// Pairing.parse、Manifest 声明 CAMERA、构建脚本带 ZXing 依赖。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DIALOG_PATH = 'app/src-tauri/android/native/AddServerDialog.kt';
const PATCH_PATH = 'tools/patch-android-gradle.mjs';
const MANIFEST_PATH = 'app/src-tauri/gen/android/app/src/main/AndroidManifest.xml';
const DIALOG = readFileSync(resolve(ROOT, DIALOG_PATH), 'utf8');

// 取 scan() 方法体：从声明到下一个私有方法，避免误匹配别处的同名文本。
function methodBody(src, signature) {
  const at = src.indexOf(signature);
  if (at === -1) return null;
  const rest = src.slice(at + signature.length);
  const next = rest.search(/\n  private fun /);
  return next === -1 ? rest : rest.slice(0, next);
}

test('scan() 不再是「扫码暂不可用」的死路', () => {
  const body = methodBody(DIALOG, 'private fun scan()');
  assert.ok(body !== null, DIALOG_PATH + ' 必须有 scan() 方法');
  assert.ok(!body.includes('扫码暂不可用'), 'scan() 不能再只弹不可用提示，必须真正拉起扫码');
  assert.ok(
    body.includes('RequestPermission') || body.includes('requestCamera') || body.includes('CAMERA'),
    'scan() 必须先请求 CAMERA 运行时权限',
  );
  assert.ok(
    /scanQr|decode|startScan|launchScan/.test(body),
    'scan() 必须拉起解码流程',
  );
});

test('扫码成功路径复用 Pairing.parse 与回填', () => {
  assert.ok(/Pairing\.parse\(/.test(DIALOG), DIALOG_PATH + ' 必须调用 Pairing.parse 解析扫码结果');
  const hasFill = DIALOG.includes('fillFromPair');
  assert.ok(hasFill, DIALOG_PATH + ' 必须复用回填逻辑，不另写一套字段赋值');
  for (const field of [
    'nameInput',
    'lanUrlInput',
    'lanPinInput',
    'wanUrlInput',
    'wanPinInput',
    'tailcatUrlInput',
  ]) {
    assert.ok(DIALOG.includes(field + '.setText(pair.'), '回填必须覆盖 ' + field);
  }
  // 解码帧拿到码后必须把结果交给解析回填，不能只关掉预览。
  const decodeBody = methodBody(DIALOG, 'private fun decodeFrame(image: ImageProxy)');
  assert.ok(decodeBody !== null, '必须有 decodeFrame 解码回调');
  assert.ok(
    decodeBody.includes('applyPairResult'),
    '扫码解码结果必须送进 Pairing.parse 回填，不能只关闭预览',
  );
});

test('权限被拒时保留粘贴路径并给出提示', () => {
  assert.ok(DIALOG.includes('相机权限'), '拒绝相机权限时必须 Toast 提示');
  assert.ok(DIALOG.includes('pairBox'), '粘贴输入框必须保留，不随扫码失败消失');
});

test('patch 脚本持久化注入 ZXing 依赖到 gen 构建脚本', () => {
  const patch = readFileSync(resolve(ROOT, PATCH_PATH), 'utf8');
  assert.ok(/zxing/i.test(patch), PATCH_PATH + ' 必须注入 ZXing 解码依赖，gen 被 gitignore 且会被 init 重建');
  assert.ok(patch.includes('build.gradle.kts'), '注入目标必须是 build.gradle.kts');
});

test('AndroidManifest 声明 CAMERA 权限', () => {
  const xml = readFileSync(resolve(ROOT, MANIFEST_PATH), 'utf8');
  assert.ok(xml.includes('android.permission.CAMERA'), 'Manifest 必须声明 android.permission.CAMERA');
});
