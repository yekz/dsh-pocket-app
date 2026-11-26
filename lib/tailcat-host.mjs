// 直连隧道（tailcat）电脑端助手进程：找得到就拉起、挂了重拉、退出收掉。
//
// 这个文件只管「进程」：助手在哪、怎么起、stdout 上那几行事件是什么意思。业务判断
// （白名单该是谁、配对窗口什么时候开、状态存到哪）留给 tailcat-session.mjs。
//
// 助手是 Go 编的原生程序，它只监听回环，隧道里也只开一个固定端口。
// 二进制从按平台的 npm 包装出来（`dsh-mobile-tailcat-<平台>`），装不上就没有这条通道，
// 其余功能一点不受影响——这也是不做运行时下载的理由：走的还是包管理器链路，
// 国内镜像、完整性校验、断点重试都是现成的。
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { NODEKEY_RE } from './protocol-constants.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 助手 IPC 版本，跟助手的 protoVersion 一起改。 */
export const IPC_VERSION = 1;

/** 隧道里那个固定端口，与助手的 virtualPort 一致。 */
export const TUNNEL_PORT = 48941;

/** 配对窗口那个端口（手机侧知道它，但只需拨它一次）。 */
export const PAIRING_PORT = 48942;

/** 一行 IPC 的上限，与助手的 lineLimit 一致。 */
export const MAX_LINE = 64 * 1024;

/** 重启退避：起不来时别把机器打满。 */
export const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

/**
 * 事件里允许出现的键，多一个少一个都当脏数据丢掉（stdout 是私有 IPC）。
 * 助手是我们自己拉的进程，但它的输出仍然按不可信输入处理：解析出的对象直接进业务逻辑，
 * 一个多余的键就可能覆盖状态。
 */
const EVENT_KEYS = {
  ready: ['address'],
  pairing: ['address', 'port', 'key', 'proof', 'expiresAt'],
  paired: ['address', 'client'],
  pairingClosed: [],
  persist: ['id', 'state', 'allowedClients'],
  error: ['code'],
};

const ADDRESS = /^tc[\x21-\x7e]{0,4095}$/;
const PRIVATE_KEY = /^privkey:[0-9a-f]{64}$/;
const CLIENT_KEY = NODEKEY_RE;
const PROOF = /^[A-Za-z0-9_-]{43}$/;

/** 这台机器对应哪个平台包。win32-arm64 上游没有发布，如实返回 undefined。 */
export function platformId(platform = process.platform, arch = process.arch) {
  const id = `${platform}-${arch}`;
  return ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64'].includes(id) ? id : undefined;
}

/**
 * 校验并归一化一条助手事件。返回 null 表示这条是脏数据，调用方直接丢。
 *
 * 必填键一个不许少；不允许出现白名单外的键。`error` 的 code 例外：它可能带控制字符、
 * 也可能很长（x509 证书校验失败这类），清掉控制字符并截断后如实交给上层——早先按长度
 * 直接丢弃会让界面永远停在「正在启动」，看不到真正原因。
 */
export function sanitizeEvent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const kind = value.event;
  if (typeof kind !== 'string' || !EVENT_KEYS[kind]) return null;
  const fields = EVENT_KEYS[kind];
  if (fields.some((field) => !(field in value))) return null;
  const extra = Object.keys(value).filter((key) => key !== 'event' && !fields.includes(key));
  if (extra.length > 0) return null;

  if (kind === 'ready') {
    if (typeof value.address !== 'string') return null;
    if (value.address !== '' && !ADDRESS.test(value.address)) return null;
  } else if (kind === 'pairing') {
    if (!ADDRESS.test(String(value.address))) return null;
    if (value.port !== PAIRING_PORT) return null;
    if (!PRIVATE_KEY.test(String(value.key))) return null;
    if (!PROOF.test(String(value.proof))) return null;
    if (!Number.isSafeInteger(value.expiresAt)) return null;
  } else if (kind === 'paired') {
    if (!CLIENT_KEY.test(String(value.client))) return null;
    if (!ADDRESS.test(String(value.address))) return null;
  } else if (kind === 'persist') {
    if (typeof value.id !== 'string' || value.id.length > 32) return null;
    if (!Array.isArray(value.allowedClients)) return null;
  } else if (kind === 'error') {
    if (typeof value.code !== 'string') return null;
    return { event: 'error', code: value.code.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 512) || 'error' };
  }
  return { ...value };
}

/**
 * 找助手二进制：先按平台包解析（npm 装出来的正常形态），找不到就回 null——
 * 调用方据此把这条通道标成「不可用」，不要抛错、不要影响插件启动。
 */
export function resolveBinary(options = {}) {
  const platform = options.platformId || platformId(options.platform, options.arch);
  if (!platform) return null;
  const name = platform === 'win32-x64' ? 'dsh-tailcat-host.exe' : 'dsh-tailcat-host';
  const pkg = `dsh-mobile-tailcat-${platform}`;

  // 1. 平台包（可选依赖装出来的那份）。先按本模块自身所在位置解析（从本文件往上找，
  //    嵌套与 hoisted 布局都命中）——运行时的工作目录跟安装目录不是一回事。
  for (const paths of [undefined, options.paths || [process.cwd()]]) {
    try {
      const manifest = require.resolve(`${pkg}/package.json`, paths ? { paths } : undefined);
      const candidate = path.join(path.dirname(manifest), name);
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* 这一路没有：试下一路 */
    }
  }

  // 2. 指定的路径（开发机、或者部署方自己放好的那一份）。
  const override = process.env.DSH_POCKET_TAILCAT_HELPER || options.binaryPath;
  if (typeof override === 'string' && override && fs.existsSync(override)) return override;

  // 3. 与本仓并列的开发产物（开发与自测用）。
  const dev = path.join(HERE, '..', 'build', 'tailcat-runtime', platform, name);
  if (fs.existsSync(dev)) return dev;
  return null;
}

