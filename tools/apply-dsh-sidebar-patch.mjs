#!/usr/bin/env node
// 一键把「侧栏行内任务进度 + 子代理树」打进当前安装的 DSH 桌面版 app.asar。
//
// 为什么需要这个脚本：手工流程是「extract → patch.mjs → asar.mjs pack → verify → 覆盖」四步，
// 而且在 macOS 上还多一步：Electron 会按 Info.plist 的 ElectronAsarIntegrity 校验 asar 头哈希，
// 不更新该哈希，重打后的包装上去界面直接白屏。脚本把这几步收成一条命令，并自带备份与回退。
//
// 用法：
//   node tools/apply-dsh-sidebar-patch.mjs             # 应用（已打过则直接退出）
//   node tools/apply-dsh-sidebar-patch.mjs --check     # 只体检，不改文件
//   node tools/apply-dsh-sidebar-patch.mjs --dry-run   # 生成补丁包到临时文件，不安装
//   node tools/apply-dsh-sidebar-patch.mjs --restore   # 用上次备份回退
//   node tools/apply-dsh-sidebar-patch.mjs --asar <path>  # 指定 app.asar
//
// 退出码：0 成功或无需改动；1 失败（已回滚或未改动）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const REPO = path.resolve(import.meta.dirname, '..');
const REPACK = path.join(REPO, 'backup/dsh-core/repack');
const BACKUP_DIR = path.join(REPO, 'backup/dsh-core/original');
const MANIFEST = path.join(BACKUP_DIR, 'apply-manifest.json');

const INTERNAL_PATH = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js';
// 补丁版本号由 patch.mjs 写进产物；旧版补丁没有这一行，按「需要先回退」处理。
const PATCH_MARKER = 'const dspPatchRevision=2;';
const LEGACY_PATCH_MARKER = 'dspProgressOf';
const ASAR_DEFAULT_CANDIDATES = [
  process.env.DSH_DESKTOP_ASAR,
  '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar',
  path.join(os.homedir(), 'Applications/DeepSeek Harness.app/Contents/Resources/app.asar'),
  'D:\\dsh\\resources\\app.asar',
].filter(Boolean);

function log(message) {
  console.log(message);
}

function fail(message) {
  console.error('FAILED: ' + message);
  process.exit(1);
}

function run(label, command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(0, 8).join('\n');
    fail(`${label} 失败（exit=${result.status}）\n${detail}`);
  }
  return (result.stdout || '').trim();
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256File(file) {
  return sha256(fs.readFileSync(file));
}

// Electron 的 ElectronAsarIntegrity 存的是 header JSON 的 SHA256，不是整包哈希。
function asarHeaderHash(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const jsonLen = head.readUInt32LE(12);
    const json = Buffer.alloc(jsonLen);
    fs.readSync(fd, json, 0, jsonLen, 16);
    return sha256(json);
  } finally {
    fs.closeSync(fd);
  }
}

function resolveAsar(explicit) {
  if (explicit !== undefined) {
    if (!fs.existsSync(explicit)) fail('找不到 app.asar: ' + explicit);
    return path.resolve(explicit);
  }
  for (const candidate of ASAR_DEFAULT_CANDIDATES) {
    if (fs.existsSync(candidate)) return path.resolve(candidate);
  }
  fail(
    '找不到 DSH 的 app.asar，请用 --asar 指定。已尝试：\n  ' + ASAR_DEFAULT_CANDIDATES.join('\n  ')
  );
}

