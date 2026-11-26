#!/usr/bin/env node
// 仓库自愈：`.git` 是仓外指针文件（gitdir: E:/git-meta/dsh-pocket.git），
// 插件更新把指针或工作区一起清掉时，用本脚本从仓外库恢复，不依赖网络。
// 背景见 docs/CHANGE_CHECKLIST-PITFALLS.md 5.17。
//
// 用法：
//   node tools/restore-repo.mjs            体检并给出结论（默认，只读）
//   node tools/restore-repo.mjs --repair   缺指针则补写，缺文件则从 HEAD 取回

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync, statSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOT_GIT = join(REPO_ROOT, '.git');

// 指针丢失时的回退目标。指针是文件、会被一次清空带走，所以路径必须另有一份家。
const DEFAULT_GITDIR = 'E:/git-meta/dsh-pocket.git';

// 恢复后必须人工核对的四样（都不入库，脚本不代劳）。
const UNTRACKED_MUST_EXIST = ['app/.env', 'app/node_modules', 'app/dist', 'app/src-tauri/gen/android'];

function sh(args) {
  return execFileSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

// 纯判定：给 .git 的形态描述，返回结论。抽出来是为了能测，不碰文件系统。
export function classifyPointer({ exists, isDirectory, text }) {
  if (!exists) return { kind: 'missing' };
  if (isDirectory) return { kind: 'directory' };
  const match = /^gitdir:\s*(.+)$/.exec(String(text ?? '').trim());
  if (!match) return { kind: 'foreign', text: String(text ?? '') };
  return { kind: 'pointer', gitdir: match[1].trim() };
}

// 纯判定：把 git status --short 的行转成「疑似被清空」的结论。
// 阈值 20：正常收尾的改动行数是个位数到十几，整批消失是上百行。
export function assessStatus(raw) {
  const rows = String(raw ?? '').split('\n').filter(Boolean);
  const deleted = rows.filter((line) => /^ D /.test(line));
  return {
    lines: rows,
    deleted: deleted.length,
    looksWiped: deleted.length > 20,
  };
}

// git status 对非 ASCII / 控制字符路径会输出 C 风格引号，路径必须解码才能当 pathspec。
function decodeGitPath(raw) {
  const text = String(raw);
  if (!(text.startsWith('"') && text.endsWith('"'))) return text;
  const body = text.slice(1, -1);
  const bytes = [];
  let plain = '';
  const flush = () => {
    if (plain) { bytes.push(...Buffer.from(plain, 'utf8')); plain = ''; }
  };
  const escaped = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92, '"': 34 };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') { plain += c; continue; }
    flush();
    const n = body[++i];
    if (Object.hasOwn(escaped, n)) bytes.push(escaped[n]);
    else if (/[0-7]/.test(n ?? '')) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(body[i + 1] ?? '')) oct += body[++i];
      bytes.push(parseInt(oct, 8));
    } else if (n !== undefined) bytes.push(...Buffer.from(n, 'utf8'));
  }
  flush();
  return Buffer.from(bytes).toString('utf8');
}

// 纯判定：只取「工作区删除」的行，返回要补回的路径。第一列是索引状态，
// 所以 ` D path` 才是要补的；`D  path` 是已暂存的删除，不该由这里回滚。
export function deletedPaths(statusLines) {
  const lines = Array.isArray(statusLines) ? statusLines : String(statusLines ?? '').split('\n');
  return lines.filter((line) => /^ D /.test(line)).map((line) => decodeGitPath(line.slice(3)));
}

function readPointer() {
  if (!existsSync(DOT_GIT)) return classifyPointer({ exists: false });
  if (statSync(DOT_GIT).isDirectory()) return classifyPointer({ exists: true, isDirectory: true });
  return classifyPointer({ exists: true, isDirectory: false, text: readFileSync(DOT_GIT, 'utf8') });
}

