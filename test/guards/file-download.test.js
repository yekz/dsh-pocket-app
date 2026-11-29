'use strict';
/**
 * 产物下载端点的安全守卫（Task 3）。
 *
 * 下载端点读本地文件字节交给手机系统下载器，是本次新增的唯一读字节面，
 * 必须钉死四件事：鉴权、路径白名单、大小上限、下载响应头。
 * 行为用例用临时目录 + fake req/res 跑真实 handler，不用真实网络。
 */
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
function read(p) {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
}
function count(literal, text) { return text.split(literal).length - 1; }

const artifactsSrc = read('lib/artifacts.mjs');
const proxySrc = read('lib/proxy.mjs');
const webRpcSrc = read('lib/web-rpc.js');

const mod = await import(new URL('lib/artifacts.mjs', root).href);
const { isFileReadAllowed, fileReadRoots } = await import(new URL('lib/web-rpc.js', root).href);

test('路径常量与大小上限各只定义一次', () => {
  assert.equal(count("'/__dsh-pocket/file'", artifactsSrc), 1, 'FILE_DOWNLOAD_PATH 只在 artifacts.mjs 定义一次');
  assert.equal(count('export const FILE_DOWNLOAD_PATH', artifactsSrc), 1);
  assert.equal(count('export const ARTIFACT_DOWNLOAD_MAX', artifactsSrc), 1);
  assert.equal(mod.FILE_DOWNLOAD_PATH, '/__dsh-pocket/file');
  assert.equal(mod.ARTIFACT_DOWNLOAD_MAX, 50 * 1024 * 1024);
  assert.equal(count("'/__dsh-pocket/preview'", artifactsSrc), 0, '预览端点已删除，不能再有第二条读字节入口');
  assert.equal(mod.ARTIFACT_PREVIEW_PATH, undefined, '不再导出预览端点常量');
});

test('web-rpc 导出 fileReadRoots 供下载端点复用白名单', () => {
  assert.match(webRpcSrc, /export function fileReadRoots/, 'fileReadRoots 必须从 web-rpc.js 导出');
  assert.match(webRpcSrc, /export function fileReadRoots\(ctx, payload, extraRoots = \[\]\)/,
    'fileReadRoots 要支持额外根，会话工作区才能放行');
});

test('fileReadRoots 把 extraRoots 并入白名单根', () => {
  const extra = path.join(tmpdir(), 'session-workspace-extra');
  const roots = fileReadRoots({}, {}, [extra]);
  assert.ok(roots.includes(extra), '会话工作区根要进入白名单');
  assert.equal(isFileReadAllowed(path.join(extra, 'a.txt'), roots), true);
});


test('proxy 在统一认证之后短路下载端点，不新建免认证入口', () => {
  assert.match(proxySrc, /import \{[^}]*FILE_DOWNLOAD_PATH[^}]*\} from '\.\/artifacts\.mjs'/, 'proxy 必须 import 下载端点常量');
  assert.doesNotMatch(proxySrc, /ARTIFACT_PREVIEW_PATH/, '预览端点已删除，proxy 不能再短路它');
  assert.match(proxySrc, /downloadPath === FILE_DOWNLOAD_PATH/, '只有下载端点短路');
  assert.match(proxySrc, /if \(fileDownload\)/, 'proxy 必须有 fileDownload 短路');
  const authAt = proxySrc.indexOf('const authResult = earlyAuth;');
  const dlAt = proxySrc.indexOf('if (fileDownload)');
  assert.ok(authAt > 0 && dlAt > authAt, '下载短路必须排在统一 authCheck 之后');
});

function fakeRes() {
  return {
    code: null, headers: null, body: null,
    // 与 Node ServerResponse.writeHead 同口径，头值里的中文必须当场抛错，
    // 否则下载端点的中文名会把代理兜底成 500，测试却看不出来。
    writeHead(code, headers) {
      for (const [key, value] of Object.entries(headers ?? {})) {
        if (/[^\t\x20-\x7e\x80-\xff]/.test(String(value))) {
          const err = new Error(`Invalid character in header content [${key}]`);
          err.code = 'ERR_INVALID_CHAR';
          throw err;
        }
      }
      this.code = code;
      this.headers = headers;
    },
    end(body) { this.body = body; },
  };
}

