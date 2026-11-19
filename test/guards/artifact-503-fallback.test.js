import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const LIB = 'app/src-tauri/src/lib.rs';

test('产物与会话取数把 5xx 交给 bad_status_note，不再显示裸 HTTP 503', () => {
  const lib = read(LIB);
  const sessions = lib.match(/fn fetch_sessions\([\s\S]*?\n\}/)?.[0] ?? '';
  const artifacts = lib.match(/fn fetch_artifacts\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(
    sessions.includes('.map_err(|e| fetch_call_error(e,'),
    'fetch_sessions 要把 ureq 错误交给 fetch_call_error 翻译',
  );
  assert.ok(
    artifacts.includes('.map_err(|e| fetch_call_error(e,'),
    'fetch_artifacts 要把 ureq 错误交给 fetch_call_error 翻译',
  );
  const helper = lib.match(/fn fetch_call_error\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(helper.includes('code >= 500'), 'fetch_call_error 要单独识别 5xx');
  assert.ok(
    helper.includes('bad_status_note(code, resp)'),
    '5xx 要走正文人话，不能只回 HTTP {code}',
  );
});

test('产物聚合失败时复用上次好快照，不在有产物与 503 之间反复翻', () => {
  const lib = read(LIB);
  const coll = lib.match(/fn collect_artifacts\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(
    coll.includes('st.artifacts_snapshot.clone()'),
    'collect_artifacts 入首要取上一轮好快照',
  );
  assert.ok(
    coll.includes('cached_artifacts(&prev, &server.id)'),
    '全部候选失败时要用上一轮该机器的产物行兜底',
  );
  assert.ok(
    lib.includes('fn cached_artifacts<'),
    '要有按机器 id 取缓存产物行的纯函数',
  );
});
