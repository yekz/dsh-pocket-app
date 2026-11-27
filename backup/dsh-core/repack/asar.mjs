#!/usr/bin/env node
// asar 工具：读取 header、提取单文件、替换单文件后重打包、校验。
// 用途：为「安卓抽屉任务进度 + 子代理树 → DSH 左侧会话列表行内常驻 UI」落地时
// 安全地改动 <DSH 安装目录>/resources/app.asar 内的 dsh-client-ui-workspace/lib/client.js。
//
// 为什么自己写而不装 @electron/asar：本机离线风险高，且原 asar 21717 个文件全部带
// SHA256 完整性哈希（Electron 读取时逐文件校验，块大小 4MB）。自己打包可以原样搬 header、
// 只重算被改动文件的哈希，其余条目字节级不动。
//
// asar 磁盘布局（Electron pickle，全部小端）：
//   [0..8)             size pickle：u32=4，u32=headerPickleLen(含 4 字节长度前缀)
//   [8..8+headerPickleLen)  header pickle：u32=payloadLen(已 4 字节对齐)，之后 jsonLen 字节的 JSON
//   数据区            各文件内容，文件条目里的 offset 是相对数据区起点的偏移
// 因此：payloadLen = align4(4 + jsonLen)，headerPickleLen = 4 + payloadLen，dataStart = 12 + payloadLen
//
// 用法：
//   node asar.mjs info    <asar>
//   node asar.mjs extract <asar> <internalPath> <outFile>
//   node asar.mjs pack    <asar> <internalPath> <newContentFile> <outAsar>
//   node asar.mjs verify  <asar> <internalPath> <expectedFile>

process.noAsar = true;

import fs from 'node:fs';
import crypto from 'node:crypto';

const BLOCK_SIZE = 4194304;

const align4 = (n) => (n + 3) & ~3;

function readArchive(asarPath) {
  const size = fs.statSync(asarPath).size;
  const fd = fs.openSync(asarPath, 'r');
  const head = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  const headerPickleLen = head.readUInt32LE(4);
  const jsonLen = head.readUInt32LE(12);
  const jsonBuf = Buffer.alloc(jsonLen);
  fs.readSync(fd, jsonBuf, 0, jsonLen, 16);
  const header = JSON.parse(jsonBuf.toString('utf8'));
  const payloadLen = align4(4 + jsonLen);
  const dataStart = 12 + payloadLen;
  if (8 + headerPickleLen !== dataStart) {
    throw new Error('header layout mismatch: headerPickleLen=' + headerPickleLen +
      ' dataStart=' + dataStart);
  }
  return { fd, header, jsonLen, payloadLen, dataStart, size };
}

