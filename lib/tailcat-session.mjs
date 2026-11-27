// 直连隧道（tailcat）会话层：身份存哪、配对窗口怎么开、白名单谁说了算。
//
// 助手进程自己不留任何状态——它每次起来都靠首帧拿到身份。所以「这台电脑是谁」这件事
// 由这里负责：身份串、已配对手机白名单、开关，全部走 settings 落盘。助手重启、插件重装、
// 电脑换网，手机都不需要重新配对。
//
// 三条必须成立（对应实现里的注释）：
//   1. 存的是助手自己的身份（节点私钥 + PSK + 区域），不是我们的
//   2. 配对窗口一次性，每次换临时钥匙；配对成功立刻作废旧码
//   3. 吊销立刻同步给助手（它会整体重启节点），失败就退回原样
import { createHash } from 'node:crypto';
import { createTailcatHost, PAIRING_PORT, TUNNEL_PORT, resolveBinary } from './tailcat-host.mjs';
import { NODEKEY_RE } from './protocol-constants.mjs';
import { TAILCAT_ENABLED_KEY, TAILCAT_STATE_KEY, TAILCAT_ALLOWED_KEY } from './settings.mjs';

/** 配对窗口默认开多久。手机那边扫码到连上有富余，但不能长到能被邻居扫到。 */
export const PAIRING_WINDOW_TIMEOUT_MS = 20_000;

/** 报名轮询预算。必须小于手机侧 8 秒预算，否则手机先超时、电脑还在等。 */
export const ENROLL_TIMEOUT_MS = 6_000;

/** 状态存哪（settings.mjs 的键名是权威）。 */
export const TAILCAT_STATE_KEYS = {
  enabled: TAILCAT_ENABLED_KEY,
  identity: TAILCAT_STATE_KEY,
  allowed: TAILCAT_ALLOWED_KEY,
};

const ENROLL_POLL_MS = 250;
const CLIENT_KEY = NODEKEY_RE;

/**
 * 写盘结果判据。writeTailcatState 失败时返回 null 而不是抛错，
 * 只看「有没有抛」会把没落盘的新值当成成功（回执 ok=true）。
 * undefined 视为未知，兼容不返回值的测试桩，不误报失败。
 */
function writeOk(result) {
  return result !== null && result !== false;
}

/**
 * 造一个会话。
 *
 * options:
 *   readState()          读 settings（返回对象）
 *   writeState(patch)    写 settings
 *   localPort            本机 HTTP 端口
 *   hostName             这台电脑的名字
 *   resolveBinary()      覆盖二进制查找（测试用）
 *   host                 直接给一个现成的助手句柄（测试用）
 *   log                  日志函数
 */
