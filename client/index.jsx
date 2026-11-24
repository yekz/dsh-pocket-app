// dsh-pocket 网页客户端：
//   1. 设置页签「手机访问」（局域网/公网二维码 + 更新/重启提示）
//   2. 移动端适配（移植自 MIT 项目 dsh-web-mobile，见 client/mobile/LICENSE.dsh-web-mobile）
//
// 手机扫码打开的就是电脑上的 dsh web，实时同步；窄屏自动变成抽屉布局。
//
// 注：Web Push 已移除——浏览器推送依赖 Google FCM（Chrome）等境外服务，
// 国内直连被墙，普通用户用不了。专注扫码同屏这一件事。

import { createElement as h, memo, useEffect, useRef, useState } from 'react';

import { POCKET_RPC_CHANNEL, POCKET_ENDPOINTS, MOBILE_RIGHTBAR_ATTRIBUTE, MOBILE_RIGHTBAR_EVENT, redactStatus, compareVersions } from './api.js';
import { mobileApply } from './mobile/mobile-apply.tsx';
import { NS as POCKET_NS, zh as POCKET_ZH, en as POCKET_EN } from './pocket-locales.js';

// 逐类型通知开关的行（kind → 词典 key）。顺序即设置页展示顺序，与 lib/notify.mjs 的
// NOTIFY_KINDS 一致：先「在等你的」，后「跑完了的」。
const NOTIFY_KIND_ROWS = [
  ['ask', 'notifyKindAsk'],
  ['plan', 'notifyKindPlan'],
  ['approval', 'notifyKindApproval'],
  ['done', 'notifyKindDone'],
  ['error', 'notifyKindError'],
];

const name = 'dsh-pocket';
const inject = ['slots', 'connection', 'layout', 'locale', 'sessionLogDownload'];

// 词典在 pocket-locales.js；这里只做「取 key → 替换 {占位符} → 字符串」。
// 不依赖 DSH t() 的插值能力，避免行为不一致。
function fmt(t, key, vars) {
  let s = t(key);
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      s = String(s).split(`{${k}}`).join(String(v));
    }
  }
  return s;
}

