// 构建环境位：漏配的东西如果不在这里拦住，会一路打出一个「能装、能开，
// 但点检查更新永远说没配服务器」的包 —— 装完才发现，代价是一次发版。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateUrlProblem } from '../app/build-env.mjs';

test('没配更新清单地址时给出能照做的报错', () => {
  const problem = updateUrlProblem({});
  assert.match(problem, /VITE_UPDATE_URL/, '报错要说清缺哪个变量');
  assert.match(problem, /app\/\.env/, '要告诉人写进哪个文件');
});

test('空字符串等同没配', () => {
  assert.notEqual(updateUrlProblem({ VITE_UPDATE_URL: '   ' }), '');
});

test('不是 http(s) 地址时也算配错', () => {
  assert.match(updateUrlProblem({ VITE_UPDATE_URL: 'dsh-pocket.chonghuo.vip/update.json' }), /http/);
});

test('配好了就没有问题', () => {
  assert.equal(updateUrlProblem({ VITE_UPDATE_URL: 'https://dsh-pocket.chonghuo.vip/update.json' }), '');
});
