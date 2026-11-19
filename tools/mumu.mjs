// MuMu 调试工具的可入库实现。
//
// 背景：原来所有逻辑都在仓库外的 E:\android-dev\bin\mumu.cmd 里，git 不管、
// 换台机器就没了，而且一键拿现场要手敲多条 adb。这里把命令拼装做成纯函数，
// 测试直接断言 argv；真正的 adb 调用集中在执行层，mumu.cmd 退化成薄封装。
//
// 设计约束：
//   1. 广播 action 的权威定义在 tools/patch-android-gradle.mjs（MainActivity 常量），
//      本文件的 BROADCAST_ACTIONS 由 test/guards 钉住一致，绝不在这里改字符串；
//   2. diag 先让设备落盘（发广播）再 pull，顺序反了会拿到上一轮的旧文件；
//   3. 不引入依赖，spawnSync 调 adb，截图走 buffer，文本走 utf8。

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** MuMu 设备地址，与 mumu.cmd / docs/android-build-and-debug.md 一致。 */
export const DEFAULT_DEVICE = '127.0.0.1:16384';
/** 应用包名。 */
export const DEFAULT_PKG = 'com.yekz.dshpocket';
/** Android 上 Rust app_data_dir 指向包根目录（pocket-log.txt 在这里）。 */
export const APP_DATA_DIR = `/data/data/${DEFAULT_PKG}`;
/** Kotlin filesDir 指向 files/（crash.txt、navstate.json、uistate.json 在这里）。 */
export const FILES_DIR = `${APP_DATA_DIR}/files`;
/** 可执行 adb 路径，允许本机用 ADB_PATH 覆盖。 */
export const ADB = process.env.ADB_PATH || 'E:\\android-dev\\sdk\\platform-tools\\adb.exe';
/** release / debug 包路径。 */
export const APK_RELEASE = 'E:\\projects\\dsh-pocket\\dist\\dsh-pocket-android-arm64.apk';
export const APK_DEBUG = 'E:\\projects\\dsh-pocket\\dist\\dsh-pocket-android-arm64-debug.apk';

/** 五个可编程验证广播，取值与 patch-android-gradle.mjs 的 ACTION_* 常量一致。 */
export const BROADCAST_ACTIONS = Object.freeze({
  navstate: 'com.yekz.dshpocket.NAVSTATE',
  open: 'com.yekz.dshpocket.OPEN',
  uistate: 'com.yekz.dshpocket.UISTATE',
  crashtest: 'com.yekz.dshpocket.CRASHTEST',
  crashpage: 'com.yekz.dshpocket.CRASHPAGE',
});

