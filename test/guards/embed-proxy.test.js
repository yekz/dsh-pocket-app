// 结构守卫：退役的嵌入模式（本机反代 + 面板搬 127.0.0.1）不得回流。
// 拆掉的症状很隐蔽：页面还能开，只是又停在登录页。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const exists = (path) => existsSync(new URL(path, root));

test('Rust 反代模块已删除', () => {
  assert.equal(exists('app/src-tauri/src/embed_proxy.rs'), false, 'embed_proxy.rs 不应存在');
  assert.doesNotMatch(read('app/src-tauri/src/lib.rs'), /mod embed_proxy/, 'lib.rs 不得重新登记反代模块');
});

test('回环面板开关已删除', () => {
  assert.doesNotMatch(
    read('app/src-tauri/src/lib.rs'),
    /loopbackPanel|set_loopback_panel/,
    'Rust 侧不得恢复回环面板开关',
  );
  assert.doesNotMatch(read('app/src-tauri/src/tests.rs'), /loopbackPanel/, 'Rust 用例不得恢复回环面板开关');
});

test('远程面板能力已删除', () => {
  assert.equal(exists('app/src-tauri/capabilities/remote-panel.json'), false, 'remote-panel 能力文件不应存在');
  assert.doesNotMatch(
    read('app/src-tauri/capabilities/default.json'),
    /remote-panel|remote-embed-panel/,
    '默认能力不得恢复远程面板授权',
  );
});

test('主进程不引用 shell-embed', () => {
  assert.doesNotMatch(read('app/src/main.js'), /shell-embed/, '主进程不得重新接回嵌入壳');
});

test('generate_handler 登记的命令都在清单里（漏一个就有一块功能瘫掉）', () => {
  const lib = read('app/src-tauri/src/lib.rs');
  // 这张清单只供守卫比对，不是运行时授权表；文件缺失时不去读生成物或旧文件。
  const permission = read('app/src-tauri/permissions/remote-embed.toml');
  const block = /invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\)/.exec(lib)?.[1] ?? '';
  const commands = block.split(',').map((s) => s.trim()).filter(Boolean);
  assert.ok(commands.length > 10, '命令表解析失败，守卫会变成空转');
  for (const cmd of commands) {
    assert.ok(permission.includes(`"${cmd}"`), `清单缺少命令 ${cmd}`);
  }
  assert.doesNotMatch(permission, /"pocket_fetch_stream"/, '退役的流式桥命令不得回到清单');
  assert.ok(permission.includes('"get_view_mode"'), '视图模式读命令必须保留');
  assert.ok(permission.includes('"set_view_mode"'), '视图模式写命令必须保留');
});
