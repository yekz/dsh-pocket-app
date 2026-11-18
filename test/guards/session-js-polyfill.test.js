import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * 打开/新建会话的注入脚本必须自带 throwIfAborted polyfill。
 *
 * 旧 Android WebView（Chrome 95）缺 AbortSignal.throwIfAborted，DSH 的
 * replaceMain 第一行就调它，缺了直接抛 TypeError。而 open_session_js 里
 * `try { hook(id); } catch(e){}` 会把这个异常吞掉——界面停在 hero、logcat 看不到错。
 * 手机侧 3 秒轮询的 polyfill 赶不上跨机器导航后的新 document，所以必须在
 * 「调 hook 的同一个 eval」里同步装补丁。
 */

const root = new URL('../../', import.meta.url);
const lib = readFileSync(new URL('app/src-tauri/src/lib.rs', root), 'utf8');

const fnBody = (name) => {
  const at = lib.indexOf(`fn ${name}(`);
  assert.ok(at > 0, `找不到 ${name}`);
  const end = lib.indexOf('\nfn ', at + 10);
  return lib.slice(at, end > 0 ? end : at + 3500);
};

test('定义一次性 polyfill 常量，判原型再装', () => {
  assert.match(lib, /WEBVIEW_POLYFILL_JS:\s*&str\s*=\s*r#"/, 'polyfill 抽成常量，两处共用');
  assert.match(lib, /AbortSignal\.prototype\.throwIfAborted/, '判原型有无此方法');
  assert.match(lib, /this\.aborted\) \{ throw this\.reason/, '中止时抛原样 reason');
});

for (const [name, hook] of [['open_session_js', 'PocketOpenSession'], ['new_session_js', 'PocketNewSession']]) {
  test(`${name} 在 hook 之前同步注入 polyfill`, () => {
    const body = fnBody(name);
    // 补丁以 {polyfill} 参数注入到 format! 串首；hook 在脚本体内。
    assert.match(body, /\{polyfill\};/, `${name} 脚本开头要注入 polyfill`);
    const polyAt = body.indexOf('{polyfill}');
    const hookAt = body.indexOf(hook);
    assert.ok(polyAt > 0 && hookAt > 0, `${name} 要同时含注入点与 hook 调用`);
    assert.ok(polyAt < hookAt, `${name}: 补丁必须在 hook 之前，否则 hook 抛错被吞`);
  });
}