/** 生成诊断包目录名：diag-20261119-210503，按本地时间。 */
export function diagStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `diag-${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
}

/** 带 -s device 的 adb 参数。connect 这类建连命令不用它。 */
const A = (...args) => ['-s', DEFAULT_DEVICE, ...args];

/**
 * 一键诊断包：先发广播让设备落盘，再 pull 四份现场，最后带版本信息。
 * @param {{outDir?: string}} opts
 * @returns {Array<{argv: string[], out?: string}>}
 */
export function diagCommands({ outDir = 'diag' } = {}) {
  return [
    { ensureDir: outDir },
    { argv: A('shell', 'am', 'broadcast', '-a', BROADCAST_ACTIONS.navstate) },
    { argv: A('shell', 'am', 'broadcast', '-a', BROADCAST_ACTIONS.uistate) },
    { argv: A('pull', `${APP_DATA_DIR}/pocket-log.txt`, join(outDir, 'pocket-log.txt')), optional: true },
    { argv: A('pull', `${FILES_DIR}/crash.txt`, join(outDir, 'crash.txt')), optional: true },
    { argv: A('pull', `${FILES_DIR}/navstate.json`, join(outDir, 'navstate.json')), optional: true },
    { argv: A('pull', `${FILES_DIR}/uistate.json`, join(outDir, 'uistate.json')), optional: true },
    { argv: A('shell', 'dumpsys', 'package', DEFAULT_PKG), out: join(outDir, 'package.txt') },
  ];
}

/** 一键拉取：只 cat 诊断日志与崩溃记录两份，直接打到终端。 */
export function plogCommands() {
  return [
    { argv: A('shell', 'cat', `${APP_DATA_DIR}/pocket-log.txt`) },
    { argv: A('shell', 'cat', `${FILES_DIR}/crash.txt`) },
  ];
}

/** 把 hook 名解析成广播命令；未知名字返回 null。 */
export function hookCommands(key) {
  const action = BROADCAST_ACTIONS[key];
  if (!action) return null;
  return A('shell', 'am', 'broadcast', '-a', action);
}

/** 拆分命令名与其余参数，命令名统一小写。 */
export function parseArgs(argv) {
  const [raw, ...rest] = argv;
  return { cmd: (raw || 'help').toLowerCase(), rest };
}

/**
 * 把旧 mumu.cmd 的全部子命令拼成统一的步骤数组。
 * 每步 {argv, out?, binary?, capture?}：out 写文件、binary 用 buffer、capture 供后续占位替换。
 */
export function buildCommand(cmd, rest = []) {
  const A0 = A;
  switch (cmd) {
    case 'connect':
      return [
        { argv: ['connect', DEFAULT_DEVICE] },
        { argv: A0('wait-for-device') },
        { argv: ['devices', '-l'] },
      ];
    case 'devices':
      return [{ argv: ['devices', '-l'] }];
    case 'install': {
      const apk = rest[0] || APK_RELEASE;
      return [
        { argv: ['connect', DEFAULT_DEVICE] },
        { argv: A0('install', '-r', apk) },
      ];
    }
    case 'install-debug': {
      const apk = rest[0] || APK_DEBUG;
      return [
        { argv: ['connect', DEFAULT_DEVICE] },
        { argv: A0('uninstall', DEFAULT_PKG) },
        { argv: A0('install', '-r', apk) },
        { argv: A0('shell', 'dumpsys', 'package', DEFAULT_PKG) },
      ];
    }
    case 'proxy': {
      const mode = (rest[0] || '').toLowerCase();
      if (mode === 'off') {
        return [
          { argv: A0('shell', 'settings', 'put', 'global', 'http_proxy', ':0') },
          { argv: A0('shell', 'settings', 'get', 'global', 'http_proxy') },
        ];
      }
      if (mode === 'on') {
        const hp = rest[1];
        return hp
          ? [
              { argv: A0('shell', 'settings', 'put', 'global', 'http_proxy', hp) },
              { argv: A0('shell', 'settings', 'get', 'global', 'http_proxy') },
            ]
          : [{ argv: A0('shell', 'settings', 'get', 'global', 'http_proxy') }];
      }
      return [{ argv: A0('shell', 'settings', 'get', 'global', 'http_proxy') }];
    }
    case 'run':
      return [{ argv: A0('shell', 'am', 'start', '-W', '-n', `${DEFAULT_PKG}/.MainActivity`) }];
    case 'restart':
      return [
        { argv: A0('shell', 'am', 'force-stop', DEFAULT_PKG) },
        { argv: A0('shell', 'am', 'start', '-W', '-n', `${DEFAULT_PKG}/.MainActivity`) },
      ];
    case 'stop':
      return [{ argv: A0('shell', 'am', 'force-stop', DEFAULT_PKG) }];
    case 'pid':
      return [{ argv: A0('shell', 'pidof', DEFAULT_PKG) }];
    case 'devtools':
      return [
        { argv: A0('shell', 'pidof', DEFAULT_PKG), capture: 'pid' },
        { argv: A0('forward', 'tcp:9222', 'localabstract:webview_devtools_remote_{pid}') },
      ];
    case 'reverse': {
      const local = rest[0] || '8080';
      const remote = rest[1] || local;
      return [{ argv: A0('reverse', `tcp:${local}`, `tcp:${remote}`) }];
    }
    case 'log':
      return [{ argv: A0('logcat', '-d', '-v', 'time', ...rest) }];
    case 'tail':
      return [{ argv: A0('logcat', '-v', 'time', ...rest) }];
    case 'crash':
      return [{ argv: A0('logcat', '-d', '-v', 'time', '-b', 'crash', ...rest.slice(0, 3)) }];
    case 'shot':
      return [
        { argv: A0('exec-out', 'screencap', '-p'), binary: true, out: rest[0] || 'mumu-shot.png' },
      ];
    case 'shell':
      return [{ argv: A0('shell', ...rest) }];
    case 'uninstall':
      return [{ argv: A0('uninstall', DEFAULT_PKG) }];
    case 'diag':
      return diagCommands({ outDir: rest[0] || diagStamp() });
    case 'plog':
      return plogCommands();
    case 'hook': {
      const argv = hookCommands(rest[0]);
      return argv ? [{ argv }] : [];
    }
    default:
      return [];
  }
}

/** 执行一步：统一加 adb 可执行路径，支持写文件、二进制、捕获与占位替换。 */
export function execute(step, ctx = {}) {
  // adb pull 不会自动建目标目录，目录不存在时四份现场全部拉取失败。
  if (step.ensureDir) {
    mkdirSync(step.ensureDir, { recursive: true });
    console.log(`ensured: ${step.ensureDir}`);
    return '';
  }
  const argv = step.argv.map((a) =>
    typeof a === 'string' ? a.replace(/\{(\w+)\}/g, (_, k) => (ctx[k] ?? `{${k}}`)) : a,
  );
  if (step.out) mkdirSync(dirname(step.out) || '.', { recursive: true });
  const r = spawnSync(ADB, argv, {
    encoding: step.binary ? 'buffer' : 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) {
    console.error(`[ERROR] adb 启动失败: ${r.error.message}`);
    process.exitCode = 1;
    return '';
  }
  if (step.capture) ctx[step.capture] = String(r.stdout ?? '').trim();
  if (step.out) {
    writeFileSync(step.out, r.stdout ?? '');
    console.log(`saved: ${step.out}`);
  } else if (r.stdout) {
    process.stdout.write(r.stdout);
  }
  if (r.status !== 0 && r.stderr) {
    // 可选文件缺失只提示不中断：诊断包是尽力收集，navstate 这类钩子偶尔不落盘。
    const tag = step.optional ? '[SKIP]' : '[ERROR]';
    const what = step.optional ? String(step.argv[3] || '') : '';
    process.stderr.write(`${tag} ${what}: ${String(r.stderr).trim()}\n`);
  }
  return r.stdout;
}

const HELP = `mumu.cmd / tools/mumu.mjs - MuMu adb helper (device ${DEFAULT_DEVICE})

  mumu connect             connect and wait for device
  mumu devices             list devices
  mumu install [apk]       install release apk
  mumu install-debug [apk] uninstall then install debug apk
  mumu proxy [off|on HOST:PORT] show / clear / set proxy
  mumu run / restart / stop
  mumu pid                 app pid
  mumu devtools            forward 9222 to WebView devtools
  mumu reverse [l] [r]     adb reverse tcp port
  mumu log [-s TAG]        logcat dump (prints and exits)
  mumu tail [-s TAG]       live logcat
  mumu crash               crash buffer dump
  mumu shot [out.png]      screenshot
  mumu shell CMD           run shell command
  mumu uninstall           uninstall app
  mumu diag [dir]          一键诊断包：日志+崩溃+navstate+uistate+版本
  mumu plog                一键打印诊断日志与崩溃记录
  mumu hook NAME           发广播：${Object.keys(BROADCAST_ACTIONS).join(' / ')}
`;

/** CLI 入口。mumu.cmd 退化成 `node tools/mumu.mjs %*` 的薄封装。 */
export function main(argv = process.argv.slice(2)) {
  const { cmd, rest } = parseArgs(argv);
  if (cmd === 'help' || cmd === '-h' || cmd === '--help') {
    process.stdout.write(HELP);
    return;
  }
  if (cmd === 'hook' && !hookCommands(rest[0])) {
    console.error(`[ERROR] 未知 hook: ${rest[0] || '(空)'}\n可选: ${Object.keys(BROADCAST_ACTIONS).join(', ')}`);
    process.exitCode = 1;
    return;
  }
  const steps = buildCommand(cmd, rest);
  if (!steps.length) {
    console.error(`[ERROR] 未知命令: ${cmd}\n`);
    process.stdout.write(HELP);
    process.exitCode = 1;
    return;
  }
  const ctx = {};
  for (const step of steps) execute(step, ctx);
  if (cmd === 'devtools') {
    process.stdout.write('\npage list:  http://localhost:9222/json\n');
  }
}

// 直接运行时才执行 CLI；被测试 import 时不触发。
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href) {
  main();
}
