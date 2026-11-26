// 单插件合并守卫：积分网页 hack 与宿主路由必须只由 dsh-pocket 提供。
//
// 为什么单独守这些文本：合并前功能分散在两个包里，回退时最容易只退一半——
// 客户端还去读旧插件的路由，或宿主忘了挂主题补丁。守卫把「一个插件」这件事
// 钉在源码与产物上，避免下次打包时漏掉任意一侧。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('client 源码把积分模块挂进自己的 apply', () => {
  const source = read('client/index.jsx');
  assert.match(source, /import \{ creditsFactory \} from '\.\/credits-legacy\.js'/, '源码引入积分模块');
  assert.match(source, /creditsFactory\(.*\)\.apply\(ctx\)/, '源码在 apply 里挂载积分模块');
});

test('client 产物含积分 hack，且不再读旧插件的关键词路由', () => {
  const bundle = read('client/client.js');
  assert.match(bundle, /creditsFactory/, '产物含积分模块工厂');
  assert.match(bundle, /dsh-connect-credits: model tags/, '产物含积分 effect');
  assert.match(bundle, /\/plugins\/dsh-pocket\/keywords/, '产物读本插件的关键词路由');
  assert.ok(!bundle.includes('/plugins/dsh-connect-credits/keywords'), '产物不能残留旧插件路由');
});

test('宿主 apply 挂载关键词与主题路由，并在退出时释放', () => {
  const source = read('lib/index.js');
  assert.match(source, /import \{ mountCreditsRoutes \} from '\.\/credits-routes\.mjs'/, '引入宿主路由模块');
  assert.match(source, /mountCreditsRoutes\(ctx,/, '挂载宿主路由');
  assert.match(source, /disposers\.push\(\(\) => disposeCreditsRoutes\?\.\(\)\)/, '注册清理函数');
});

test('manifest 导出词表词典与插件图标，并把详情文档打进包', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json', '导出 locale 词典');
  assert.equal(pkg.exports['./icon'], './icon.svg', '导出插件图标');
  assert.ok(pkg.files.includes('locale/*.json'), 'files 含 locale');
  assert.ok(pkg.files.includes('docs/DETAIL.md'), 'files 含详情文档');
  assert.ok(pkg.files.includes('icon.svg'), 'files 含图标');
});

test('关键词文件路径仍以 capabilities 的 KEYWORDS_REL 为唯一来源', () => {
  const routes = read('lib/credits-routes.mjs');
  assert.match(routes, /import \{ KEYWORDS_REL, KEYWORD_GROUPS \} from '\.\/native\/capabilities\.mjs'/, '路由模块引用同一常量');
  assert.ok(!routes.includes("'dsh-connect-credits/keywords.json'"), '路由模块不重复写死路径');
});
