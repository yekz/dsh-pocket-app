// L-15 / L-16 回归：tools 小脚本的两处低危 finding。
// L-15 在临时工程里实跑 clean-build：dist/update.json 是 publish-update 写的发布清单，
// 默认 clean 不能把它当垃圾删掉；陈旧安装包仍要被清掉。
// L-16 读 patch-android-gradle.mjs 文本：注释只写当前态（原生壳已挂），
// 不再让维护者把 NATIVE_CHROME_ENABLED 改回 true；开关和生成值都不动。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tools = join(here, '..', 'tools');

function cleanProject() {
  const base = mkdtempSync(join(tmpdir(), 'low-tools-clean-'));
  mkdirSync(join(base, 'tools'));
  mkdirSync(join(base, 'dist'));
  mkdirSync(join(base, 'tmp'));
  copyFileSync(join(tools, 'clean-build.mjs'), join(base, 'tools', 'clean-build.mjs'));
  copyFileSync(join(tools, 'clean-temp-dirs.mjs'), join(base, 'tools', 'clean-temp-dirs.mjs'));
  copyFileSync(join(tools, 'native-lib.mjs'), join(base, 'tools', 'native-lib.mjs'));
  writeFileSync(join(base, 'dist', 'update.json'), JSON.stringify({ version: '9.9.9' }));
  for (const name of ['dsh-pocket-android-arm64.apk', 'dsh-pocket-macos-arm64.dmg']) {
    writeFileSync(join(base, 'dist', name), 'current package');
  }
  writeFileSync(join(base, 'dist', 'stale-old.apk'), 'old package');
  return base;
}

test('L-15：默认 clean 保留 dist/update.json 发布清单，同时删掉陈旧安装包', () => {
  const base = cleanProject();
  try {
    const out = execFileSync(process.execPath, [join(base, 'tools', 'clean-build.mjs')], {
      cwd: base, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      // 平台清理只在传入的临时根里跑，测试不许碰真实 TMPDIR。
      env: { ...process.env, TMPDIR: join(base, 'tmp'), TMP: join(base, 'tmp'), TEMP: join(base, 'tmp') },
    });
    assert.equal(existsSync(join(base, 'dist', 'update.json')), true, 'update.json 是发布清单，默认 clean 不能删');
    assert.equal(readFileSync(join(base, 'dist', 'update.json'), 'utf8'), '{"version":"9.9.9"}');
    assert.equal(existsSync(join(base, 'dist', 'stale-old.apk')), false, '陈旧安装包仍要被清掉');
    assert.match(out, /removed dist\/stale-old\.apk/, '输出应证明清理动作真的跑了');
    assert.equal(existsSync(join(base, 'dist', 'dsh-pocket-android-arm64.apk')), true, '当期 APK 应保留');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('L-16：patch-android-gradle 注释只写当前态，原生壳已挂，不再让改回 true', () => {
  const src = readFileSync(join(tools, 'patch-android-gradle.mjs'), 'utf8');
  const guard = 'if (!NATIVE_CHROME_ENABLED) return';
  const idx = src.indexOf(guard);
  assert.ok(idx >= 0, '开关本身必须保留');
  const lines = src.slice(0, idx).split('\n');
  lines.pop(); // 去掉开关所在行剩下的缩进，从上一整行开始收集注释
  const comment = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trimStart().startsWith('//')) break;
    comment.unshift(lines[i].trimStart());
  }
  const block = comment.join('\n');
  assert.ok(block.length > 0, '开关前应有注释');
  assert.doesNotMatch(block, /改回\s*true/, '注释不能再说「改回 true」——当前值已是 true');
  assert.doesNotMatch(block, /暂时不挂/, '注释不能再说原生壳没挂');
  assert.match(block, /NATIVE_CHROME_ENABLED/, '注释应写明开关当前值');
  assert.match(block, /true/, '注释应写明当前为 true');
  assert.match(src, /const val NATIVE_CHROME_ENABLED = true/, '生成文件必须仍是 true（行为不变）');
  assert.doesNotMatch(src, /先交回网页/, 'companion 注释也须写当前态');
});
