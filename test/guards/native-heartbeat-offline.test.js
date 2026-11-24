// 机器离线时不显示历史绿格：关机了还看到绿点不合理。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource } from '../helpers/native-source.js';

test('离线机器的心跳历史格降级为不通', () => {
  const src = nativeSource();
  assert.match(src, /if \(server\.online\)[\s\S]{0,200}?\.copy\(level = Beat\.DOWN/,
    '在线时保留历史，离线时把每格 level 降为 DOWN');
  assert.match(src, /copy\(level = Beat\.DOWN, ms = null\)/, '降级同时清掉延迟，避免面板读旧值');
});
