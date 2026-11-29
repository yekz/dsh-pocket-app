// 原生 composer 的停止键：配色跟加号 / 权限命令按钮同一套中性灰，不用陶土抢焦点。
// 结构守卫：本仓无 JVM，Kotlin 外观靠 App 目视；这里钉住配色不被改回近禁用态。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource } from '../helpers/native-source.js';

const chat = nativeSource();

const between = (source, startMark, endMark) => {
  const start = source.indexOf(startMark);
  if (start < 0) return '';
  const end = source.indexOf(endMark, start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
};

test('停止方块用 ink2 中性色，和加号、权限图标同档', () => {
  const stop = between(chat, 'stopIcon = View(activity).apply {', '\n    }');
  assert.match(stop, /Theme\.rounded\(palette\.ink2,/, '停止方块应和加号图标同用 ink2');
  assert.doesNotMatch(stop, /palette\.lineStrong/, 'lineStrong 是描边色，压在 hover 底上几乎看不见');
  assert.match(chat, /Glyphs\.Plus\(activity, palette\.ink2/, '加号仍用 ink2');
  assert.match(chat, /Glyphs\.Shield\(activity, palette\.ink2/, '权限图标仍用 ink2');
});

test('圆底保持中性 hover，不引入主题色', () => {
  const send = between(chat, 'sendBtn = FrameLayout(activity).apply {', '\n    bar.addView(sendBtn');
  assert.match(send, /Theme\.rounded\(palette\.hover/, '发送/停止共用的圆底仍是 hover 灰');
  assert.doesNotMatch(send, /palette\.clay/, '不涂陶土色，避免抢视觉焦点');
});

test('忙碌态仍切停止图标，点击区不变', () => {
  const update = between(chat, 'private fun updateSendButton()', '\n  }');
  assert.match(update, /stopIcon\.visibility = if \(!sending && !showSend\) View\.VISIBLE/, '忙碌且没输入时显示停止图标');
  assert.match(chat, /SEND_BTN_DP = 34f/, '34dp 点击区不缩');
});