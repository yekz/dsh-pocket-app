// 原生总结条取数层：把宿主的 goal/timeline/子代理投影和工作区 git diff 折成壳能直接画的一行。
//
// 为什么不复用底栏 /stats：那是会话累计 token 与 tok/s；总结条要的是目标进度、
// 时间线叶子计数、在跑的子代理和工作区改动，来源不同，混在一起会让两处口径打架。
// goal/timeline/agents 一律复用 lib/live.mjs 的 hostLiveSource，和网页浮窗同一份投影。
// git diff 只读工作区 numstat，不执行 shell，失败返回 0 而不是伪造数字。

import { hostLiveSource } from '../live.mjs';

/** 原生总结条端点（本地短路，鉴权由 proxy 统一层负责）。 */
export const NATIVE_SUMMARY_STRIP_PATH = '/__dsh-pocket/native/summary-strip';

/** 子代理明细最多下发 8 行：总结条高度有限，多出来的靠「子代理 N」计数表达。 */
const AGENT_ROW_LIMIT = 8;

/** git 子进程上限：大仓 diff 也不该卡住原生首屏。 */
const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_BUFFER = 256 * 1024;

/** 空 git 读数：取不到就是零，不写 null 让 Kotlin 显示「null」。 */
export function emptyGit() {
  return { files: 0, additions: 0, deletions: 0, branch: '' };
}

/** 比例 → 整数百分比；总数缺失或为零时给 0，不把「没有数」画成 100%。 */
function percent(completed, total) {
  if (!Number.isFinite(completed) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.round((completed / total) * 100);
}

/**
 * live 投影 + git 读数 → 原生总结条的完整形状（纯函数）。
 * 目标标题用 summarizeGoal 已截断的 objective；子代理只列在跑的，与左侧栏树一致。
 */
export function foldSummaryStrip({ live = null, workspace = '', git = null } = {}) {
  const goalSource = live?.goal && typeof live.goal === 'object' ? live.goal : null;
  const timelineSource = live?.timeline && typeof live.timeline === 'object' ? live.timeline : null;
  const agentsSource = live?.agents && typeof live.agents === 'object' ? live.agents : null;
  const goal = goalSource && typeof goalSource.title === 'string'
    ? {
      title: goalSource.title,
      completed: Number.isFinite(goalSource.roundsStarted) ? goalSource.roundsStarted : 0,
      total: Number.isFinite(goalSource.maxRounds) ? goalSource.maxRounds : 0,
    }
    : null;
  const timeline = timelineSource && Number.isFinite(timelineSource.total)
    ? { completed: Number.isFinite(timelineSource.completed) ? timelineSource.completed : 0, total: timelineSource.total }
    : null;
  const rows = Array.isArray(agentsSource?.rows)
    ? agentsSource.rows.slice(0, AGENT_ROW_LIMIT).map((row) => ({
      label: typeof row?.label === 'string' && row.label !== '' ? row.label : String(row?.id ?? ''),
      running: true,
      durationMs: Number.isFinite(row?.activeMs) ? row.activeMs : null,
    }))
    : [];
  const agents = {
    total: Number.isFinite(agentsSource?.total) ? agentsSource.total : 0,
    running: Number.isFinite(agentsSource?.running) ? agentsSource.running : rows.length,
    rows,
  };
  const gitStats = git && typeof git === 'object'
    ? {
      files: Number.isFinite(git.files) ? git.files : 0,
      additions: Number.isFinite(git.additions) ? git.additions : 0,
      deletions: Number.isFinite(git.deletions) ? git.deletions : 0,
      branch: typeof git.branch === 'string' ? git.branch : '',
    }
    : emptyGit();
  const progress = timeline ? percent(timeline.completed, timeline.total)
    : (goal ? percent(goal.completed, goal.total) : 0);
  return {
    ok: true,
    workspace: typeof workspace === 'string' && workspace !== '' ? workspace : gitStats.branch,
    goal,
    timeline: timelineSource && typeof timelineSource.activeTreeTitle === 'string'
      ? { ...timeline, title: timelineSource.activeTreeTitle }
      : timeline,
    agents,
    git: gitStats,
    progressPercent: progress,
  };
}

/** 工作区 git 读数与右侧栏同源：都走 projectSource.loadProject，不另起 git 子进程。 */
async function gitOf(loadProject, sessionId) {
  if (typeof loadProject !== 'function') return emptyGit();
  try {
    const project = await loadProject(sessionId);
    if (!project || project.error) return emptyGit();
    const paths = new Set();
    for (const item of [...(project.git?.staged ?? []), ...(project.git?.changed ?? [])]) {
      if (typeof item?.path === 'string') paths.add(item.path);
    }
    return {
      files: paths.size,
      additions: Number.isFinite(project.git?.additions) ? project.git.additions : 0,
      deletions: Number.isFinite(project.git?.deletions) ? project.git.deletions : 0,
      branch: typeof project.branch === 'string' ? project.branch : '',
    };
  } catch {
    return emptyGit();
  }
}

/** GET /__dsh-pocket/native/summary-strip?sessionId=… → {ok, ...strip}。 */
export function createNativeSummaryStrip({ ctx = null, log = null, now = Date.now, loadProject = null } = {}) {
  const { readLive } = hostLiveSource(ctx, { now });
  return {
    async handleRequest(req, res) {
      const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
      const url = new URL(String(req?.url ?? ''), 'http://127.0.0.1');
      if (url.pathname !== NATIVE_SUMMARY_STRIP_PATH) {
        res.writeHead(404, headers);
        res.end(JSON.stringify({ ok: false, error: 'not-found' }));
        return;
      }
      if (String(req?.method ?? 'GET').toUpperCase() !== 'GET') {
        res.writeHead(405, headers);
        res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
        return;
      }
      const sessionId = String(url.searchParams.get('sessionId') ?? '').trim();
      if (!sessionId) {
        res.writeHead(400, headers);
        res.end(JSON.stringify({ ok: false, error: 'sessionId 必须是非空字符串' }));
        return;
      }
      try {
        const [live, git] = await Promise.all([readLive(sessionId), gitOf(loadProject, sessionId)]);
        const strip = foldSummaryStrip({ live, workspace: git.branch, git });
        res.writeHead(200, headers);
        res.end(JSON.stringify(strip));
      } catch (err) {
        log?.warn?.(`dsh-pocket: summary strip failed | 总结条取数失败: ${err?.message ?? err}`);
        res.writeHead(200, headers);
        res.end(JSON.stringify({ ...foldSummaryStrip({}), error: 'live-unavailable' }));
      }
    },
  };
}
