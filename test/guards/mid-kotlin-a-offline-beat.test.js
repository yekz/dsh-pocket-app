// M-27: refreshLines() 把状态推送里的原始 beat 原样绑回心跳条。
// 机器已经离线时，上次快照里缓存的绿格会被重新点亮。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(
  new URL('../../app/src-tauri/android/native/DrawerView.kt', import.meta.url),
  'utf8',
);

test('M-27 离线机器的心跳条刷新要把历史绿格降级', () => {
  const start = src.indexOf('fun refreshLines()');
  assert.notEqual(start, -1, '找不到 refreshLines');
  const body = src.slice(start, src.indexOf('\n  }', start));
  assert.match(body, /(line|slot)\.online/, '刷新要按机器在线状态判断');
  assert.match(body, /Beat\.DOWN/, '离线要把历史格降级成 DOWN');
  assert.doesNotMatch(body, /slot\.strip\.bind\(line\.beat\s*,/, '不能把缓存的原值原样绑回去');
});
