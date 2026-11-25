// dsh-pocket 设置页签 RPC 契约（client 与 host 共享）
export const POCKET_RPC_CHANNEL = '/dsh-pocket';
export const MOBILE_RIGHTBAR_ATTRIBUTE = 'data-dsh-pocket-mobile-rightbar';
export const MOBILE_RIGHTBAR_EVENT = 'dsh-pocket:mobile-rightbar';
// 退出登录路径与 lib/proxy.mjs 的本地端点等值（由 client-contract-ssot 守卫比对）。
export const LOGOUT_PATH = '/__dsh-pocket/logout';
// 布局模式在 localStorage 的存储键；app 壳读写同一键（只读比对守卫）。
export const LAYOUT_STORAGE_KEY = 'dsh-pocket.layout';
// 窄屏断点：移动端 JS 与 CSS 的唯一口径；桌面侧由该值派生。
export const MOBILE_MAX_PX = 1023;

export const POCKET_ENDPOINTS = Object.freeze({
  status: 'pocket.status',
  tunnelStart: 'tunnel.start',
  tunnelStop: 'tunnel.stop',
  tunnelSetConfig: 'tunnel.setConfig',
  version: 'pocket.version',
  update: 'pocket.update',
  restart: 'pocket.restart',
  lanTokenRefresh: 'token.lanRefresh',
  lanAuthSetEnabled: 'lanAuth.setEnabled',
  lanSetOverride: 'lan.setOverride',
  lanSetEnabled: 'lan.setEnabled',
  mobileRightbarSetEnabled: 'mobile.rightbar.setEnabled',
  notifySetEnabled: 'notify.setEnabled',
  notifySetKind: 'notify.setKind',
  pinSetCustom: 'pin.setCustom',
  pocketReset: 'pocket.reset',
  // 代理端口（issue #70）：插件模式下设置页可直接改监听端口，改完需重启 dsh web 生效。
  proxyPortSet: 'pocket.port.set',
  // 移动端「复制文件内容」（issue #17）：手机经此 RPC 让主机读取文件正文，
  // 再写入剪贴板——因为手机无法直接打开电脑上的文件。
  fileRead: 'pocket.fileRead',
  // 明文 PIN 与组合二维码改为按需取：status 只回布尔标记，不回明文（安全修复 P0）。
  // 两个端点与 status 同源、共用 RPC 鉴权栅栏；只有显式请求才下发敏感值。
  revealPin: 'pin.reveal',
  addQr: 'pocket.addQr',
  // 直连隧道（tailcat）：开关 + 全自动注册。
  // 手机经已认证的 lan/wan 通道报 nodekey，电脑加白名单后回 tc 地址。
  // 身份串与手机公钥永不经 status 回显——status 里只有布尔与计数。
  tailcatSetEnabled: 'tailcat.setEnabled',
  tailcatEnroll: 'tailcat.enroll',
  tailcatPair: 'tailcat.pair',
  tailcatRevoke: 'tailcat.revoke',
});

/** 语义化版本比较：a > b 返回正数，相等 0，a < b 负数（数字段 + 预发布后缀）。 */
export function compareVersions(a, b) {
  const pa = String(a).replace(/^[vV]/, '').split('.');
  const pb = String(b).replace(/^[vV]/, '').split('.');
  for (let i = 0; i < 3; i++) {
    const x = parseInt(pa[i], 10) || 0;
    const y = parseInt(pb[i], 10) || 0;
    if (x !== y) return x - y;
  }
  // 数字段相等：无预发布后缀的更新；都有后缀时按段比较（alpha < beta < rc…，
  // 数字段按数值：rc.9 < rc.10）
  const aPre = String(a).replace(/^[vV]/, '').match(/-.*$/)?.[0] ?? '';
  const bPre = String(b).replace(/^[vV]/, '').match(/-.*$/)?.[0] ?? '';
  if (!aPre && !bPre) return 0;
  if (!aPre) return 1;
  if (!bPre) return -1;
  // 逐段比较：数字段按数值、文本段按字典序
  const aParts = aPre.slice(1).split('.');
  const bParts = bPre.slice(1).split('.');
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    const ax = aParts[i] ?? '';
    const bx = bParts[i] ?? '';
    if (ax === bx) continue;
    const aNum = /^\d+$/.test(ax);
    const bNum = /^\d+$/.test(bx);
    if (aNum && bNum) return Number(ax) - Number(bx); // 数值比较
    if (aNum) return 1; // 数字段 > 文本段
    if (bNum) return -1;
    return ax < bx ? -1 : 1; // 字典序
  }
  return 0;
}

/** 浏览器可见的状态字段（无敏感信息；含二维码 data URL）。 */
export function redactStatus(s) {
  return {
    proxyRunning: s?.proxyRunning === true,
    proxyPort: s?.proxyPort ?? null,
    lanUrl: s?.lanUrl ?? null,
    lanQr: s?.lanQr ?? null,
    lanCandidates: Array.isArray(s?.lanCandidates) ? s.lanCandidates : [],
    lanIpOverride: s?.lanIpOverride ?? '',
    tunnelRunning: s?.tunnelRunning === true,
    tunnelUrl: s?.tunnelUrl ?? null,
    tunnelQr: s?.tunnelQr ?? null,
    tunnelState: s?.tunnelState ?? { phase: 'idle' },
    tunnelConfig: s?.tunnelConfig
      ?? { mode: 'self', relayUrl: '', relaySecretSet: false, relayInstanceId: '' },
    dshPort: s?.dshPort ?? null,
    // 直连隧道：只有可读状态（没有身份串、没有手机公钥）
    tailcat: s?.tailcat
      ? {
        available: s.tailcat.available === true,
        enabled: s.tailcat.enabled === true,
        running: s.tailcat.running === true,
        ready: s.tailcat.ready === true,
        address: typeof s.tailcat.address === 'string' ? s.tailcat.address : '',
        paired: Number.isInteger(s.tailcat.paired) ? s.tailcat.paired : 0,
        error: typeof s.tailcat.error === 'string' ? s.tailcat.error : null,
      }
      : null,
  };
}
