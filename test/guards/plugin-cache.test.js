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
  assert.match(cache, /method == "GET" && path\.startsWith\("\/plugins\/"\)/);
  // 页面、RPC、SSE 都不该进缓存：它们随时变，缓存了就是把旧状态给用户。
  assert.doesNotMatch(cache, /startsWith\("\/api/);
});

test('键 = 机器 id + 去掉 token 的路径；rev 必须留在键里', () => {
  assert.match(cache, /private fun entry\(machine: String, path: String\): File\?/);
  assert.match(cache, /sha1\("\$machine\\n\$\{stablePath\(path\)\}"\)/);
  assert.match(cache, /private fun stablePath\(path: String\): String/);
  // DSH 的插件包是 immutable 且没有 ETag / Last-Modified，没法做条件请求；
  // 把 rev 从 key 里去掉就会在插件目录重建后拿到上一版 JS（页面报 HTML did not preload）。
  assert.doesNotMatch(cache, /!it\.startsWith\("rev="\)/, 'rev 不能从 key 里过滤掉');
  assert.match(cache, /!it\.startsWith\("token="\)/, 'token 要去掉：换线会变，内容不变');
  // 用机器 id 而不是 Host：三条线路 Host 不同，用 Host 等于换线丢缓存。
  assert.match(relay, /PluginCache\.serve\(t\.machine, req\.path, cout\)/);
  assert.match(read('app/src-tauri/src/native_bridge.rs'), /"machine": server\.id\.as_str\(\)/);
});

test('命中就写完整个响应并让调用方跳过上游', () => {
  assert.match(cache, /fun serve\(machine: String, path: String, out: OutputStream\): Hit/);
  assert.match(cache, /sb\.append\("Content-Length: "\)\.append\(size\)\.append\("\\r\\n\\r\\n"\)/);
  // 顺序上必须在改写请求之前拦：改写之后字节就发给上游了。
  const atServe = relay.indexOf('PluginCache.serve(t.machine, req.path, cout)');
  const atRewrite = relay.indexOf('uout.write(rewriteRequest(req, t');
  assert.ok(atServe > 0 && atRewrite > atServe, '缓存命中必须在发往上游之前判定');
  assert.match(relay, /cout\.flush\(\)\s*\n\s*link\.lastReadAt = nowMs\(\)\s*\n\s*continue/, '命中要直接下一个请求，不开上游');
});

test('未命中时边转发边捞一份 body，读完再落盘', () => {
  assert.match(relay, /val cached = PluginCache\.wants\(req\.method, req\.path\)/);
  assert.match(relay, /BodySink\(PluginCache\.MAX_ENTRY_BYTES\)/);
  // 计数流同时刷新 link.lastReadAt：SSE 只有服务端往下写，不刷新会被空闲看门狗误断。
  assert.match(relay, /copyBody\(uin, CountingOut\(cout\) \{ n -> responseBytes \+= n; link\.lastReadAt = nowMs\(\) \}, resp, response = true, sink = sink\)/);
  assert.match(relay, /PluginCache\.store\(t\.machine, req\.path, resp\.start, resp\.lines\.drop\(1\), sink\.bytes\(\)\)/);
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
  // 抽屉底栏那颗刷新按钮就是最顺手的入口：缓存是强制的，刷新=拿新版本。
  const drawer = read('app/src-tauri/android/native/DrawerView.kt');
  assert.match(drawer, /"刷新会话并清插件缓存"/);
  // 抽屉盖住了底部提示条，反馈要写在抽屉自己那一行（版本号位置）。
  assert.match(drawer, /hint\(PluginCache\.clear\(\) \+ "，下次打开重下"\)/);
});

test('每次打开会话清零统计，并把本次插件流量摊在「页面已加载」那步', () => {
  assert.equal(shell.match(/PluginCache\.resetStats\(\)/g)?.length, 2, '打开与新建各清零一次');
  assert.match(shell, /PluginCache\.summary\(\)/);
  assert.match(cache, /if \(total == 0\) return "插件包全来自本地缓存"/, '0 次请求是缓存命中，不是没数据');
  assert.match(cache, /插件包 下载 \$\{mb\(fetchedBytes\)\}，命中 \$\{hits\} 次/);
});

