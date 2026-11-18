import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * 插件包缓存的守卫。
 *
 * 要守的是一个判据：`/plugins/` 的响应命中本地缓存时，这条请求**完全不碰线路**。
 * 首屏 55 个插件的 bundle 未压缩 23.9 MB、gzip 后约 7.5 MB，走中转要几十秒；
 * 只要有一条路径漏回上游，用户看到的就还是「每次都重下」。
 */

const read = (p) => {
  try {
    return readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  } catch {
    return '';
  }
};

const cache = read('app/src-tauri/android/native/PluginCache.kt');
const relay = read('app/src-tauri/android/native/LineRelay.kt');
const shell = read('app/src-tauri/android/native/NativeShell.kt');
const panel = read('app/src-tauri/android/native/HeartbeatPanel.kt');

test('只缓存 /plugins/ 的 GET：别的路径每一字节都要真实穿过线路', () => {
  assert.match(cache, /fun wants\(method: String, path: String\): Boolean/);
  assert.match(cache, /method == "GET" && path\.startsWith\("\/plugins\/"\) && path\.contains\("rev="\)/);
  // 页面、RPC、SSE 都不该进缓存：它们随时变，缓存了就是把旧状态给用户。
  assert.doesNotMatch(cache, /startsWith\("\/api/);
});

test('键就是整条路径（含 rev）：机器身份已在 rev 里，拼 Host 会让换线丢缓存', () => {
  assert.match(cache, /private fun entry\(path: String\): File\?/);
  assert.match(cache, /sha1\(path\)/);
  // 三条线路的 Host 各不相同；拼进键就变成换线即失效，而那正是最需要命中的时候。
  assert.doesNotMatch(cache, /sha1\("\$machine/);
  assert.match(cache, /只认带 `rev=` 的请求|path\.contains\("rev="\)/);
});

test('命中就写完整个响应并让调用方跳过上游', () => {
  assert.match(cache, /fun serve\(path: String, out: OutputStream\): Boolean/);
  assert.match(cache, /sb\.append\("Content-Length: "\)\.append\(size\)\.append\("\\r\\n\\r\\n"\)/);
  // 顺序上必须在改写请求之前拦：改写之后字节就发给上游了。
  const atServe = relay.indexOf('PluginCache.serve(req.path, cout)');
  const atRewrite = relay.indexOf('uout.write(rewriteRequest(req, t)');
  assert.ok(atServe > 0 && atRewrite > atServe, '缓存命中必须在发往上游之前判定');
  assert.match(relay, /cout\.flush\(\)\s*\n\s*link\.lastReadAt = nowMs\(\)\s*\n\s*continue/, '命中要直接下一个请求，不开上游');
});

test('未命中时边转发边捞一份 body，读完再落盘', () => {
  assert.match(relay, /val cached = PluginCache\.wants\(req\.method, req\.path\)/);
  assert.match(relay, /BodySink\(PluginCache\.MAX_ENTRY_BYTES\)/);
  assert.match(relay, /copyBody\(uin, cout, resp, response = true, sink = sink\)/);
  assert.match(relay, /PluginCache\.store\(req\.path, resp\.start, resp\.lines\.drop\(1\), sink\.bytes\(\)\)/);
  assert.match(relay, /if \(out\.size\(\) \+ len > cap\) \{\s*\n\s*overflow = true/, '超过上限要丢弃，不许把大响应搬进内存');
});

test('落盘要丢掉逐跳头与 Set-Cookie，回放才不会被当成新会话', () => {
  assert.match(cache, /"content-length", "transfer-encoding", "connection", "keep-alive", "set-cookie" -> false/);
});

test('总上限与淘汰：缓存不能无限吃磁盘', () => {
  assert.match(cache, /MAX_TOTAL_BYTES = 256L \* 1024 \* 1024/);
  assert.match(cache, /for \(f in bodies\.sortedBy \{ it\.lastModified\(\) \}\)/);
  assert.match(cache, /f\.parentFile\?\.deleteRecursively\(\)/);
});

test('能手动清空重下：rev 只看文件元数据，重装插件可能内容变了而 rev 没变', () => {
  assert.match(cache, /fun clear\(\): String/);
  assert.match(cache, /fun init\(context: Context\)/);
  assert.match(shell, /PluginCache\.init\(activity\)/, '启动时就要把 cacheDir 交给缓存');
  assert.match(panel, /rowAction\("插件缓存"/);
  assert.match(panel, /PluginCache\.clear\(\)/);
});

test('每次打开会话清零统计，并把本次插件流量摊在「页面已加载」那步', () => {
  assert.equal(shell.match(/PluginCache\.resetStats\(\)/g)?.length, 2, '打开与新建各清零一次');
  assert.match(shell, /PluginCache\.summary\(\)/);
  assert.match(cache, /if \(total == 0\) return "插件包全来自本地缓存"/, '0 次请求是缓存命中，不是没数据');
  assert.match(cache, /插件包 下载 \$\{mb\(fetchedBytes\)\}，命中 \$\{hits\} 次/);
});
