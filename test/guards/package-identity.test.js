// 包身份守卫：npm 包名、bundle patch 行名、client loader id 必须同一个值。
// 三处任一不同步，表现是「装上了但设置页没有入口」，而单测、npm pack 都不会报。
// 状态目录不跟着改名，见 STATE_REL：改名会让老用户丢 token 与设置。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

test('包名与 bundle patch 行名一致', () => {
  const pkgName = JSON.parse(read('package.json')).name;
  const patch = read('cordis.patch.yml');
  const rowName = /^\s+name:\s*(\S+)\s*$/m.exec(patch)?.[1];
  assert.equal(rowName, pkgName, 'patch 行的 name 必须等于 package.json 的 name');
});

test('包名与 client loader id 一致', () => {
  const pkgName = JSON.parse(read('package.json')).name;
  const buildSrc = read('client/build.mjs');
  const buildId = /DSH_POCKET_CLIENT_ID \?\? '([^']+)'/.exec(buildSrc)?.[1];
  assert.equal(buildId, pkgName, 'client/build.mjs 的 loaderId 默认值必须等于包名');
  assert.ok(read('client/client.js').includes(`id: ${JSON.stringify(pkgName)}`), '已提交的 client.js 必须带新 loader id');
});

test('状态目录不随包名改名', () => {
  const settings = read('lib/settings.mjs');
  assert.match(settings, /const STATE_REL = 'dsh-pocket';/, '状态目录必须保持 dsh-pocket，改名会让老用户丢配置');
});

test('一键更新用包名而不是字面量', () => {
  const src = read('lib/index.js');
  assert.doesNotMatch(src, /'update', 'dsh-pocket'/, '更新命令里的包名必须取 name，否则会把别家的包更新进来');
  assert.match(src, /'update', name/, '更新命令必须使用运行期包名');
});
