// 设置页 v3 落地守卫：钉住设计稿审查后要落地的结构事实。
// 这些断言先红后绿；实现只改 client/index.jsx 与 client/pocket-locales.js。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ui = readFileSync(new URL('../../client/index.jsx', import.meta.url), 'utf8');
const { zh, en } = await import('../../client/pocket-locales.js');

test('链接地址只显示一行：代码样式用 nowrap + ellipsis，不再换行', () => {
  const m = /code:\s*\{([^}]*)\}/.exec(ui);
  assert.ok(m, 'styles.code 必须存在');
  assert.match(m[1], /whiteSpace:\s*'nowrap'/, '地址不换行');
  assert.match(m[1], /textOverflow:\s*'ellipsis'/, '超出显示省略号');
  assert.match(m[1], /overflow:\s*'hidden'/, '超出被裁掉');
  assert.doesNotMatch(m[1], /wordBreak/, '不能再按字符断行');
});

test('三个分组有独立标题', () => {
  assert.match(ui, /const sectionTitle\s*=/, '要有分组标题渲染器');
  for (const key of ['quickStart', 'connections', 'systemSection', 'notifyTitle']) {
    assert.match(ui, new RegExp(`t\\('${key}'\\)`), `${key} 要在设置页渲染`);
    assert.ok(Object.hasOwn(zh, key), `zh 缺 ${key}`);
    assert.ok(Object.hasOwn(en, key), `en 缺 ${key}`);
  }
});

test('三线路同构卡片带状态胶囊', () => {
  assert.match(ui, /const lineCard\s*=/, '要有线路卡片渲染器');
  assert.match(ui, /const statePill\s*=/, '要有状态胶囊渲染器');
  assert.ok(Object.hasOwn(zh, 'stateOn'), 'zh 缺 stateOn');
  assert.ok(Object.hasOwn(en, 'stateOn'), 'en 缺 stateOn');
  assert.ok(Object.hasOwn(zh, 'stateOff'), 'zh 缺 stateOff');
  assert.ok(Object.hasOwn(en, 'stateOff'), 'en 缺 stateOff');
});

test('通知区写明两道闸门的关系', () => {
  assert.ok(Object.hasOwn(zh, 'notifyTwoGates'), 'zh 缺 notifyTwoGates');
  assert.ok(Object.hasOwn(en, 'notifyTwoGates'), 'en 缺 notifyTwoGates');
  assert.match(ui, /t\('notifyTwoGates'\)/, '通知区要渲染串联说明');
});
