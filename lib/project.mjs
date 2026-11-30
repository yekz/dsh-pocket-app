// 项目信息：当前会话工作目录 / Git 分支 / 当前 Worktree。
//
// 取数分两层，和 artifacts / sessions 同构：
//   1. createProjectSource(ctx)：宿主适配层，从 sessionController.list 的当前会话行拿 cwd，
//      再用 git 只读命令取分支 / worktree 坐标。
//   2. foldProject(纯函数)：把命令输出折成右抽屉要画的字段，错误与缺值一律降级为空串。
// 壳（Rust）只搬运 JSON、Kotlin 只画字段，分支判定与 worktree 判据只在这一处。

import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

/** 单条 git 命令超时：抽屉不是终端，慢仓库不能拖住快照。 */
const GIT_TIMEOUT_MS = 2500;
/** 单次输出上限：rev-parse 只回一行，64 KB 足够，挡住异常大输出。 */
const GIT_MAX_BUFFER = 64 * 1024;
/** 每组最多列 50 个文件；超出的只在标题旁标「还有 N 项」，不把手机右栏刷爆。 */
const GIT_STATUS_LIMIT = 50;

/**
 * 把一组 git 只读命令的输出折成项目信息。
 *
 * [input] 各字段都是命令的 stdout（可能带尾换行），也可能是错误串。
 * 有 error 时其余字段清空：抽屉只画一行错误，不拿半截数据冒充当前仓库。
 * linked 的判据：--git-dir 与 --git-common-dir 解析到不同路径＝关联工作树；
 * 两者相同（或都为空）＝主工作树。相对路径按 cwd 解析后再比，避免同一目录两种写法误判。
 */
export function foldProject(input = {}) {
  const clean = (v) => (typeof v === 'string' ? v.trim() : '');
  const error = clean(input.error);
  if (error) return emptyProject(error);

  const cwd = clean(input.cwd);
  const branchRaw = clean(input.branch);
  const sha = clean(input.sha);
  const absolute = (value) => {
    const raw = clean(value);
    if (!raw) return '';
    if (raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw)) return raw;
    try {
      return new URL(raw, `file://${cwd || process.cwd()}/`).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    } catch {
      return raw;
    }
  };
  const worktreePath = absolute(input.toplevel);
  const gitDir = absolute(input.gitDir);
  const commonDir = absolute(input.commonDir);

  // 游离 HEAD：--abbrev-ref 回 "HEAD"，这时用短提交号顶上，让分支行有可读的内容。
  const detached = branchRaw === 'HEAD' || (branchRaw === '' && sha !== '');
  const branch = detached ? (sha || 'HEAD') : branchRaw;

  return {
    cwd,
    branch,
    detached,
    worktreePath,
    linked: Boolean(gitDir) && Boolean(commonDir) && gitDir !== commonDir,
    error: '',
    git: {
      ...enrichGit(
        input.git ?? foldGitStatus(input.status), cwd, worktreePath,
        typeof input.numstat === 'string' ? foldNumstatByPath(input.numstat) : new Map(),
      ),
      ...(typeof input.numstat === 'string' ? foldNumstat(input.numstat) : { additions: 0, deletions: 0 }),
    },
  };
}

/** 空的 Git 状态：字段齐全，Kotlin 不必猜缺字段。 */
export function emptyGit(error = '') {
  return { staged: [], changed: [], truncated: false, additions: 0, deletions: 0, error };
}

/**
 * `git diff --numstat HEAD` 的增删行合计。相对 HEAD 一次算全，已暂存与未暂存不会重复计。
 * 未跟踪文件不在 numstat 里；右栏画的是行数近似，文件数仍以 porcelain 两组为准。
 */
export function foldNumstat(raw) {
  let additions = 0;
  let deletions = 0;
  for (const { added, deleted } of foldNumstatByPath(raw).values()) {
    additions += added;
    deletions += deleted;
  }
  return { additions, deletions };
}

/**
 * `git diff --numstat HEAD` 的逐文件增删，键是仓库根相对路径。
 * 二进制行 `-\t-` 没有可读行数，跳过；enrichGit 按换算后的路径查表补到每个文件项。
 */