export function createTailcatSession(options) {
  const readState = options.readState;
  const writeState = options.writeState;
  // DSH 宿主传的是 console 风格对象（info/warn/error），测试传函数；两者都要能记日志。
  // 曾因把对象当 log(...) 调用，助手一报 error 就抛 TypeError 打挂整个 host。
  const rawLog = options.log || (() => {});
  const log = typeof rawLog === 'function'
    ? rawLog
    : (...args) => (rawLog.info ?? rawLog.log).call(rawLog, ...args);

  let host = options.host || null;
  let stopped = false;
  let pendingWindow = null; // { resolve, timer }
  let lastError = null;

  function allowedClients() {
    const list = readState()?.[TAILCAT_STATE_KEYS.allowed];
    return Array.isArray(list) ? list.filter((item) => CLIENT_KEY.test(String(item))) : [];
  }

  function enabled() {
    return readState()?.[TAILCAT_STATE_KEYS.enabled] !== false;
  }

  /** 造一个助手句柄。createHost 是测试注入点（可观察首帧白名单、重建次数）。 */
  function spawnHost() {
    const make = options.createHost || createTailcatHost;
    host = make({
      localPort: options.localPort,
      name: options.hostName,
      // 未配对时 tailcatState() 返回空字符串。必须用 || 而非 ?? 归一成 null：
      // 空串传给助手会触发 invalid-state，助手拒绝生成身份，隧道永远起不来。
      state: readState()?.[TAILCAT_STATE_KEYS.identity] || null,
      allowedClients: allowedClients(),
      // 助手崩溃后自己重启会再读一次：身份必须取磁盘现值，不能用首帧那份旧的。
      readLaunchState: () => ({
        state: readState()?.[TAILCAT_STATE_KEYS.identity] || null,
        allowedClients: allowedClients(),
      }),
      onEvent: handleEvent,
    });
    host.start();
    return host;
  }

  /** 起助手。找不到二进制不是错误，是「这条通道没有」。 */
  function ensureHost() {
    if (host || stopped) return host;
    const binary = (options.resolveBinary || resolveBinary)(options);
    if (!binary) {
      lastError = 'helper-missing';
      return null;
    }
    return spawnHost();
  }

  /**
   * 僵尸助手判据：开关开、白名单非空、身份从未落盘、助手没有地址。
   * 身份缺失是关键——它证明助手从没走完 persist，是升级前带空名单启动的残留。
   * 身份已落盘但暂时无地址，是正常启动瞬态（等 ready），绝不能重建，否则死循环。
   */
  function isZombie() {
    if (!enabled() || stopped) return false;
    if (!allowedClients().length) return false;
    if (readState()?.[TAILCAT_STATE_KEYS.identity]) return false;
    return !host?.status?.().address;
  }

  /** 重建助手：关掉旧的，用磁盘白名单全新启动，让它重走 persist→ack→ready。 */
  function healZombie() {
    const active = host;
    host = null;
    active?.close?.();
    const binary = (options.resolveBinary || resolveBinary)(options);
    if (!binary) {
      lastError = 'helper-missing';
      return null;
    }
    return spawnHost();
  }

  function settleWindow(value) {
    if (!pendingWindow) return;
    const { resolve, timer } = pendingWindow;
    pendingWindow = null;
    clearTimeout(timer);
    resolve(value);
  }

  function handleEvent(event) {
    if (stopped) return;
    if (event.event === 'ready') {
      lastError = event.address ? null : lastError;
      return;
    }
    if (event.event === 'pairing') {
      // 助手确认窗口开了，把地址与临时钥匙交给等着的那个调用方。
      settleWindow({
        address: event.address,
        port: PAIRING_PORT,
        key: event.key,
        proof: event.proof,
        expiresAt: event.expiresAt,
      });
      return;
    }
    if (event.event === 'paired') {
      // 手机报到了：记住它，然后立刻作废这张码（一码一机）。
      const list = allowedClients();
      if (!list.includes(event.client)) {
        writeState({ [TAILCAT_STATE_KEYS.allowed]: [...list, event.client] });
      }
      settleWindow(null);
      return;
    }
    if (event.event === 'pairingClosed') {
      settleWindow(null);
      return;
    }
    if (event.event === 'persist') {
      // 助手换了身份（首次启动、或换钥匙）：落盘，并如实回执存住了没有。
      let ok = false;
      try {
        ok = writeOk(writeState({
          [TAILCAT_STATE_KEYS.identity]: event.state,
          [TAILCAT_STATE_KEYS.allowed]: Array.isArray(event.allowedClients) ? event.allowedClients : allowedClients(),
        }));
      } catch (error) {
        ok = false;
        log(`tailcat: 身份落盘失败 ${error.message}`);
      }
      host?.ack(event.id, ok);
      return;
    }
    if (event.event === 'error') {
      lastError = event.code;
      log(`tailcat: 助手报错 ${event.code}`);
      settleWindow(null);
    }
  }

  return {
    start() {
      if (stopped) return;
      if (!enabled()) return;
      // 全新启动时若撞上升级遗留的僵尸助手，直接重建。
      if (isZombie()) {
        log('tailcat: 检测到僵尸助手（白名单有 key 但身份没落盘），重建');
        healZombie();
        return;
      }
      ensureHost();
    },

    /**
     * 落脚代理写入的限速身份：对助手身份串（缺失时用配对公钥列表）取哈希，
     * 附上已配对设备数。身份串是私钥材料，只在这里哈希，不落日志。
     * 设备数让代理按 N 放大共用桶的失败阈值，一台设备的失败不锁死其他设备。
     */
    pairingIdentity() {
      const state = String(readState()?.[TAILCAT_STATE_KEYS.identity] ?? '');
      const keys = allowedClients();
      const seed = state || keys.join(',');
      const hash = createHash('sha256').update(`tailcat-rate-limit:${seed}`).digest('hex').slice(0, 16);
      const count = Math.min(keys.length, 999);
      return `tc1.${hash}.${Math.max(1, count)}`;
    },

    /** 面板每秒轮询。刻意不重探磁盘、不重起进程。 */
    status() {
      const s = host?.status?.() || { available: false, running: false, ready: false, address: '' };
      return {
        available: Boolean(host) || (lastError !== 'helper-missing' && Boolean((options.resolveBinary || resolveBinary)(options))),
        enabled: enabled(),
        running: Boolean(s.running),
        ready: Boolean(s.ready),
        address: s.address || '',
        paired: allowedClients().length,
        error: lastError,
      };
    },

    /** 开一个配对窗口。窗口没开成（助手没起、或助手拒绝）返回 null。 */
    openPairingWindow(ttlMs = PAIRING_WINDOW_TIMEOUT_MS) {
      const active = ensureHost();
      if (!active) return Promise.resolve(null);
      if (pendingWindow) return pendingWindow.promise;
      // 助手超时兜底：窗口正常会在 20 秒内被 pairing/pairingClosed 收掉。
      let resolveWindow;
      const promise = new Promise((resolve) => {
        resolveWindow = resolve;
      });
      const timer = setTimeout(() => settleWindow(null), Math.max(1_000, ttlMs));
      timer.unref?.();
      pendingWindow = { resolve: resolveWindow, timer, promise };
      active.pair(Math.ceil(ttlMs / 1000));
      return promise;
    },

    /**
     * 手机用配对码里的公钥来报到，这里把它加进白名单并回一个隧道地址。
     * 只接受 nodekey: 前缀——别的东西不是公钥。
     */
    async enroll(publicKey) {
      if (!CLIENT_KEY.test(String(publicKey))) return null;
      const list = allowedClients();
      const known = list.includes(publicKey);
      // 已知 key 且助手已经报了地址：直接给，不动助手（避免每次报名都重启节点）。
      const readyAddress = known ? (host?.status?.().address || '') : '';
      if (readyAddress) return { address: readyAddress, port: TUNNEL_PORT };

      const active = ensureHost();
      if (!active) return null;
      const next = known ? list : [...list, publicKey];
      // 没落盘就不给地址：重启后白名单里没这台手机，地址是假的。
      if (!known && !writeOk(writeState({ [TAILCAT_STATE_KEYS.allowed]: next }))) return null;
      // 助手只在首帧拿白名单，写磁盘改不了运行中助手的内存。
      // 这里主动推 setAllowed，让它带新名单重启节点，首次 enroll 才产得出地址。
      // 已知 key 但没地址也推：这正是「助手带空名单启动」卡死的现场。
      active.setAllowed?.(next);

      const timeoutMs = options.enrollTimeoutMs || ENROLL_TIMEOUT_MS;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const address = active.status().address;
        if (address) return { address, port: TUNNEL_PORT };
        await new Promise((resolve) => setTimeout(resolve, ENROLL_POLL_MS));
      }
      // setAllowed 对僵尸助手无效（现场：带空名单启动、从没落身份）。
      // 兜底重建助手，用磁盘白名单全新起节点，再给一个短轮询窗口。
      // 正常助手上面的循环早已返回，不会走到这里，零额外开销。
      if (isZombie()) {
        log('tailcat: enroll 超时且疑似僵尸助手，重建后重试');
        const rebuilt = healZombie();
        if (rebuilt) {
          const retryDeadline = Date.now() + timeoutMs;
          while (Date.now() < retryDeadline) {
            const address = rebuilt.status().address;
            if (address) return { address, port: TUNNEL_PORT };
            await new Promise((resolve) => setTimeout(resolve, ENROLL_POLL_MS));
          }
        }
      }
      return null;
    },

    /** 换白名单。助手会整体重启节点，手机下次连就是新的白名单。 */
    setAllowed(list) {
      const clean = Array.isArray(list) ? list.filter((item) => CLIENT_KEY.test(String(item))) : [];
      const persisted = writeOk(writeState({ [TAILCAT_STATE_KEYS.allowed]: clean }));
      // 吊销即使没落盘也照推：否则被吊销的手机还能用到助手下次重启。
      host?.setAllowed(clean);
      return persisted ? clean : null;
    },

    /** 开关。关掉停进程、留白名单——再打开不用重新配对。 */
    setEnabled(on) {
      const next = on !== false;
      writeState({ [TAILCAT_STATE_KEYS.enabled]: next });
      if (next) {
        ensureHost()?.start();
      } else {
        const active = host;
        host = null;
        active?.close?.();
      }
      return next;
    },

    /** 只有测试用：直接喂一条事件。 */
    _event(event) {
      handleEvent(event);
    },

    async stop() {
      stopped = true;
      settleWindow(null);
      const active = host;
      host = null;
      await active?.close?.();
    },
  };
}
