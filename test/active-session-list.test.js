// 当前会话结束后应立即移出「进行中」；非当前会话仍保留「点一下才移出」。
// 直接跑 drawer.js 的判定函数，不用文本守卫假装通过（AGENTS.md §5）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(resolve(ROOT, 'app/src/drawer/drawer.js'), 'utf8')
  .replace(/^export default api;?$/m, '')
  .replace(/^export \{[^}]*\};?$/m, '');

function load() {
  const ctx = vm.createContext({ console });
  vm.runInContext(SRC + '\n;globalThis.__t = { activeSessionsList, seenAt, actionedAt, setActive: v => { activeSessionId = v; } };', ctx);
  return ctx.__t;
}

function snap(rows) {
  return { servers: [{ id: 'srv1', platform: 'macos', online: true, workspaces: [{ id: 'w', sessions: rows }] }] };
}

// s1 是当前会话且未读过；s2 非当前、已读过（updatedAt 100 与 seen 相同），只能靠「点过没点过」判定去留。
const host = {
  getCurrentSessionId: () => 's1',
  getSeenAt: (_serverId, sid) => (sid === 's2' ? 100 : 0),
  currentServerId: 'srv1',
};

test('当前会话结束立即移出进行中，不需要再点一下', () => {
  const t = load();
  t.setActive('s1');
  t.seenAt['s1'] = 10;
  const rows = [{ id: 's1', running: false, updatedAt: 100, blank: false }];
  const ids = t.activeSessionsList(host, snap(rows)).map(x => x.session.id);
  assert.ok(!ids.includes('s1'), '当前会话已结束，应立刻不在进行中区，不需要点一下确认');
});

test('非当前会话结束仍要点一下才移出进行中', () => {
  const t = load();
  t.setActive('s1');
  t.seenAt['s2'] = 10;
  const rows = [{ id: 's2', running: false, updatedAt: 100, blank: false }];
  const before = t.activeSessionsList(host, snap(rows)).map(x => x.session.id);
  assert.ok(before.includes('s2'), '本轮跑过、没点过的非当前会话要留在中区');
  t.actionedAt['s2'] = 100;
  const after = t.activeSessionsList(host, snap(rows)).map(x => x.session.id);
  assert.ok(!after.includes('s2'), '点过之后才移出中区');
});
