// 右栏 Git 文件 diff：本地短路端点 + 只读取数。
//
// 取数分两层，和 project / artifacts 同构：
//   1. createGitDiffSource：git show 取旧文本（HEAD 或 index），工作区文件当新文本，
//      hunk 只由 lib/native/diff.mjs 生成，端点不重写一套 diff 算法。
//   2. createGitDiffEndpoint：GET + 绝对路径 + scope 校验，白名单与审计。
// 鉴权由 proxy 统一 authCheck 完成；这里不放宽路径边界、不执行写操作、不用 shell。

import { execFile } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { unifiedDiff } from './native/diff.mjs';

/** Git diff 端点（本地短路，已过 proxy 统一认证）。 */
export const GIT_DIFF_PATH = '/__dsh-pocket/git-diff';

const GIT_TIMEOUT_MS = 2500;
const GIT_MAX_BUFFER = 512 * 1024;
const MAX_PATH_LEN = 4096;
const MAX_FILE_BYTES = 512 * 1024;
const SCOPES = new Set(['staged', 'unstaged']);

/**
 * 把 unifiedDiff 的文本转成预览页认的 hunk 结构。
 * 只做文本到结构的适配，行对齐与 hunk 合并仍在 lib/native/diff.mjs。
 */
export function parseUnifiedHunks(text) {
  const hunks = [];
  let current = null;
  for (const line of String(text ?? '').split('\n')) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@$/.exec(line);
    if (head) {
      current = {
        oldStart: Number(head[1]),
        oldLines: head[2] === undefined ? 1 : Number(head[2]),
        newStart: Number(head[3]),
        newLines: head[4] === undefined ? 1 : Number(head[4]),
        lines: [],
      };
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    if (/^[ +\-]/.test(line)) current.lines.push(line);
  }
  return hunks;
}

/** 默认 git 执行器：只读 show，路径由调用方给，shell 永不介入。 */
function runGitCommand(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      encoding: 'utf8',
    }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout ?? ''));
    });
  });
}

/**
 * Git diff 取数器：返回 (abs, scope) → WorkspaceFileDiff | null。
 * null 表示没有可显示的差异（新插件没这节、文件超大、路径越界），预览页会降级提示。
 */
export function createGitDiffSource({
  cwdOf = () => Promise.resolve(''),
  runGit = runGitCommand,
  readFile = fsp.readFile,
  stat = fsp.stat,
  log = null,
} = {}) {
  const show = async (cwd, spec) => {
    try {
      return await runGit(cwd, ['show', spec]);
    } catch (err) {
      log?.warn?.(`dsh-pocket: git-diff show degraded | Git diff ${spec} 降级：${err?.message ?? err}`);
      return '';
    }
  };

  return async function gitDiff(abs, scope) {
    const cwd = String(await cwdOf() ?? '');
    if (!cwd || !abs || !SCOPES.has(scope)) return null;
    const rel = path.relative(cwd, abs);
    // 工作区外的绝对路径一律不认：端点白名单是第二道，这里是第一道。
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const spec = rel.split(path.sep).join('/');
    let oldText = '';
    let newText = '';
    if (scope === 'staged') {
      oldText = await show(cwd, `HEAD:${spec}`);
      newText = await show(cwd, `:${spec}`);
    } else {
      oldText = await show(cwd, `:${spec}`);
      try {
        const info = await stat(abs);
        if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
        newText = String(await readFile(abs, 'utf8'));
      } catch {
        return null;
      }
    }
    if (oldText === newText) return null;
    const text = unifiedDiff(oldText, newText);
    const hunks = parseUnifiedHunks(text);
    if (hunks.length === 0) return null;
    return {
      kind: 'text',
      path: abs,
      display: path.basename(abs),
      before: Boolean(oldText),
      after: true,
      coarse: false,
      text,
      hunks,
    };
  };
}

/** 本地短路端点：鉴权已在 proxy 统一层完成，这里只做坐标 / 白名单 / 响应形态。 */
export function createGitDiffEndpoint({ diff, isAllowed, checkAuth = () => true, log = null }) {
  const send = (res, code, body) => {
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify(body));
  };
  const audit = (result) => {
    (log?.info ?? log?.log)?.call(log, `dsh-pocket: git-diff ${result} | Git diff ${result}`);
  };

  return async function handleGitDiff(req, res) {
    if (req.method !== 'GET') return send(res, 405, { error: 'method-not-allowed' });
    if (!checkAuth(req)) {
      audit('unauthorized');
      return send(res, 401, { error: 'unauthorized' });
    }

    let url;
    try { url = new URL(req.url ?? '/', 'http://localhost'); } catch {
      return send(res, 400, { error: 'bad-request' });
    }
    const raw = (url.searchParams.get('path') ?? '').trim();
    const scope = (url.searchParams.get('scope') ?? '').trim();
    const parts = raw.split(/[\\/]/);
    if (!raw || raw.length > MAX_PATH_LEN || raw.includes('\0') || !path.isAbsolute(raw)
        || parts.includes('..') || !SCOPES.has(scope)) {
      return send(res, 400, { error: 'invalid-coordinates' });
    }
    let abs;
    try { abs = path.resolve(raw); } catch {
      return send(res, 400, { error: 'invalid-path' });
    }
    if (typeof isAllowed !== 'function' || !isAllowed(abs)) {
      audit('forbidden');
      return send(res, 403, { error: 'path-outside-workspace' });
    }

    let result;
    try { result = await diff(abs, scope); } catch {
      return send(res, 502, { error: 'diff-failed' });
    }
    if (!result || typeof result !== 'object') return send(res, 404, { error: 'diff-unavailable' });

    // 取数方回的路径也要过同一道白名单，别让坏数据带出工作区外的文件名。
    if (typeof result.path === 'string' && result.path) {
      let resultAbs;
      try { resultAbs = path.resolve(result.path); } catch {
        return send(res, 403, { error: 'forbidden' });
      }
      if (!isAllowed(resultAbs)) {
        audit('forbidden');
        return send(res, 403, { error: 'path-outside-workspace' });
      }
    }

    audit('ok');
    return send(res, 200, result);
  };
}
