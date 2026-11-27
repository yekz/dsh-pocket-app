// 后端常量单源守卫：端口、状态目录、共享协议常量各只有一个定义处。
// 消费方只引用权威导出，不再各写一份字面量（S4/S6/S15 漂移守卫）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');

/** 剥掉注释，只检查真正参与执行的代码；`https://` 里的 `//` 不算注释。 */
function codeOf(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

test('端口权威常量由生成契约定义，proxy.mjs 只做重导出', async () => {
  const contracts = await import('../../lib/generated/contracts.mjs');
  assert.equal(contracts.PORTS_UPSTREAM, 3080, 'dsh web 上游端口在生成契约里锁定');
  assert.equal(contracts.PORTS_PROXY, 3081, '代理默认端口在生成契约里锁定');

  const { DEFAULT_UPSTREAM, DEFAULT_PROXY_PORT } = await import('../../lib/proxy.mjs');
  assert.deepEqual(DEFAULT_UPSTREAM, { host: '127.0.0.1', port: contracts.PORTS_UPSTREAM }, '上游地址必须派生自契约');
  assert.equal(DEFAULT_PROXY_PORT, contracts.PORTS_PROXY, '代理端口必须派生自契约');
  assert.doesNotMatch(codeOf(read('lib/proxy.mjs')), /\b(?:3080|3081)\b/, 'proxy.mjs 不得再写裸端口字面量');
});

test('端口消费方不再出现裸 3080/3081，改为引用权威常量', () => {
  const consumers = {
    'lib/service.mjs': ['DEFAULT_PROXY_PORT'],
    'lib/restart.js': ['DEFAULT_UPSTREAM'],
    'lib/web-rpc.js': ['DEFAULT_UPSTREAM', 'DEFAULT_PROXY_PORT'],
    'bin/dsh-pocket.mjs': ['DEFAULT_UPSTREAM', 'DEFAULT_PROXY_PORT'],
    'lib/index.js': ['DEFAULT_PROXY_PORT'],
  };
  for (const [file, constants] of Object.entries(consumers)) {
    const src = read(file);
    assert.doesNotMatch(codeOf(src), /\b(?:3080|3081)\b/, `${file} 不应有裸端口字面量`);
    for (const name of constants) {
      assert.match(src, new RegExp(`\\b${name}\\b`), `${file} 应引用 ${name}`);
    }
  }
});

test('index.js 的两条同优先级端口链收敛成一个函数', () => {
  const src = read('lib/index.js');
  assert.match(src, /function resolveProxyPort\s*\(/, '应抽出 resolveProxyPort');
  assert.equal(
    (src.match(/\?\?\s*\(proxyPort\(\)\s*\|\|/g) ?? []).length,
    1,
    '同一条优先级链只能出现一次',
  );
});

test('状态目录只有 settings.mjs 定义，消费方调用 stateDir()', async () => {
  const { stateDir, settingsPath } = await import('../../lib/settings.mjs');
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  assert.equal(stateDir(), join(home, 'dsh-pocket'), 'stateDir() 是状态目录权威');
  assert.equal(settingsPath(), join(stateDir(), 'settings.json'), 'settingsPath() 由 stateDir() 派生');

  for (const file of ['lib/index.js', 'lib/service.mjs', 'lib/web-rpc.js']) {
    const src = read(file);
    assert.doesNotMatch(src, /join\(\s*[^)]*['"]dsh-pocket['"]\s*[,)]/, `${file} 不应再拼第二份状态目录`);
    assert.match(src, /\bstateDir\b/, `${file} 应调用 stateDir()`);
  }
});

test('nodekey 正则从 protocol-constants.mjs 引用，web-rpc 不再自带字面量', () => {
  const src = read('lib/web-rpc.js');
  assert.doesNotMatch(src, /nodekey:\[0-9a-f\]\{64\}/, 'web-rpc.js 不应再写死 nodekey 正则');
  assert.match(src, /\bNODEKEY_RE\b/, 'web-rpc.js 应引用共享常量');
});

test('selectLanIPv4 由 ip.mjs 导出，service 与 CLI 共用，VPN 在前仍选 WLAN', async () => {
  const ip = await import('../../lib/ip.mjs');
  assert.equal(typeof ip.selectLanIPv4, 'function', 'ip.mjs 应导出 selectLanIPv4');
  const ifaces = {
    'Radmin VPN': [{ address: '10.9.0.5', family: 'IPv4', internal: false }],
    WLAN: [{ address: '192.168.1.50', family: 'IPv4', internal: false }],
  };
  assert.equal(ip.selectLanIPv4(ifaces), '192.168.1.50', 'VPN 排在前面时仍选物理网卡');

  const { selectLanIPv4: viaService } = await import('../../lib/service.mjs');
  assert.equal(viaService(ifaces), '192.168.1.50', 'service 复用同一算法');
  assert.match(read('bin/dsh-pocket.mjs'), /selectLanIPv4\(networkInterfaces\(\)\)/, 'CLI 复用同一算法');
});

test('credentialKindForHost 两个分支同值，收敛为单一返回', () => {
  const src = read('lib/index.js');
  assert.equal(
    (src.match(/return 'persistent'/g) ?? []).length,
    1,
    '所有凭据都长期有效时应只返回一次',
  );
});
