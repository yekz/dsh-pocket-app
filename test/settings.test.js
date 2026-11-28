// 局域网访问密码开关（issue #24）：默认开启、持久化、可关可开
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIN_LENGTH, MAX_LENGTH } from '../lib/generated/contracts.mjs';

// 每个测试用独立 DSH_HOME，互不干扰（settings.mjs 每次调用都读磁盘/环境变量）
async function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'dshp-settings-'));
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    return await fn(home);
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
}

test('局域网访问总开关默认开启（无配置文件）', () => withHome(async () => {
  const { lanEnabled } = await import('../lib/settings.mjs');
  assert.equal(lanEnabled(), true, '默认开启');
}));

test('局域网访问总开关：关闭 → 持久化到 settings.json，重新读取仍为关闭；可再开', () => withHome(async () => {
  const { lanEnabled, setLanEnabled, settingsPath } = await import('../lib/settings.mjs');
  assert.equal(setLanEnabled(false), false, '返回关闭状态');
  assert.equal(lanEnabled(), false, '立即生效（每次读磁盘）');
  const raw = JSON.parse(readFileSync(settingsPath(), 'utf8'));
  assert.equal(raw.lanEnabled, false, 'settings.json 内容正确');
  assert.equal(setLanEnabled(true), true, '重新开启');
  assert.equal(lanEnabled(), true, '开启生效');
}));

test('局域网密码开关默认开启（无配置文件）', () => withHome(async () => {
  const { lanAuthEnabled } = await import('../lib/settings.mjs');
  assert.equal(lanAuthEnabled(), true, '默认开启');
}));

test('关闭 → 持久化到 settings.json，重新读取仍为关闭', () => withHome(async () => {
  const { lanAuthEnabled, setLanAuthEnabled, settingsPath } = await import('../lib/settings.mjs');
  assert.equal(setLanAuthEnabled(false), false, '返回关闭状态');
  assert.equal(lanAuthEnabled(), false, '立即生效（每次读磁盘）');
  const raw = JSON.parse(readFileSync(settingsPath(), 'utf8'));
  assert.equal(raw.lanAuthEnabled, false, 'settings.json 内容正确');
}));

test('再开 → true；settings.json 权限 0600', () => withHome(async () => {
  const { lanAuthEnabled, setLanAuthEnabled, settingsPath } = await import('../lib/settings.mjs');
  setLanAuthEnabled(false);
  assert.equal(setLanAuthEnabled(true), true, '重新开启');
  assert.equal(lanAuthEnabled(), true, '开启生效');
  assert.ok(existsSync(settingsPath()), '配置文件已创建');
  if (process.platform !== 'win32') {
    assert.equal(statSync(settingsPath()).mode & 0o777, 0o600, '权限 0600');
  }
}));

test('手机端右边栏默认开启，可关闭并持久化', () => withHome(async () => {
  const { mobileRightbarEnabled, setMobileRightbarEnabled, settingsPath } = await import('../lib/settings.mjs');
  assert.equal(mobileRightbarEnabled(), true, '默认开启');
  assert.equal(setMobileRightbarEnabled(false), false, '返回关闭状态');
  assert.equal(mobileRightbarEnabled(), false, '关闭后立即生效');
  const raw = JSON.parse(readFileSync(settingsPath(), 'utf8'));
  assert.equal(raw.mobileRightbarEnabled, false, 'settings.json 内容正确');
  assert.equal(setMobileRightbarEnabled(true), true, '可再次开启');
}));

test('任务通知默认开启，可关闭并持久化', () => withHome(async () => {
  const { notifyEnabled, setNotifyEnabled, settingsPath } = await import('../lib/settings.mjs');
  assert.equal(notifyEnabled(), true, '默认开启');
  assert.equal(setNotifyEnabled(false), false, '返回关闭状态');
  assert.equal(notifyEnabled(), false, '关闭后立即生效');
  const raw = JSON.parse(readFileSync(settingsPath(), 'utf8'));
  assert.equal(raw.notifyEnabled, false, 'settings.json 内容正确');
  assert.equal(setNotifyEnabled(true), true, '可再次开启');
}));

