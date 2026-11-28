// 原生会话图片字节落盘缓存守卫（先红）。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住键、格式、原子写、淘汰与接线，
// 防止后续改回「每次进会话都重新取字节」或把缓存键误加 sessionId 导致跨会话失效。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readNative } from '../helpers/native-source.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const cache = readNative('NativeImageCache.kt');
const client = readNative('NativeAttachment.kt');
const shell = readNative('NativeShell.kt');
const nodeEndpoint = readFileSync(resolve(root, 'lib/native/attachment.mjs'), 'utf8');
const httpJson = readFileSync(resolve(root, 'lib/http-json.mjs'), 'utf8');

test('缓存键只由 attachmentId 派生，内容寻址不带 sessionId', () => {
  assert.match(cache, /object NativeImageCache/, '缓存要是独立 object，不塞进 View');
  assert.match(cache, /fun get\(attachmentId: String\)/, '读取接口按 attachmentId 取');
  assert.match(cache, /fun put\(attachmentId: String, bytes: ByteArray\)/, '写入接口按 attachmentId 存原始字节');
  assert.match(cache, /MessageDigest\.getInstance\("SHA-256"\)/, '键要做定长哈希，避免非法 id 穿越目录');
  assert.doesNotMatch(cache, /sessionId/, '缓存键不能带 sessionId，否则跨会话切回必然未命中');
});

test('单文件自带 magic 与长度校验，坏条目直接删掉', () => {
  assert.match(cache, /DSHPIMG1/, '单文件要有 magic 做格式版本');
  assert.match(cache, /getInt\(\)/, '要读出落盘长度');
  assert.match(cache, /delete\(\)/, '长度或 magic 不符时删掉坏条目，不能当命中');
  assert.match(cache, /MAX_ENTRY_BYTES = 4 \* 1024 \* 1024/, '单图上限与 Node 侧 4 MB base64 同口径');
});

test('写入先落 .tmp 再原子改名，避免半写被当成命中', () => {
  assert.match(cache, /\.tmp/, '先写临时文件');
  assert.match(cache, /\.sync\(\)/, '改名落盘前要刷盘');
  assert.match(cache, /renameTo\(/, '写完用原子改名发布条目');
});

test('总上限 256 MB，按最后使用时间淘汰最旧的', () => {
  assert.match(cache, /MAX_TOTAL_BYTES = 256L \* 1024 \* 1024/, '总上限按用户确认的 256 MB');
  assert.match(cache, /setLastModified\(/, '命中与写入都要刷新使用时间');
  assert.match(cache, /lastModified\(\)/, '淘汰要按最后使用时间排序');
});

test('缓存落在 app cacheDir，启动时随壳初始化', () => {
  assert.match(cache, /context\.cacheDir/, '落 cacheDir，系统清理时允许整片失效');
  assert.match(cache, /DIR_NAME = "native-image-cache"/, '目录名固定，便于真机核对');
  assert.match(cache, /fun init\(context: Context\)/, '要提供显式初始化入口');
  assert.match(shell, /NativeImageCache\.init\(activity\)/, '壳启动时要初始化缓存');
  const shellInit = shell.indexOf('NativeImageCache.init(activity)');
  const pluginInit = shell.indexOf('PluginCache.init(activity)');
  assert.ok(shellInit > pluginInit && pluginInit >= 0, '紧跟 PluginCache 一起初始化，别等会话页才做');
});

test('NativeAttachment 先查缓存，未命中才走回环口，成功后落盘', () => {
  const hit = client.indexOf('NativeImageCache.get(');
  const net = client.indexOf('openConnection()');
  const store = client.indexOf('NativeImageCache.put(');
  assert.ok(hit >= 0, '取字节前必须查缓存');
  assert.ok(net >= 0, '未命中仍要走回环口');
  assert.ok(store > net, '网络成功后才落盘');
  assert.ok(hit < net, '查缓存必须发生在建连接之前');
  assert.match(client, /main\.post \{ cb\(result\) \}/, '命中也要切回主线程回调，调用方解码纪律不变');
});

test('命中路径拼 data URL 时限制 mediaType，与 Node 侧白名单同口径', () => {
  assert.match(client, /image\/jpeg/, '白名单要覆盖 jpeg');
  assert.match(client, /image\/webp/, '白名单要覆盖 webp');
  assert.match(client, /image\/gif/, '白名单要覆盖 gif');
  assert.match(client, /image\/png/, '非法类型回落 png');
});

test('Node 字节端点走 sendJson 共享助手，助手声明 no-store，客户端缓存不依赖 HTTP 缓存', () => {
  assert.match(nodeEndpoint, /import \{ sendJson \} from '\.\.\/http-json\.mjs'/, '端点应走共享 JSON 助手，不再自带响应实现');
  assert.match(httpJson, /'cache-control': 'no-store'/, '助手仍声明 no-store，缓存只在客户端');
});
