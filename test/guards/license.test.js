import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
const root = resolve(import.meta.dirname, '../..');
const read = p => readFileSync(resolve(root, p),'utf8').replaceAll('\r\n','\n');
const json = p => JSON.parse(read(p));

test('all README files distinguish old downloads and link the repository license', () => {
  const docs = readdirSync(root).filter(s => /^README(?:-[a-z]+)?\.md$/.test(s));
  assert.equal(docs.length,15);
  for (const name of docs) {
    const body = read(name);
    assert.ok(body.includes('href="./LICENSE"') && body.includes('[MITNC-1.0](./LICENSE)'), name);
    assert.ok(body.includes('app-v4.0.30/LICENSE') && body.includes('GPLv2') && body.includes('./LICENSING.md'), name);
    assert.doesNotMatch(body,/the-shop\/mitnc\/blob\/main/);
  }
});

test('npm, Cargo and Tauri point at matching license text and agree on the new version', () => {
  const pkg = json('app/package.json');
  const lock = json('app/package-lock.json');
  const conf = json('app/src-tauri/tauri.conf.json');
  const version = pkg.version;
  assert.ok(!/^4\.0\.(?:[0-9]|[12][0-9]|30)$/.test(version));
  assert.equal(pkg.license,'SEE LICENSE IN LICENSE');
  for (const v of [lock.version, lock.packages[''].version, conf.version]) assert.equal(v,version);
  assert.equal(lock.packages[''].license,pkg.license);
  for (const file of ['Cargo.toml','Cargo.lock']) {
    assert.ok(read('app/src-tauri/'+file).includes('name = "dsh-pocket-app"\nversion = "'+version+'"'));
  }
  assert.match(read('app/src-tauri/Cargo.toml'),/^license-file = "LICENSE"$/m);
  assert.equal(conf.bundle.licenseFile, 'LICENSE');
  assert.equal(read('app/LICENSE'),read('LICENSE'));
  assert.equal(read('app/src-tauri/LICENSE'),read('LICENSE'));
});

test('offline notices include complete original license texts', () => {
  execFileSync(process.execPath,['tools/licenses.mjs','--check'],{cwd:root});
  const file = read('app/src-tauri/licenses/NOTICES.txt');
  for(const p of ['LICENSE','vendor/dsh-mobile-plugin/LICENSE','app/src-tauri/android/tailcat/LICENSE','licenses/Apache-2.0.txt','licenses/OFL-1.1.txt','licenses/LobeHub.txt','licenses/DeepSeek.txt','licenses/CDLA-Permissive-2.0.txt']) {
    assert.ok(file.includes(read(p).trim()),p);
  }
  assert.ok(read('tools/patch-android-gradle.mjs').includes('NOTICES.txt'));
  assert.ok(read('app/src-tauri/android/native/SettingsView.kt').includes('licenses/NOTICES.txt'));
  assert.ok(read('app/index.html').includes('licenseBtn'));
});

test('release verifies notices before publishing and cannot overwrite published assets', () => {
  const yml = read('.github/workflows/release.yml');
  assert.ok(yml.includes('tools/licenses.mjs --check'));
  assert.ok(yml.includes('NOTICES.txt') && yml.includes('--draft') && yml.includes('--verify-tag'));
  assert.doesNotMatch(yml,/--clobber|--generate-notes 2>\/dev\/null \|\| true/);
});
