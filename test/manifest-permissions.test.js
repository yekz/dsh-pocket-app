// 清单权限：0.3.57 之前四条权限一条都没进包（脚本却打印「已声明」），
// 手机上的表现是「公网隧道正常、内网永远不通、通知一条不弹」。
// 这些用例锁住：锚点必须落在必然存在的行上、插入结果要能被回读、插不进去必须报出来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ensurePermissions,
  declaredPermissions,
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

test('模板里没有 CAMERA 行时，四条权限都要补进清单', () => {
  const { xml } = ensurePermissions(TAURI_TEMPLATE);
  const have = declaredPermissions(xml);
  const missing = ALL.filter((p) => !have.includes(p));
  assert.deepEqual(missing, [], '这四个权限缺一个，手机上就是内网不通 / 不弹通知');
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