/**
 * 拉起一个助手进程。
 *
 * options:
 *   localPort        本机 HTTP 端口（隧道里唯一的去处）
 *   name             这台电脑的名字（手机配对时显示）
 *   state            上次存下来的身份（字符串）或 null
 *   allowedClients   已经配过对的手机公钥
 *   onEvent(event)   事件回调，event 已去掉脏数据
 *   resolve          覆盖二进制查找（测试用）
 *   spawn            覆盖进程创建（测试用）
 */
export function createTailcatHost(options) {
  const binary = (options.resolve || resolveBinary)(options);
  const spawn = options.spawn || nodeSpawn;
  let child;
  let buffer = '';
  let closed = false;
  let restarts = 0;
  let backoffIndex = 0;
  let restartTimer;
  let ready = false;
  let address = '';
  // 退避表可注入：测试把等待压到毫秒级，生产沿用 BACKOFF_MS。
  const backoff = Array.isArray(options.backoffMs) && options.backoffMs.length
    ? options.backoffMs
    : BACKOFF_MS;

  const status = () => ({ available: Boolean(binary), running: Boolean(child), ready, address, restarts });

  function write(value) {
    if (!child || !child.stdin || !child.stdin.writable) return;
    child.stdin.write(`${JSON.stringify(value)}\n`);
  }

  function handleLine(line) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return; // 脏行直接丢，从不回显
    }
    const event = sanitizeEvent(parsed);
    if (!event) return;
    if (event.event === 'ready') {
      ready = true;
      address = event.address;
      backoffIndex = 0;
    } else if (event.event === 'paired') {
      address = event.address;
    } else if (event.event === 'error') {
      ready = false;
    }
    options.onEvent(event);
  }

  function scheduleRestart() {
    if (closed || restartTimer) return;
    const delay = backoff[Math.min(backoffIndex, backoff.length - 1)];
    backoffIndex += 1;
    restarts += 1;
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      launch();
    }, delay);
    restartTimer.unref?.();
  }

  function launch() {
    if (closed || !binary) return;
    let proc;
    try {
      proc = spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch {
      scheduleRestart();
      return;
    }
    child = proc;
    buffer = '';
    ready = false;
    // spawn 失败（二进制被删、ENOENT/EACCES）走 error 而不是 exit。空监听会让
    // child 一直指向起不来的进程，status() 谎报 running，也永远不安排重启。
    const onGone = () => {
      if (child !== proc) return; // error 之后往往还跟一个 exit，只处理第一次
      child = undefined;
      ready = false;
      address = '';
      if (!closed) scheduleRestart();
    };
    proc.on('error', onGone);
    proc.stdin?.on('error', () => {});
    proc.stdout?.setEncoding('utf8');
    proc.stdout?.on('data', (chunk) => {
      if (child !== proc) return;
      buffer += chunk;
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        handleLine(line);
      }
      if (buffer.length > MAX_LINE) proc.kill();
    });
    proc.on('exit', onGone);
    // 每次 launch（含崩溃重启）都现读一次身份。首帧的 state 只在进程创建时
    // 算一遍，重启沿用旧值会让助手生成新身份，配过的手机全部掉线。
    const fresh = typeof options.readLaunchState === 'function' ? options.readLaunchState() : null;
    const launchState = fresh && typeof fresh === 'object' ? fresh : {};
    const nextState = 'state' in launchState ? launchState.state : options.state;
    const nextAllowed = Array.isArray(launchState.allowedClients) ? launchState.allowedClients : options.allowedClients;
    write({
      version: IPC_VERSION,
      localPort: options.localPort,
      name: String(options.name || os.hostname()).slice(0, 64),
      state: nextState === undefined ? null : nextState,
      allowedClients: Array.isArray(nextAllowed) ? nextAllowed : [],
    });
  }

  return {
    status,
    start() {
      if (closed || child) return;
      launch();
    },
    /** 开一个配对窗口（助手自己管两分钟过期）。 */
    pair(ttlSeconds) {
      write({ command: 'pair', ttl: ttlSeconds });
    },
    cancelPairing() {
      write({ command: 'cancelPairing' });
    },
    /** 换白名单（吊销手机就走这条）。 */
    setAllowed(allowedClients) {
      write({ command: 'setAllowed', allowedClients: allowedClients || [] });
    },
    /** 回执：state 存住了没有。 */
    ack(id, ok) {
      write({ command: 'ack', id, ok: Boolean(ok) });
    },
    async close() {
      if (closed) return;
      closed = true;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = undefined;
      const proc = child;
      child = undefined;
      if (!proc || proc.exitCode !== null) return;
      // 收起 stdin 就是助手的停止信号；它无视才强杀。
      await new Promise((done) => {
        const timer = setTimeout(() => {
          proc.kill();
          done();
        }, 3_000);
        timer.unref?.();
        proc.once('exit', () => {
          clearTimeout(timer);
          done();
        });
        proc.stdin?.end();
      });
    },
  };
}
