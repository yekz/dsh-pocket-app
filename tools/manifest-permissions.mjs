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
  ['ACCESS_LOCAL_NETWORK', 'Android 17+：不声明这条，应用就访问不了局域网里的电脑'],
  ['ACCESS_NETWORK_STATE', '判断「现在是不是连着 Wi-Fi」要用 navigator.connection.type'],
  ['ACCESS_WIFI_STATE', '查 Wi-Fi 细节要它'],
  ['POST_NOTIFICATIONS', 'Android 13+：不声明就永远拿不到通知权限，任务通知一条都弹不出来'],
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
