// 合并自 dsh-connect-credits 的宿主半边：关键词权威副本 + 主题补丁状态路由。
//
// 这里只拥有两件宿主侧的事：
//   1. 主题补丁：dsh-claude-style 的模型行没有 provider/model 属性，网页侧的促销
//      胶囊与关键词高亮靠它定位。主题升级会整目录替换依赖并静默抹掉补丁，所以启动
//      补一次，运行期每五分钟复查一次。
//   2. 关键词词表：桌面网页与手机是两个 origin，localStorage 不互通。权威副本落在
//      $DSH_HOME/dsh-connect-credits/keywords.json，所有客户端读同一份（路径 SSOT
//      在 native/capabilities.mjs 的 KEYWORDS_REL）。
// 积分数字不在这里取：网页侧仍读连接器自己的 /usage 与 channel-pack；原生侧读
// lib/credits.mjs 的宿主快照。本文件不碰凭据，也不新增监听端口。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { KEYWORDS_REL, KEYWORD_GROUPS } from './native/capabilities.mjs';
import { inspectTheme, patchThemeOnStartup, resolveThemeEntry } from './theme-patch.js';

/** 网页侧关键词设置的读写端点（旧插件路径为 /plugins/dsh-connect-credits/keywords）。 */
export const CREDITS_KEYWORDS_PATH = '/plugins/dsh-pocket/keywords';
/** 主题补丁状态查询端点，用于外部确认补丁是否生效。 */
export const CREDITS_THEME_PATH = '/plugins/dsh-pocket/theme';

const MAX_KEYWORD_BODY = 64 * 1024;
const RECHECK_MS = 5 * 60 * 1000;

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function keywordsFile() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, KEYWORDS_REL);
}

/** 读四组原始词表；文件缺失或坏 JSON 返回 null，调用方据此退回本机缓存。 */
function readKeywordsRaw() {
  try {
    const parsed = JSON.parse(readFileSync(keywordsFile(), 'utf8'));
    if (!parsed || !Array.isArray(parsed.groups) || parsed.groups.length === 0) return null;
    return { groups: parsed.groups, at: parsed.at ?? null };
  } catch {
    return null;
  }
}

/** 只收 {on, words} 四组，其余字段一律丢掉：这份文件是所有设备的渲染输入。 */
function sanitizeKeywords(input) {
  const list = input && Array.isArray(input.groups) ? input.groups : null;
  if (!list) return null;
  const groups = [];
  for (let index = 0; index < KEYWORD_GROUPS; index += 1) {
    const group = list[index] ?? {};
    groups.push({
      on: group.on === false ? false : true,
      words: typeof group.words === 'string' ? group.words.slice(0, 4000) : '',
    });
  }
  return groups;
}

function writeKeywordsRaw(groups) {
  const file = keywordsFile();
  mkdirSync(dirname(file), { recursive: true });
  const payload = { groups, at: new Date().toISOString() };
  // 先写临时文件再 rename：读到半个 JSON 的客户端会退回默认配置、高亮整片消失。
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
  return payload.at;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_KEYWORD_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('invalid json')); }
    });
    req.on('error', reject);
  });
}

/**
 * 挂载宿主路由并启动主题补丁自愈。返回清理函数，供插件 effect 统一释放。
 * 没有 webServer 服务时仍跑主题补丁，只是不注册路由（headless 测试环境）。
 */
export function mountCreditsRoutes(ctx, { log = () => {}, warn = log } = {}) {
  let themePatch = { state: 'unknown', path: null, message: null, at: null };

  const patchNow = (reason) => {
    const outcome = patchThemeOnStartup(ctx, { log, warn });
    themePatch = {
      state: outcome.state,
      path: outcome.path,
      message: outcome.message ?? null,
      patchedNow: outcome.patchedNow === true,
      reason,
      at: new Date().toISOString(),
    };
    if (outcome.patchedNow === true) log(`主题补丁已重放（${reason}）`);
    else if (outcome.state !== 'patched') warn(`主题补丁没能打上（${reason}）：${outcome.message ?? outcome.state}`);
    return outcome;
  };

  patchNow('startup');
  const timer = setInterval(() => {
    try {
      if (inspectTheme(resolveThemeEntry(ctx)).state !== 'patchable') return;
      patchNow('theme-updated');
    } catch (error) {
      warn(`主题补丁复查失败：${error?.message ?? String(error)}`);
    }
  }, RECHECK_MS);
  timer.unref?.();

  const webServer = ctx?.webServer;
  if (!webServer || typeof webServer.register !== 'function') {
    return () => clearInterval(timer);
  }

  const disposers = [];
  const register = (route) => {
    const disposed = webServer.register(route);
    disposers.push(disposed);
  };

  register({
    kind: 'exact',
    path: CREDITS_THEME_PATH,
    handler: async (req, res) => {
      if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
      const entry = resolveThemeEntry(ctx);
      let live = inspectTheme(entry);
      // 主题刚升级、补丁还没重放的窗口里，问一次就把补丁补上再回读状态。
      if (live.state === 'patchable') {
        const outcome = patchThemeOnStartup(ctx, { log: () => {}, warn: () => {} });
        themePatch = {
          state: outcome.state,
          path: outcome.path,
          message: outcome.message ?? null,
          patchedNow: outcome.patchedNow === true,
          reason: 'theme-route',
          at: new Date().toISOString(),
        };
        live = inspectTheme(entry);
      }
      json(res, 200, {
        package: 'dsh-claude-style',
        entry,
        during: themePatch,
        now: { state: live.state, message: live.message ?? null },
      });
    },
  });

  register({
    kind: 'exact',
    path: CREDITS_KEYWORDS_PATH,
    handler: async (req, res) => {
      if (req.method === 'GET') {
        const saved = readKeywordsRaw();
        if (!saved) return json(res, 404, { error: 'not configured' });
        return json(res, 200, saved);
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
      try {
        const groups = sanitizeKeywords(await readJsonBody(req));
        if (!groups) return json(res, 400, { error: 'groups required' });
        return json(res, 200, { ok: true, groups, at: writeKeywordsRaw(groups) });
      } catch (error) {
        return json(res, 400, { error: error?.message ?? 'bad request' });
      }
    },
  });

  return () => {
    clearInterval(timer);
    for (const disposed of disposers) {
      try {
        if (typeof disposed === 'function') disposed();
        else if (disposed && typeof disposed.then === 'function') void disposed.then((fn) => { if (typeof fn === 'function') fn(); });
      } catch { /* 路由已随服务释放 */ }
    }
  };
}
