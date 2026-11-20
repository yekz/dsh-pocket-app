// g3 原生树：等你回答的行画红问号且排最前，点树节点下钻到子会话，点空白仍开父会话。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const NATIVE_DIR = 'app/src-tauri/android/native';

test('AgentRow 能带 waiting，parseAgentRows 会解析它', () => {
  const models = read(`${NATIVE_DIR}/Models.kt`);
  const waits = models.split('val waiting: String = ""').length - 1;
  assert.ok(waits >= 2, 'AgentRow 也要有 waiting 字段（改前只有 SessionRow 一处）');
  const parses = models.split('waiting = Json.str(o, "waiting")').length - 1;
  assert.ok(parses >= 2, 'parseAgentRows 也要读 waiting（改前只有 parseSessionsRows 一处）');
});

test('树把等你回答的行排最前，画红问号，跑完的仍不上树', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  assert.ok(drawer.includes('waiting.isNotEmpty()'), '排树时按 waiting 优先');
  const asks = drawer.split('Glyphs.Ask(context, p.off').length - 1;
  assert.ok(asks >= 2, '树上也要画红问号（改前只有 stateIcon 一处）');
  assert.ok(!drawer.includes('AGENT_TREE_MAX'), '跑完的仍不上树，不许按条数截断');
});

test('点树节点下钻到子会话，点空白仍开父会话', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  assert.ok(drawer.includes('shell.openSessionInMode(serverId, agent.id)'), '点节点用它自己的 id 下钻');
  assert.ok(drawer.includes('setOnClickListener { line.performClick() }'), '容器空白转发给父会话行');
});