function plistPathOf(asarPath) {
  // macOS 的 app.asar 在 Contents/Resources/，Info.plist 在 Contents/；Windows 两者同目录。
  const candidates = [
    path.join(path.dirname(asarPath), 'Info.plist'),
    path.join(path.dirname(asarPath), '..', 'Info.plist'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return path.resolve(candidate);
  }
  return null;
}

// 键名里的 app.asar 带点，plutil 的点分路径要写成 app\.asar。
const ASAR_HASH_KEY = 'ElectronAsarIntegrity.Resources/app\\.asar.hash';

function plistHash(plist) {
  const result = spawnSync('plutil', ['-extract', ASAR_HASH_KEY, 'raw', '-o', '-', plist], {
    encoding: 'utf8',
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

function installAtomically(source, target) {
  const temp = target + '.dsh-install-' + process.pid;
  fs.copyFileSync(source, temp);
  const fd = fs.openSync(temp, 'r+');
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  fs.renameSync(temp, target);
}

function extractClient(asarPath, workDir) {
  const out = path.join(workDir, 'client.js.current');
  run('提取 client.js', process.execPath, [
    path.join(REPACK, 'asar.mjs'),
    'extract',
    asarPath,
    INTERNAL_PATH,
    out,
  ]);
  return out;
}

/**
 * 判断安装包里的 client.js 处于哪一版：
 * unpatched 原版、patched 本版补丁、stale 旧版补丁（缺版本号）。
 * 旧版补丁不能直接再打一次——锚点还在，注入段会重复；先回退原包再应用。
 * @param source 解出来的 client.js 全文
 * @returns {'unpatched' | 'patched' | 'stale'}
 */
export function detectPatchState(source) {
  if (source.includes(PATCH_MARKER)) return 'patched';
  if (source.includes(LEGACY_PATCH_MARKER)) return 'stale';
  return 'unpatched';
}

function makePatch(asarPath, workDir) {
  const current = extractClient(asarPath, workDir);
  const state = detectPatchState(fs.readFileSync(current, 'utf8'));
  if (state === 'patched') {
    return { alreadyPatched: true, current };
  }
  if (state === 'stale') {
    fail('当前安装包装的是旧版侧栏补丁（没有版本号）。先跑 --restore 回退到原包，再应用新版。');
  }
  run('打补丁', process.execPath, [path.join(REPACK, 'patch.mjs'), workDir]);
  const patched = path.join(workDir, 'client.js.patched');
  if (!fs.existsSync(patched)) fail('补丁脚本没有产出 client.js.patched');
  return { alreadyPatched: false, current, patched };
}

function packAndVerify(asarPath, patched, outAsar) {
  run('重打包 app.asar', process.execPath, [
    path.join(REPACK, 'asar.mjs'),
    'pack',
    asarPath,
    INTERNAL_PATH,
    patched,
    outAsar,
  ]);
  const verify = run('校验新包', process.execPath, [
    path.join(REPACK, 'asar.mjs'),
    'verify',
    outAsar,
    INTERNAL_PATH,
    patched,
  ]);
  if (!verify.includes('MATCH=true') || !verify.includes('INTEGRITY_OK=true')) {
    fail('新包自检未通过，拒绝安装：\n' + verify);
  }
  log(verify.split('\n').slice(-2).join('\n'));
  return verify;
}

function readManifest() {
  if (!fs.existsSync(MANIFEST)) return null;
  try {
    return JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  } catch {
    return null;
  }
}

function backupOnce(asarPath, originalSha, infoPlist) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const sha8 = originalSha.slice(0, 8);
  const asarBackup = path.join(BACKUP_DIR, `app.asar.${sha8}.original`);
  if (!fs.existsSync(asarBackup)) {
    fs.copyFileSync(asarPath, asarBackup);
    log('已备份原包 -> ' + path.relative(REPO, asarBackup));
  } else {
    log('复用已有原包备份 -> ' + path.relative(REPO, asarBackup));
  }
  if (sha256File(asarBackup) !== originalSha) fail('备份校验失败：备份与原包哈希不同');

  let plistBackup = null;
  if (infoPlist !== null) {
    plistBackup = path.join(BACKUP_DIR, `Info.plist.${sha8}.original`);
    if (!fs.existsSync(plistBackup)) {
      fs.copyFileSync(infoPlist, plistBackup);
      log('已备份 Info.plist -> ' + path.relative(REPO, plistBackup));
    }
  }
  return { asarBackup, plistBackup };
}

function inspect(asarPath) {
  const info = run('读取 asar 结构', process.execPath, [path.join(REPACK, 'asar.mjs'), 'info', asarPath]);
  log(info);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-asar-check-'));
  try {
    const current = extractClient(asarPath, workDir);
    const state = detectPatchState(fs.readFileSync(current, 'utf8'));
    const patched = state === 'patched';
    log('补丁状态: ' + (patched ? '已打补丁' : state === 'stale' ? '旧版补丁（需先 --restore 再应用）' : '未打补丁'));
    const plist = plistPathOf(asarPath);
    if (plist !== null) {
      const stored = plistHash(plist);
      const actual = asarHeaderHash(asarPath);
      log('Info.plist asar 头哈希: ' + (stored === null ? '缺失' : stored));
      log('asar 实际头哈希:        ' + actual);
      log('Electron 完整性校验:   ' + (stored === actual ? '通过' : '会拒绝加载（需重打并更新 Info.plist）'));
    }
    return { patched, current };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function apply(asarPath, options) {
  log('目标: ' + asarPath);
  const originalSha = sha256File(asarPath);
  const originalHeader = asarHeaderHash(asarPath);
  log(`原包 size=${fs.statSync(asarPath).size} sha256=${originalSha}`);
  log('原包头哈希 ' + originalHeader);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-asar-apply-'));
  const outAsar = options.dryRun
    ? path.join(workDir, 'app.asar.patched')
    : asarPath + '.dsh-new-' + process.pid;

  try {
    const { alreadyPatched } = makePatch(asarPath, workDir);
    if (alreadyPatched) {
      log('当前安装包已经打过补丁，无需重复应用。');
      return 0;
    }
    const patched = path.join(workDir, 'client.js.patched');
    packAndVerify(asarPath, patched, outAsar);
    const newHeader = asarHeaderHash(outAsar);
    log('新包头哈希 ' + newHeader);

    const plist = plistPathOf(asarPath);
    if (plist !== null) {
      const stored = plistHash(plist);
      if (stored === null) {
        log('提示: Info.plist 没有 ElectronAsarIntegrity 记录，跳过哈希更新。');
      } else {
        log('Info.plist 原哈希 ' + stored);
      }
    }

    if (options.dryRun) {
      log('dry-run 产物: ' + outAsar);
      if (plist !== null) log('安装时会把 Info.plist 哈希改成 ' + newHeader);
      return 0;
    }

    // 先把两个待替换文件都准备好，再连续替换；任何一步失败都自动回滚。
    let plistTemp = null;
    if (plist !== null && plistHash(plist) !== null) {
      plistTemp = plist + '.dsh-new-' + process.pid;
      fs.copyFileSync(plist, plistTemp);
      run('Info.plist 改 asar 哈希', 'plutil', ['-replace', ASAR_HASH_KEY, '-string', newHeader, plistTemp]);
      run('Info.plist 转二进制', 'plutil', ['-convert', 'binary1', plistTemp]);
      if (plistHash(plistTemp) !== newHeader) fail('Info.plist 预备校验失败');
    }

    const backup = options.noBackup
      ? null
      : backupOnce(asarPath, originalSha, plist);
    const installedPlistBackup = plist === null ? null : fs.readFileSync(plist);

    let asarReplaced = false;
    try {
      if (plistTemp !== null) {
        fs.renameSync(plistTemp, plist);
        plistTemp = null;
      }
      fs.renameSync(outAsar, asarPath);
      asarReplaced = true;
    } catch (error) {
      // 回滚已替换的 asar 与 Info.plist。
      if (asarReplaced) fs.copyFileSync(backup?.asarBackup ?? outAsar, asarPath);
      if (plist !== null && installedPlistBackup !== null) fs.writeFileSync(plist, installedPlistBackup);
      throw error;
    } finally {
      if (plistTemp !== null && fs.existsSync(plistTemp)) fs.unlinkSync(plistTemp);
    }

    // 装完再核一次：解出来的 client.js 必须等于补丁产物，Info.plist 哈希必须等于新包头哈希。
    const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-asar-verify-'));
    try {
      const sandbox = path.join(verifyDir, 'client.js');
      run('安装后复核', process.execPath, [
        path.join(REPACK, 'asar.mjs'),
        'extract',
        asarPath,
        INTERNAL_PATH,
        sandbox,
      ]);
      if (sha256File(sandbox) !== sha256File(patched)) fail('安装后复核失败：client.js 与补丁产物不一致');
    } finally {
      fs.rmSync(verifyDir, { recursive: true, force: true });
    }
    if (plist !== null && plistHash(plist) !== null && plistHash(plist) !== asarHeaderHash(asarPath)) {
      fail('安装后复核失败：Info.plist 哈希与 asar 头不一致');
    }

    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(
      MANIFEST,
      JSON.stringify(
        {
          appliedAt: new Date().toISOString(),
          asarPath,
          infoPlistPath: plist,
          originalAsarSha256: originalSha,
          originalHeaderSha256: originalHeader,
          patchedAsarSha256: sha256File(asarPath),
          patchedHeaderSha256: asarHeaderHash(asarPath),
          backupAsar: backup?.asarBackup ?? null,
          backupInfoPlist: backup?.plistBackup ?? null,
        },
        null,
        2
      ) + '\n'
    );

    log('');
    log('完成。安装包已替换，界面需要重启 DSH 才会加载新 bundle。');
    log('重启：退出 DSH 后重新打开（当前会话会断开，重新打开应用后可从会话列表恢复）。');
    log('回退：node tools/apply-dsh-sidebar-patch.mjs --restore');
    return 0;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    if (!options.dryRun && fs.existsSync(outAsar)) fs.unlinkSync(outAsar);
  }
}

function restore() {
  const manifest = readManifest();
  if (manifest === null) fail('没有 apply-manifest.json，找不到可回退的备份');
  if (!fs.existsSync(manifest.backupAsar)) fail('备份文件不存在: ' + manifest.backupAsar);
  if (sha256File(manifest.backupAsar) !== manifest.originalAsarSha256) {
    fail('备份文件哈希与清单不符，拒绝回退: ' + manifest.backupAsar);
  }
  const asarPath = manifest.asarPath;
  if (!fs.existsSync(asarPath)) fail('目标 app.asar 不存在: ' + asarPath);
  installAtomically(manifest.backupAsar, asarPath);
  let plistRestored = false;
  if (manifest.backupInfoPlist !== null && fs.existsSync(manifest.backupInfoPlist)) {
    installAtomically(manifest.backupInfoPlist, manifest.infoPlistPath);
    plistRestored = true;
  }
  log('已回退: ' + asarPath + (plistRestored ? ' 与 Info.plist' : ''));
  log('原包 sha256=' + sha256File(asarPath));
  log('退出并重新打开 DSH 生效。');
  return 0;
}

function main(argv) {
  const options = {
    check: argv.includes('--check'),
    dryRun: argv.includes('--dry-run'),
    restore: argv.includes('--restore'),
    noBackup: argv.includes('--no-backup'),
  };
  const asarIndex = argv.indexOf('--asar');
  const explicitAsar = asarIndex >= 0 ? argv[asarIndex + 1] : undefined;
  if (asarIndex >= 0 && (explicitAsar === undefined || explicitAsar.startsWith('--'))) {
    fail('--asar 后面要跟 app.asar 的路径');
  }

  if (options.restore) {
    process.exit(restore());
  }
  const asarPath = resolveAsar(explicitAsar);
  if (options.check) {
    inspect(asarPath);
    process.exit(0);
  }
  process.exit(apply(asarPath, options));
}

export { asarHeaderHash, plistHash, resolveAsar };

// 被测试 import 时不要执行主流程。
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === import.meta.filename) {
  main(process.argv.slice(2));
}