function check() {
  const pointer = readPointer();
  const result = { pointer, problems: [], gitdir: null, head: null, statusLines: 0 };

  if (pointer.kind === 'missing') result.problems.push(`.git 不存在（${DOT_GIT}）`);
  else if (pointer.kind === 'directory') result.problems.push('.git 是真目录而非仓外指针，防清空失效');
  else if (pointer.kind === 'foreign') result.problems.push(`.git 内容不是指针：${pointer.text.slice(0, 80)}`);
  else {
    result.gitdir = pointer.gitdir;
    if (!existsSync(pointer.gitdir)) result.problems.push(`仓外 gitdir 不存在：${pointer.gitdir}`);
  }

  if (result.problems.length === 0) {
    try {
      result.head = sh(['rev-parse', '--short', 'HEAD']);
      const status = assessStatus(sh(['status', '--short']));
      result.statusLines = status.lines.length;
      result.pending = status;
      if (status.looksWiped) {
        result.problems.push(`工作区有 ${status.deleted} 个 tracked 文件被删，像是被清空`);
      }
    } catch (error) {
      result.problems.push(`git 读取失败：${String(error.stderr || error.message).trim().split('\n')[0]}`);
    }
  }

  return result;
}

function repair(gitdir, statusLines) {
  const done = [];

  // 第一步：补指针。先写临时文件再改名，中途被打断也不会留下半个 .git。
  if (readPointer().kind !== 'pointer') {
    const temp = `${DOT_GIT}.restore-tmp`;
    writeFileSync(temp, `gitdir: ${gitdir}`, 'utf8');
    renameSync(temp, DOT_GIT);
    done.push(`已补写指针 → ${gitdir}`);
  }

  // 第二步：只补回被删的路径。
  // 用 checkout -f 而不是 git archive：中文路径走 tar 会报 Invalid empty pathname 并铺出乱码目录。
  // pathspec 必须是那批删除文件本身：`-- .` 会把用户没提交的改动一起冲掉。
  // --literal-pathspecs 让文件名里的 * / [ 不被当通配符。
  const deleted = deletedPaths(statusLines);
  if (deleted.length > 0) {
    execFileSync('git', [
      '--git-dir', gitdir,
      '--work-tree', REPO_ROOT,
      '-c', 'core.quotepath=false',
      '--literal-pathspecs',
      'checkout', '-f', 'HEAD', '--', ...deleted,
    ], { cwd: REPO_ROOT, stdio: 'inherit' });
    done.push(`已从 HEAD 补回 ${deleted.length} 个缺失文件（其它未提交改动保持原样）`);
  }

  return done;
}

function main() {
  const wanted = process.argv.includes('--repair');
  const state = check();

  if (state.problems.length === 0) {
    console.log(`仓库正常：HEAD ${state.head}，gitdir ${state.gitdir}，${state.statusLines} 项改动`);
    return 0;
  }

  console.log('仓库异常：');
  for (const problem of state.problems) console.log(`  - ${problem}`);

  const missing = UNTRACKED_MUST_EXIST.filter((rel) => !existsSync(join(REPO_ROOT, rel)));
  if (missing.length > 0) console.log(`另需人工补回（不入库）：${missing.join('、')}`);

  // 指针丢了也要能修：回退到 DEFAULT_GITDIR，前提是那个目录真的存在。
  const gitdir = state.gitdir ?? (existsSync(DEFAULT_GITDIR) ? DEFAULT_GITDIR : null);

  if (!wanted) {
    console.log(`\n加 --repair 执行恢复。可用仓外库：${gitdir ?? '未找到（' + DEFAULT_GITDIR + ' 不存在，需先重建）'}`);
    return 1;
  }

  if (gitdir === null) {
    console.log(`\n仓外库不存在：${DEFAULT_GITDIR}`);
    console.log('指针与库同时丢失时无法离线恢复，改用 git clone git@gitee.com:yechonghuo/dsh-pocket.git 重建。');
    return 1;
  }

  for (const line of repair(gitdir, state.pending?.lines ?? [])) console.log(line);

  const after = check();
  if (after.problems.length > 0) {
    console.log('恢复后仍异常：');
    for (const problem of after.problems) console.log(`  - ${problem}`);
    return 1;
  }
  console.log(`恢复完成：HEAD ${after.head}，${after.statusLines} 项改动`);
  return 0;
}

// 被 import 做单测时不执行 CLI。macOS 的 /tmp 是 /private/tmp 的软链，
// argv[1] 与 import.meta.url 会一个带软链一个不带，必须先 realpath 再比。
const invoked = (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? '')).href;
  } catch {
    return false;
  }
})();
if (invoked) process.exitCode = main();