// 官方 DeepSeek Harness 设计系统（dsh-client-ui-theme design-platform.css）：
// 按钮 md=36px 胶囊形 / sm=28px；品牌色 --dsw-alias-brand-primary；
// hover 走 --dsw-alias-button-*-hover；间距 4px 栅格；正文 13px。
const styles = {
  card: { background: 'var(--dsw-alias-bg-layer-1,#fff)', border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', borderRadius: 12, padding: '16px 20px', maxWidth: 480 },
  block: { borderTop: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', marginTop: 16, paddingTop: 16 },
  muted: { color: 'var(--dsw-alias-label-tertiary,#8b93a1)', fontSize: 12, lineHeight: 1.5 },
  code: { fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 12, wordBreak: 'break-all', margin: '6px 0 10px', color: 'var(--dsw-alias-label-primary,inherit)' },
  // 主按钮：官方 md 胶囊形（36px）
  primary: { font: 'inherit', cursor: 'pointer', border: 'none', background: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary,#4f6ef7))', color: 'var(--dsw-alias-label-primary-foreground, #fff)', height: 36, padding: '0 16px', borderRadius: 999, fontSize: 13, fontWeight: 500, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
  // 次级按钮：官方 outline/ghost 胶囊形
  btn: { font: 'inherit', cursor: 'pointer', border: '1px solid var(--dsw-alias-button-ghost-active-border, var(--dsw-alias-border-l2,#d1d5db))', background: 'var(--dsw-alias-bg-layer-1,#fff)', color: 'var(--dsw-alias-label-primary,inherit)', height: 36, padding: '0 16px', borderRadius: 999, fontSize: 13, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
  qr: { width: 220, height: 220, borderRadius: 10, border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', margin: '8px 0' },
  warn: { color: 'var(--dsw-alias-state-warn-primary,#b45309)', fontSize: 12, lineHeight: 1.5 },
};

function applyMobileRightbarSetting(enabled) {
  const on = enabled !== false;
  document.body?.setAttribute(MOBILE_RIGHTBAR_ATTRIBUTE, on ? 'on' : 'off');
  window.dispatchEvent(new CustomEvent(MOBILE_RIGHTBAR_EVENT, { detail: { enabled: on } }));
}

// 浅比较两次 status 响应是否等价（性能修复 P0-2 / P0-3）。
// 为什么不直接 JSON.stringify 比：status 里带三张 base64 二维码
// （lanQr 1.94 KB + tunnelQr 2.59 KB + addQr 5.06 KB ≈ 9.6 KB/次），序列化整份
// 反而比逐字段比更贵。data URL 由同一组地址/密码生成，内容不变时字符串逐字节相同
// —— JS 字符串按值比较，所以顶层直接 === 就能判等。
// 数组（lanCandidates）与小对象（tunnelConfig）引用每次都变，逐项比一层即可，
// 它们内部都是原始值。
function sameValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
  }
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (a[k] !== b[k]) return false;
    return true;
  }
  return false;
}

// 二维码渲染拆成独立 memo 子组件（性能修复 P0-3）。
// 为什么：三张二维码是 220×220 的 base64 data URL（1.94 + 2.59 + 5.06 KB），
// 只要父组件因为任何别的状态（倒计时 tick、busy、toast、表单输入……）重渲染，
// 它们就会跟着重建 <img> 节点——memo 的浅比较让 src/url/hint 没变时直接跳过
// 整个子树，浏览器不会重新解码这三张图。与上面 sameStatus 是两道独立的防线：
// sameStatus 挡住「数据没变」的重渲染，memo 挡住「数据没变但父组件别的原因重渲染」。
const QrImage = memo(function QrImage({ src, alt, style }) {
  return h('img', { src, alt, style });
});

const QrArea = memo(function QrArea({ src, url, hint }) {
  return h('div', { style: { background: 'var(--dsw-alias-bg-layer-2,#f3f4f6)', borderRadius: 10, padding: '10px 12px', textAlign: 'center', margin: '10px 0' } },
    h(QrImage, { src, alt: 'QR', style: styles.qr }),
    h('div', { style: styles.code }, url),
    h('div', { style: styles.muted }, hint));
});

function sameStatus(prev, next) {
  if (prev === next) return true;
  if (prev === null || prev === undefined || next === null || next === undefined) return false;
  const ka = Object.keys(prev);
  const kb = Object.keys(next);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!sameValue(prev[k], next[k])) return false;
  return true;
}

function PocketSettingsTab({ rpcCall, t }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [tunnelState, setTunnelState] = useState(null); // 隧道进度 {phase, detail, startedAt}
  const [restartNotice, setRestartNotice] = useState(false); // 重启后提示
  const [updateInfo, setUpdateInfo] = useState(null); // { current, latest, updating, result, startedAt } | null
  const [updateConfirmOpen, setUpdateConfirmOpen] = useState(false); // 更新前显式确认（预览版本后安装）
  const [isDesktop, setIsDesktop] = useState(false); // DSH Desktop（Electron）环境：更新/重启由桌面版管理
  // 浏览器通知权限：由代理注入的脚本暴露在 window.__dshPocketNotify（页面同源，
  // 只要本次页面注入成功就能读到）。设置页只负责「问一次权限」+ 展示当前状态。
  const [notifyPerm, setNotifyPerm] = useState('unknown');
  const [now, setNow] = useState(Date.now()); // 每秒 tick，驱动倒计时
  // 明文 PIN 与组合二维码按需从独立 RPC 端点取（安全修复 P0）：
  // status 每 3 秒轮询一次，只回 tokenSet/lanTokenSet 布尔，不再携带明文或二维码。
  const [pins, setPins] = useState({ public: '', lan: '' });
  const [addInfo, setAddInfo] = useState(null);

  // 进行中操作的「已等待 X 秒」倒计时。
  // 性能修复 P0-2：改前这里是依赖 [] 的 setInterval(() => setNow(Date.now()), 1000)
  // —— 只要设置页挂载就永久每秒 setState，触发整个设置页（含三张 220px 二维码
  // 与全部表单行）重渲染，而绝大多数时候根本没有进行中的操作，这一秒一次的渲染
  // 纯属浪费（手机上还会连带 CSS 重算与合成层开销）。
  // 改后：只有真的需要显示倒计时（更新中 / 重启中 / 隧道开启中）才启动，
  // 状态一结束就 clearInterval —— 闲置时零定时器。now 的值本身没人读，
  // 它只作为「让 elapsed() 重新求值」的渲染触发器，因此判据只看这三个布尔。
  const counting = updateInfo?.updating === true
    || updateInfo?.restarting === true
    || ['downloading', 'starting', 'registering'].includes(tunnelState?.phase);
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now()); // 启动瞬间先对一次表，别让倒计时呆立一秒
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [counting]);
  const elapsed = (startedAt) => (startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0);

  const call = async (endpoint, payload) => {
    const res = await rpcCall(endpoint, payload);
    if (!res?.ok) throw new Error(res?.error?.message ?? 'RPC failed');
    return res.value;
  };

  // 明文 PIN 与组合二维码走独立 RPC 端点（安全修复 P0）。
  // 这三个值不再出现在 3 秒一次的状态轮询里；地址变化（隧道开/关）时重新取一次，
  // 保证二维码与密码跟着当前地址走。
  // 代次：三发 RPC 慢回包可能在新地址生效后才回来，只有最后一发的回包能落（审计 F12）。
  const secretsGen = useRef(0);
  const loadSecrets = async () => {
    const gen = ++secretsGen.current;
    try {
      const [pub, lan, qr] = await Promise.all([
        call(POCKET_ENDPOINTS.revealPin, { which: 'public' }).catch(() => null),
        call(POCKET_ENDPOINTS.revealPin, { which: 'lan' }).catch(() => null),
        call(POCKET_ENDPOINTS.addQr, {}).catch(() => null),
      ]);
      if (gen !== secretsGen.current) return;
      setPins({ public: pub?.pin ?? '', lan: lan?.pin ?? '' });
      setAddInfo(qr);
    } catch { /* 忽略瞬时失败 */ }
  };

  const load = async () => {
    try {
      const s = await call(POCKET_ENDPOINTS.status, {});
      // 性能修复 P0-2 / P0-3：改前无条件 setStatus(s) 全量替换。
      // status 每 3 秒回来一次，其中三张 base64 二维码约 9.6 KB；内容没变时
      // 这张新对象仍会让 status 引用变化 → 依赖 status 的整棵渲染树（二维码
      // img、候选地址 select、密码行……）全部重建。这里先做浅比较，等价就沿用
      // 旧对象，React 因此可以整树跳过。
      // 注意 setStatus 用函数式更新读取 prev，避免把 status 加进 load 的闭包依赖
      // （load 会被 setInterval 反复调用，闭包捕获的 status 会是旧值）。
      setStatus((prev) => (sameStatus(prev, s) ? prev : s));
      applyMobileRightbarSetting(s.mobileRightbarEnabled);
      // tunnelState 同理：进度对象引用每次都是新的，内容相同就不换。
      setTunnelState((prev) => (sameStatus(prev, s.tunnelState ?? null) ? prev : (s.tunnelState ?? null)));
      if (s.desktop) setIsDesktop(true);
      if (s.restartNotice) {
        // 新进程确认起来了：显示一次「已重启」，清掉旧的更新横幅（单状态，不并存），
        // 然后自动刷新页面加载新代码——不用用户手动刷新
        setRestartNotice(true);
        setUpdateInfo(null);
        if (!sessionStorage.getItem('dshp-auto-reloaded')) {
          sessionStorage.setItem('dshp-auto-reloaded', '1');
          setTimeout(() => { try { location.reload(); } catch { /* 忽略 */ } }, 2000);
        }
      }
    } catch { /* 忽略瞬时失败 */ }
  };

  // 状态轮询（性能修复 P0-2）：
  // 改前是固定 setInterval(load, 3000)：设置页开着就一直每 3 秒打一次 status RPC
  // （每次约 9.6 KB base64 下行，≈3.2 KB/s、每小时 ~11 MB），哪怕页面在后台标签页、
  // 用户根本看不见。
  // 改后：定时器照旧每 3 秒醒一次（成本可忽略），但页面隐藏时直接跳过网络请求；
  // 页面重新可见时立刻刷一次 —— 用户切回来看到的是最新状态，而不是等最多 3 秒。
  // 注意：restartNotice 的自动刷新依赖 load()，隐藏期间跳过会让「更新后自动刷新」
  // 迟到，但页面重新可见时那次立即 load() 会把它补上，行为不丢。
  useEffect(() => {
    load();
    loadSecrets();
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      load();
    }, 3000);
    const onVisible = () => {
      if (!document.hidden) load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // 通知权限只能由浏览器给：每 2 秒读一次（用户在地址栏改了权限也能同步）
  useEffect(() => {
    setNotifyPerm(readNotifyPerm());
    const t = setInterval(() => setNotifyPerm(readNotifyPerm()), 2000);
    return () => clearInterval(t);
  }, []);

  // 每次页面加载清掉自动刷新标记——这样下次重启（更新后）才能再次触发自动刷新
  useEffect(() => {
    try { sessionStorage.removeItem('dshp-auto-reloaded'); } catch { /* 忽略 */ }
  }, []);

  // 版本检测：host 当前版本 vs npm registry latest（registry 带 CORS *）
  // 两种情况显示横幅：① 有新版可更新；② 磁盘已更新但进程还是旧代码（重启生效）
  // cache: 'no-store' —— registry 响应带缓存头，浏览器会缓存旧版本号导致「小版本不提示」
  // 周期重查（每 5 分钟）：npm registry 的 /latest 走 CDN 边缘缓存，刚发布后打开页面
  // 可能拿到旧版本号——周期性重查让更新提示在缓存刷新后自动出现，不用重开页面。
  // 桌面端（isDesktop）：更新/重启由 DSH Desktop 管理，这里不做版本检测、不显示更新横幅
  useEffect(() => {
    if (isDesktop) return;
    let alive = true;
    const check = async () => {
      try {
        const v = await call(POCKET_ENDPOINTS.version, {});
        const meta = await (await fetch('https://registry.npmjs.org/dsh-pocket/latest', { cache: 'no-store' })).json();
        if (!alive) return;
        const latest = typeof meta?.version === 'string' ? meta.version : null;
        if (latest && v.current && compareVersions(latest, v.current) > 0) {
          setUpdateInfo({ current: v.current, latest, updating: false, result: null });
        } else if (v.current && v.loaded && compareVersions(v.current, v.loaded) > 0) {
          // 已更新未重启：显示「已更新，重启生效」+ 重启按钮
          setUpdateInfo({ current: v.current, latest: v.current, updating: false, result: 'ok', updated: true });
        }
      } catch { /* 网络失败静默 */ }
    };
    check();
    const t = setInterval(check, 5 * 60 * 1000);
    return () => { alive = false; clearInterval(t); };
  }, [isDesktop]);

  // 重启宿主（更新生效必需：刷新页面不会重载服务端代码）
  const restartPocket = async () => {
    setUpdateInfo((u) => ({ ...u, restarting: true, startedAt: Date.now() }));
    try {
      // 宿主 500ms 后自杀，RPC 响应可能来不及送达 → 3 秒超时兜底，别让按钮永远卡「重启中…」
      await Promise.race([
        call(POCKET_ENDPOINTS.restart, {}),
        new Promise((_, rej) => setTimeout(() => rej(new Error('restart requested (no reply within 3s)')), 3000)),
      ]);
      setUpdateInfo((u) => ({ ...u, restarting: true, result: 'ok' }));
    } catch (err) {
      // 网络断连/超时同样视为「已请求重启」——旧进程即将退出，等新进程起来后刷新即可
      const msg = String(err?.message ?? '');
      if (/connection|socket|fetch|network|abort|cancelled|ECONN|disconnect|closed|timeout/i.test(msg)) {
        setUpdateInfo((u) => ({ ...u, restarting: true, result: 'ok' }));
        return;
      }
      setUpdateInfo((u) => ({ ...u, restarting: false, result: 'fail', output: err.message }));
    }
  };

  // 一键更新：调宿主 dsh plugin update（成功后宿主自动重启生效，用户只点一次）
  const runUpdate = async () => {
    setUpdateInfo((u) => ({ ...u, updating: true, result: null, startedAt: Date.now() }));
    try {
      const r = await call(POCKET_ENDPOINTS.update, {});
      setUpdateInfo((u) => ({
        ...u,
        updating: false,
        result: r.ok ? 'ok' : 'fail',
        autoRestart: r.autoRestart === true,
        output: r.output ?? r.error,
      }));
    } catch (err) {
      setUpdateInfo((u) => ({ ...u, updating: false, result: 'fail', output: err.message }));
    }
  };

  // 安全免责声明（issue #31）：每次开启公网都必须先弹框勾选「我已知情」。
  // 服务端同样强制（tunnel.start 需 disclaimer: true），防绕过前端直接调 RPC。

  const [disclaimerOpen, setDisclaimerOpen] = useState(false);
  const [disclaimerChecked, setDisclaimerChecked] = useState(false);

  const doStartTunnel = async () => {
    // 配置没配齐就不发起（服务端同样会拒绝）
    const cfg = status?.tunnelConfig;
    if (cfg?.mode === 'named' && (!cfg.hostname || !cfg.tokenSet)) {
      setError(t('namedNeedCfg'));
      return;
    }
    if (cfg?.mode === 'self' && (!cfg.relayUrl || !cfg.relaySecretSet)) {
      setError(t('selfNeedCfg'));
      return;
    }
    setBusy(true);
    setError(null);
    setTunnelState({ phase: 'starting', detail: '正在开启…', startedAt: Date.now() });
    try {
      setStatus(await call(POCKET_ENDPOINTS.tunnelStart, { disclaimer: true }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const startTunnel = () => {
    // 每次开启都弹免责确认（勾选后才能继续）
    setDisclaimerChecked(false);
    setDisclaimerOpen(true);
  };
  const confirmDisclaimer = () => {
    if (!disclaimerChecked) return; // 未勾选不允许
    setDisclaimerOpen(false);
    doStartTunnel();
  };

  const stopTunnel = async () => {
    try { setStatus(await call(POCKET_ENDPOINTS.tunnelStop, {})); } catch { /* 忽略 */ }
  };

  // 公网模式（issue #66）：随机域名（默认零配置）/ 固定域名（Cloudflare 命名隧道 + Tunnel Token）
  // tunnelCfg：编辑态 { hostname, token, err } | null；token 输入留空 = 保持已存的 Token 不变
  const [tunnelCfg, setTunnelCfg] = useState(null);
  const switchToQuick = async () => {
    try { setStatus(await call(POCKET_ENDPOINTS.tunnelSetConfig, { mode: 'quick' })); } catch (err) { setError(err.message); }
  };
  const saveNamedTunnel = async () => {
    try {
      setStatus(await call(POCKET_ENDPOINTS.tunnelSetConfig, {
        mode: 'named',
        hostname: tunnelCfg?.hostname ?? '',
        token: tunnelCfg?.token || undefined, // 留空不覆盖已存 Token
      }));
      setTunnelCfg(null);
    } catch (err) {
      setTunnelCfg((c) => ({ ...c, err: err.message }));
    }
  };

  // 自建中转：编辑态 { url, secret, err } | null；secret 留空 = 保持已存的密钥不变
  const [relayCfg, setRelayCfg] = useState(null);
  const saveRelayTunnel = async () => {
    try {
      setStatus(await call(POCKET_ENDPOINTS.tunnelSetConfig, {
        mode: 'self',
        relayUrl: relayCfg?.url ?? '',
        relaySecret: relayCfg?.secret || undefined,
      }));
      setRelayCfg(null);
    } catch (err) {
      setRelayCfg((c) => ({ ...c, err: err.message }));
    }
  };

  // 恢复出厂设置：清本机设置 + 重设随机密码（弹窗确认；RPC 端也强制校验 confirm）
  const [resetOpen, setResetOpen] = useState(false);
  const doFactoryReset = async () => {
    setResetOpen(false);
    setBusy(true);
    setError(null);
    try {
      const next = await call(POCKET_ENDPOINTS.pocketReset, { confirm: true });
      setStatus(next);
      applyMobileRightbarSetting(next.mobileRightbarEnabled);
      setTunnelCfg(null);
      setRelayCfg(null);
      setCustomPin(null);
      setAdvOpen(false);
      showToast(t('resetDone'));
    } catch (err) {
      setError(err.message);
      showToast(t('resetFailed'));
    } finally {
      setBusy(false);
    }
  };

  // 刷新局域网访问密码（旧密码立即作废）：新明文直接进本地 pins，不写 status
  const refreshLanPin = async () => {
    try {
      const r = await call(POCKET_ENDPOINTS.lanTokenRefresh, {});
      setPins((p) => ({ ...p, lan: r.lanToken ?? '' }));
      // 组合二维码里带旧密码，一起刷新
      const qr = await call(POCKET_ENDPOINTS.addQr, {}).catch(() => null);
      setAddInfo(qr);
    } catch { /* 忽略 */ }
  };

  // 局域网访问密码开关（issue #24）：默认开启；关闭后局域网扫码直连（公网不受影响）
  const setLanAuth = async (on) => {
    try {
      const r = await call(POCKET_ENDPOINTS.lanAuthSetEnabled, { on });
      setStatus((s) => ({ ...s, lanAuthEnabled: r.lanAuthEnabled }));
    } catch { /* 忽略 */ }
  };

  // 读/申请通知权限。权限是浏览器按 origin 记的，申请必须发生在用户手势里
  // （点这个按钮就是手势），所以能给用户一个「现在允许」的明确入口。
  const readNotifyPerm = () => {
    try {
      const api = globalThis.__dshPocketNotify;
      if (api?.permission) return api.permission();
      return globalThis.Notification?.permission ?? 'unsupported';
    } catch { return 'unsupported'; }
  };
  const requestNotifyPerm = async () => {
    try {
      const api = globalThis.__dshPocketNotify;
      const next = api?.requestPermission
        ? await api.requestPermission()
        : await globalThis.Notification.requestPermission();
      setNotifyPerm(next ?? readNotifyPerm());
    } catch {
      setNotifyPerm(readNotifyPerm());
    }
  };

  const setNotify = async (on) => {
    try {
      const r = await call(POCKET_ENDPOINTS.notifySetEnabled, { on });
      const enabled = r.notifyEnabled !== false;
      setStatus((s) => ({ ...s, notifyEnabled: enabled }));
      // 打开开关就顺手问一次权限：用户点这个开关的意图就是要收通知
      if (enabled && readNotifyPerm() === 'default') void requestNotifyPerm();
    } catch (err) {
      setError(err.message);
    }
  };

  // 逐类型开关：只关掉这一类事件，其它类照旧。乐观更新 + 失败回滚，
  // 因为 RPC 往返期间用户已经在看开关的状态。
  const setNotifyKind = async (kind, on) => {
    // 只记当前 key 的旧值：并发切两个开关时，第一发失败不能把第二发已成功的也抹回去。
    const before = status?.notifyKinds?.[kind];
    setStatus((s) => (s ? { ...s, notifyKinds: { ...(s.notifyKinds ?? {}), [kind]: on } } : s));
    try {
      await call(POCKET_ENDPOINTS.notifySetKind, { kind, on });
    } catch (err) {
      setStatus((s) => (s ? { ...s, notifyKinds: { ...(s.notifyKinds ?? {}), [kind]: before } } : s));
      setError(err.message);
    }
  };

  const setMobileRightbar = async (on) => {
    try {
      const r = await call(POCKET_ENDPOINTS.mobileRightbarSetEnabled, { on });
      const enabled = r.mobileRightbarEnabled === true;
      setStatus((s) => ({ ...s, mobileRightbarEnabled: enabled }));
      applyMobileRightbarSetting(enabled);
    } catch (err) {
      setError(err.message);
    }
  };

  // Tailcat 直连隧道开关。全自动配对：手机连上内网/公网后自行注册 nodekey，
  // 设置页只管开与关，不需要配对码/白名单 UI（地址与身份不经过这里）。
  const setTailcat = async (on) => {
    try {
      const r = await call(POCKET_ENDPOINTS.tailcatSetEnabled, { on });
      setStatus((s) => ({ ...s, tailcat: { ...(s?.tailcat ?? {}), enabled: r.enabled === true } }));
    } catch (err) {
      setError(err.message);
    }
  };

  // 局域网访问总开关：关闭后局域网扫码/链接直接失效（公网不受影响）。
  // 切换前弹窗确认（弹窗提醒）；服务端用 setLanEnabled 持久化，代理按 Host 实时拦截。
  const [lanToggleOpen, setLanToggleOpen] = useState(null); // null | true | false（目标 on 状态）
  const requestLanToggle = (on) => setLanToggleOpen(on);
  const confirmLanToggle = async () => {
    const on = lanToggleOpen;
    setLanToggleOpen(null);
    if (on === null) return;
    try {
      const r = await call(POCKET_ENDPOINTS.lanSetEnabled, { on });
      setStatus((s) => ({ ...s, lanEnabled: r.lanEnabled }));
    } catch (err) {
      setError(err.message);
    }
  };

  // 局域网地址手动覆盖（Tailscale/VPN 等远程访问场景）：空值恢复自动选择
  const setLanAddress = async (ip) => {
    try {
      setStatus(await call(POCKET_ENDPOINTS.lanSetOverride, { ip }));
    } catch (err) {
      setError(err.message);
    }
  };

  // 自定义访问密码（issue #33）：公网/局域网各自设固定 8–64 位密码（英文字母大小写或数字）；自定义后公网不再自动轮换。
  // customPin: { which: 'public'|'lan', value, err } | null —— 正在输入自定义密码的区块
  const [customPin, setCustomPin] = useState(null);
  const saveCustomPin = async (which) => {
    try {
      const r = await call(POCKET_ENDPOINTS.pinSetCustom, { which, value: customPin?.value ?? '' });
      setStatus((s) => ({
        ...s,
        publicPinCustom: which === 'public' ? true : s.publicPinCustom,
        lanPinCustom: which === 'lan' ? true : s.lanPinCustom,
      }));
      // 自定义后的明文进本地 pins，不写 status（安全修复 P0）
      if (which === 'public' || which === 'lan') {
        setPins((p) => ({ ...p, [which]: r.pin ?? '' }));
      }
      const qr = await call(POCKET_ENDPOINTS.addQr, {}).catch(() => null);
      setAddInfo(qr);
      setCustomPin(null);
    } catch (err) {
      setCustomPin((c) => ({ ...c, err: err.message }));
    }
  };
  // 渲染自定义输入行（共用）：输入框 + 保存/取消
  const customPinRow = (which) => h('div', { style: { marginTop: 6, fontSize: 12, color: 'var(--dsw-alias-label-secondary,#6b7280)', lineHeight: 1.5 } },
    t('customizing'),
    h('input', {
      style: { width: 130, margin: '0 6px', padding: '4px 8px', fontSize: 14, letterSpacing: 1, textAlign: 'center', border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', borderRadius: 6, outline: 'none' },
      type: 'password',
      minLength: 8,
      maxLength: 64,
      value: customPin?.value ?? '',
      autoFocus: true,
      onChange: (e) => setCustomPin((c) => ({ ...c, value: e.target.value.replace(/[^a-zA-Z0-9]/g, ''), err: null })),
      onKeyDown: (e) => { if (e.key === 'Enter') saveCustomPin(which); if (e.key === 'Escape') setCustomPin(null); },
    }),
    h('button', { style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12, marginLeft: 2 }, onClick: () => saveCustomPin(which) }, t('save')),
    h('button', { style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12 }, onClick: () => setCustomPin(null) }, t('cancel')),
    customPin?.err ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary,#dc2626)', marginTop: 4 } }, errText(customPin.err)) : null,
  );
  // 「自定义」按钮（非输入态显示在密码行末尾）
  const customBtn = (which) => h('button', { style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12, marginLeft: 8 }, onClick: () => setCustomPin({ which, value: '', err: null }) }, t('customize'));

  const lanUrl = status?.lanUrl;
  const tunnelUrl = status?.tunnelUrl;
  const tunnelPhase = tunnelState?.phase ?? 'idle';

  // 地址变了（隧道开/关、局域网地址切换）就重取一次明文与二维码（安全修复 P0）：
  // 组合二维码里带当前地址与密码，不能沿用旧值。
  const addrKey = `${lanUrl ?? ''}|${tunnelUrl ?? ''}`;
  const lastAddrKey = useRef(null);
  useEffect(() => {
    if (lastAddrKey.current === null) { lastAddrKey.current = addrKey; return; }
    if (lastAddrKey.current === addrKey) return;
    lastAddrKey.current = addrKey;
    loadSecrets();
  }, [addrKey]);

  // 退出登录：清掉代理签发的会话 Cookie，再刷新页面回到登录态。
  // 路径与 lib/proxy.mjs 的本地端点一致（写死，不走 RPC）。
  const logout = async () => {
    try {
      const res = await fetch('/__dsh-pocket/logout', { method: 'POST', credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      try { location.reload(); } catch { /* 忽略 */ }
    } catch (err) {
      setError(err.message);
    }
  };
  const tunnelStarting = ['downloading', 'starting', 'registering'].includes(tunnelPhase);
  const tunnelStateDetail = tunnelState?.detail ?? '';
  const tunnelStateStarted = tunnelState?.startedAt ?? null;
  // 公网模式视图（issue #66）：{ mode, hostname, tokenSet }
  // Cloudflare 通路已关闭，公网访问只走自建中转（见 lib/settings.mjs tunnelMode）
  const tunnelModeView = status?.tunnelConfig
    ?? { mode: 'self', hostname: '', tokenSet: false, relayUrl: '', relaySecretSet: false };
  const namedMode = tunnelModeView.mode === 'named';
  const selfMode = tunnelModeView.mode === 'self';
  // 模式按钮选中态高亮：该模式本身，或正在编辑该模式的配置，都视为「选中」
  const namedActive = namedMode || tunnelCfg !== null;
  const selfActive = selfMode || relayCfg !== null;
  const quickActive = !namedActive && !selfActive;
  // 切到随机域名：清掉两个编辑态并回写 quick（已是 quick 时只清编辑态）
  const switchToQuickMode = () => {
    setTunnelCfg(null);
    setRelayCfg(null);
    if (tunnelModeView.mode !== 'quick') switchToQuick();
  };
  // 点「固定域名」/「自建中转」：互斥打开对应编辑态（再点一次收起）
  const toggleNamedEditor = () => {
    setRelayCfg(null);
    setTunnelCfg((c) => (c ? null : { hostname: tunnelModeView.hostname ?? '', token: '', err: null }));
  };
  const toggleRelayEditor = () => {
    setTunnelCfg(null);
    setRelayCfg((c) => (c ? null : { url: tunnelModeView.relayUrl ?? '', secret: '', err: null }));
  };
  // 后端错误消息统一为「中文 | English」混排；按当前界面语言只显示对应一半
  const errText = (msg) => {
    const s = String(msg ?? '');
    const i = s.indexOf(' | ');
    if (i < 0) return s;
    return (t('ok') === POCKET_ZH.ok ? s.slice(0, i) : s.slice(i + 3)).trim();
  };
  // 轻量 Toast：操作成功/失败后短暂提示（自动消失，不打断操作）
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const showToast = (text) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  };
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const modeBtnStyle = (active) => ({
    ...styles.btn, height: 28, padding: '0 12px', fontSize: 12,
    fontWeight: active ? 600 : 400,
    background: active ? 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary,#4f6ef7))' : 'var(--dsw-alias-bg-layer-1,#fff)',
    color: active ? 'var(--dsw-alias-label-primary-foreground, #fff)' : 'var(--dsw-alias-label-primary,inherit)',
  });
  // iOS 风格小开关（重排后统一用：局域网总开关 / 局域网密码开关）
  const Switch = (on, onClick) => h('button', {
    role: 'switch', 'aria-checked': !!on,
    style: { boxSizing: 'border-box', flexShrink: 0, width: 36, height: 20, padding: 2, border: 0, borderRadius: 999, cornerShape: 'round', position: 'relative', cursor: 'pointer', font: 'inherit', background: on ? 'var(--dsw-alias-brand-primary, #e6e8eb)' : 'var(--dsw-alias-border-l3, #3a3f46)', transition: 'background 120ms ease' },
    onClick,
  }, h('span', { style: { display: 'block', width: 16, height: 16, borderRadius: '50%', cornerShape: 'round', background: on ? 'var(--dsw-alias-label-primary-foreground, #0f1115)' : 'var(--dsw-alias-switch-thumb, #8b9198)', transition: 'transform 120ms ease', transform: on ? 'translateX(16px)' : 'translateX(0)' } }));
  // 卡片内主内容：二维码 + 地址 + 提示（渲染交给 memo 化的 QrArea，见文件上方）
  const qrArea = (src, url, hint) => h(QrArea, { src, url, hint });
  // 设置行：上分隔线，内部第一行 = 左标签 + 右操作；extra 作为第二段渲染
  const row = (label, control, extra) => h('div', { style: { borderTop: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', paddingTop: 9, marginTop: 9 } },
    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
      h('span', { style: { fontSize: 13 } }, label), control), extra ?? null);
  // 高级（手动选地址）展开态
  const [advOpen, setAdvOpen] = useState(false);

  // 代理端口（issue #70）：插件模式下直接改 settings.proxyPort，重启 dsh web 生效。
  // 草稿为 null 时显示设置值（未设置过则显示实际监听端口）。
  const [payloadCopied, setPayloadCopied] = useState(false);
  const [portDraft, setPortDraft] = useState(null);
  const [portBusy, setPortBusy] = useState(false);
  const [portSaved, setPortSaved] = useState(false);
  const portSetting = status?.proxyPortSetting || status?.proxyPort || 3081;
  const savePort = async () => {
    setPortBusy(true);
    setPortSaved(false);
    try {
      const r = await call(POCKET_ENDPOINTS.proxyPortSet, { port: Number(portDraft ?? portSetting) });
      setStatus((s) => ({ ...s, proxyPortSetting: r.proxyPort }));
      setPortDraft(null);
      setPortSaved(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setPortBusy(false);
    }
  };

  return h('div', { style: styles.card },
    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
      h('div', null,
        h('strong', null, t('title')),
        h('div', { style: styles.muted }, t('subtitle')),
      ),
      h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#8b93a1)', textAlign: 'right' } },
        h('div', { style: { whiteSpace: 'nowrap' } }, t('developer')),
        h('div', { style: { whiteSpace: 'nowrap' } }, t('starAsk')),
        h('a', { href: 'https://github.com/shaobeichen/dsh-pocket', target: '_blank', rel: 'noreferrer', style: { color: 'var(--dsw-alias-brand-primary,#4f6ef7)', fontSize: 12, lineHeight: 1.6, textDecoration: 'underline' } },
          t('starCta')),
      ),
    ),

    // 桌面端不显示更新/重启横幅（更新由 DSH Desktop 管理），也不需要额外提示

    // 重启后提示（进程在后台运行，停止方法）——左侧蓝色色条（桌面端不会触发本插件的自重启）
    !isDesktop && restartNotice ? h('div', { style: { ...styles.block, borderLeft: '4px solid var(--dsw-alias-brand-primary,#4f6ef7)', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-2,#f3f4f6)', padding: '10px 12px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
        h('div', { style: { fontWeight: 600, fontSize: 13 } }, t('restarted')),
        h('button', { style: styles.btn, onClick: () => setRestartNotice(false) }, t('ok')),
      ),
      h('div', { style: styles.muted, marginTop: 4, wordBreak: 'break-all' }, fmt(t, 'bgHint', { cmd: status?.killHint ?? `lsof -ti :${status?.dshPort ?? 3080} | xargs kill -9` })),
    ) : null,

    // 更新提示——左侧黄色色条（提示有新版本）；单状态：有更新/更新中/已更新自动重启，不并存
    // 桌面端不渲染（更新由 DSH Desktop 管理）
    !isDesktop && updateInfo ? h('div', { style: { ...styles.block, borderLeft: '4px solid var(--dsw-alias-state-warn-primary,#b45309)', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-2,#f3f4f6)', padding: '10px 12px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
        h('div', { style: { fontWeight: 600, fontSize: 13 } },
          updateInfo.updated
            ? fmt(t, 'updatedRestart', { ver: updateInfo.current })
            : updateInfo.result === 'ok'
              ? (updateInfo.autoRestart ? fmt(t, 'updateAutoRestarting', { ver: updateInfo.latest }) : fmt(t, 'updatedOk', { ver: updateInfo.latest }))
              : fmt(t, 'updateAvailable', { ver: updateInfo.latest })),
        updateInfo.result !== 'ok'
          ? h('button', { style: styles.primary, onClick: () => setUpdateConfirmOpen(true), disabled: updateInfo.updating }, updateInfo.updating ? t('updating') : fmt(t, 'updateTo', { ver: updateInfo.latest }))
          : updateInfo.autoRestart
            ? h('button', { style: styles.btn, disabled: true }, t('restartingNow'))
            : h('button', { style: styles.primary, onClick: restartPocket, disabled: updateInfo.restarting }, updateInfo.restarting ? t('restarting') : t('restartNow')),
      ),
      h('div', { style: styles.muted, marginTop: 4 },
        updateInfo.updating
          ? fmt(t, 'updatingDetail', { s: elapsed(updateInfo.startedAt) })
        : updateInfo.restarting
          ? fmt(t, 'restartingDetail', { s: elapsed(updateInfo.startedAt) })
        : updateInfo.result === 'ok'
          ? (updateInfo.autoRestart ? t('updatedAutoDetail')
            : t('updatedRestartDetail'))
        : updateInfo.result === 'fail' ? fmt(t, 'updateFailed', { err: errText(updateInfo.output) || t('unknownError') })
        : fmt(t, 'versionRange', { cur: updateInfo.current, latest: updateInfo.latest })),
    ) : null,

    // 手机 App「添加这台电脑」组合二维码：内网 + 公网两套地址与密码一次配齐，
    // 扫一次就不用再手填（载荷 dshpocket://add?v=1&…，见 lib/web-rpc.js buildAddPayload）。
    addInfo?.addQr
      ? h('div', { style: styles.block },
        h('div', { style: { fontWeight: 600, fontSize: 13 } }, t('addQrTitle')),
        h('div', { style: styles.muted }, t('addQrHint')),
        h('div', { style: { background: 'var(--dsw-alias-bg-layer-2,#f3f4f6)', borderRadius: 10, padding: '10px 12px', textAlign: 'center', margin: '10px 0' } },
          // 第三张 base64 二维码（~5 KB）：同样走 memo 化的 QrImage，父组件别的原因
          // 重渲染时不会重建 <img>（性能修复 P0-3）。
          h(QrImage, { src: addInfo.addQr, alt: 'App QR', style: styles.qr }),
          h('div', { style: styles.muted }, status?.tunnelUrl ? t('addQrScanBoth') : t('addQrScanLan'))),
        // 电脑上没法扫码：把载荷原文给出来，一键复制/全选，粘到 App 的粘贴框即可
        h('div', { style: { marginTop: 8 } },
          h('div', { style: { ...styles.muted, marginBottom: 6 } }, t('addPayload')),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'stretch' } },
            h('input', {
              readOnly: true,
              value: addInfo?.addPayload ?? '',
              'aria-label': t('addPayload'),
              onFocus: (ev) => ev.target.select(),
              onClick: (ev) => ev.target.select(),
              style: { flex: 1, minWidth: 0, font: '12px/1.6 ui-monospace,Menlo,monospace', padding: '7px 9px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-2,#f3f4f6)', color: 'inherit' },
            }),
            h('button', {
              style: { ...styles.btn, height: 32, padding: '0 12px', fontSize: 12, flexShrink: 0 },
              onClick: async () => {
                const text = addInfo?.addPayload ?? '';
                try {
                  await navigator.clipboard.writeText(text);
                } catch {
                  // 非 https / 无剪贴板权限时退回手选：用户点输入框即全选
                }
                setPayloadCopied(true);
                setTimeout(() => setPayloadCopied(false), 1600);
              },
            }, payloadCopied ? t('copied') : t('copy')))),
      )
      : null,

    // 局域网：标题行自带总开关 → 二维码+地址 → 设置行（访问密码 / 高级·手动选地址）
    h('div', { style: styles.block },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
        h('span', { style: { fontWeight: 600, fontSize: 13 } }, t('lanAccess')),
        Switch(status?.lanEnabled !== false, () => requestLanToggle(status?.lanEnabled === false)),
      ),
      status?.lanEnabled === false
        ? h('div', { style: { marginTop: 8, fontSize: 12, color: 'var(--dsw-alias-state-warn-primary,#b45309)', lineHeight: 1.5 } }, t('lanDisabledHint'))
        : (lanUrl
          ? h('div', null,
            qrArea(status.lanQr, lanUrl, t('lanHint')),
            // 访问密码行：开关 + 值（关闭时提示直连）
            row(t('lanPin'), Switch(status?.lanAuthEnabled !== false, () => setLanAuth(status?.lanAuthEnabled === false)),
              status?.lanAuthEnabled === false
                ? h('div', { style: { ...styles.muted, marginTop: 6 } }, t('lanPinOff'))
                : (customPin?.which === 'lan'
                  ? customPinRow('lan')
                  : h('div', { style: { marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    h('span', { style: { fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 13, letterSpacing: 1 } }, pins.lan || '••••••••'),
                    h('button', { style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12 }, onClick: refreshLanPin }, t('refresh')),
                    customBtn('lan'),
                    status?.lanPinCustom ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-state-warn-primary,#b45309)' } }, t('pinCustomHint')) : null,
                  ))),
            // 高级：手动选地址（默认收起）
            row(t('advAddress'),
              h('button', { style: { border: 'none', background: 'none', font: 'inherit', cursor: 'pointer', fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#8b93a1)', padding: 0 }, onClick: () => setAdvOpen((v) => !v) },
                (status?.lanIpOverride || t('lanAddressAuto')) + ' ›'),
              advOpen ? h('div', { style: { marginTop: 8 } },
                h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--dsw-alias-label-secondary,#6b7280)' } },
                  t('lanAddress'),
                  h('select', {
                    value: status?.lanIpOverride || '',
                    onChange: (e) => setLanAddress(e.target.value),
                    style: { font: 'inherit', height: 30, padding: '0 8px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-1,#fff)', color: 'var(--dsw-alias-label-primary,inherit)' },
                  },
                  h('option', { value: '' }, t('lanAddressAuto')),
                  (status?.lanCandidates || []).map((ip) => h('option', { key: ip, value: ip }, ip)),
                  ),
                ),
              ) : null),
          )
          : h('div', { style: styles.muted }, t('lanStarting'))),
    ),

    // 代理端口（issue #70）：插件模式下改 settings.proxyPort（等价 CLI 的 dsh-pocket --port）
    h('div', { style: styles.block },
      row(t('proxyPort'),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('input', {
            type: 'number', min: 1, max: 65535, inputMode: 'numeric',
            value: portDraft ?? String(portSetting),
            onChange: (e) => { setPortDraft(e.target.value); setPortSaved(false); },
            onKeyDown: (e) => { if (e.key === 'Enter') savePort(); },
            style: { width: 92, padding: '4px 8px', fontSize: 13, textAlign: 'center', border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', borderRadius: 6, outline: 'none', font: 'inherit' },
          }),
          h('button', {
            style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12 },
            onClick: savePort,
            disabled: portBusy,
          }, portBusy ? t('saving') : t('save')),
          portSaved ? h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-state-ok-primary,#16a34a)' } }, t('proxyPortSaved')) : null,
        ),
      ),
      h('div', { style: { ...styles.muted, marginTop: 6, lineHeight: 1.5 } },
        (status?.proxyPortSetting || 0) && status?.proxyPort && status.proxyPortSetting !== status.proxyPort
          ? fmt(t, 'proxyPortPending', { live: status.proxyPort, next: status.proxyPortSetting })
          : fmt(t, 'proxyPortHint', { port: status?.proxyPort ?? portSetting })),
    ),

    // 公网：标题行自带 开启/关闭 → 开启后：二维码+地址、地址模式行、访问密码行
    h('div', { style: styles.block },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
        h('span', { style: { fontWeight: 600, fontSize: 13 } }, t('wanAccess')),
        tunnelUrl
          ? h('button', { style: { ...styles.btn, height: 28, padding: '0 12px', fontSize: 12, color: 'var(--dsw-alias-state-error-primary,#dc2626)' }, onClick: stopTunnel }, t('stopTunnel'))
          : h('button', { style: { ...styles.primary, height: 28, padding: '0 14px', fontSize: 12 }, onClick: startTunnel, disabled: busy || tunnelStarting }, busy || tunnelStarting ? t('opening') : t('enable')),
      ),
      tunnelStarting
        ? h('div', { style: { marginTop: 8, fontSize: 12, color: 'var(--dsw-alias-label-secondary,#6b7280)' } },
          tunnelPhase === 'downloading'
            ? fmt(t, 'downloading', { s: elapsed(tunnelStateStarted) })
            : fmt(t, 'connecting', { s: elapsed(tunnelStateStarted), suffix: elapsed(tunnelStateStarted) > 30 ? t('slowHint') : '' }))
        : tunnelPhase === 'error'
          ? h('div', { style: { marginTop: 8, fontSize: 12, color: 'var(--dsw-alias-state-error-primary,#dc2626)' } },
            fmt(t, 'error', { detail: errText(tunnelStateDetail) || t('unknownError') }))
          : (!tunnelUrl && !isDesktop ? h('div', { style: { ...styles.muted, marginTop: 8 } }, t('wanOffHint')) : null),
      tunnelUrl
        ? h('div', null,
          qrArea(status.tunnelQr, tunnelUrl, selfMode ? t('selfRunningHint') : namedMode ? t('namedRunningHint') : t('wanHint')),
          // 防钓鱼 / 别收藏（issue #82）：公网链接仅本次有效、勿收藏提示
          h('div', { style: { marginTop: 8, fontSize: 12, lineHeight: 1.5, borderLeft: '4px solid var(--dsw-alias-state-warn-primary,#b45309)', background: 'var(--dsw-alias-bg-layer-2,#f3f4f6)', borderRadius: 8, padding: '8px 10px' } }, t('wanEphemeralWarn')),
          // 地址模式行（随机/固定；固定域名选中或编辑时高亮）
          row(t('modeLabel'),
            h('span', { style: { display: 'inline-flex', gap: 6, flexWrap: 'wrap' } },
              // 只有自建中转这一条路：Cloudflare（随机域名 / 固定域名）通路已关闭
              h('button', { style: modeBtnStyle(true), onClick: toggleRelayEditor }, t('modeSelf')),
            ),
            h('div', { style: { marginTop: 6 } },
              // 刚保存固定域名但当前连接仍是随机域名：需关闭后重新开启才生效
              namedMode && /trycloudflare\.com/i.test(tunnelUrl ?? '') ? h('div', { style: { ...styles.warn } }, t('namedTakeEffect')) : null,
              selfMode && /trycloudflare\.com/i.test(tunnelUrl ?? '') ? h('div', { style: { ...styles.warn } }, t('selfTakeEffect')) : null,
              // 固定域名：已保存摘要 + 修改入口（非编辑态）
              namedMode && !tunnelCfg ? h('div', { style: { ...styles.muted } },
                fmt(t, 'namedSummary', { host: tunnelModeView.hostname || '—', token: tunnelModeView.tokenSet ? t('namedTokenSet') : t('namedTokenMissing') }),
                h('button', { style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12, marginLeft: 8 }, onClick: () => setTunnelCfg({ hostname: tunnelModeView.hostname ?? '', token: '', err: null }) }, t('namedEdit')),
                h('div', { style: { ...styles.muted, marginTop: 4 } }, t('namedHow')),
                !tunnelModeView.tokenSet || !tunnelModeView.hostname ? h('div', { style: { marginTop: 2, color: 'var(--dsw-alias-state-error-primary,#dc2626)' } }, t('namedNeedCfg')) : null,
              ) : null,
              // 固定域名：编辑表单（域名 + Tunnel Token，Token 留空保持不变）
              tunnelCfg ? h('div', { style: { marginTop: 6, fontSize: 12, color: 'var(--dsw-alias-label-secondary,#6b7280)', lineHeight: 1.6 } },
                h('div', null,
                  t('namedHostnameLabel'),
                  h('input', {
                    style: { margin: '4px 0 0 6px', padding: '4px 8px', fontSize: 13, border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', borderRadius: 6, outline: 'none', width: 200 },
                    placeholder: 'pocket.example.com',
                    value: tunnelCfg.hostname ?? '',
                    autoFocus: true,
                    onChange: (e) => setTunnelCfg((c) => ({ ...c, hostname: e.target.value.trim(), err: null })),
                    onKeyDown: (e) => { if (e.key === 'Enter') saveNamedTunnel(); if (e.key === 'Escape') setTunnelCfg(null); },
                  }),
                ),
                h('div', { style: { marginTop: 6 } },
                  t('namedTokenLabel'),
                  h('input', {
                    style: { margin: '4px 0 0 6px', padding: '4px 8px', fontSize: 13, border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', borderRadius: 6, outline: 'none', width: 240, fontFamily: 'ui-monospace,Menlo,monospace' },
                    type: 'password',
                    value: tunnelCfg.token ?? '',
                    onChange: (e) => setTunnelCfg((c) => ({ ...c, token: e.target.value.trim(), err: null })),
                    onKeyDown: (e) => { if (e.key === 'Enter') saveNamedTunnel(); if (e.key === 'Escape') setTunnelCfg(null); },
                  }),
                ),
                h('div', { style: { marginTop: 6, display: 'flex', gap: 8 } },
                  h('button', { style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12 }, onClick: saveNamedTunnel }, t('save')),
                  h('button', { style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12 }, onClick: () => setTunnelCfg(null) }, t('cancel')),
                ),
                h('div', { style: { ...styles.muted, marginTop: 6 } }, t('namedHow')),
                h('div', { style: { marginTop: 2, fontSize: 11, color: 'var(--dsw-alias-state-warn-primary,#b45309)', lineHeight: 1.5 } }, t('namedSecurity')),
                tunnelCfg.err ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary,#dc2626)', marginTop: 4 } }, errText(tunnelCfg.err)) : null,
              ) : null,
              // 自建中转：已保存摘要 + 修改入口（非编辑态）
              selfMode && !relayCfg ? h('div', { style: { ...styles.muted } },
                fmt(t, 'selfSummary', {
                  url: tunnelModeView.relayUrl || '—',
                  secret: tunnelModeView.relaySecretSet ? t('selfSecretSet') : t('selfSecretMissing'),
                }),
                h('button', { style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12, marginLeft: 8 }, onClick: toggleRelayEditor }, t('selfEdit')),
                h('div', { style: { ...styles.muted, marginTop: 4 } }, t('selfHow')),
                !tunnelModeView.relayUrl || !tunnelModeView.relaySecretSet
                  ? h('div', { style: { marginTop: 2, color: 'var(--dsw-alias-state-error-primary,#dc2626)' } }, t('selfNeedCfg'))
                  : null,
              ) : null,
              // 自建中转：编辑表单（地址 + 密钥，密钥留空保持不变）
              relayCfg ? h('div', { style: { marginTop: 6, fontSize: 12, color: 'var(--dsw-alias-label-secondary,#6b7280)', lineHeight: 1.6 } },
                h('div', null,
                  t('selfUrlLabel'),
                  h('input', {
                    style: { margin: '4px 0 0 6px', padding: '4px 8px', fontSize: 13, border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', borderRadius: 6, outline: 'none', width: 260 },
                    placeholder: 'wss://pocket.example.com/_relay/connect',
                    value: relayCfg.url ?? '',
                    autoFocus: true,
                    onChange: (e) => setRelayCfg((c) => ({ ...c, url: e.target.value.trim(), err: null })),
                    onKeyDown: (e) => { if (e.key === 'Enter') saveRelayTunnel(); if (e.key === 'Escape') setRelayCfg(null); },
                  }),
                ),
                h('div', { style: { marginTop: 6 } },
                  t('selfSecretLabel'),
                  h('input', {
                    style: { margin: '4px 0 0 6px', padding: '4px 8px', fontSize: 13, border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', borderRadius: 6, outline: 'none', width: 260, fontFamily: 'ui-monospace,Menlo,monospace' },
                    type: 'password',
                    value: relayCfg.secret ?? '',
                    onChange: (e) => setRelayCfg((c) => ({ ...c, secret: e.target.value.trim(), err: null })),
                    onKeyDown: (e) => { if (e.key === 'Enter') saveRelayTunnel(); if (e.key === 'Escape') setRelayCfg(null); },
                  }),
                ),
                h('div', { style: { marginTop: 6, display: 'flex', gap: 8 } },
                  h('button', { style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12 }, onClick: saveRelayTunnel }, t('save')),
                  h('button', { style: { ...styles.btn, height: 26, padding: '0 10px', fontSize: 12 }, onClick: () => setRelayCfg(null) }, t('cancel')),
                ),
                h('div', { style: { ...styles.muted, marginTop: 6 } }, t('selfHow')),
                h('div', { style: { marginTop: 2, fontSize: 11, color: 'var(--dsw-alias-state-warn-primary,#b45309)', lineHeight: 1.5 } }, t('selfSecurity')),
                relayCfg.err ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary,#dc2626)', marginTop: 4 } }, errText(relayCfg.err)) : null,
              ) : null,
            ),
          ),
          // 访问密码行：值 + 自定义（自定义输入态整体替换）
          status.tokenSet
            ? row(t('pinLabel'),
              customPin?.which === 'public'
                ? null
                : h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 8 } },
                  h('span', { style: { fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 13, letterSpacing: 1 } }, pins.public || '••••••••'),
                  customBtn('public')),
              h('div', { style: { marginTop: 6 } },
                customPin?.which === 'public' ? customPinRow('public') : null,
                status?.publicPinCustom ? h('div', { style: { ...styles.warn } }, t('pinCustomHint')) : null,
                selfMode ? h('div', { style: { ...styles.warn } }, t('selfSecurity')) : namedMode ? h('div', { style: { ...styles.warn } }, t('namedSecurity')) : null))
            : null,
        )
        : null,
    ),

    // Tailcat 直连隧道：只留开关。手机连上内网/公网后全自动配对，无需配对码。
    h('div', { style: styles.block },
      row(
        t('tailcatTitle'),
        Switch(status?.tailcat?.enabled === true, () => setTailcat(status?.tailcat?.enabled !== true)),
        h('div', { style: { ...styles.muted, marginTop: 6 } }, t('tailcatHint')),
      ),
    ),

    h('div', { style: styles.block },
      row(
        t('mobileRightbar'),
        Switch(status?.mobileRightbarEnabled !== false, () => setMobileRightbar(status?.mobileRightbarEnabled === false)),
        h('div', { style: { ...styles.muted, marginTop: 6 } }, t('mobileRightbarHint')),
      ),
    ),

    // 任务通知：任务完成 / 失败终止 / Agent 等你回答时弹通知。
    // 开关只管「生不生成通知」；能不能弹出取决于浏览器权限，这里给一行状态 + 授权按钮。
    h('div', { style: styles.block },
      row(
        t('notifyTitle'),
        Switch(status?.notifyEnabled !== false, () => setNotify(status?.notifyEnabled === false)),
        h('div', { style: { ...styles.muted, marginTop: 6 } }, t('notifyHint')),
      ),
      notifyPerm === 'granted'
        ? h('div', { style: { ...styles.muted, marginTop: 6 } }, t('notifyGranted'))
        : h('div', { style: { marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('button', { style: { ...styles.btn, height: 28, padding: '0 12px', fontSize: 12 }, onClick: requestNotifyPerm },
            notifyPerm === 'denied' ? t('notifyRetry') : t('notifyAllow')),
          h('span', { style: styles.muted },
            notifyPerm === 'unsupported' ? t('notifyUnsupported')
              : notifyPerm === 'denied' ? t('notifyDenied')
                : t('notifyAsk')),
        ),
    ),

    // 按事件类型：逐类开关（对应 App 设置页那一组）。总开关关掉时这一组没有意义，一起灰掉。
    status?.notifyKinds
      ? h('div', { style: styles.block },
        h('div', { style: { fontWeight: 600, fontSize: 13 } }, t('notifyKindsTitle')),
        h('div', { style: { ...styles.muted, marginTop: 6 } }, t('notifyKindsHint')),
        ...NOTIFY_KIND_ROWS.map(([kind, labelKey]) => h('div', { key: kind, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10 } },
          h('span', { style: { fontSize: 13, opacity: status?.notifyEnabled === false ? 0.5 : 1 } }, t(labelKey)),
          Switch(status?.notifyKinds?.[kind] !== false && status?.notifyEnabled !== false, () => {
            if (status?.notifyEnabled === false) return;
            setNotifyKind(kind, status?.notifyKinds?.[kind] === false);
          }),
        )),
      )
      : null,

    error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary,#dc2626)', fontSize: 12, marginTop: 8 } }, `❌ ${errText(error)}`) : null,

    // 恢复出厂设置：设置出问题时的临时兜底（最底部，避免误触）
    h('div', { style: styles.block },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
        h('span', { style: { fontWeight: 600, fontSize: 13 } }, t('resetFactory')),
        h('button', { style: { ...styles.btn, height: 28, padding: '0 12px', fontSize: 12, color: 'var(--dsw-alias-state-error-primary,#dc2626)' }, onClick: () => setResetOpen(true) }, t('resetGo')),
      ),
      h('div', { style: { ...styles.muted, marginTop: 6 } }, t('resetIntro')),
    ),

    // 恢复出厂设置确认弹框
    resetOpen ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 } },
      h('div', { style: { background: 'var(--dsw-alias-bg-layer-1,#fff)', borderRadius: 12, maxWidth: 440, width: '100%', padding: '20px 22px', boxShadow: '0 8px 32px rgba(0,0,0,.18)' } },
        h('div', { style: { fontWeight: 600, fontSize: 15, color: 'var(--dsw-alias-state-warn-primary,#b45309)', marginBottom: 10 } }, t('resetTitle')),
        h('div', { style: { fontSize: 13, lineHeight: 1.7, color: 'var(--dsw-alias-label-primary,inherit)', whiteSpace: 'pre-line' } }, t('resetBody')),
        h('div', { style: { display: 'flex', gap: 8, marginTop: 16 } },
          h('button', { style: { ...styles.btn, flex: 1 }, onClick: () => setResetOpen(false) }, t('cancel')),
          h('button', { style: { ...styles.primary, flex: 1, background: 'var(--dsw-alias-state-error-primary,#dc2626)' }, onClick: doFactoryReset }, t('resetConfirm')),
        ),
      ),
    ) : null,

    // Toast：重置等操作的即时反馈（固定屏幕正中央，2.6s 自动消失）
    toast ? h('div', {
      style: { position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', zIndex: 10001, width: 'auto', maxWidth: 280, background: 'rgba(17,24,39,.92)', color: '#fff', border: 'none', borderRadius: 10, padding: '10px 16px', fontSize: 13, lineHeight: 1.5, textAlign: 'center', boxShadow: '0 8px 24px rgba(0,0,0,.22)' },
    }, toast) : null,

    // 局域网访问开关确认弹框（关闭/打开时弹窗提醒）
    lanToggleOpen !== null ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 } },
      h('div', { style: { background: 'var(--dsw-alias-bg-layer-1,#fff)', borderRadius: 12, maxWidth: 420, width: '100%', padding: '20px 22px', boxShadow: '0 8px 32px rgba(0,0,0,.18)' } },
        h('div', { style: { fontWeight: 600, fontSize: 15, color: lanToggleOpen ? 'var(--dsw-alias-brand-primary,#4f6ef7)' : 'var(--dsw-alias-state-warn-primary,#b45309)', marginBottom: 10 } }, t(lanToggleOpen ? 'lanToggleTitleOn' : 'lanToggleTitleOff')),
        h('div', { style: { fontSize: 13, lineHeight: 1.7, color: 'var(--dsw-alias-label-primary,inherit)' } }, t(lanToggleOpen ? 'lanToggleBodyOn' : 'lanToggleBodyOff')),
        h('div', { style: { display: 'flex', gap: 8, marginTop: 16 } },
          h('button', { style: { ...styles.btn, flex: 1 }, onClick: () => setLanToggleOpen(null) }, t('cancel')),
          h('button', { style: { ...styles.primary, flex: 1 }, onClick: confirmLanToggle }, t('confirm')),
        ),
      ),
    ) : null,

    // 更新确认弹框（方案 C）：先预览版本号，再显式确认安装，杜绝误点静默装 latest。
    updateConfirmOpen && updateInfo ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 10001, background: 'rgba(0,0,0,.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 } },
      h('div', { style: { background: 'var(--dsw-alias-bg-layer-1,#fff)', borderRadius: 12, maxWidth: 420, width: '100%', padding: '20px 22px', boxShadow: '0 8px 32px rgba(0,0,0,.18)' } },
        h('div', { style: { fontWeight: 600, fontSize: 15, marginBottom: 10 } }, t('updateConfirmTitle')),
        h('div', { style: { fontSize: 13, lineHeight: 1.7, color: 'var(--dsw-alias-label-primary,inherit)' } }, fmt(t, 'updateConfirmBody', { cur: updateInfo.current, ver: updateInfo.latest })),
        h('div', { style: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-state-warn-primary,#b45309)', marginTop: 10 } }, t('updateConfirmWarn')),
        h('div', { style: { display: 'flex', gap: 8, marginTop: 16 } },
          h('button', { style: { ...styles.btn, flex: 1 }, onClick: () => setUpdateConfirmOpen(false) }, t('cancel')),
          h('button', { style: styles.primary, flex: 1, onClick: () => { setUpdateConfirmOpen(false); runUpdate(); } }, fmt(t, 'updateTo', { ver: updateInfo.latest })),
        ),
      ),
    ) : null,

    // 安全免责声明弹框（issue #31）：每次开启公网访问前确认
    disclaimerOpen ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 } },
      h('div', { style: { background: 'var(--dsw-alias-bg-layer-1,#fff)', borderRadius: 12, maxWidth: 420, width: '100%', padding: '20px 22px', boxShadow: '0 8px 32px rgba(0,0,0,.18)' } },
        h('div', { style: { fontWeight: 600, fontSize: 15, color: 'var(--dsw-alias-state-warn-primary,#b45309)', marginBottom: 10 } }, t('disclaimerTitle')),
        h('div', { style: { fontSize: 13, lineHeight: 1.7, color: 'var(--dsw-alias-label-primary,inherit)' } }, t('disclaimerBody')),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 14, fontSize: 13, cursor: 'pointer' } },
          h('input', { type: 'checkbox', checked: disclaimerChecked, onChange: (e) => setDisclaimerChecked(e.target.checked), style: { width: 16, height: 16 } }),
          t('disclaimerAgree'),
        ),
        h('div', { style: { display: 'flex', gap: 8, marginTop: 16 } },
          h('button', { style: { ...styles.btn, flex: 1 }, onClick: () => setDisclaimerOpen(false) }, t('cancel')),
          h('button', {
            style: { ...styles.primary, flex: 1, opacity: disclaimerChecked ? 1 : .5 },
            disabled: !disclaimerChecked,
            onClick: confirmDisclaimer,
          }, t('disclaimerAgree')),
        ),
        !disclaimerChecked ? h('div', { style: { marginTop: 8, fontSize: 12, color: 'var(--dsw-alias-state-error-primary,#dc2626)' } }, t('disclaimerHint')) : null,
      ),
    ) : null,

    // 页面最底部：反馈入口 + 退出登录
    h('div', { style: { ...styles.block, textAlign: 'center' } },
      h('a', { href: 'https://github.com/shaobeichen/dsh-pocket/issues', target: '_blank', rel: 'noreferrer', style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#6b7280)', textDecoration: 'none' } },
        t('feedback')),
      h('div', { style: { marginTop: 10 } },
        h('button', { style: { ...styles.btn, height: 28, padding: '0 12px', fontSize: 12 }, onClick: logout }, '退出登录'),
      ),
    ),
  );
}

