import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../app/index.html', import.meta.url), 'utf8');
const main = readFileSync(new URL('../../app/src/main.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../app/src/style.css', import.meta.url), 'utf8');

test('会话页页脚只有抽屉入口，且是同一个按钮开与关', () => {
  const foot = html.slice(html.indexOf('<footer class="foot session-foot">'), html.indexOf('</footer>'));
  assert.ok(foot.indexOf('id="footDrawer"') !== -1, '会话页页脚必须有抽屉入口');
  assert.equal(foot.indexOf('id="verLine"'), -1, '版本号属于设置页页脚，会话页不放');
  assert.match(main, /#footDrawer'\)\?\.addEventListener\('click', toggleDrawer\)/, '入口点击必须走 toggleDrawer');
  assert.match(main, /function toggleDrawer\(\)/, 'toggleDrawer 必须存在');
  // 开关状态要能反映到无障碍属性上，读屏与自动化都靠它判断抽屉开没开
  assert.match(main, /aria-expanded', 'true'/, '打开抽屉时要把 aria-expanded 置 true');
  assert.match(main, /aria-expanded', 'false'/, '关闭抽屉时要把 aria-expanded 置 false');
});

test('版本号在设置页页脚，检查更新也在一起', () => {
  const settings = html.slice(html.indexOf('<section id="settings"'));
  const foot = settings.slice(settings.indexOf('<footer class="foot">'), settings.indexOf('</footer>'));
  assert.match(foot, /id="verLine"/, '设置页页脚要有版本号');
  assert.match(foot, /id="updBtn"/, '设置页页脚要有检查更新');
});

test('线路行的结果列有上限，不能把地址列挤没', () => {
  // 第二次踩：长原因（不通 · 网络不可达…）按内容撑开，中间的地址列被挤成 "h"
  const rule = css.slice(css.indexOf('.lines .line-tail'));
  const block = rule.slice(0, rule.indexOf('}'));
  assert.match(block, /max-width:/, '结果列必须有宽度上限');
  assert.match(block, /white-space: normal|overflow-wrap/, '结果列要允许折行/断词，否则长文案会撑爆');
  assert.doesNotMatch(block, /overflow: visible/, '不许再用 overflow:visible 让结果列溢出挤占邻居');
});

test('页脚是单行横条，任何一项都不折行', () => {
  assert.match(css, /\.foot > \* \{ white-space: nowrap; \}/, '页脚子项必须不折行，否则「横屏模式」会断成两行');
});