export function foldNumstatByPath(raw) {
  const byPath = new Map();
  for (const line of String(raw ?? '').split('\n')) {
    const m = /^(\d+)\t(\d+)\t(.+)$/.exec(line);
    if (!m) continue;
    byPath.set(m[3], { added: Number(m[1]), deleted: Number(m[2]) });
  }
  return byPath;
}

/**
 * 解析 `git status --porcelain=v1 -z` 的输出。
 *
 * 每条记录是 `XY path\0`：X 是 index 状态，Y 是工作树状态。同一个文件可以两边都有
 * （如 `AM`），于是同时进两组。未跟踪 `??` 只进 changed；忽略 `!!` 不列。
 * -z 输出不转义路径，按 NUL 切即可；长度不足的坏记录跳过，不让一条坏数据打挂快照。
 */
export function foldGitStatus(raw, error = '') {
  if (error) return emptyGit(error);
  const staged = [];
  const changed = [];
  let truncated = false;
  const records = String(raw ?? '').split('\0');
  for (const record of records) {
    // porcelain 的 XY 后面必有一个空格；没有它就不是状态记录（如日志里混进的裸行）。
    if (record.length < 4 || record[2] !== ' ') continue;
    const code = record.slice(0, 2);
    const file = record.slice(3);
    if (!file) continue;
    const x = code[0];
    const y = code[1];
    if (x === '!' && y === '!') continue;
    if (x !== ' ' && x !== '?' && x !== '!') {
      if (staged.length < GIT_STATUS_LIMIT) staged.push({ path: file, code: x });
      else truncated = true;
    }
    if (y !== ' ' && y !== '!') {
      if (changed.length < GIT_STATUS_LIMIT) changed.push({ path: file, code: y });
      else truncated = true;
    }
  }
  return { staged, changed, truncated, error: '' };
}

/**
 * 把 porcelain 的「仓库根相对路径」换算成「会话 cwd 相对路径」。
 *
 * git status --porcelain 的路径恒相对仓库根，即使命令在子目录里跑。预览端点只放行
 * 会话工作区，所以 cwd 外的改动不列；cwd 内的才换算成 cwd 相对路径与绝对路径。
 */
function enrichGit(git, cwd, toplevel, statsByPath = new Map()) {
  const base = String(cwd || toplevel || '');
  const canon = (p) => {
    try { return realpathSync.native(p); } catch { return p; }
  };
  const relOf = (abs) => {
    if (!base || !abs) return '';
    // macOS 的 /tmp 是 /private/tmp 的符号链接，rev-parse 回真路径而会话 cwd 是链接路径。
    // 两种写法都试一遍，别把符号链接下的正常文件误判成「cwd 外」。
    const canonicalBase = canon(base);
    for (const candidate of [abs, canon(abs)]) {
      const rel = path.relative(canonicalBase, candidate);
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
    }
    return null;
  };
  const rows = (list) => {
    const out = [];
    for (const row of list) {
      const repoAbs = base ? path.resolve(toplevel || base, row.path) : '';
      const rel = relOf(repoAbs);
      if (rel === null) continue;
      const abs = base ? path.resolve(base, rel || row.path) : '';
      // numstat 与 porcelain 的路径都相对仓库根，换算 cwd 之前先查表。
      const stats = statsByPath.get(row.path) ?? { added: 0, deleted: 0 };
      out.push({
        ...row,
        added: stats.added,
        deleted: stats.deleted,
        path: rel ? rel.split(path.sep).join('/') : row.path,
        abs,
        display: path.basename(abs) || path.basename(row.path) || row.path,
      });
    }
    return out;
  };
  return { ...git, staged: rows(git.staged), changed: rows(git.changed) };
}

/** 空的 project 载荷：没有会话 / 没有 cwd 时也要给完整字段，Kotlin 解析不必猜。 */
export function emptyProject(error = '') {
  return {
    cwd: '', branch: '', detached: false, worktreePath: '', linked: false,
    error, git: emptyGit(),
  };
}

/** 默认 git 执行器：只读 rev-parse，路径由调用方给，shell 永不介入。 */
function runGitCommand(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
    }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout ?? ''));
    });
  });
}

