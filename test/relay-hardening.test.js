// 自建中转加固回归：公网明文链路、nginx 限流/缓存旁路、systemd 专用用户。
// 配置类判据用文本断言：配置文件本身写清当前态，这里只核对关键指令仍在。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NGINX_CONF = join(ROOT, 'server', 'nginx-pocket.conf');
const SERVICE_CONF = join(ROOT, 'server', 'dsh-pocket-relay.service');
const SECRET = 'x'.repeat(40);

function readConf(path) {
  return readFileSync(path, 'utf8');
}

async function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'dshp-hardening-'));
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

// ---- 1. 公网 ws:// 明文 ----

test('公网 ws:// 中转地址被拒（密钥在首帧明文发送，链路必须加密）', async () => {
  const { startRelayTunnel } = await import('../lib/relay-client.mjs');
  await assert.rejects(
    () => startRelayTunnel({
      url: 'ws://relay.example.com/_relay/connect',
      secret: SECRET,
      instanceId: 'hardening-public-ws',
      port: 1,
    }),
    (err) => /wss:\/\/|明文|TLS/i.test(err?.message ?? ''),
    '必须因"公网需要 wss"被拒，而不是因其它校验失败',
  );
});

test('本机 ws://localhost 中转地址仍可用于联调', async () => {
  const { startRelayTunnel } = await import('../lib/relay-client.mjs');
  // 用已取消的信号让握手在 URL 校验后立即停住。
  // 这里只判「不能因公网 wss 规则被拒」，其余拒绝（取消/连不上）与本项无关。
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => startRelayTunnel({
      url: 'ws://localhost:8791/_relay/connect',
      secret: SECRET,
      instanceId: 'hardening-local-ws',
      port: 1,
      signal: ac.signal,
    }),
    (err) => !/wss:\/\/|明文|TLS/i.test(err?.message ?? ''),
    '本机 ws:// 不能因"公网需 wss"的规则被拒',
  );
});

test('setRelayUrl 把公网 http:// 升级为 wss://（不再落成明文 ws）', () => withHome(async () => {
  const { setRelayUrl } = await import('../lib/settings.mjs');
  assert.equal(
    setRelayUrl('http://pocket.example.com'),
    'wss://pocket.example.com/_relay/connect',
    '公网 http 粘贴必须升级为 wss',
  );
}));

test('setRelayUrl 拒绝公网 ws:// 明文地址', () => withHome(async () => {
  const { setRelayUrl } = await import('../lib/settings.mjs');
  assert.throws(
    () => setRelayUrl('ws://pocket.example.com/_relay/connect'),
    /wss:\/\/|明文/i,
    '公网 ws:// 必须报出明确原因',
  );
}));

test('setRelayUrl 保留本机 ws://localhost（联调不被误伤）', () => withHome(async () => {
  const { setRelayUrl } = await import('../lib/settings.mjs');
  assert.equal(
    setRelayUrl('ws://localhost:8791'),
    'ws://localhost:8791/_relay/connect',
    '本机 ws 保持可用',
  );
}));

// ---- 2. nginx 限流（审计 F8，应用层保护之外的补充） ----

test('nginx 配置声明 limit_conn_zone / limit_req_zone', () => {
  const conf = readConf(NGINX_CONF);
  assert.match(conf, /^\s*limit_conn_zone\s+\$\w+\s+zone=\w+:\d+[km];/m, '缺少连接数共享内存区');
  assert.match(conf, /^\s*limit_req_zone\s+\$\w+\s+zone=\w+:\d+[km]\s+rate=\d+r\/s;/m, '缺少请求速率共享内存区');
  assert.match(conf, /\d+r\/s/, '速率必须是明确的 r/s 值（默认保守，可调）');
});

test('nginx server 块启用 limit_conn / limit_req 指令', () => {
  const conf = readConf(NGINX_CONF);
  assert.match(conf, /^\s*limit_conn\s+\w+\s+\d+;/m, '缺少 limit_conn 指令');
  assert.match(conf, /^\s*limit_req\s+zone=\w+[^\n]*;/m, '缺少 limit_req 指令');
});

// ---- 2b. 控制口的 X-Real-IP 权威注入（审计 T-01） ----
// relay 的 clientIpOf 在 loopback 来源时采信 X-Real-IP。控制口经 nginx 转发后源恒为
// 127.0.0.1，若 nginx 不覆盖这个头，客户端自带的伪值就成了限速键：既可按 IP 绕过
// 密钥爆破限速，也能不带头让所有 Mac 共用 127.0.0.1 桶、被 5 次失败全局锁死。

test('nginx 控制口 location 权威注入 X-Real-IP（堵住注册限速伪造/锁死）', () => {
  const conf = readConf(NGINX_CONF);
  const at = conf.indexOf('location = /_relay/connect');
  assert.ok(at >= 0, '必须存在控制口 location');
  // 只截取这个 location 块，避免业务口的同名指令造成假阳性。
  const next = conf.indexOf('\n    location ', at + 1);
  const block = conf.slice(at, next < 0 ? undefined : next);
  assert.match(
    block,
    /^\s*proxy_set_header\s+X-Real-IP\s+\$remote_addr\s*;/m,
    '控制口必须由 nginx 权威写入 X-Real-IP，不能采信客户端自带值',
  );
});

// ---- 3. F9 缓存旁路 ----

test('nginx 用 map 按认证 cookie 计算缓存旁路标记（无 cookie → 旁路）', () => {
  const conf = readConf(NGINX_CONF);
  assert.match(
    conf,
    /map\s+\$cookie_dsh_pocket_token\s+\$pocket_no_cache\s*\{[\s\S]*?\}\s*/,
    '缺少 cookie → 缓存标记的 map',
  );
  assert.match(conf, /""\s+1\s*;/, '无认证 cookie 必须置 1（旁路）');
  assert.match(conf, /default\s+0\s*;/, '带认证 cookie 才允许正常读写缓存');
});

test('nginx 静态资源 location 配置 proxy_cache_bypass / proxy_no_cache', () => {
  const conf = readConf(NGINX_CONF);
  const location = conf.slice(conf.indexOf('location ~ ^/(assets|plugins)/'));
  assert.match(location, /^\s*proxy_cache_bypass\s+\$pocket_no_cache;/m, '缺少 proxy_cache_bypass');
  assert.match(location, /^\s*proxy_no_cache\s+\$pocket_no_cache;/m, '缺少 proxy_no_cache');
});

// ---- 4. systemd 专用用户 ----

test('systemd 单元使用专用用户 relay 而不是 www', () => {
  const conf = readConf(SERVICE_CONF);
  assert.match(conf, /^User=relay$/m, 'User 必须为 relay');
  assert.match(conf, /^Group=relay$/m, 'Group 必须与专用用户一致');
  assert.doesNotMatch(conf, /^(User|Group)=www$/m, '不允许继续用共享的 www 账号');
});

test('systemd 单元注释说明系统无 relay 用户时需 useradd', () => {
  const conf = readConf(SERVICE_CONF);
  assert.match(conf, /useradd/, '安装说明必须给出建用户命令');
});
