// 结构守卫：嵌入模式改走「本机反代 + 面板搬到 127.0.0.1」之后，这套接线不能被
// 后续合并悄悄拆掉。拆掉的症状很隐蔽：页面还能开，只是又停在登录页。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('Rust 反代与插件共用同一个 cookie 名（同一个事实只有一个家）', () => {
  const proxy = read('lib/proxy.mjs');
  const rust = read('app/src-tauri/src/embed_proxy.rs');
  const jsName = /const TOKEN_COOKIE\s*=\s*'([^']+)'/.exec(proxy)?.[1];
  const rsName = /pub const TOKEN_COOKIE:\s*&str\s*=\s*"([^"]+)"/.exec(rust)?.[1];
  assert.equal(jsName, 'dsh_pocket_token', '插件侧 cookie 名变了？先确认这是有意的');
  assert.equal(rsName, jsName, 'Rust 反代的 cookie 名必须与 lib/proxy.mjs 一致');
});

test('反代只接受内网 http，公网 https 不参与字节转发', () => {
  const rust = read('app/src-tauri/src/embed_proxy.rs');
  assert.match(rust, /eq_ignore_ascii_case\("http:\/\/"\)/, 'scheme 必须显式只认 http://');
  assert.match(rust, /rewrite_request_head/, '首次请求要能注入 token');
  assert.match(rust, /Host: \{\}:\{\}/, 'Host 必须改写成上游 host:port');
  assert.match(rust, /Origin|Referer/, '注释里要说明为什么不改 Origin/Referer');
});

test('面板静态服务由 Rust 从打包资源伺服，并注入本地页回退地址', () => {
  const rust = read('app/src-tauri/src/embed_proxy.rs');
  assert.match(rust, /asset_resolver\(\)/, '必须读 Tauri 打包资源，不能另开一份前端目录');
  assert.match(rust, /__POCKET_PANEL_FALLBACK__/, '远程 IPC 失败时页面要能回本地页');
  assert.match(rust, /__POCKET_PANEL__/, '面板页要能识别自己的来源');
});

test('Tauri 2 远程 IPC：能力只匹配 127.0.0.1，且不算本地能力', () => {
  const cap = JSON.parse(read('app/src-tauri/capabilities/remote-panel.json'));
  assert.deepEqual(cap.remote?.urls, ['http://127.0.0.1:*'], '只放行 loopback，别的来源一律不给');
  assert.equal(cap.local, false, '远程能力不能顺带算成本地能力');
  assert.deepEqual(cap.windows, ['main']);
  assert.ok(cap.permissions.includes('remote-embed-panel'), '必须显式授予 App 命令权限');
});

test('远程能力覆盖 generate_handler 里的每个命令（漏一个就有一块功能瘫掉）', () => {
  const lib = read('app/src-tauri/src/lib.rs');
  const permission = read('app/src-tauri/permissions/remote-embed.toml');
  const block = /invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\)/.exec(lib)?.[1] ?? '';
  const commands = block
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  assert.ok(commands.length > 10, '命令表解析失败，守卫会变成空转');
  for (const cmd of commands) {
    assert.ok(permission.includes(`"${cmd}"`), `权限文件缺少命令 ${cmd}`);
  }
});

test('前端不再走反代搬页：本地壳只加载一个远程页', () => {
  // 反代搬页（面板搬到 127.0.0.1 + 失败回退）属于已退役的嵌入模式：
  // 它给 iframe 池供 cookie，但跨站 iframe 在局域网 http 下带不上登录凭据。
  // Rust 侧的 embed_proxy 本轮不动，由壳的同事另行处置；这里只守住前端不接回去。
  const main = read('app/src/main.js');
  assert.doesNotMatch(main, /embed_proxy_state/, '不再向 Rust 要反代端口');
  assert.doesNotMatch(main, /set_loopback_panel/, '不再切回环面板');
  assert.doesNotMatch(main, /proxyPorts\?\.\[s\.id\]/, '不再给机器标注反代端口');
});
