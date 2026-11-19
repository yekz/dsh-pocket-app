// MuMu 调试工具：把原来仓库外的 mumu.cmd 逻辑搬进 tools/mumu.mjs。
// 命令拼装是纯函数，测试直接断言 argv；真正的 adb 调用集中在执行层。
// 一键诊断包（diag）、一键拉取（plog）、广播封装（hook）是本轮新增的三个能力。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BROADCAST_ACTIONS,
  DEFAULT_DEVICE,
  DEFAULT_PKG,
  APP_DATA_DIR,
  FILES_DIR,
  diagStamp,
  diagCommands,
  plogCommands,
  hookCommands,
  buildCommand,
  parseArgs,
} from '../tools/mumu.mjs';

test('设备与路径常量与 mumu.cmd / 文档一致', () => {
  assert.equal(DEFAULT_DEVICE, '127.0.0.1:16384');
  assert.equal(DEFAULT_PKG, 'com.yekz.dshpocket');
  assert.equal(APP_DATA_DIR, '/data/data/com.yekz.dshpocket');
  assert.equal(FILES_DIR, '/data/data/com.yekz.dshpocket/files');
});

test('五个广播 action 常量取值正确', () => {
  assert.equal(BROADCAST_ACTIONS.navstate, 'com.yekz.dshpocket.NAVSTATE');
  assert.equal(BROADCAST_ACTIONS.open, 'com.yekz.dshpocket.OPEN');
  assert.equal(BROADCAST_ACTIONS.uistate, 'com.yekz.dshpocket.UISTATE');
  assert.equal(BROADCAST_ACTIONS.crashtest, 'com.yekz.dshpocket.CRASHTEST');
  assert.equal(BROADCAST_ACTIONS.crashpage, 'com.yekz.dshpocket.CRASHPAGE');
});

test('diagStamp 生成带日期和时分秒的目录名', () => {
  const d = new Date(2026, 10, 19, 21, 5, 3);
  assert.equal(diagStamp(d), 'diag-20261119-210503');
});

test('diag 先刷新 navstate/uistate，再拉四份现场，最后写包信息', () => {
  const steps = diagCommands({ outDir: 'snap' });
  const flat = steps.filter((s) => s.argv).map((s) => s.argv.join(' ')).join('\n');
  assert.match(flat, /broadcast -a com\.yekz\.dshpocket\.NAVSTATE/);
  assert.match(flat, /broadcast -a com\.yekz\.dshpocket\.UISTATE/);
  assert.match(flat, new RegExp(`pull ${APP_DATA_DIR}/pocket-log\\.txt snap[\\\\/]pocket-log\\.txt`));
  assert.match(flat, new RegExp(`pull ${FILES_DIR}/crash\\.txt snap[\\\\/]crash\\.txt`));
  assert.match(flat, new RegExp(`pull ${FILES_DIR}/navstate\\.json snap[\\\\/]navstate\\.json`));
  assert.match(flat, new RegExp(`pull ${FILES_DIR}/uistate\\.json snap[\\\\/]uistate\\.json`));
  assert.ok(flat.indexOf('NAVSTATE') < flat.indexOf('pull'), '先让设备落盘再 pull，否则拿到旧文件');
  assert.ok(steps.some((s) => s.out && /package\.txt$/.test(s.out)), '版本信息要落进包里');
});

test('diag 在 pull 前确保输出目录存在，否则 adb pull 会失败', () => {
  const outDir = 'E:\\some\\new\\snap';
  const steps = diagCommands({ outDir });
  const ensureIdx = steps.findIndex((s) => s.ensureDir === outDir);
  const firstPullIdx = steps.findIndex((s) => s.argv && s.argv.includes('pull'));
  assert.ok(ensureIdx >= 0, 'diag 要带 ensureDir 步骤，adb pull 不会自动建目录');
  assert.ok(ensureIdx < firstPullIdx, '建目录必须在 pull 之前');
});

test('diag 四份现场标记为可选，单个缺失不中断整包', () => {
  const steps = diagCommands({ outDir: 'snap' });
  const pulls = steps.filter((s) => s.argv && s.argv.includes('pull'));
  assert.equal(pulls.length, 4);
  for (const pull of pulls) {
    assert.equal(pull.optional, true, '诊断包是尽力收集，可选文件缺失不应打红字中断');
  }
});

test('plog 只 cat 诊断日志与崩溃记录两份', () => {
  const steps = plogCommands();
  assert.equal(steps.length, 2);
  assert.match(steps[0].argv.join(' '), new RegExp(`cat ${APP_DATA_DIR}/pocket-log\\.txt`));
  assert.match(steps[1].argv.join(' '), new RegExp(`cat ${FILES_DIR}/crash\\.txt`));
});

test('hook 五个 action 都解析成广播命令，未知返回 null', () => {
  for (const key of Object.keys(BROADCAST_ACTIONS)) {
    const argv = hookCommands(key);
    assert.ok(argv.includes('broadcast'), `${key} 要是广播命令`);
    assert.ok(argv.includes(BROADCAST_ACTIONS[key]), `${key} 要带对应 action`);
  }
  assert.equal(hookCommands('nope'), null);
});

test('buildCommand restart = force-stop + am start', () => {
  const steps = buildCommand('restart', []);
  assert.equal(steps.length, 2);
  assert.match(steps[0].argv.join(' '), /force-stop com\.yekz\.dshpocket/);
  assert.match(steps[1].argv.join(' '), /am start/);
});

test('buildCommand install 默认装 release 包，可覆盖', () => {
  const def = buildCommand('install', []).find((s) => s.argv.includes('install'));
  assert.match(def.argv.join(' '), /install -r/);
  const custom = buildCommand('install', ['C:\\a.apk']).find((s) => s.argv.includes('install'));
  assert.ok(custom.argv.includes('C:\\a.apk'));
});

test('buildCommand log 把 -s TAG 之类的过滤参数透传给 logcat', () => {
  const steps = buildCommand('log', ['-s', 'DshPocket']);
  assert.match(steps[0].argv.join(' '), /logcat -d -v time -s DshPocket/);
});

test('buildCommand shot 把截图写成文件而不是文本', () => {
  const steps = buildCommand('shot', ['out.png']);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].binary, true);
  assert.equal(steps[0].out, 'out.png');
});

test('parseArgs 拆出命令和其余参数', () => {
  assert.deepEqual(parseArgs(['diag']), { cmd: 'diag', rest: [] });
  assert.deepEqual(parseArgs(['HOOK', 'crashtest', '-e', 'k', 'v']), {
    cmd: 'hook',
    rest: ['crashtest', '-e', 'k', 'v'],
  });
  assert.deepEqual(parseArgs([]), { cmd: 'help', rest: [] });
});
