'use strict';
/**
 * 预览页样式落地的行为用例：标题栏内切换、深色默认、代码行号栏、文件信息。
 * 这些断言只看 buildPreviewHtml 的可见产物，不碰鉴权与端点。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const preview = await import(new URL('../lib/artifact-preview.mjs', import.meta.url).href);

const cssOf = (html) => html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';

test('有 diff 坐标时切换按钮在标题栏内，不再单独占一行', () => {
  const html = preview.buildPreviewHtml({
    name: 'app.js', content: 'const a=1;',
    diffUrl: '/__dsh-pocket/changes-diff?sessionId=s1&seq=9&index=2',
  });
  const header = html.match(/<header class="pv-bar">([\s\S]*?)<\/header>/)?.[1] ?? '';
  assert.ok(header.includes('pv-tab-file'), '标题栏里要有预览按钮');
  assert.ok(header.includes('pv-tab-diff'), '标题栏里要有 diff 按钮');
  assert.ok(!html.includes('class="pv-mode"'), '不要再渲染独立的模式栏');
});

test('切换按钮文案用「预览 / diff」，与设计稿一致', () => {
  const html = preview.buildPreviewHtml({
    name: 'app.js', content: 'x',
    diffUrl: '/__dsh-pocket/changes-diff?sessionId=s1&seq=1&index=0',
  });
  assert.match(html, />预览</, '按钮写「预览」');
  assert.match(html, />diff</, '按钮写「diff」');
  assert.ok(!html.includes('看文件'), '旧文案「看文件」不再出现');
  assert.ok(!html.includes('看 diff'), '旧文案「看 diff」不再出现');
});

test('预览页深色为默认，颜色集中定义在 :root 变量里', () => {
  const html = preview.buildPreviewHtml({ name: 'app.js', content: 'x' });
  const css = cssOf(html);
  assert.match(css, /:root\{[^}]*--pv-bg:#191919/, '深色背景要有变量');
  assert.match(css, /html,body\{[^}]*background:var\(--pv-bg\)/, '页面默认用深色背景');
  assert.match(css, /--pv-accent:#d97757/, '品牌色沿用 app-v3 色板');
});

test('代码视图带行号栏，行号按内容行数生成', () => {
  const html = preview.buildPreviewHtml({ name: 'app.js', content: 'const a=1;\nconst b=2;' });
  assert.match(html, /pv-gutter/, '要有行号栏元素');
  assert.match(html, /pv-code-wrap/, '行号与代码要在同一横向滚动容器里');
  assert.match(html, /(?:String\()?CONTENT\)?\.split\(/, '行号按内容换行数生成，不能写死');
});

test('标题栏副标题展示语言、行数与编码，且用 textContent 写入', () => {
  const html = preview.buildPreviewHtml({ name: 'app.js', content: 'x\ny\nz' });
  assert.match(html, /id="pv-sub"/, '要有副标题节点');
  assert.match(html, /getElementById\("pv-sub"\)[\s\S]{0,120}textContent/, '副标题用 textContent 写入，不拼 HTML');
  assert.match(html, /LANG/, '副标题取文件语言');
});
