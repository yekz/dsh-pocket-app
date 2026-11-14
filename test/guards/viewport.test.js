import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../app/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../app/src/style.css', import.meta.url), 'utf8');

test('本地面板禁止双指缩放，避免整页被捏大', () => {
  const meta = html.match(/<meta name="viewport" content="([^"]+)"/);
  assert.ok(meta, '必须声明 viewport');
  assert.match(meta[1], /maximum-scale=1/, '必须锁最大缩放，否则 Android WebView 一捏整页变大');
  assert.match(meta[1], /user-scalable=no/, '必须显式关闭用户缩放');
});

test('钉死文字自动放大，否则布局一变字号就重算、看上去在闪', () => {
  assert.match(css, /text-size-adjust:\s*100%/, '必须把 text-size-adjust 钉成 100%');
});
