// AndroidManifest 权限补丁：纯函数，失败要显式说出来。
//
// 背景（0.3.57 之前）：这段逻辑直接写在 tools/patch-android-gradle.mjs 里，按
// `<uses-permission android:name="android.permission.CAMERA" />` 当锚点做 replace，
// 而 Tauri 生成的清单里根本没有 CAMERA 行 —— replace 找不到锚点就静默什么都不做，
// 脚本却照常打印「已声明」。结果是 ACCESS_LOCAL_NETWORK（Android 17 起访问局域网
// 必需）和 POST_NOTIFICATIONS 一条都没进包：手机上公网隧道正常、内网永远不通、
// 任务通知一条不弹。
//
// 现在的规矩：
//   1. 锚点只用清单里**必然存在**的 INTERNET 行（缺了才退回 <manifest> 开标签）；
//   2. 返回 missing，调用方必须校验为空，空不了就抛错 —— 不允许「打印成功但没改」。

/** 每条：[权限名, 写进清单的注释]。顺序即插入顺序。 */
export const REQUIRED_PERMISSIONS = [
  ['CAMERA', '加号面板拍照行：不声明这条，系统拍照 contract 直接被拒'],
  ['ACCESS_LOCAL_NETWORK', 'Android 17+：不声明这条，应用就访问不了局域网里的电脑'],
  ['ACCESS_NETWORK_STATE', '判断「现在是不是连着 Wi-Fi」要用 navigator.connection.type'],
  ['ACCESS_WIFI_STATE', '查 Wi-Fi 细节要它'],
  ['POST_NOTIFICATIONS', 'Android 13+：不声明就永远拿不到通知权限，任务通知一条都弹不出来'],
  ['FOREGROUND_SERVICE', 'Android 9+：前台服务的基础权限，不声明就起不了后台保活'],
  ['FOREGROUND_SERVICE_DATA_SYNC', 'Android 14+：dataSync 类型前台服务必需，退到后台靠它躲过冻结继续收通知'],
  ['REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', '通知设置页跳省电策略「无限制」必需，不声明该系统页会拒绝打开'],
];

const INTERNET_LINE =
  /(^[ \t]*<uses-permission[^>]*android:name="android\.permission\.INTERNET"[^>]*\/>)/m;
const MANIFEST_OPEN = /(<manifest\b[^>]*>)/;

function permissionBlock(perm, comment) {
  const line = `    <uses-permission android:name="android.permission.${perm}" />`;
  return comment ? `    <!-- ${comment} -->\n${line}` : line;
}

/**
 * 把缺失的权限补进清单。
 * @param {string} manifest 清单原文
 * @param {Array<[string,string]>} perms 需要的权限
 * @returns {{ xml: string, missing: string[], added: string[] }}
 *   missing 非空 = 清单结构不认识，调用方必须抛错而不是写盘。
 */
export function ensurePermissions(manifest, perms = REQUIRED_PERMISSIONS) {
  let xml = String(manifest ?? '');
  const added = [];
  for (const [perm, comment] of perms) {
    const tag = `android.permission.${perm}`;
    if (xml.includes(tag)) continue;
    const block = permissionBlock(perm, comment);
    // 锚点用必然存在的 INTERNET 行；replace 用函数形式，避免注释里的 $ 被当成替换符号
    let next = xml.replace(INTERNET_LINE, (line) => `${line}\n${block}`);
    if (!next.includes(tag)) next = xml.replace(MANIFEST_OPEN, (open) => `${open}\n${block}`);
    if (!next.includes(tag)) continue; // 交给 missing 报出去
    xml = next;
    added.push(perm);
  }
  const missing = perms.map(([perm]) => perm).filter((perm) => !xml.includes(`android.permission.${perm}`));
  return { xml, missing, added };
}

/** 解析 XML 权限名列表（给测试与校验用，不追求通用 XML）。 */
export function declaredPermissions(manifest) {
  const out = new Set();
  const re = /<uses-permission[^>]*android:name="([^"]+)"/g;
  let m;
  while ((m = re.exec(String(manifest ?? ''))) !== null) out.add(m[1]);
  return [...out];
}

/**
 * 前台服务声明：权限给了还不够，<service> 没写进 <application> 一样起不来，
 * 而且 Android 9+ 起必须带 android:foregroundServiceType，否则 dataSync 类型会被系统拒。
 * 幂等：已有同名 service 就不动，避免每次 patch 堆叠一堆。
 * @param {string} manifest 清单原文
 * @param {{name: string, type: string}} svc 服务类名（相对 applicationId 的 . 前缀写法）与类型
 * @returns {{xml: string, added: boolean}}
 */
export function ensureServiceDeclaration(manifest, { name, type } = {}) {
  let xml = String(manifest ?? '');
  if (!name || xml.includes(`android:name="${name}"`)) return { xml, added: false };
  const tag = `    <service android:name="${name}" android:exported="false" android:foregroundServiceType="${type}" />`;
  let next = xml.replace(/(<application\b[^>]*>)/, (open) => `${open}\n${tag}`);
  return next.includes(tag) ? { xml: next, added: true } : { xml, added: false };
}

const ACTIVITY_TAG = /(<activity\b[^>]*?)(\/?>)/;

/**
 * 让键盘弹起时窗口缩小，而不是整窗上移把输入框推到屏幕外。
 * WebView 在 manifest 没声明时默认 adjustPan：键盘一起就平移窗口，输入框照样被盖。
 * 幂等：已是 adjustResize 不动；是别的值（如 adjustPan）就改掉并回报 added。
 * @param {string} manifest 清单原文
 * @returns {{xml: string, added: boolean}}
 */
export function ensureWindowSoftInputMode(manifest) {
  const xml = String(manifest ?? '');
  const m = xml.match(ACTIVITY_TAG);
  if (!m) return { xml, added: false };
  const tag = m[0];
  if (/android:windowSoftInputMode="adjustResize"/.test(tag)) return { xml, added: false };
  const replaced = /android:windowSoftInputMode="[^"]*"/.test(tag)
    ? tag.replace(/android:windowSoftInputMode="[^"]*"/, 'android:windowSoftInputMode="adjustResize"')
    : `${m[1]} android:windowSoftInputMode="adjustResize" ${m[2]}`;
  return { xml: xml.replace(tag, replaced), added: true };
}

/** 回读 activity 上声明的软键盘模式，给测试与校验用。 */
export function declaredSoftInputMode(manifest) {
  const m = String(manifest ?? '').match(/android:windowSoftInputMode="([^"]*)"/);
  return m ? m[1] : null;
}