function makeHandler({ roots, checkAuth = () => true, log = null }) {
  // 用真实的 isFileReadAllowed 做白名单判定，roots 由测试注入。
  return mod.createFileDownloadHandler({
    ctx: {},
    isAllowed: (abs) => isFileReadAllowed(abs, roots),
    checkAuth,
    log,
  });
}

const tmp = mkdtempSync(path.join(tmpdir(), 'dltest-'));
const inside = path.join(tmp, 'a.txt');
writeFileSync(inside, 'hello world');
const subdir = path.join(tmp, 'sub');
mkdirSync(subdir);
const outside = path.join(tmpdir(), 'outside-dltest.txt');
writeFileSync(outside, 'secret');
const big = path.join(tmp, 'big.bin');
writeFileSync(big, Buffer.alloc(mod.ARTIFACT_DOWNLOAD_MAX + 1));

function urlFor(p, name = 'a.txt') {
  return `/__dsh-pocket/file?path=${encodeURIComponent(p)}&name=${encodeURIComponent(name)}`;
}

test('checkAuth 拒绝时返回 401，不泄露文件是否存在', async () => {
  const handler = makeHandler({ roots: [tmp], checkAuth: () => false });
  const res = fakeRes();
  await handler({ method: 'GET', url: urlFor(inside), headers: {} }, res);
  assert.equal(res.code, 401);
  assert.ok(!String(res.body ?? '').includes('hello world'), '401 不返回任何文件字节');
  assert.ok(!String(res.body ?? '').includes('a.txt'), '401 不泄露文件名');
});

test('白名单外路径返回 400/403，不读字节', async () => {
  const handler = makeHandler({ roots: [tmp] });
  const res = fakeRes();
  await handler({ method: 'GET', url: urlFor(outside), headers: {} }, res);
  assert.ok(res.code === 400 || res.code === 403, `越界应被拒，实际 ${res.code}`);
  assert.ok(!String(res.body ?? '').includes('secret'), '越界不能返回文件内容');
});

test('目录路径被拒', async () => {
  const handler = makeHandler({ roots: [tmp] });
  const res = fakeRes();
  await handler({ method: 'GET', url: urlFor(subdir), headers: {} }, res);
  assert.ok(res.code === 400 || res.code === 403);
});

test('超过上限的文件返回 400，不返回字节', async () => {
  const handler = makeHandler({ roots: [tmp] });
  const res = fakeRes();
  await handler({ method: 'GET', url: urlFor(big), headers: {} }, res);
  assert.ok(res.code === 400 || res.code === 413, `超限应被拒，实际 ${res.code}`);
  assert.ok(!String(res.body ?? '').includes('\u0000'), '超限不返回文件内容');
});

test('成功下载带 Content-Disposition 与 octet-stream，字节正确', async () => {
  const handler = makeHandler({ roots: [tmp] });
  const res = fakeRes();
  await handler({ method: 'GET', url: urlFor(inside, '结果.txt'), headers: {} }, res);
  assert.equal(res.code, 200);
  assert.match(res.headers['content-disposition'], /attachment/);
  assert.match(res.headers['content-disposition'], /filename\*=UTF-8''/);
  assert.match(res.headers['content-disposition'], /%E7%BB%93%E6%9E%9C/, '中文名走 UTF-8 编码');
  assert.equal(res.headers['content-type'], 'application/octet-stream');
  assert.equal(res.body.toString(), 'hello world');
});

test('审计日志记 basename 与大小，不含 token', async () => {
  const lines = [];
  const log = { info: (s) => lines.push(s), warn: () => {} };
  const handler = makeHandler({ roots: [tmp], log });
  const res = fakeRes();
  const url = urlFor(inside) + '&token=SUPERSECRETPIN';
  await handler({ method: 'GET', url, headers: {} }, res);
  assert.ok(res.code === 200 || res.code === 401);
  assert.ok(lines.length >= 1, '每次请求写一行审计日志');
  assert.ok(!lines.join('\n').includes('SUPERSECRETPIN'), '日志不能含 token 原文');
  assert.ok(lines.join('\n').includes('a.txt'), '日志记 basename');
});
