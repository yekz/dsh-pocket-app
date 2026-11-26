// H-22：两个 SSOT 工具的直接执行守卫在 Windows 下失效。
// process.argv[1] 在 Windows 用反斜杠，旧写法 split('/') 取不到文件名，
// 守卫为 false，main() 不跑，npm run gen:contracts / audit:ssot 静默退出 0。
// 这里用 Windows 风格 argv 路径直接断言守卫判定，防止回归。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectRun as genDirect } from '../tools/gen-contracts.mjs';
import { isDirectRun as auditDirect } from '../tools/audit-ssot.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const WIN_TOOL = 'C:\\projects\\dsh-pocket\\tools\\gen-contracts.mjs';
const WIN_META = 'file:///C:/projects/dsh-pocket/tools/gen-contracts.mjs';
const POSIX_TOOL = '/Users/kezhong/projects/dsh-pocket/tools/gen-contracts.mjs';
const POSIX_META = 'file:///Users/kezhong/projects/dsh-pocket/tools/gen-contracts.mjs';

test('Windows 反斜杠 argv 路径能匹配直接执行守卫', () => {
  assert.equal(
    genDirect(WIN_TOOL, WIN_META),
    true,
    'Windows 下 argv[1] 含反斜杠，守卫必须仍能认出直接执行',
  );
});

test('audit-ssot 复用同一守卫，Windows 路径同样匹配', () => {
  const winArg = 'C:\\projects\\dsh-pocket\\tools\\audit-ssot.mjs';
  const winMeta = 'file:///C:/projects/dsh-pocket/tools/audit-ssot.mjs';
  assert.equal(
    auditDirect(winArg, winMeta),
    true,
    'audit:ssot 的守卫必须识别 Windows 路径，否则 --strict 形同虚设',
  );
});

test('POSIX 路径仍匹配，Linux/macOS 语义不变', () => {
  assert.equal(genDirect(POSIX_TOOL, POSIX_META), true, '直接执行必须仍触发 main');
});

test('被 import 时守卫不触发', () => {
  const otherMeta = 'file:///Users/kezhong/projects/dsh-pocket/tools/audit-ssot.mjs';
  assert.equal(genDirect(POSIX_TOOL, otherMeta), false, '另一个模块的 URL 不得触发本工具的 main');
});

test('audit-ssot 直接运行会打印审计报告，不再静默退出 0', () => {
  const out = execFileSync(process.execPath, [join(ROOT, 'tools/audit-ssot.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(out, /audit: 已知/, 'main() 必须被调用并输出报告');
});

test('gen-contracts 直接运行会执行 main，--check 输出一致性报告', () => {
  const out = execFileSync(process.execPath, [join(ROOT, 'tools/gen-contracts.mjs'), '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(out, /contract: 三端生成物与契约源一致/, 'main() 必须被调用并输出报告');
});