test('逐类型通知开关：缺项视为开启，可单独关闭并持久化，未知类型拒绝', () => withHome(async () => {
  const { notifyKinds, setNotifyKind, settingsPath } = await import('../lib/settings.mjs');
  const all = ['ask', 'plan', 'approval', 'done', 'error'];
  assert.deepEqual(notifyKinds(all), { ask: true, plan: true, approval: true, done: true, error: true }, '默认全开');

  assert.equal(setNotifyKind('approval', false, all), false, '返回该类新状态');
  assert.equal(notifyKinds(all).approval, false, '关闭立即生效');
  assert.equal(notifyKinds(all).done, true, '其它类不受影响');
  const raw = JSON.parse(readFileSync(settingsPath(), 'utf8'));
  assert.equal(raw.notifyKinds.approval, false, 'settings.json 内容正确');

  assert.equal(setNotifyKind('nope', false, all), undefined, '未知类型拒绝');
  assert.equal(setNotifyKind('approval', true, all), true, '可再次开启');
}));

test('局域网地址覆盖：默认自动，设置/清除持久化，非法 IPv4 拒绝', () => withHome(async () => {
  const { lanIpOverride, setLanIpOverride, settingsPath } = await import('../lib/settings.mjs');
  assert.equal(lanIpOverride(), '', '默认自动');
  assert.equal(setLanIpOverride('100.119.24.44'), '100.119.24.44', '设置成功');
  assert.equal(lanIpOverride(), '100.119.24.44', '立即生效');
  const raw = JSON.parse(readFileSync(settingsPath(), 'utf8'));
  assert.equal(raw.lanIpOverride, '100.119.24.44', 'settings.json 内容正确');
  assert.throws(() => setLanIpOverride('999.1.1.1'), /IPv4/, '非法地址拒绝');
  assert.equal(setLanIpOverride(''), '', '清除覆盖');
  assert.equal(lanIpOverride(), '', '恢复自动');
}));

test('PIN 自定义标记（issue #33）：默认 false，设置/清除持久化，未知类型 false', () => withHome(async () => {
  const { pinCustom, setPinCustom } = await import('../lib/settings.mjs');
  assert.equal(pinCustom('public'), false, '默认未自定义');
  assert.equal(pinCustom('lan'), false, '默认未自定义');
  assert.equal(pinCustom('other'), false, '未知类型 false');
  setPinCustom('public', true);
  assert.equal(pinCustom('public'), true, '持久化生效');
  setPinCustom('public', false);
  assert.equal(pinCustom('public'), false, '可清除');
  assert.equal(pinCustom('lan'), false, '互不影响');
}));

test('setCustomPin / rotateAccessToken（issue #33）：按契约长度边界的字母数字自定义 + 自定义后公网不轮换；非法输入抛错', () => withHome(async () => {
  const { setCustomPin, rotateAccessToken, getAccessToken } = await import('../lib/index.js');
  const { pinCustom } = await import('../lib/settings.mjs');
  const invalidPinMessage = new RegExp(MIN_LENGTH + '–' + MAX_LENGTH + ' 位英文字母或数字');
  const digitsPin = '8'.repeat(MIN_LENGTH);
  const mixedSeed = 'aB3xY9k2';
  const mixedPin = mixedSeed.repeat(Math.ceil(MIN_LENGTH / mixedSeed.length)).slice(0, MIN_LENGTH);
  const lanPin = '7'.repeat(MIN_LENGTH);
  // 非法输入
  assert.throws(() => setCustomPin('public', 'a'.repeat(MIN_LENGTH - 1)), invalidPinMessage, '少于最小长度拒绝');
  assert.throws(() => setCustomPin('public', 'a'.repeat(MIN_LENGTH - 1) + '$'), invalidPinMessage, '特殊符号拒绝');
  assert.throws(() => setCustomPin('public', 'a'.repeat(MAX_LENGTH + 1)), invalidPinMessage, '超过最大长度拒绝');
  assert.throws(() => setCustomPin('other', digitsPin), /未知/, '未知类型拒绝');
  // 合法自定义：公网（纯数字）
  assert.equal(setCustomPin('public', digitsPin), digitsPin, '公网自定义成功（纯数字）');
  assert.equal(pinCustom('public'), true, '公网标记自定义');
  assert.equal(getAccessToken(), digitsPin, '值已写入');
  // 自定义后 rotateAccessToken 不轮换（值保持）
  assert.equal(rotateAccessToken(), digitsPin, '自定义后开启公网不换新');
  assert.equal(getAccessToken(), digitsPin, '值未被覆盖');
  // 合法自定义：公网（字母 + 数字混合，大小写均可）
  assert.equal(setCustomPin('public', mixedPin), mixedPin, '公网自定义成功（字母数字混合）');
  assert.equal(getAccessToken(), mixedPin, '混合密码已写入');
  const longSeed = 'Ab3';
  const longPin = longSeed.repeat(Math.floor(MAX_LENGTH / longSeed.length)) + 'Z'.repeat(MAX_LENGTH % longSeed.length);
  assert.equal(longPin.length, MAX_LENGTH, '测试密码为契约最大长度');
  assert.equal(setCustomPin('public', longPin), longPin, '最大长度自定义密码成功');
  assert.equal(getAccessToken(), longPin, '最大长度密码已写入');
  // 合法自定义：局域网
  assert.equal(setCustomPin('lan', lanPin), lanPin, '局域网自定义成功');
  assert.equal(pinCustom('lan'), true, '局域网标记自定义');
  // 清除自定义 PIN 回退随机
  const cleared = setCustomPin('public', '');
  assert.equal(pinCustom('public'), false, '清除公网自定义标记');
  assert.match(cleared, /^[a-z2-9]{16}$/, '重置为随机 16 位安全 PIN');
}));

