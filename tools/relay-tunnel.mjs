#!/usr/bin/env node
// 独立运行的自建中转隧道客户端：不依赖 dsh-pocket 插件进程，直接连自己的服务器中转，
// 把公网 https://<域名>:<端口> 的请求转发到本机 dsh-pocket 代理（默认 127.0.0.1:3081）。
//
// 用途：插件里已经有了「自建中转」模式（设置页可选）。但插件是 DSH 启动时加载进内存的，
// 更新插件文件后必须重启 DSH 才生效。在那之前，或用 systemd/launchd 单独托管时，用这个脚本。
//
//   RELAY_URL=wss://dsh-pocket.chonghuo.vip:8443/_relay/connect \
//   RELAY_SECRET=<至少 32 字符> \
//   node tools/relay-tunnel.mjs
//
// 可选环境变量：
//   RELAY_INSTANCE_ID  实例 id（默认取 ~/.dsh/dsh-pocket/settings.json 里的 relayInstanceId，
//                      没有就现生成一个并写回去，保证同一台电脑重启后还是同一个实例）
//   RELAY_NAME         实例显示名（默认 dsh-pocket）
//   PORT               本机 pocket 代理端口（默认读 settings.json 的 proxyPort，回退 3081）
//   RELAY_DEBUG=1      打印断线重连细节

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';

import { startRelayTunnel } from '../lib/relay-client.mjs';

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
const SETTINGS = join(DSH_HOME, 'dsh-pocket', 'settings.json');

function readSettings() {
  try {
    return JSON.parse(readFileSync(SETTINGS, 'utf8'));
  } catch {
    return {};
  }
}

function writeSettings(patch) {
  const next = { ...readSettings(), ...patch };
  mkdirSync(dirname(SETTINGS), { recursive: true, mode: 0o700 });
  writeFileSync(SETTINGS, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  return next;
}

const url = process.env.RELAY_URL || readSettings().relayUrl;
const secret = process.env.RELAY_SECRET || readSettings().relaySecret;

if (!url) {
  console.error('[relay-tunnel] 缺少 RELAY_URL（或在设置页/设置文件里配好 relayUrl）');
  process.exit(1);
}
if (!secret || secret.length < 32) {
  console.error('[relay-tunnel] 缺少 RELAY_SECRET（至少 32 字符）');
  process.exit(1);
}

let instanceId = process.env.RELAY_INSTANCE_ID || readSettings().relayInstanceId;
if (!instanceId) {
  instanceId = randomUUID().replace(/-/g, '').slice(0, 24);
  writeSettings({ relayInstanceId: instanceId });
}

const port = Number(process.env.PORT || readSettings().proxyPort || 3081);
const name = process.env.RELAY_NAME || 'dsh-pocket';

const logFn = (...args) => console.error('[relay-tunnel]', ...args);
// relay-client 通过 log.info / log.warn 打重连细节（纯函数没有这两个属性，会静默丢掉，
// 于是「断线后不重连」看起来像卡死，其实只是没有日志）。这里补齐三个方法。
const log = Object.assign((...args) => logFn(...args), { info: logFn, warn: logFn, error: logFn });

const controller = new AbortController();

const tunnel = await startRelayTunnel({
  url,
  secret,
  instanceId,
  name,
  port,
  signal: controller.signal,
  onPhase: (phase, detail) => log('phase', phase, detail ?? ''),
  log,
});

log(`ready → ${tunnel.url}  (本机 127.0.0.1:${port}, instance ${instanceId})`);

let stopping = false;
const stop = async (sig) => {
  if (stopping) return;
  stopping = true;
  log(`${sig} → 断开中转`);
  controller.abort();
  tunnel.kill();
  process.exit(0);
};
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));

tunnel.onExit((code) => {
  log(`中转连接结束（code ${code}）`);
  process.exit(typeof code === 'number' ? code : 0);
});
