// 清单权限：0.3.57 之前四条权限一条都没进包（脚本却打印「已声明」），
// 手机上的表现是「公网隧道正常、内网永远不通、通知一条不弹」。
// 这些用例锁住：锚点必须落在必然存在的行上、插入结果要能被回读、插不进去必须报出来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ensurePermissions,
  declaredPermissions,
  ensureServiceDeclaration,
  ensureWindowSoftInputMode,
  declaredSoftInputMode,
  REQUIRED_PERMISSIONS,
} from '../tools/manifest-permissions.mjs';

// Tauri 生成的真实清单结构：只有 INTERNET，没有 CAMERA
// （app/src-tauri/gen/android/app/src/main/AndroidManifest.xml）
const TAURI_TEMPLATE = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <application android:icon="@mipmap/ic_launcher">
        <activity android:name=".MainActivity" />
    </application>
</manifest>
`;

const ALL = REQUIRED_PERMISSIONS.map(([perm]) => `android.permission.${perm}`);

test('模板里没有 CAMERA 行时，所有必需权限都要补进清单', () => {
  const { xml } = ensurePermissions(TAURI_TEMPLATE);
  const have = declaredPermissions(xml);
  const missing = ALL.filter((p) => !have.includes(p));
  assert.deepEqual(missing, [], '权限缺一个，手机上就是内网不通 / 不弹通知 / 后台被冻结');
  // 前台服务两条缺一不可：Android 14 起 dataSync 类型必须单独声明，漏了会直接 SecurityException 崩。
  assert.ok(have.includes('android.permission.FOREGROUND_SERVICE'));
  assert.ok(have.includes('android.permission.FOREGROUND_SERVICE_DATA_SYNC'));
});

test('补权限不动清单里原有的东西', () => {
  const { xml } = ensurePermissions(TAURI_TEMPLATE);
  assert.match(xml, /android\.permission\.INTERNET/, '不能把 INTERNET 弄丢');
  assert.match(xml, /<activity android:name="\.MainActivity" \/>/, '原有元素要原样保留');
  assert.match(xml, /^<\?xml version="1\.0" encoding="utf-8"\?>/, '声明头要留着');
});

test('对同一份清单跑第二次不再改动', () => {
  const first = ensurePermissions(TAURI_TEMPLATE);
  const second = ensurePermissions(first.xml);
  assert.equal(second.xml, first.xml);
  assert.deepEqual(second.added, [], '已经有就不要重复插');
});

test('每条权限只出现一次，注释不重复堆叠', () => {
  const once = ensurePermissions(TAURI_TEMPLATE).xml;
  const twice = ensurePermissions(once).xml;
  for (const perm of REQUIRED_PERMISSIONS.map(([p]) => p)) {
    const hits = twice.split(`android.permission.${perm}"`).length - 1;
    assert.equal(hits, 1, `${perm} 被插了 ${hits} 次`);
  }
});

test('清单结构不认识时不假装成功，把缺失的报出来', () => {
  const { missing } = ensurePermissions('<not-a-manifest />');
  assert.deepEqual(missing, REQUIRED_PERMISSIONS.map(([perm]) => perm), '插不进去必须报出来，让调用方抛错');
});

test('declaredPermissions 解析出清单里已有的权限', () => {
  const have = declaredPermissions(TAURI_TEMPLATE);
  assert.deepEqual(have, ['android.permission.INTERNET']);
});

test('前台服务声明写进 application，且带 dataSync 类型', () => {
  const { xml, added } = ensureServiceDeclaration(TAURI_TEMPLATE, {
    name: '.NotifyKeepAliveService',
    type: 'dataSync',
  });
  assert.equal(added, true);
  assert.match(xml, /<service android:name="\.NotifyKeepAliveService"[^>]*android:foregroundServiceType="dataSync"[^>]*\/>/);
  // <service> 必须落在 <application> 里，不能挂在 manifest 根上。
  assert.ok(xml.indexOf('<service') > xml.indexOf('<application'));
});

test('前台服务声明幂等，重复跑不会堆叠', () => {
  const once = ensureServiceDeclaration(TAURI_TEMPLATE, { name: '.NotifyKeepAliveService', type: 'dataSync' }).xml;
  const second = ensureServiceDeclaration(once, { name: '.NotifyKeepAliveService', type: 'dataSync' });
  assert.equal(second.added, false);
  assert.equal(second.xml, once);
});

// 输入法遮挡输入框：manifest 没声明 windowSoftInputMode 时 WebView 默认 adjustPan，
// 键盘弹出不缩窗口、输入框被盖。adjustResize 让窗口随键盘缩小，输入框才有机会滚进可视区。
test('MainActivity 声明 adjustResize，键盘弹起时窗口会缩小', () => {
  const { xml, added } = ensureWindowSoftInputMode(TAURI_TEMPLATE);
  assert.equal(added, true);
  assert.equal(declaredSoftInputMode(xml), 'adjustResize');
  assert.match(xml, /<activity[^>]*android:windowSoftInputMode="adjustResize"[^>]*>/);
});

test('windowSoftInputMode 幂等，重复跑不会堆叠或改成别的值', () => {
  const once = ensureWindowSoftInputMode(TAURI_TEMPLATE).xml;
  const second = ensureWindowSoftInputMode(once);
  assert.equal(second.added, false);
  assert.equal(second.xml, once);
  assert.equal(declaredSoftInputMode(second.xml), 'adjustResize');
});

test('已有别的 windowSoftInputMode 时改成 adjustResize，避免 adjustPan 继续盖输入框', () => {
  const withPan = TAURI_TEMPLATE.replace(
    '<activity android:name=".MainActivity" />',
    '<activity android:name=".MainActivity" android:windowSoftInputMode="adjustPan" />',
  );
  const { xml, added } = ensureWindowSoftInputMode(withPan);
  assert.equal(declaredSoftInputMode(xml), 'adjustResize');
  assert.equal(added, true, '值被改动了要回报 added，方便调用方打印');
});