const GIT_QUERIES = [
  ['branch', ['rev-parse', '--abbrev-ref', 'HEAD']],
  ['sha', ['rev-parse', '--short', 'HEAD']],
  ['toplevel', ['rev-parse', '--show-toplevel']],
  ['gitDir', ['rev-parse', '--absolute-git-dir']],
  ['commonDir', ['rev-parse', '--git-common-dir']],
  // git status 没有 --relative 选项；porcelain 的路径恒相对仓库根，换算在 enrichGit 做。
  ['status', ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--no-renames']],
  // 右栏「本地变更」的增删行数：相对 HEAD 一次算全，不把暂存与未暂存重复计。
  ['numstat', ['diff', '--numstat', 'HEAD']],
];

/**
 * 宿主适配层：返回 loadProject(sessionId)，供 artifacts hub 在 build 里取数。
 *
 * [listSummaries] 与 sessions 同源的会话列表适配层；没有它时退 resolveSession。
 * [readWorkingDirectory] 读宿主的 workingDirectory 投影；进入 worktree 后只有它给真实 cwd。
 * [dirExists] 校验投影目录还在，测试可替换；生产走 existsSync。
 * [runGit] 注入执行器，测试可替换；生产走 execFile('git', ...)。
 */
export function createProjectSource({
  listSummaries = null,
  resolveSession = null,
  readWorkingDirectory = null,
  dirExists = existsSync,
  runGit = runGitCommand,
  log = null,
} = {}) {
  const failed = new Set();
  const safeRun = async (cwd, args, label) => {
    try {
      return await runGit(cwd, args);
    } catch (err) {
      failed.add(label);
      log?.warn?.(`dsh-pocket: project ${label} degraded | 项目信息${label}降级：${err?.message ?? err}`);
      return '';
    }
  };

  async function cwdOf(rawSessionId) {
    const sid = String(rawSessionId ?? '');
    let fallback = '';
    if (typeof listSummaries === 'function') {
      try {
        const rows = await listSummaries();
        const hit = (Array.isArray(rows) ? rows : []).find(
          (row) => String(row?.sessionId ?? row?.id ?? '') === sid,
        );
        if (hit && typeof hit.cwd === 'string' && hit.cwd) fallback = hit.cwd;
      } catch (err) {
        log?.warn?.(`dsh-pocket: project cwd degraded | 项目信息工作目录降级：${err?.message ?? err}`);
      }
    }
    // 会话身份的 cwd 恒是工作区根。进入 worktree 后宿主把真实目录写进 workingDirectory
    // 投影，git 命令必须在那里跑；读不到或目录已删才用列表 cwd。
    if (sid && typeof readWorkingDirectory === 'function') {
      try {
        const wd = String(await readWorkingDirectory(sid) ?? '').trim();
        if (wd && dirExists(wd)) return wd;
        if (wd) log?.warn?.(`dsh-pocket: project worktree cwd gone | 项目信息工作树目录已不存在：${wd}`);
      } catch (err) {
        log?.warn?.(`dsh-pocket: project workingDirectory degraded | 项目信息工作树目录降级：${err?.message ?? err}`);
      }
    }
    return fallback;
  }

  return {
    async loadProject(rawSessionId) {
      let sid = String(rawSessionId ?? '');
      if (!sid && typeof resolveSession === 'function') {
        try {
          const resolved = await resolveSession();
          if (typeof resolved === 'string' && resolved) sid = resolved;
        } catch { /* 解析失败按空会话降级 */ }
      }
      if (!sid) return emptyProject('还没有打开会话');
      const cwd = await cwdOf(sid);
      if (!cwd) return emptyProject('这条会话没有工作目录');

      const out = { cwd };
      for (const [key, args] of GIT_QUERIES) {
        out[key] = await safeRun(cwd, args, key);
      }
      // 连 toplevel 都取不到＝不是 git 仓库（或没装 git），别拿空字段冒充主工作树。
      if (!String(out.toplevel ?? '').trim()) return emptyProject('当前目录不是 git 仓库');
      const folded = foldProject({
        ...out,
        git: foldGitStatus(out.status, failed.has('status') ? '读取 Git 状态失败' : ''),
      });
      return folded;
    },
  };
}