test('插件换代自动失效：电脑端报版本哈希，手机端比对后只清那台机器', () => {
  // 电脑端：按插件包版本号算哈希，挂在探测响应上（不额外发请求）。
  const rev = read('lib/plugin-rev.mjs');
  assert.match(rev, /export const PLUGIN_REV_HEADER = 'x-dsh-pocket-plugin-rev';/);
  assert.match(rev, /export function hashOfVersions\(pairs\)/);
  assert.match(rev, /\.map\(\(\[name, version\]\) => `\$\{name\}@\$\{version\}`\)/, '只按 name@version，不看文件时间');
  assert.match(read('lib/proxy.mjs'), /const pluginRev = pluginSetHash\(\);/, 'pocket-check 响应要顺手带上，别让 App 多发一次请求');

  // Rust：探测把这个头带回状态里。
  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(rust, /pub const PLUGIN_REV_HEADER: &str = "x-dsh-pocket-plugin-rev";/);
  assert.match(rust, /let rev = r\.header\(PLUGIN_REV_HEADER\)/);
  assert.match(rust, /pub plugin_rev: String,/);
  assert.match(read('app/src-tauri/src/native_bridge.rs'), /"pluginRev": status\.map\(\|s\| s\.plugin_rev\.clone\(\)\)/);

  // 手机端：只有「上次见过且不一样」才清，第一次见到只记录。
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  assert.match(shell, /private fun syncPluginRevs\(parsed: List<LineStatus>\)/);
  assert.match(shell, /if \(st\.pluginRev\.isEmpty\(\)\) continue/);
  assert.match(shell, /if \(last != null && last != st\.pluginRev\) PluginCache\.clear\(st\.id\)/);
  assert.match(shell, /prefs\.edit\(\)\.putString\(st\.id, st\.pluginRev\)\.apply\(\)/);

  // 按机器清：条目里记了 machine，别把另一台机器的缓存一起清掉。
  const cache = read('app/src-tauri/android/native/PluginCache.kt');
  assert.match(cache, /File\(base, "machine"\)\.writeText\(machine\)/);
  assert.match(cache, /fun clear\(machine: String\): String/);
  assert.match(cache, /val owner = File\(d, "machine"\)\.takeIf \{ it\.isFile \}/);
});

test('桥就绪后必须补送中继端口：漏了这一步整页都会绕过中继', () => {
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  const retry = shell.slice(shell.indexOf('private fun scheduleBridgeRetry()'));
  const body = retry.slice(0, retry.indexOf('}, BRIDGE_READY_DELAY_MS)'));
  // 冷启动 init 早于桥就绪：端口没补送，Rust 的 relay_port 会一直是 0，
  // 页面就开到线路真实地址上——插件缓存永不命中，用户看到的就是「每次都重下十来秒」。
  assert.match(body, /startLineRelay\(\)/, '重试链里要有 startLineRelay');
  assert.ok(
    body.indexOf('startLineRelay()') < body.indexOf('syncLanCapable()'),
    '端口要在其他补送之前送到',
  );
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  assert.match(relay, /fun start\(\): Int = synchronized\(lock\) \{/, '中继的 start 要能反复调');
  assert.match(relay, /server\?\.let \{ return it\.localPort \}/, 'start 必须幂等：重试链与 init 都会调它');
});

test('打开页面的那一步写出目标地址：绕过中继时一眼能看出来', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(rust, /let where_to = host_port_of\(&url\)/);
  // 换电脑时要写成「换电脑，重新载入「X」的页面…（地址）」，同机仍写「打开」。
  assert.match(rust, /format!\("\{verb\}「\{\}」的页面…（\{where_to\}）", server\.name\)/);
});

test('端口自愈：状态里带着 Rust 认的中继口，是 0 就补送', () => {
  const bridge = read('app/src-tauri/src/native_bridge.rs');
  // 冷启动时壳可能先于桥就绪，init 那一次提交会丢。靠状态把端口带回来核对，
  // 比「排一次重试」可靠：重试也会丢，而状态每次都会读。
  assert.match(bridge, /"lineRelayPort": crate::relay_port\(\)/);
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  assert.match(shell, /private fun statusPort\(raw: String\): Int/);
  assert.match(shell, /if \(statusPort\(raw\) == 0\) startLineRelay\(\)/);
});