test('旧隧道设置项已删除：不再提供模式/token/域名读写', () => withHome(async () => {
  const settings = await import('../lib/settings.mjs');
  const retiredBinPath = ['cloud', 'flaredPath'].join('');
  for (const key of ['tunnelMode', 'setTunnelMode', 'tunnelToken', 'setTunnelToken', 'tunnelHostname', 'setTunnelHostname', retiredBinPath, 'set' + retiredBinPath[0].toUpperCase() + retiredBinPath.slice(1)]) {
    assert.equal(key in settings, false, '' + key + ' 不应再导出');
  }
}));

// ---------- 恢复出厂设置 ----------

test('恢复出厂设置：清空全部设置 + 重设随机密码（开关回到默认）', () => withHome(async () => {
  const settings = await import('../lib/settings.mjs');
  const { setCustomPin, getAccessToken, resetPocketState } = await import('../lib/index.js');
  // 先把设置搞成非默认：关掉开关、填自建中转、自定义密码
  settings.setLanEnabled(false);
  settings.setLanAuthEnabled(false);
  settings.setMobileRightbarEnabled(true);
  settings.setLanIpOverride('10.0.0.7');
  settings.setRelayUrl('wss://relay.example.test/_relay/connect');
  settings.setRelaySecret('a-long-test-relay-secret-value-with-32-chars');
  const customPublic = setCustomPin('public', 'aB3xY9k2');
  const customLan = setCustomPin('lan', '77775555');
  assert.equal(existsSync(settings.settingsPath()), true, '设置文件已写入');

  const after = resetPocketState();
  assert.notEqual(after.accessToken, customPublic, '公网密码已换新（旧密码作废）');
  assert.notEqual(after.lanToken, customLan, '局域网密码已换新');
  assert.match(after.accessToken, /^[a-z2-9]{16}$/, '新公网密码是 16 位随机');
  assert.match(after.lanToken, /^[a-z2-9]{16}$/, '新局域网密码是 16 位随机');

  // 全部开关回到出厂默认
  assert.equal(settings.lanEnabled(), true, '局域网访问恢复默认开');
  assert.equal(settings.lanAuthEnabled(), true, '访问密码恢复默认开');
  assert.equal(settings.mobileRightbarEnabled(), true, '手机端右边栏恢复默认开');
  assert.equal(settings.lanIpOverride(), '', '局域网地址恢复自动');
  assert.equal(settings.relayUrl(), '', '自建中转地址已清空');
  assert.equal(settings.relaySecret(), '', '注册密钥已清空');
  assert.equal(settings.pinCustom('public'), false, '公网自定义标记已清除');
  assert.equal(settings.pinCustom('lan'), false, '局域网自定义标记已清除');
  assert.equal(getAccessToken(), after.accessToken, '读到的公网密码与返回一致');
}));

