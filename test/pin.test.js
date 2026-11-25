// 访问密码生成：长度、字符表、CSPRNG、无重复
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, mkdtempSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generatePin, PIN_ALPHABET, PIN_LENGTH } from '../lib/pin.mjs';
import { getAccessToken, rotateAccessToken, resetPocketState, setCustomPin } from '../lib/index.js';
import { stateDir, pinCustom, setLanAuthEnabled } from '../lib/settings.mjs';

test('默认长度 16，字符全部落在安全字符表内', () => {
  const pin = generatePin();
  assert.equal(pin.length, PIN_LENGTH);
  assert.equal(PIN_LENGTH, 16, '自动密码默认 16 位');
  for (const ch of pin) assert.ok(PIN_ALPHABET.includes(ch), `非法字符 ${ch}`);
  // 易看错的字符一律不出现
  for (const bad of ['0', 'o', '1', 'l', 'i']) assert.ok(!pin.includes(bad), `不应含 ${bad}`);
});

test('不是纯数字、也不是单一字符重复（弱口令形状）', () => {
  // 单条 16 位随机密码的多样性本身是随机的，逐条卡 ≥8 会有偶发红。
  // 弱口令形状逐条拒，多样性按大样本均值判定，既守住形状又把误报压到可忽略。
  let distinct = 0;
  const samples = 1000;
  for (let i = 0; i < samples; i++) {
    const pin = generatePin();
    assert.ok(!/^\d+$/.test(pin), '不能是纯数字');
    const unique = new Set(pin).size;
    assert.ok(unique >= 2, '不能是单一字符重复');
    distinct += unique;
  }
  assert.ok(distinct / samples >= 12, '字符多样性均值下限');
});

test('1000 次生成无重复', () => {
  const seen = new Set();
  for (let i = 0; i < 1000; i++) seen.add(generatePin());
  assert.equal(seen.size, 1000);
});

test('自定义长度可用（测试与将来加长）', () => {
  assert.equal(generatePin(24).length, 24);
  assert.equal(generatePin(0).length, PIN_LENGTH, '非法长度回退默认');
});

test('源码守卫：插件与 CLI 都不再使用 8 位数字密码', () => {
  for (const f of ['../lib/index.js', '../bin/dsh-pocket.mjs']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!/randomInt\(\s*10_000_000/.test(src), `${f} 不应再用 8 位数字区间`);
    assert.ok(/generatePin\(/.test(src), `${f} 应改用 generatePin()`);
  }
});

// ---------- 写入失败语义（安全审计 A6） ----------
// 用只读文件制造 writeFileSync 失败：磁盘旧值仍可读，正好验证「失败后旧值权威」。
function withTempHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'dshp-pin-write-'));
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    return fn(home);
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
}

function withReadOnlyPin(p, fn) {
  chmodSync(p, 0o400);
  try { return fn(); } finally { chmodSync(p, 0o600); }
}

// Windows 的 chmod 不能可靠挡写，这类注入只在 POSIX 上跑
const posixOnly = { skip: process.platform === 'win32' };

test('自定义密码写入失败时抛错，公网旧密码仍是权威', posixOnly, () => withTempHome(() => {
  assert.equal(setCustomPin('public', 'OldPub123'), 'OldPub123');
  const p = join(stateDir(), 'token');
  withReadOnlyPin(p, () => {
    assert.throws(() => setCustomPin('public', 'NewPub456'), /写入失败|write failed/, '写入失败必须报错');
  });
  assert.equal(readFileSync(p, 'utf8'), 'OldPub123', '磁盘上仍是旧密码');
  assert.equal(getAccessToken(), 'OldPub123', '读到的仍是旧密码');
  assert.equal(pinCustom('public'), true, '自定义标记未被误改');
}));

test('清除自定义密码时写入失败抛错，局域网旧密码与自定义标记保持', posixOnly, () => withTempHome(() => {
  assert.equal(setCustomPin('lan', 'OldLan123'), 'OldLan123');
  const p = join(stateDir(), 'token-lan');
  withReadOnlyPin(p, () => {
    assert.throws(() => setCustomPin('lan', ''), /写入失败|write failed/, '写入失败必须报错');
  });
  assert.equal(readFileSync(p, 'utf8'), 'OldLan123', '磁盘上仍是旧密码');
  assert.equal(pinCustom('lan'), true, '自定义标记回滚到旧值');
}));

test('轮换密码写入失败时抛错，旧密码保持', posixOnly, () => withTempHome(() => {
  assert.equal(setLanAuthEnabled(true), true);
  const first = getAccessToken();
  const p = join(stateDir(), 'token');
  withReadOnlyPin(p, () => {
    assert.throws(() => rotateAccessToken(), /写入失败|write failed/, '写入失败必须报错');
  });
  assert.equal(readFileSync(p, 'utf8'), first, '磁盘上仍是旧密码');
}));

test('恢复出厂设置时密码写入失败抛错，两个旧密码与设置都保持', posixOnly, () => withTempHome(() => {
  assert.equal(setCustomPin('public', 'KeepPub123'), 'KeepPub123');
  assert.equal(setCustomPin('lan', 'KeepLan123'), 'KeepLan123');
  const pub = join(stateDir(), 'token');
  const lan = join(stateDir(), 'token-lan');
  withReadOnlyPin(lan, () => {
    assert.throws(() => resetPocketState(), /写入失败|write failed|重置失败/, '任一密码写入失败都应报错');
  });
  assert.equal(readFileSync(pub, 'utf8'), 'KeepPub123', '公网旧密码保持');
  assert.equal(readFileSync(lan, 'utf8'), 'KeepLan123', '局域网旧密码保持');
  assert.equal(pinCustom('public'), true, '设置未被清空');
}));

test('自定义标记写入失败时抛错，密码文件保持旧值', posixOnly, () => withTempHome(() => {
  assert.equal(setCustomPin('public', 'OldPub123'), 'OldPub123');
  const settings = join(stateDir(), 'settings.json');
  chmodSync(settings, 0o400);
  try {
    assert.throws(() => setCustomPin('public', 'NewPub456'), /写入失败|write failed/, '标记没落盘也要报错');
  } finally {
    chmodSync(settings, 0o600);
  }
  assert.equal(readFileSync(join(stateDir(), 'token'), 'utf8'), 'OldPub123', '密码文件未被改动');
}));

test('首次生成密码时写入失败返回空值，不谎报已有密码', posixOnly, () => withTempHome(() => {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true });
  if (process.platform === 'win32') return;
  chmodSync(dir, 0o500);
  try {
    assert.equal(getAccessToken(), null, '无法落盘时不返回新密码');
  } finally {
    chmodSync(dir, 0o700);
  }
}));