test('桥还没装好时 submit 包出的是 bridge: 错误，必须也判成未就绪', () => {
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  // submit() 把异常包成 {"error":"bridge: …"}；只认 "shell not installed" 会漏掉这一类，
  // 那次提交（比如中继端口）就石沉大海——整页从此开在真实线路上。
  assert.match(shell, /raw\?\.contains\("\\"error\\":\\"bridge"\) == true/);
});

test('端口必须由 Rust 回执确认，回错误就重排', () => {
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  assert.match(shell, /if \(err != null \|\| text\.contains\("\\"error\\""\)\) \{\s*\n\s*relayPort = 0\s*\n\s*relayNote = "端口没送到：/);
  assert.match(shell, /relayPort = port\s*\n\s*relayNote = ""/, '成功才记账，并清掉上一次的失败说明');
});

test('诊断面板显示页面到底开在哪里', () => {
  const panel = read('app/src-tauri/android/native/HeartbeatPanel.kt');
  assert.match(panel, /val port = shell\.relayPort/);
  assert.match(panel, /"未走中继（真实线路）"/);
});

test('中继起不来或端口没送到时，面板要说清原因', () => {
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  assert.match(relay, /fun errorText\(\): String = lastError/);
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  assert.match(shell, /relayNote = "中继起不来：\$\{LineRelay\.errorText\(\)/);
  assert.match(shell, /relayNote = "端口没送到：/);
  const panel = read('app/src-tauri/android/native/HeartbeatPanel.kt');
  assert.match(panel, /shell\.relayNote\.takeIf/);
});

test('中继没启用时，进度层当场说出来', () => {
  const shell = read('app/src-tauri/android/native/NativeShell.kt');
  // 页面开在真实线路上时，缓存和换网都失去意义；这件事必须写在用户正看着的那一层，
  // 而不是藏在诊断面板里。
  assert.match(shell, /if \(relayPort <= 0\) \{\s*\n\s*val why = relayNote\.ifEmpty \{ "端口没到 Rust" \}/);
  assert.match(shell, /" · 中继未启用（" \+ why \+ "）"/);
});

test('诊断面板显示这台机器的插件包哈希', () => {
  const panel = read('app/src-tauri/android/native/HeartbeatPanel.kt');
  // 手机按这个哈希决定要不要清缓存；看不到它就分不清「插件没上报」和「哈希真的变了」。
  assert.match(panel, /"插件包哈希",\s*\n\s*status\.pluginRev\.ifEmpty \{ "未上报（那台电脑的插件需更新）" \}/);
});

test('顶栏在线路读数下面显示实时速率', () => {
  const top = read('app/src-tauri/android/native/TopBarView.kt');
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  // 「现在到底在传什么」要能在顶栏直接看到：加载十几秒时，字节在动就是下载，
  // 不动就是页面自己在解析。缓存的解释力全靠这一行。
  assert.match(relay, /fun bytesPerSecond\(\): Long/);
  assert.match(top, /speed\.text = speedText\(LineRelay\.bytesPerSecond\(\)\)/);
  assert.match(top, /addView\(speed, LinearLayout\.LayoutParams\(ViewGroup\.LayoutParams\.MATCH_PARENT/);
  assert.match(top, /"%.1f MB\/s"/);
  assert.match(top, /"%.0f KB\/s"/);
});

test('缓存条目要校验格式与长度，坏条目当没命中', () => {
  const cache = read('app/src-tauri/android/native/PluginCache.kt');
  // 老版本写下的条目、或写到一半被中断的条目被当成命中，页面拿到的就是一段坏 JS：
  // 白屏，而且从界面上看不出任何原因。所以命中前先核对格式版本与字节数。
  assert.match(cache, /private const val FORMAT = "v2"/);
  assert.match(cache, /File\(base, "format"\)\.takeIf \{ it\.isFile \}\?\.readText\(\)\?\.trim\(\) != FORMAT/);
  assert.match(cache, /recorded != body\.length\(\)/);
  assert.match(cache, /base\.deleteRecursively\(\)/);
  assert.match(cache, /File\(base, "format"\)\.writeText\(FORMAT\)/);
  assert.match(cache, /File\(base, "size"\)\.writeText\(body\.size\.toString\(\)\)/);
});