test('代理端口（issue #70）：默认 0（用 3081）；持久化、清除', async () => withHome(async () => {
  const { proxyPort, setProxyPort, settingsPath } = await import('../lib/settings.mjs');
  assert.equal(proxyPort(), 0, '无配置 = 0（让 lib/index.js 用 3081）');
  assert.equal(setProxyPort(3082), 3082, '设置后立即返回新值');
  assert.equal(proxyPort(), 3082, '重新读取仍生效');
  const raw = JSON.parse(readFileSync(settingsPath(), 'utf8'));
  assert.equal(raw.proxyPort, 3082, 'settings.json 字段正确');
  // 清除
  assert.equal(setProxyPort(0), 0, '传 0 清除');
  assert.equal(proxyPort(), 0, '清除后回到默认');
  // 非法值容忍
  assert.equal(setProxyPort('garbage'), 0, '字符串非法值清除');
  assert.equal(setProxyPort(70000), 0, '超出 65535 清除');
  assert.equal(setProxyPort(-1), 0, '负数清除');
  assert.equal(setProxyPort(1.5), 0, '小数清除');
  assert.equal(setProxyPort(80), 80, '合法端口生效');
}));

test('旧隧道下载模块已删除：公网只保留自建中转', () => withHome(async () => {
  const settings = await import('../lib/settings.mjs');
  const retiredBinPath = ['cloud', 'flaredPath'].join('');
  assert.equal(retiredBinPath in settings, false, '旧的二进制路径设置项不再导出');
  assert.equal(existsSync(new URL('../lib/tunnel.mjs', import.meta.url)), false, '隧道下载模块不再存在');
}));

// ---------- 自建中转配置（self 模式） ----------

test('自建中转地址：默认空，http(s)→ws(s)，缺路径补 /_relay/connect，非法拒绝', () => withHome(async () => {
  const { relayUrl, setRelayUrl } = await import('../lib/settings.mjs');
  assert.equal(relayUrl(), '', '默认未配置');

  assert.equal(setRelayUrl('wss://pocket.example.com/_relay/connect'), 'wss://pocket.example.com/_relay/connect', 'wss 直接可用');
  assert.equal(relayUrl(), 'wss://pocket.example.com/_relay/connect', '持久化生效');

  assert.equal(setRelayUrl('https://pocket.example.com'), 'wss://pocket.example.com/_relay/connect',
    'https 自动转 wss 并补默认路径（用户只填域名也能用）');
  assert.equal(setRelayUrl('http://localhost:8791'), 'ws://localhost:8791/_relay/connect',
    '本机联调用 http（证书不存在时）允许 localhost');

  assert.throws(() => setRelayUrl('ftp://pocket.example.com'), /只支持 wss|must be ws/, '非 ws(s) 拒绝');
  assert.throws(() => setRelayUrl('https://192.168.1.10'), /公网域名|must be a domain/, 'IP 字面量拒绝（写错内网地址时报清楚）');
  assert.throws(() => setRelayUrl('not a url'), /格式不对|invalid relay url/, '乱填拒绝');
  assert.equal(relayUrl(), 'ws://localhost:8791/_relay/connect', '非法输入不覆盖原值');

  assert.equal(setRelayUrl(''), '', '空字符串清除');
  assert.equal(relayUrl(), '', '清除后回到未配置');
}));

test('自建中转密钥：≥32 字符、不能含空白；删除后读空', () => withHome(async () => {
  const { relaySecret, setRelaySecret, settingsPath } = await import('../lib/settings.mjs');
  assert.equal(relaySecret(), '', '默认未配置');

  const secret = 'k'.repeat(48);
  assert.equal(setRelaySecret(secret), secret, '合法密钥生效');
  assert.equal(relaySecret(), secret, '持久化生效');
  assert.equal(JSON.parse(readFileSync(settingsPath(), 'utf8')).relaySecret, secret, '落盘字段正确');

  assert.throws(() => setRelaySecret('short'), /至少 32|at least 32/, '过短拒绝');
  assert.throws(() => setRelaySecret(`${'k'.repeat(40)} with space`), /至少 32|at least 32/, '含空白拒绝');
  assert.equal(relaySecret(), secret, '非法输入不覆盖原值');

  assert.equal(setRelaySecret(''), '', '空字符串清除');
  assert.equal(relaySecret(), '', '清除后回到未配置');
}));

