// N9 审计回归：产物工作区根集合必须有容量上限与 TTL，不能只增不减。

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { createArtifactsHub } from '../lib/artifacts.mjs';

const MAX = 64;
const TTL_MS = 5 * 60 * 1000;

function withRoots({ roots, clockRef }) {
  let index = 0;
  const hub = createArtifactsHub({
    loadEvents: async () => [{
      type: 'deliverables/presented',
      seq: 1,
      data: { turn: 1, files: [{ path: path.join(roots[index++ % roots.length], 'out.txt') }] },
    }],
    loadChangesSummary: async () => null,
    now: () => clockRef.value,
  });
  return hub;
}

test('访问 200 个历史工作区后，白名单根不超过容量上限', async () => {
  const clockRef = { value: 1_000 };
  const roots = Array.from({ length: 200 }, (_, i) => path.resolve(`/ws/project-${i}`));
  const hub = withRoots({ roots, clockRef });
  for (let i = 0; i < roots.length; i += 1) await hub.snapshot(`s${i}`);

  const collected = hub.getWorkspaceRoots();
  assert.ok(collected.length <= MAX, `${MAX} 个上限，实际 ${collected.length}`);
  assert.ok(collected.includes(roots[roots.length - 1]), '最近的工作区必须在白名单里');
  assert.equal(collected.includes(roots[0]), false, '最早的工作区应被淘汰');
  hub.stop();
});

test('工作区根超过 TTL 后从白名单消失', async () => {
  const clockRef = { value: 1_000 };
  const root = path.resolve('/ws/old');
  const hub = withRoots({ roots: [root], clockRef });
  await hub.snapshot('s1');
  assert.deepEqual(hub.getWorkspaceRoots(), [root]);

  clockRef.value = 1_000 + TTL_MS + 1;
  assert.deepEqual(hub.getWorkspaceRoots(), [], '过期的根不能再放行文件读取');
  hub.stop();
});
