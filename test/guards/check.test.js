// check.mjs 守卫：语法扫描的范围与抓错能力。
// 2026-11-22: 旧实现给 651 个脚本各起一个 node --check 子进程，耗时约 28 s；
// 其中 320 个来自 .agents/worktrees（agent scratch 的整仓副本）。
// 新实现跳过 .agents，并在进程内用 esbuild 解析，耗时降到约 0.3 s。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { walk, SKIP, syntaxErrors, artifactErrors, root } from '../../tools/check.mjs';

test('walk 跳过 .agents 与其它非源码目录', () => {
  assert.equal(SKIP.has('.agents'), true, '必须跳过 .agents，否则扫描 agent worktree 副本');
  const fake = mkdtempSync(join(tmpdir(), 'check-walk-'));
  mkdirSync(join(fake, '.agents/worktrees/w/lib'), { recursive: true });
  mkdirSync(join(fake, 'lib'), { recursive: true });
  writeFileSync(join(fake, '.agents/worktrees/w/lib/a.js'), 'const a = 1;');
  writeFileSync(join(fake, 'lib/ok.mjs'), 'const b = 2;');
  const found = walk(fake).map((f) => relative(fake, f).replaceAll('\\', '/'));
  assert.deepEqual(found, ['lib/ok.mjs']);
});

test('syntaxErrors 抓到 JS 语法错误，且不误报合法脚本', () => {
  const fake = mkdtempSync(join(tmpdir(), 'check-syntax-'));
  const good = join(fake, 'good.js');
  const bad = join(fake, 'bad.js');
  writeFileSync(good, 'const a = 1; export default a;');
  writeFileSync(bad, 'const = ;');
  const errors = syntaxErrors([good, bad]);
  assert.equal(errors.length, 1, `期望 1 个语法错误，实际：\n${errors.join('\n')}`);
  assert.match(errors[0], /^语法错误 /);
  assert.match(errors[0], /bad\.js/);
});

test('主仓源码在改写后仍全部通过语法扫描', () => {
  const ignored = new Set();
  const scripts = walk(root, ignored).filter(
    (f) => /\.(mjs|js)$/.test(f) && !f.replaceAll('\\', '/').includes('/backup/dsh-core/'),
  );
  assert.ok(scripts.length > 300, `主仓脚本数量异常：${scripts.length}`);
  assert.ok(!scripts.some((f) => f.replaceAll('\\', '/').includes('/.agents/')), '不得扫描 .agents');
  assert.deepEqual(syntaxErrors(scripts), [], '主仓源码不应有语法错误');
});

test('artifactErrors 检查产物存在与关键片段', () => {
  const fake = mkdtempSync(join(tmpdir(), 'check-artifact-'));
  mkdirSync(join(fake, 'client'), { recursive: true });
  writeFileSync(join(fake, 'package.json'), JSON.stringify({ files: ['client'] }));
  const noBundle = artifactErrors(fake);
  assert.equal(noBundle.length, 1);
  assert.match(noBundle[0], /缺少 client\/client\.js/);

  writeFileSync(join(fake, 'client/client.js'), '// empty');
  const badBundle = artifactErrors(fake);
  assert.equal(badBundle.length, 2, '产物缺少两段关键片段');

  writeFileSync(join(fake, 'client/client.js'), 'window.__ModuleLoader__.load && var React = require("react")');
  assert.deepEqual(artifactErrors(fake), [], '合法产物应通过');
});