function walkFiles(node, prefix, acc) {
  for (const [name, v] of Object.entries(node.files || {})) {
    const p = prefix ? prefix + '/' + name : name;
    if (v.files) walkFiles(v, p, acc);
    else acc.push({ path: p, entry: v });
  }
  return acc;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// 按原 header 的规则重算 integrity：整文件哈希 + 每 4MB 一块的哈希。
function rebuildIntegrity(entry, buf) {
  if (!entry.integrity) return;
  const alg = entry.integrity.algorithm || 'SHA256';
  entry.integrity.algorithm = alg;
  entry.integrity.hash = crypto.createHash(alg.toLowerCase()).update(buf).digest('hex');
  const blocks = [];
  for (let i = 0; i < buf.length; i += BLOCK_SIZE) {
    blocks.push(crypto.createHash(alg.toLowerCase()).update(buf.subarray(i, i + BLOCK_SIZE)).digest('hex'));
  }
  entry.integrity.blocks = blocks.length ? blocks : [entry.integrity.hash];
  entry.integrity.blockSize = entry.integrity.blockSize || BLOCK_SIZE;
}

function entryOf(header, internalPath) {
  return walkFiles(header, '', []).find((f) => f.path === internalPath) || null;
}

function readEntry(fd, dataStart, entry) {
  const buf = Buffer.alloc(entry.size);
  fs.readSync(fd, buf, 0, entry.size, dataStart + Number(entry.offset));
  return buf;
}

function cmdInfo(asarPath) {
  const { fd, header, jsonLen, payloadLen, dataStart, size } = readArchive(asarPath);
  const all = walkFiles(header, '', []);
  console.log('archive=' + asarPath + ' size=' + size);
  console.log('jsonLen=' + jsonLen + ' payloadLen=' + payloadLen + ' dataStart=' + dataStart);
  console.log('files=' + all.length +
    ' unpacked=' + all.filter((f) => f.entry.unpacked).length +
    ' withIntegrity=' + all.filter((f) => f.entry.integrity).length);
  const target = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js';
  const hit = all.find((f) => f.path === target);
  if (!hit) { console.log('clientJs=NOT_FOUND'); fs.closeSync(fd); return; }
  const buf = readEntry(fd, dataStart, hit.entry);
  const actual = sha256(buf);
  console.log('clientJs size=' + hit.entry.size + ' offset=' + hit.entry.offset +
    ' unpacked=' + Boolean(hit.entry.unpacked));
  console.log('clientJs actualHash=' + actual);
  console.log('clientJs headerHash=' + (hit.entry.integrity ? hit.entry.integrity.hash : 'none') +
    ' INTEGRITY_OK=' + (!hit.entry.integrity || hit.entry.integrity.hash === actual));
  fs.closeSync(fd);
}

function cmdExtract(asarPath, internalPath, outFile) {
  const { fd, header, dataStart } = readArchive(asarPath);
  const hit = entryOf(header, internalPath);
  if (!hit) throw new Error('not found in asar: ' + internalPath);
  const buf = readEntry(fd, dataStart, hit.entry);
  fs.writeFileSync(outFile, buf);
  console.log('extracted ' + internalPath + ' -> ' + outFile + ' (' + buf.length + 'B) sha256=' + sha256(buf));
  fs.closeSync(fd);
}

// 重新打包：header 里除目标文件外的所有条目保持原样（只重排 offset），
// 目标文件换成新内容并重算 integrity。unpacked 条目实体在 app.asar.unpacked，不写进归档。
function cmdPack(asarPath, internalPath, newContentFile, outAsar) {
  const { fd, header, dataStart: oldDataStart, size: oldSize } = readArchive(asarPath);
  const all = walkFiles(header, '', []);
  const target = all.find((f) => f.path === internalPath);
  if (!target) throw new Error('not found in asar: ' + internalPath);

  const newContent = fs.readFileSync(newContentFile);
  target.entry.size = newContent.length;
  target.entry.unpacked = false;
  rebuildIntegrity(target.entry, newContent);

  // 读出所有未改动且未 unpacked 的文件
  const packed = all.filter((f) => !f.entry.unpacked && f.path !== internalPath);
  const contents = new Map();
  for (const f of packed) contents.set(f.path, readEntry(fd, oldDataStart, f.entry));
  contents.set(internalPath, newContent);

  // 写序：沿用原归档中 offset 升序；打补丁的文件按它原来的相对位置插入
  const order = all
    .filter((f) => !f.entry.unpacked)
    .sort((a, b) => Number(a.entry.offset) - Number(b.entry.offset));

  // offset 数字位数会影响 jsonLen，迭代到稳定。asar 的 offset 是相对数据区起点。
  let json = JSON.stringify(header);
  for (let round = 0; round < 10; round++) {
    const payloadLen = align4(4 + Buffer.byteLength(json, 'utf8'));
    let cursor = 0;
    for (const f of order) {
      f.entry.offset = String(cursor);
      cursor += f.entry.size;
    }
    const next = JSON.stringify(header);
    if (next === json) break;
    json = next;
  }
  // 收尾：用最终 json 定 offset，再确认长度没变（若变了再迭代一次）
  let payloadLen = align4(4 + Buffer.byteLength(json, 'utf8'));
  let cursor = 0;
  for (const f of order) {
    f.entry.offset = String(cursor);
    cursor += f.entry.size;
  }
  const finalJson = JSON.stringify(header);
  if (Buffer.byteLength(finalJson, 'utf8') !== Buffer.byteLength(json, 'utf8')) {
    json = finalJson;
    payloadLen = align4(4 + Buffer.byteLength(json, 'utf8'));
    cursor = 0;
    for (const f of order) {
      f.entry.offset = String(cursor);
      cursor += f.entry.size;
    }
    json = JSON.stringify(header);
  }

  const jsonBuf = Buffer.from(json, 'utf8');
  payloadLen = align4(4 + jsonBuf.length);
  const headBuf = Buffer.alloc(12);
  headBuf.writeUInt32LE(4, 0);                // size pickle payload 长度
  headBuf.writeUInt32LE(4 + payloadLen, 4);   // header pickle 长度
  headBuf.writeUInt32LE(payloadLen, 8);       // header pickle payload 长度
  const jsonHead = Buffer.alloc(4);
  jsonHead.writeUInt32LE(jsonBuf.length, 0);
  const pad = Buffer.alloc(payloadLen - 4 - jsonBuf.length);
  const dataStart = 12 + payloadLen;

  const chunks = [headBuf, jsonHead, jsonBuf, pad];
  let relative = 0;
  const byOffset = [...order].sort((a, b) => Number(a.entry.offset) - Number(b.entry.offset));
  for (const f of byOffset) {
    const buf = contents.get(f.path);
    if (!buf) throw new Error('missing content: ' + f.path);
    if (relative !== Number(f.entry.offset)) {
      throw new Error('offset self-check failed at ' + f.path + ': expect ' + relative + ' got ' + f.entry.offset);
    }
    chunks.push(buf);
    relative += buf.length;
  }
  const written = dataStart + relative;

  fs.writeFileSync(outAsar, Buffer.concat(chunks));
  console.log('packed -> ' + outAsar + ' size=' + written + ' (was ' + oldSize + ')');
  console.log('patched=' + internalPath + ' newSize=' + newContent.length + ' newHash=' + sha256(newContent));
  fs.closeSync(fd);
}

function cmdVerify(asarPath, internalPath, expectedFile) {
  const { fd, header, dataStart } = readArchive(asarPath);
  const hit = entryOf(header, internalPath);
  if (!hit) throw new Error('not found in asar: ' + internalPath);
  const buf = readEntry(fd, dataStart, hit.entry);
  const actual = sha256(buf);
  const expected = sha256(fs.readFileSync(expectedFile));
  console.log('inArchive size=' + hit.entry.size + ' hash=' + actual);
  console.log('expectedFile size=' + fs.statSync(expectedFile).size + ' hash=' + expected);
  console.log('MATCH=' + (actual === expected));
  if (hit.entry.integrity) {
    console.log('headerIntegrity=' + hit.entry.integrity.hash +
      ' INTEGRITY_OK=' + (hit.entry.integrity.hash === actual));
  }
  fs.closeSync(fd);
  if (actual !== expected) process.exitCode = 1;
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'info') cmdInfo(args[0]);
  else if (cmd === 'extract') cmdExtract(args[0], args[1], args[2]);
  else if (cmd === 'pack') cmdPack(args[0], args[1], args[2], args[3]);
  else if (cmd === 'verify') cmdVerify(args[0], args[1], args[2]);
  else {
    console.error('usage: info|extract|pack|verify ...');
    process.exitCode = 2;
  }
} catch (e) {
  console.error('FAILED: ' + e.message);
  process.exitCode = 1;
}
