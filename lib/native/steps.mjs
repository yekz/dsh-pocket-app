// 五类活动行聚合（design/app-design/archive/native-chat 的 5 类：思考/工具/编辑/读取/代码）。
// START→CONTENT→END 聚合为一行；未知类型归工具。

export const STEP_KINDS = ['thought', 'tool', 'edit', 'read', 'code'];

const KIND_ALIASES = {
  reasoning: 'thought', thought: 'thought', thinking: 'thought',
  tool: 'tool', tool_call: 'tool', toolCall: 'tool',
  edit: 'edit', edit_file: 'edit', write: 'edit',
  read: 'read', read_file: 'read',
  code: 'code',
};

export function normalizeStepKind(kind) {
  return KIND_ALIASES[kind] || 'tool';
}

/** 把 START/CONTENT/END 事件折成每 id 一行；同 id 的 content 依序拼接。 */
export function foldSteps(events = []) {
  const rows = [];
  const byId = new Map();
  for (const event of events) {
    const id = String(event?.id ?? '');
    let row = byId.get(id);
    if (!row) {
      row = { id, kind: normalizeStepKind(event?.kind), text: '', name: event?.name || '', phase: 'start' };
      byId.set(id, row);
      rows.push(row);
    }
    if (event?.phase === 'content' && typeof event.text === 'string') row.text += event.text;
    if (event?.phase === 'end') row.phase = 'end';
  }
  return rows;
}
