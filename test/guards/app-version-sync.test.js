// App 壳版本单源守卫：JS 包、Tauri 配置、Cargo 清单与锁文件必须同版本。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');
const readJson = (p) => JSON.parse(read(p));

/** Cargo.lock 里本 crate 的版本，不能拿依赖块的版本顶替。 */
function lockVersion(src) {
  const m = src.match(/\[\[package\]\]\s*\nname = "dsh-pocket-app"\s*\nversion = "([^"]+)"/);
  assert.ok(m, 'Cargo.lock 应含 dsh-pocket-app 包');
  return m[1];
}

test('四处版本一致：package.json / tauri.conf.json / Cargo.toml / Cargo.lock', () => {
  const packageVersion = readJson('app/package.json').version;
  const tauriVersion = readJson('app/src-tauri/tauri.conf.json').version;
  const manifest = read('app/src-tauri/Cargo.toml');
  const manifestVersion = manifest.match(/^version = "([^"]+)"/m)?.[1];
  assert.ok(manifestVersion, 'Cargo.toml 应有 [package] version');

  const versions = {
    'app/package.json': packageVersion,
    'app/src-tauri/tauri.conf.json': tauriVersion,
    'app/src-tauri/Cargo.toml': manifestVersion,
    'app/src-tauri/Cargo.lock': lockVersion(read('app/src-tauri/Cargo.lock')),
  };
  assert.equal(new Set(Object.values(versions)).size, 1, `版本不一致：${JSON.stringify(versions)}`);
  assert.equal(packageVersion, '0.3.276', '当前发版版本应为 0.3.276');
});
