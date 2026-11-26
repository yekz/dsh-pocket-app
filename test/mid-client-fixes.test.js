// M-14 ~ M-17 中危审计修复回归用例。
// JSX 组件不直接 import（无转译），按仓库惯例对源码做文本断言；
// 布局模式模块是纯函数，直接 import 实跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { persistLayoutFromUrl } from '../client/mobile/layout-mode.mjs';

const ui = readFileSync(new URL('../client/index.jsx', import.meta.url), 'utf8');

/** 取函数体：从签名到组件级闭合（恰好两个空格缩进的 `};`），避免误匹配后续函数。 */
const bodyOf = (src, sig) => {
  const s = src.indexOf(sig);
  if (s < 0) return '';
  const e = src.indexOf('\n  };', s);
  return e < 0 ? src.slice(s, s + 2000) : src.slice(s, e + 5);
};

const mockStore = (entries) => {
  const store = new Map(entries);
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  return store;
};

// ---------- M-14：恢复出厂设置误调未定义的 setTunnelCfg ----------
test('M-14: factory reset 不调用不存在的 setTunnelCfg', () => {
  const body = bodyOf(ui, 'const doFactoryReset = async');
  assert.ok(body.length > 0, 'doFactoryReset 必须存在');
  assert.doesNotMatch(
    body,
    /setTunnelCfg\s*\(/,
    'setTunnelCfg 从未定义，调用会抛 ReferenceError 被 catch 吞掉并把成功误报为失败',
  );
});

// ---------- M-15：3s 重启超时被判成硬失败 ----------
test('M-15: 3s 重启超时走软失败分支（restart requested → ok）', () => {
  const body = bodyOf(ui, 'const restartPocket = async');
  assert.ok(body.length > 0, 'restartPocket 必须存在');
  assert.match(body, /restart requested/i, '超时错误文案应带 restart requested');
  const softFail = body.slice(body.indexOf('const msg ='));
  assert.match(
    softFail,
    /restart requested/i,
    '软失败正则必须识别 restart requested，否则 3s 超时被判硬失败',
  );
});

// ---------- M-17：恢复出厂设置后未刷新明文密码与组合二维码 ----------
test('M-17: factory reset 成功后重新拉明文 PIN 与组合二维码', () => {
  const body = bodyOf(ui, 'const doFactoryReset = async');
  assert.match(
    body,
    /loadSecrets\s*\(\s*\)/,
    'reset 后必须重拉 revealPin/addQr，否则 pins 与 addQr 留着旧值',
  );
  // 刷新必须在 setStatus(next) 之后：先让服务端新密码生效，再取明文。
  const atStatus = body.indexOf('setStatus(next)');
  const atSecrets = body.search(/loadSecrets\s*\(\s*\)/);
  assert.ok(atStatus >= 0 && atSecrets > atStatus, 'loadSecrets 必须排在 setStatus(next) 之后');
});

// ---------- M-16：无 URL 参数清掉了用户保存的布局 ----------
test('M-16: 无 URL 参数不清除已保存的布局，普通刷新保留用户选择', () => {
  const store = mockStore([['dsh-pocket.layout', 'mobile']]);
  assert.equal(persistLayoutFromUrl(''), 'mobile', '空参数（无 URL 参数）应读回已存 layout');
  assert.equal(store.get('dsh-pocket.layout'), 'mobile', '空参数绝不能删除已存 layout');
  assert.equal(persistLayoutFromUrl(null), 'mobile', 'null（无 URL 参数）也应保留');
  assert.equal(store.get('dsh-pocket.layout'), 'mobile', 'null 绝不能删除已存 layout');
});

test('M-16: 显式 auto 仍清除已保存的布局', () => {
  const store = mockStore([['dsh-pocket.layout', 'desktop']]);
  assert.equal(persistLayoutFromUrl('auto'), '', '显式 auto 应回到未设置态');
  assert.equal(store.has('dsh-pocket.layout'), false, '显式 auto 必须清掉已存 layout');
});
