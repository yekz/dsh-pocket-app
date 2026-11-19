// 守卫：P1-6 大文件内部类具名化（Architect A2 建议）。
// 「大文件里的私有内部类提顶层、匿名上游具名化」是拆分单文件的第一步，
// 守卫钉住这个结构，防止后续改动把匿名类又塞回去。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dir = new URL('../../app/src-tauri/android/native/', import.meta.url);
const draw = readFileSync(new URL('DrawerView.kt', dir), 'utf8');
const relay = readFileSync(new URL('LineRelay.kt', dir), 'utf8');

test('DrawerView 四个内部类已提为顶层私有类', () => {
  for (const name of ['LineSlot', 'TreePlan', 'FootButton', 'CornerWedge']) {
    const top = new RegExp('^private class ' + name + '\\b', 'm');
    assert.match(draw, top, name + ' 应为同文件顶层 private class');
    assert.doesNotMatch(draw, new RegExp('^  private class ' + name + '\\b', 'm'), name + ' 不应再嵌在 DrawerView 内');
  }
});

test('LineRelay 匿名 Upstream 已具名化', () => {
  assert.doesNotMatch(relay, /object : Upstream\(\)/, '不应再有匿名 Upstream');
  assert.match(relay, /private class TunnelUpstream\b|private class SocketUpstream\b/, '应有具名的 Upstream 实现');
  assert.match(relay, /private abstract class Upstream\b/, 'Upstream 抽象基类保留');
});
