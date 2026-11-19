import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const bridge = readFileSync(new URL('../../app/src-tauri/src/native_bridge.rs', import.meta.url), 'utf8');

test('数字字段要认 JSON 数字，不只认字符串', () => {
  // Kotlin 用 JSONObject 传 {"port":47821}，是数字。早先 field() 只取 as_str()，
  // 端口读成 0 → 中继口登记不上 → 页面退化成直连真实地址，缓存与换网不重载一起失效。
  assert.match(bridge, /fn field_u64\(params: &str, key: &str\) -> u64/, '要有数字读取器');
  assert.match(bridge, /node\.as_u64\(\)/, '先按数字读');
  assert.match(bridge, /\.or_else\(\|\| node\.as_str\(\)\.and_then\(\|s\| s\.trim\(\)\.parse::<u64>\(\)\.ok\(\)\)\)/,
    '字符串形式也要能读');
});

test('端口与日志时区都走数字读取器', () => {
  assert.match(bridge, /let port = field_u64\(params, "port"\) as u16;/, '端口不能用 field()');
  assert.match(bridge, /let minutes = field_i64\(params, "offsetMinutes"\) as i32;/, '时区同理会读成 0');
});
