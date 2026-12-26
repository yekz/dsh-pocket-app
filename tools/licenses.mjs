// Checked-in copies are needed before Cargo/Tauri resolve their manifests.
// Normalize text so Windows and Linux builds ship the same notices.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = file => readFileSync(resolve(root, file), 'utf8').replaceAll('\r\n', '\n');
const write = process.argv[2] === '--write';
assert.ok(write || process.argv[2] === '--check', 'Use --write or --check');
const license = read('LICENSE');
assert.match(license, /^SPDX-License-Identifier: LicenseRef-MITNC-1\.0$/m);
assert.match(license, /^2\. NO CLAUDE EXCLUSION AND RESERVATION OF RIGHTS\./m);
const entries = [
  ['DSH Pocket · project-owned material · MITNC-1.0', 'LICENSE'],
  ['Tailcat Kotlin · Android · BSD-3-Clause', 'app/src-tauri/android/tailcat/LICENSE'],
  ['dsh-mobile-plugin · algorithm reference · MIT', 'vendor/dsh-mobile-plugin/LICENSE'],
  ['Brand artwork · dsh-claude-style · MIT', 'licenses/Nwflower.txt'],
  ['Brand artwork · Lobe Icons · MIT', 'licenses/LobeHub.txt'],
  ['DeepSeek Harness · source archive references · MIT', 'licenses/DeepSeek.txt'],
  ['Inter, JetBrains Mono and Noto Serif · SIL OFL 1.1', 'licenses/OFL-1.1.txt'],
  ['Tauri JS API and plugins · MIT · Copyright 2019-2022, The Tauri Programme in the Commons Conservancy', 'licenses/Tauri.txt'],
  ['jsQR, CameraX and ZXing core · Apache-2.0', 'licenses/Apache-2.0.txt'],
  ['ZXing · third-party acknowledgements', 'licenses/ZXing-NOTICE.txt'],
  ['webpki-roots · CDLA-Permissive-2.0', 'licenses/CDLA-Permissive-2.0.txt'],
];
const rust = JSON.parse(read('app/src-tauri/licenses/cargo-inventory.json'));
const hash = value => createHash('sha256').update(value).digest('hex');
assert.equal(rust.lockSha256, hash(read('app/src-tauri/Cargo.lock')), 'Run python3 tools/rust-notices.py for this Cargo.lock');
assert.equal(rust.noticesSha256, hash(read('app/src-tauri/licenses/RUST-NOTICES.txt')), 'Cargo notices changed');
assert.ok(rust.packages.length && rust.packages.every(p => p.license && p.source && p.texts.length));
const intro = 'DSH Pocket\nThird-party components retain their original licenses. Brand names and marks belong to their respective owners.\n';
const combined = intro + entries.map(([title, file]) => {
  const body = read(file).trim();
  assert.ok(body.length > 400, file);
  return '\n==== ' + title + ' ====\n\n' + body + '\n';
}).join('');
for (const [file, value] of [['app/LICENSE',license],['app/src-tauri/LICENSE',license],
                            ['app/src-tauri/licenses/NOTICES.txt',combined]]) {
  if (write) {
    mkdirSync(dirname(resolve(root, file)), {recursive:true});
    writeFileSync(resolve(root, file), value);
  }
  assert.ok(read(file) === value, file + ' differs. Run node tools/licenses.mjs --write');
}
console.log('Verified project license and ' + (entries.length-1) + ' notice sections');