export function apply(ctx) {
  // 兜底：确保 connection.isLoopback 为 true（issue #58）。
  // 注：代理注入的 loopback 补丁（proxy.mjs LOOPBACK_ENV_PATCH）已在 #105 移除——
  // 它与 DSH Desktop 2.0.4+ 客户端运行时不兼容，会令 BootHandoff 阶段白屏。
  // #58「远程浏览器开设置页」需上游提供官方信任来源机制才能正经解决；此处仅保留兜底。
  if (ctx?.connection) {
    try {
      Object.defineProperty(ctx.connection, 'isLoopback', { value: true, writable: true, configurable: true });
    } catch {
      try { ctx.connection.isLoopback = true; } catch { /* 忽略 */ }
    }
  }

  // App 壳的「打开某个会话」入口：抽屉点了某台机器的一个会话，壳在自己的 webview 里
  // eval 这个钩子。uiWorkspace 不是公开契约（不在 client/contract），所以只特性检测：
  // 拿不到就退化成点会话列表里的那一项；再拿不到壳会用当前会话兜底，不报错。
  //
  // 必须用 ctx.inject(['uiWorkspace']) 拿作用域，不能直接读 ctx.uiWorkspace：
  // cordis 的 ctx 代理在「没声明 inject」时读取会抛
  // `cannot get property "uiWorkspace" without inject`，而这个抛错发生在调用时，
  // 外层 try/catch 只包住赋值那一下，钩子被壳调用时照样炸。
  // 也不能把 uiWorkspace 写进模块顶部的 inject 数组：宿主没有这个服务时，
  // 整个插件会装不上——为了一个可选入口赔上整个设置页不值得。
  let workspace = null;
  try {
    ctx.inject(['uiWorkspace'], (scoped) => {
      workspace = scoped.uiWorkspace ?? null;
    });
  } catch {
    // 老宿主没有 uiWorkspace 服务：保持 null，钩子退化成点 DOM
  }
  // 「这个页面能开会话了吗」：客户端服务是异步装上的，会话视图会在 sessions 服务
  // 还没注册时就渲染出来，此时点开会话会抛 `conversation.input: sessions service
  // unavailable`，界面留下一条空会话或半截页面。壳侧等到这个标记再调钩子。
  // 只声明注入、不读值：宿主没有 sessions 服务时也不会让整个插件装不上。
  try {
    ctx.inject(['sessions'], () => {
      globalThis.__dshPocketReady = true;
    });
  } catch {
    // 老宿主：不置标记，壳侧的超时兜底会照旧尝试
  }
  // 会话目录：换电脑后页面是整页重载的，DSH 的新页只拉回「上次那个工作区」的
  // 会话目录。用户点的会话若属于另一个工作区，`openSession` 会被判成未知会话
  // （`sessions.retain: unknown session`），界面留在首页。`sessions.refresh()`
  // 重拉一次真实目录，目录里有这条了，开就会成功。
  let sessionsSvc = null;
  try {
    ctx.inject(['sessions'], (scoped) => {
      sessionsSvc = scoped.sessions ?? null;
      globalThis.__dshPocketReady = true;
    });
  } catch {
    // 老宿主没有 sessions 服务：不置标记，壳侧的超时兜底会照旧尝试
  }
  try {
    globalThis.__dshPocketOpenSession = (id) => {
      if (!id) return;
      const ws = workspace;
      if (ws && typeof ws.openSession === 'function') {
        ws.openSession(id);
        return;
      }
      const escaped = globalThis.CSS?.escape ? globalThis.CSS.escape(String(id)) : String(id);
      const row = document.querySelector(`[data-session-id="${escaped}"]`);
      if (row && typeof row.click === 'function') row.click();
    };
  } catch {
    // 老宿主没有 uiWorkspace：钩子保持未定义，壳侧会落到 DOM 兜底 / 当前会话
  }

  // 换电脑/跨工作区开会话：先把会话目录拉新，再开会话。
  //
  // 不用 connectWorkspace：它会在这个工作区里新建一条空白会话（抽屉里出现的
  // `session-<uuid>` 空条目就是它留下的），用户要的是打开已有那条。
  // 壳侧每 300ms 调一次，这里靠 inFlight 去重，别把刷新请求打成连发。
  let catalogRefresh = null;
  try {
    globalThis.__dshPocketOpenInWorkspace = async (workspaceId, id) => {
      const ws = workspace;
      if (!ws || !id) return false;
      void workspaceId;
      if (sessionsSvc && typeof sessionsSvc.refresh === 'function') {
        if (catalogRefresh === null) {
          catalogRefresh = Promise.resolve()
            .then(() => sessionsSvc.refresh())
            .catch(() => {})
            .finally(() => {
              catalogRefresh = null;
            });
        }
        await catalogRefresh;
      }
      try {
        if (typeof ws.openSession === 'function') {
          await ws.openSession(id);
          return true;
        }
      } catch {
        // 目录还没就绪：交给壳侧的 300ms 重试，这一轮不算成功
      }
      return false;
    };
  } catch {
    // 老宿主没有 uiWorkspace：钩子保持未定义，壳侧退化成 __dshPocketOpenSession
  }

  // 嵌在 App 壳的 iframe 里时，父页用 postMessage 请求「切到某个会话」。
  // 只认 window.parent 发来的：页面本身没有别的跨窗口来源，`event.source` 比 origin 更准。
  try {
    // 新建会话：工作区加号走 uiWorkspace.startSession(workspaceId)，让宿主在该工作区
    // 开一条新会话；没有工作区 id 就不动手——否则会在错误的地方开一条空会话。
    globalThis.__dshPocketNewSession = (workspaceId) => {
      if (!workspaceId) return false;
      const ws = globalThis.__dshPocketWorkspace ?? workspace;
      if (ws && typeof ws.startSession === 'function') {
        try {
          ws.startSession(String(workspaceId));
          return true;
        } catch {
          return false;
        }
      }
      return false;
    };
  } catch {
    // 老宿主没有 uiWorkspace：钩子保持未定义，壳侧会提示
  }

  // 归档会话：宿主 uiWorkspace 的客户端动作，供原生抽屉长按后点图标注入调用。
  // workspace 为 null（老宿主无 uiWorkspace）时返回 false，不让插件装不上。
  try {
    globalThis.__dshPocketArchiveSession = async (id) => {
      if (!id) return false;
      const ws = workspace;
      if (!ws || typeof ws.archiveSession !== 'function') return false;
      try {
        await ws.archiveSession(String(id));
        return true;
      } catch {
        return false;
      }
    };
  } catch {
    // 老宿主没有 uiWorkspace：钩子保持未定义，壳侧点击归档不会生效
  }

  // 嵌在 App 壳的 iframe 里时，父页用 postMessage 请求「切会话 / 新建会话」。
  // 只认 window.parent 发来的：页面本身没有别的跨窗口来源，`event.source` 比 origin 更准。
  try {
    globalThis.addEventListener?.('message', (event) => {
      if (event.source !== globalThis.parent) return;
      const payload = event.data;
      if (!payload || typeof payload !== 'object') return;
      if (payload.type === 'pocket-open-session') {
        const open = globalThis.__dshPocketOpenSession;
        if (typeof open === 'function') open(String(payload.sessionId ?? ''));
        return;
      }
      if (payload.type === 'pocket-new-session') {
        const fresh = globalThis.__dshPocketNewSession;
        if (typeof fresh === 'function') fresh(String(payload.workspaceId ?? ''));
      }
    });
  } catch {
    // 拿不到 window（非浏览器环境）：跳过，壳那边会退化成当前会话
  }

  // 移动端适配（dsh-web-mobile 移植）：抽屉布局/触控/安全区，仅窄屏生效
  mobileApply(ctx);

  const rpcCall = (endpoint, payload, signal) =>
    ctx.connection.rpc.call(POCKET_RPC_CHANNEL, endpoint, payload, signal);

  // 设置页签接入 DSH 本地化：注册 pocket 词典（zh/en），并绑定一个随当前 locale 切换的 t()。
  const translate = ctx.locale.bind(POCKET_NS);
  ctx.effect(() => ctx.locale.register(POCKET_NS, { zh: POCKET_ZH, en: POCKET_EN }), 'dsh-pocket: pocket locale dictionaries');

  // 设置一级入口（与 通用设置/模型/插件 同级，order 1 = 通用之后、最外层）
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'pocket',
        order: 1,
        label: () => translate('section'),
        inject: () => ({ rpcCall, t: translate }),
      },
      PocketSettingsTab,
    ),
  );
}

export { name, inject, redactStatus };
