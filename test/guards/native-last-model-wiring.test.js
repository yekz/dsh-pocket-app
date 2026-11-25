// 接线守卫：上次模型只走既有两条本地端点，不新增监听面、不碰鉴权。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const index = read('lib/index.js');
const caps = read('lib/native/capabilities.mjs');
const newSession = read('lib/native-new-session.mjs');

test('lib/index.js 造一份上次模型状态并接进两条端点', () => {
  assert.match(index, /import \{ createNativeLastModel \} from '\.\/native-last-model\.mjs'/);
  assert.match(index, /createNativeLastModel\(ctx, logger\)/);
  assert.match(index, /applyLastModel:/);
  assert.match(index, /rememberModel:/);
  assert.match(index, /modelCurrentFor:/);
});

test('models.select 记住选择，models.list 回读采用过的会话', () => {
  const select = caps.slice(caps.indexOf("case 'models.select'"), caps.indexOf("case 'commands.list'"));
  assert.match(select, /rememberModel\?\.\(/, '点选成功要交给状态模块记住');
  const list = caps.slice(caps.indexOf("case 'models.list'"), caps.indexOf("case 'models.select'"));
  assert.match(list, /modelCurrentFor\?\.\(/, '回读要查这条会话是否采用过');
  assert.match(list, /result\.current =/, '采用过的会话要把 current 换成记住的模型');
});

test('新建会话拿到 id 后应用上次模型，失败不影响成功回包', () => {
  const applyAt = newSession.indexOf('applyLastModel?.(');
  const sendAt = newSession.indexOf('sendJson(res, 200');
  assert.ok(applyAt > -1, '建完会话要应用记住的模型');
  assert.ok(applyAt < sendAt, '应用要发生在成功回包之前');
});

test('没有新增监听面：路径常量仍是那两条', () => {
  assert.match(newSession, /NEW_SESSION_PATH = '\/__dsh-pocket\/native\/new-session'/);
  assert.match(caps, /NATIVE_CAPABILITIES_PATH = '\/__dsh-pocket\/native\/capabilities'/);
});
