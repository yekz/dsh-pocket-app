// 原生会话落盘接线守卫：Kotlin 行为靠 MuMu 验证，这里钉住路径与顺序。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNative, nativeSource } from '../helpers/native-source.js';

const all = nativeSource();
const stream = readNative('NativeStreamClient.kt');
const shell = readNative('NativeShell.kt');
const cache = readNative('PluginCache.kt');
let store = '';
try { store = readNative('SessionStore.kt'); } catch { /* 文件缺失由下面的断言报红 */ }

const bodyOf = (src, sig) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  const e = src.indexOf('\n  }', s);
  return e < 0 ? src.slice(s) : src.slice(s, e);
};

test('SessionStore 落在 Kotlin 源目录，带格式版本与单写线程', () => {
  assert.ok(store.length > 0, '必须有入库的 SessionStore.kt，不能写进 gen/');
  assert.match(store, /object SessionStore/, '单例避免多处写同一目录');
  assert.match(store, /FORMAT\s*=/, '格式版本必须具名，改落盘方式就换版本');
  assert.match(store, /Executors\.newSingleThreadExecutor/, '写盘只能有一个线程');
  assert.match(store, /filesDir/, '正文写 App 私有 filesDir，不写外部存储');
  assert.match(store, /fun init\(/, 'init 注入 context');
  assert.match(store, /fun bindServer\(/, 'bindServer 切换机器键');
  assert.match(store, /fun page\(/, 'page 提供命中读');
  assert.match(store, /fun storePage\(/, 'storePage 写整页');
  assert.match(store, /fun appendEvent\(/, 'appendEvent 追加增量');
  assert.match(store, /fun clearServer\(/, 'clearServer 删机清理');
});

test('历史请求先查本地页，网络回包写完盘再回调', () => {
  const body = bodyOf(stream, 'fun fetchHistoryPage(');
  assert.ok(body.length > 0, 'fetchHistoryPage 必须存在');
  const hit = body.indexOf('SessionStore.page(');
  const url = body.indexOf('URL(');
  const storePage = body.indexOf('SessionStore.storePage(');
  const callback = body.lastIndexOf('callback(');
  assert.ok(hit >= 0, '必须查本地页');
  assert.ok(url > hit, '命中时不能发网络请求');
  assert.ok(storePage > url, '网络回包先写盘');
  assert.ok(storePage < callback, '写盘后才回调给 View');
  assert.match(body, /cache hit/, '命中要有可查日志');
  assert.match(body, /cache miss/, '未命中要有可查日志');
});

test('SSE 只把 session/event 按宿主 seq 追加，跳过逐字分片', () => {
  const body = bodyOf(stream, 'private fun postFrame(');
  assert.match(body, /SessionStore\.appendEvent\(/, '帧进写队列');
  assert.match(body, /"session\/event"/, '只认 session/event');
  assert.match(body, /event\.seq|optLong\("seq"/, '用帧内宿主 seq，不用 SSE id');
  assert.match(body, /truncated/, '截断帧不进缓存');
  assert.doesNotMatch(body, /assistant-stream/, '逐字分片不落盘');
});

test('NativeShell 初始化、切机器绑定与删机器清理都接上', () => {
  assert.match(all, /SessionStore\.init\(activity\)/, '进程启动时注入 context');
  const open = bodyOf(shell, 'override fun openSessionInMode(');
  assert.match(open, /SessionStore\.bindServer\(/, '开会话时绑定机器键');
  const del = bodyOf(shell, 'override fun deleteServer(');
  assert.match(del, /SessionStore\.clearServer\(/, '删电脑时清该机器缓存');
});

test('旧时长口径的缓存页按版本失效，重拉一次即可', () => {
  const page = bodyOf(store, 'fun page(');
  assert.match(page, /durationVersion/, '页面要带时长口径版本');
  assert.match(page, /file\.delete\(\)/, '版本不符要删掉重拉');
  const js = readFileSync(new URL('../../lib/native/history.mjs', import.meta.url), 'utf8');
  const wire = /export const DURATION_VERSION = (\d+)/.exec(js)?.[1];
  const native = /const val DURATION_VERSION = (\d+)/.exec(store)?.[1];
  assert.ok(wire && native, '两侧都要有具名版本常量');
  assert.equal(native, wire, '跨语言版本必须一致');
});

test('新事件推进水位后旧页失效，不让首屏读到过期正文', () => {
  const page = bodyOf(store, 'fun page(');
  assert.match(page, /optLong\("latestSeq"/, '页面要带自己的水位');
  assert.match(page, /watermarkOf\(/, '命中前要比对当前水位');
  assert.match(page, /file\.delete\(\)/, '过期页要删掉走网络重拉');
  const batch = bodyOf(store, 'private fun writeBatch(');
  assert.match(batch, /PAGES_DIR/, '增量写要能定位页目录');
  assert.match(batch, /delete\(\)/, '水位推进后清掉旧页');
});

test('PluginCache 的静态包缓存不扩张到会话正文', () => {
  assert.match(cache, /path\.startsWith\("\/plugins\/"\)/, '仍只认插件包 GET');
  assert.doesNotMatch(cache, /native\/history/, '历史正文不走 PluginCache');
});