test('自建中转实例 id：首次自动生成并固定（首次连上后不能变，否则中转侧会当成新设备）', () => withHome(async () => {
  const { relayInstanceId, settingsPath } = await import('../lib/settings.mjs');
  const first = relayInstanceId();
  assert.match(first, /^[0-9a-f]{24}$/, '生成 24 位十六进制');
  assert.equal(relayInstanceId(), first, '同进程内稳定');
  assert.equal(JSON.parse(readFileSync(settingsPath(), 'utf8')).relayInstanceId, first, '写进 settings.json');

  // 换一个"进程"读同一份 settings：必须拿到同一个 id
  const mod = await import(`../lib/settings.mjs?reload=${Date.now()}`);
  assert.equal(mod.relayInstanceId(), first, '重新加载模块后仍是同一个 id');
}));

// ---------- 写入失败语义（安全审计 A6） ----------
// 只读文件让 writeFileSync 失败，磁盘旧值仍可读，用来验证失败后旧设置权威。
function withReadOnlySettings(home, fn) {
  const file = join(home, 'dsh-pocket', 'settings.json');
  chmodSync(file, 0o400);
  try { return fn(file); } finally { chmodSync(file, 0o600); }
}

const posixOnly = { skip: process.platform === 'win32' };

test('设置写入失败时 setLanAuthEnabled 抛错，旧开关值保持', posixOnly, () => withHome(async (home) => {
  const { lanAuthEnabled, setLanAuthEnabled } = await import('../lib/settings.mjs');
  assert.equal(setLanAuthEnabled(false), false, '先写入旧值');
  withReadOnlySettings(home, () => {
    assert.throws(() => setLanAuthEnabled(true), /写入失败|write failed/, '写入失败必须报错');
  });
  assert.equal(lanAuthEnabled(), false, '旧开关值仍生效');
}));

test('设置写入失败时 setLanIpOverride 抛错，旧地址保持', posixOnly, () => withHome(async (home) => {
  const { lanIpOverride, setLanIpOverride } = await import('../lib/settings.mjs');
  assert.equal(setLanIpOverride('10.0.0.7'), '10.0.0.7', '先写入旧值');
  withReadOnlySettings(home, () => {
    assert.throws(() => setLanIpOverride('10.0.0.8'), /写入失败|write failed/, '写入失败必须报错');
  });
  assert.equal(lanIpOverride(), '10.0.0.7', '旧地址仍生效');
}));

test('设置写入失败时 setPinCustom 抛错，自定义标记不误报', posixOnly, () => withHome(async (home) => {
  const { pinCustom, setPinCustom } = await import('../lib/settings.mjs');
  assert.equal(setPinCustom('lan', false), false, '先写入旧值');
  withReadOnlySettings(home, () => {
    assert.throws(() => setPinCustom('lan', true), /写入失败|write failed/, '写入失败必须报错');
  });
  assert.equal(pinCustom('lan'), false, '标记仍是旧值');
}));

test('设置写入失败时 setProxyPort 抛错，旧端口保持', posixOnly, () => withHome(async (home) => {
  const { proxyPort, setProxyPort } = await import('../lib/settings.mjs');
  assert.equal(setProxyPort(3082), 3082, '先写入旧值');
  withReadOnlySettings(home, () => {
    assert.throws(() => setProxyPort(4321), /写入失败|write failed/, '写入失败必须报错');
  });
  assert.equal(proxyPort(), 3082, '旧端口仍生效');
}));

test('设置写入失败时 writeTailcatState 返回失败，不抛错', posixOnly, () => withHome(async (home) => {
  const { writeTailcatState, tailcatState, TAILCAT_STATE_KEY } = await import('../lib/settings.mjs');
  assert.equal(writeTailcatState({ [TAILCAT_STATE_KEY]: 'tc-old' })?.[TAILCAT_STATE_KEY], 'tc-old', '先写入旧值');
  const result = withReadOnlySettings(home, () => writeTailcatState({ [TAILCAT_STATE_KEY]: 'tc-new' }));
  assert.equal(result, null, '写入失败返回 null，不抛出未捕获异常');
  assert.equal(tailcatState(), 'tc-old', '旧状态仍生效');
}));
