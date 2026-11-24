// 结构守卫：native 能力端点是跨 lib / Rust / Kotlin 三处的接线。
// 路径写死在多处，任何一处漂移都表现为「原生聊天一直转圈、没有任何事件」，
// 而各处单测各自都绿——所以单独用源码断言钉住跨语言同值。
// 参照 test/guards/sessions-wiring.test.js 的写法。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** 截出 Rust 流式桥白名单函数体，既验存在也验放行项。 */
function whitelistBody() {
  const rust = read('app/src-tauri/src/lib.rs');
  const start = rust.indexOf('fn native_stream_path_allowed(');
  assert.ok(start >= 0, 'lib.rs 必须有 native_stream_path_allowed');
  const open = rust.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < rust.length; i += 1) {
    if (rust[i] === '{') depth += 1;
    else if (rust[i] === '}') {
      depth -= 1;
      if (depth === 0) return rust.slice(open, i + 1);
    }
  }
  throw new Error('白名单函数没有闭合');
}

test('native capabilities 端点跨语言同值：插件 / Rust 白名单 / Kotlin', () => {
  const plugin = read('lib/native/capabilities.mjs');
  const declared = plugin.match(/export const NATIVE_CAPABILITIES_PATH = '([^']+)'/)?.[1];
  assert.equal(declared, '/__dsh-pocket/native/capabilities', '插件必须声明 native 能力端点');

  const body = whitelistBody();
  assert.ok(body.includes(`"${declared}"`), 'Rust 流式桥必须精确放行插件能力端点');

  // 网页侧 fetch 桥已随 React 聊天页删除；原生侧 Kotlin 仍走同一端点。
  const kt = read('app/src-tauri/android/native/NativeCapabilities.kt');
  const ktPath = kt.match(/const val PATH = "([^"]+)"/)?.[1];
  assert.equal(ktPath, declared, 'Kotlin 能力端点必须与插件同值');
});

test('能力结果事件名跨语言同值：插件 / Kotlin', () => {
  const plugin = read('lib/native/capabilities.mjs');
  assert.match(plugin, /event: CAP_RESULT\\ndata:/, '插件必须用 CAP_RESULT 事件名发 SSE');
  assert.match(read('app/src-tauri/android/native/NativeCapabilities.kt'), /CAP_RESULT/, 'Kotlin 必须解析 CAP_RESULT 事件');
});

test('插件把 native 能力处理器接进代理：createCapabilitiesHandler → service → proxy 短路', () => {
  const index = read('lib/index.js');
  assert.match(
    index,
    /import \{[^}]*createCapabilitiesHandler[^}]*\} from '\.\/native\/capabilities\.mjs'/,
    'index 必须从 native capabilities 模块导入处理器工厂',
  );
  assert.match(index, /createCapabilitiesHandler\(ctx,/, 'index 必须真的创建 native 能力处理器');
  assert.match(index, /nativeCapabilities/, 'native 能力处理器必须接入 service');

  const service = read('lib/service.mjs');
  assert.match(service, /nativeCapabilities = null/, 'service 必须接收 native 能力处理器选项');
  assert.ok(
    (service.match(/nativeCapabilities/g) || []).length >= 2,
    'service 必须把处理器透传给代理，不能只声明选项',
  );

  const proxy = read('lib/proxy.mjs');
  assert.match(
    proxy,
    /nativeCapabilities && pathnameOf\(req\.url\) === NATIVE_CAPABILITIES_PATH/,
    'proxy 必须有 native 能力端点短路分支',
  );
  assert.match(proxy, /nativeCapabilities\.handleRequest\(req, res\)/, 'proxy 必须把请求交给 native 能力处理器');
});
