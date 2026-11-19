// 守卫：本地聊天页把 agentId 显式喂给 CopilotKit 的两个入口。
// 背景：CopilotKit v2 的 useInterrupt 内部 useAgent 在没有 chatConfig 时
// 会回落到 DEFAULT_AGENT_ID='default'，而我们用 selfManagedAgents 注入的
// agent key 是 AGENT_ID('dsh')——id 不一致会在 runtime sync 后抛
// "useAgent: Agent 'default' not found"，聊天页接线崩掉。
// 两个入口都要显式绑定：useInterrupt(config.agentId) 与 CopilotChat(agentId)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const chatJsx = readFileSync(join(here, '..', '..', 'app', 'src', 'chat.jsx'), 'utf8');

test('useInterrupt 显式传 AGENT_ID，避免 useAgent 回落到 default', () => {
  const call = chatJsx.match(/useInterrupt\(\{[\s\S]*?\}\)/);
  assert.ok(call, 'chat.jsx 应调用 useInterrupt({...})');
  assert.match(call[0], /agentId:\s*AGENT_ID/, 'useInterrupt 必须显式 agentId: AGENT_ID');
});

test('CopilotChat 显式绑定 AGENT_ID', () => {
  // 用 \s 边界，避免误匹配 <CopilotChatInput .../>（它是输入区 slot，不带 agentId）。
  const tag = chatJsx.match(/<CopilotChat\s[^>]*\/>/);
  assert.ok(tag, 'chat.jsx 应渲染 <CopilotChat .../>');
  assert.match(tag[0], /agentId=\{AGENT_ID\}/, 'CopilotChat 必须显式 agentId={AGENT_ID}');
});
