// 会话产物：从 DSH 会话事件派生一份去重后的产物列表。
//
// 这一层只做纯数据变换：解析事件、合并去重、生成不重名的显示名。
// 事件读取（apiProxy / workspaceChanges）与 SSE 推送在下面的 createArtifactsHub 里，
// 但 hub 也只调用这里的纯函数，不复制「交付优先」等语义。

import path from 'node:path';

/** 产物来源：交付（present）与改动（workspace/changes）。 */
export const ARTIFACT_SOURCE = Object.freeze({ DELIVERED: 'delivered', CHANGED: 'changed' });

/** 单会话产物上限：抽屉不是文件管理器，够翻最近的就够。 */
export const ARTIFACTS_MAX = 50;

/**
 * 从 session.history 记录里取出事件本体。
 * 两种形态：{type:'event', event:<事件>} 包裹，或直接的事件对象（含 type/seq/data）。
 * 别的记录（header / 未知）返回 null。
 */
export function eventOf(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  if (record.type === 'event') {
    return record.event && typeof record.event === 'object' ? record.event : null;
  }
  if (typeof record.type === 'string' && record.data !== undefined && typeof record.seq === 'number') {
    return record;
  }
  return null;
}

function dataOf(event) {
  return event.data && typeof event.data === 'object' && !Array.isArray(event.data)
    ? event.data
    : {};
}

/**
 * 解析 deliverables/presented 事件。坏数据返回 null，不抛。
 * 形状：{turn, callId, files:[{path, description?}]}
 */
export function parseDeliverableEvent(record) {
  const event = eventOf(record);
  if (!event || event.type !== 'deliverables/presented') return null;
  const data = dataOf(event);
  if (!Array.isArray(data.files)) return null;
  const files = [];
  for (const f of data.files) {
    if (!f || typeof f.path !== 'string' || !f.path) return null;
    const item = { path: f.path };
    if (typeof f.description === 'string' && f.description) item.description = f.description;
    files.push(item);
  }
  return {
    seq: typeof event.seq === 'number' ? event.seq : 0,
    turn: typeof data.turn === 'number' ? data.turn : 0,
    files,
  };
}

/**
 * 解析 workspace/changes 事件。事件只带 {turn}，路径要另取 changes.summary。
 */
export function parseChangesEvent(record) {
  const event = eventOf(record);
  if (!event || event.type !== 'workspace/changes') return null;
  const data = dataOf(event);
  if (typeof data.turn !== 'number') return null;
  return {
    seq: typeof event.seq === 'number' ? event.seq : 0,
    turn: data.turn,
  };
}

/**
 * 把 changes.summary 的文件列表映射成 changed 产物。坏数据返回空数组。
 * added/deleted 是行数，不是增删改类型。
 */
export function parseChangesSummary(summary, { seq, turn }) {
  if (!summary || !Array.isArray(summary.files)) return [];
  const out = [];
  for (const f of summary.files) {
    if (!f || typeof f.path !== 'string' || !f.path) continue;
    const name = typeof f.display === 'string' && f.display
      ? f.display
      : path.basename(f.path);
    out.push({
      path: f.path,
      name,
      source: ARTIFACT_SOURCE.CHANGED,
      added: typeof f.added === 'number' ? f.added : 0,
      deleted: typeof f.deleted === 'number' ? f.deleted : 0,
      seq,
      turn,
    });
  }
  return out;
}

/**
 * 合并交付与改动两组产物，按规范化绝对路径去重，交付优先。
 * 返回按 seq 降序、截到 ARTIFACTS_MAX 的数组。
 */
export function buildArtifactList(deliveredGroups, changedGroups) {
  const byPath = new Map();
  const add = (rawPath, item) => {
    if (typeof rawPath !== 'string' || !rawPath) return;
    let abs;
    try { abs = path.resolve(rawPath); } catch { return; }
    if (!byPath.has(abs)) byPath.set(abs, { path: abs, ...item });
  };

  for (const group of Array.isArray(deliveredGroups) ? deliveredGroups : []) {
    if (!group || !Array.isArray(group.files)) continue;
    for (const f of group.files) {
      if (!f || typeof f.path !== 'string') continue;
      const item = {
        name: path.basename(f.path),
        source: ARTIFACT_SOURCE.DELIVERED,
        seq: typeof group.seq === 'number' ? group.seq : 0,
        turn: typeof group.turn === 'number' ? group.turn : 0,
      };
      if (typeof f.description === 'string' && f.description) item.description = f.description;
      add(f.path, item);
    }
  }

  for (const group of Array.isArray(changedGroups) ? changedGroups : []) {
    if (!group || !Array.isArray(group.files)) continue;
    for (const f of group.files) {
      if (!f || typeof f.path !== 'string') continue;
      add(f.path, {
        name: typeof f.name === 'string' && f.name ? f.name : path.basename(f.path),
        source: ARTIFACT_SOURCE.CHANGED,
        added: typeof f.added === 'number' ? f.added : 0,
        deleted: typeof f.deleted === 'number' ? f.deleted : 0,
        seq: typeof f.seq === 'number' ? f.seq : (typeof group.seq === 'number' ? group.seq : 0),
        turn: typeof f.turn === 'number' ? f.turn : (typeof group.turn === 'number' ? group.turn : 0),
      });
    }
  }

  return [...byPath.values()]
    .sort((a, b) => b.seq - a.seq)
    .slice(0, ARTIFACTS_MAX);
}

/**
 * 给产物生成不重名的显示名。basename 冲突时追加 ` (2)`、` (3)`。
 * 结果写进 usedNames，调用方跨产物复用同一个 Set。
 */
export function artifactName(item, usedNames) {
  const base = typeof item?.name === 'string' && item.name
    ? item.name
    : path.basename(typeof item?.path === 'string' ? item.path : 'file');
  if (!usedNames.has(base)) {
    usedNames.add(base);
    return base;
  }
  // 序号插在扩展名之前，保留文件类型（下载后系统仍认得 .txt）。
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  let n = 2;
  while (usedNames.has(`${stem} (${n})${ext}`)) n++;
  const name = `${stem} (${n})${ext}`;
  usedNames.add(name);
  return name;
}
