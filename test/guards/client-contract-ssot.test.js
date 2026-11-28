// client 侧共享事实的 SSOT 守卫：端点、存储键、属性名、断点只在一处定义。
// 覆盖 client ↔ app 壳的只读比对；守卫本身不改 Rust / 后端文件。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const api = await import(new URL('client/api.js', root).href);
const pocket = await import(new URL('client/pocket-locales.js', root).href);
const generated = await import(new URL('lib/generated/contracts.mjs', root).href);

test('退出登录端点与布局存储键由 client/api.js 单点导出', () => {
  assert.equal(api.LOGOUT_PATH, '/__dsh-pocket/logout');
  assert.equal(api.LAYOUT_STORAGE_KEY, 'dsh-pocket.layout');
});

test('退出登录端点由契约生成，proxy 与 client 同源', () => {
  const proxy = read('lib/proxy.mjs');
  assert.match(
    proxy,
    /import\s*\{[^}]*\bLOGOUT_PATH\b[^}]*\}\s*from\s*'\.\/generated\/contracts\.mjs'/,
    'proxy 必须从 ./generated/contracts.mjs 导入 LOGOUT_PATH',
  );
  assert.doesNotMatch(proxy, /const\s+LOGOUT_PATH\s*=/, 'proxy 不得自带 LOGOUT_PATH 字面量定义');
  const client = read('client/api.js');
  assert.match(
    client,
    /import\s*\{[^}]*\bLOGOUT_PATH\b[^}]*\}\s*from\s*'\.\/contracts\.generated\.js'/,
    'client/api.js 必须从 ./contracts.generated.js 导入 LOGOUT_PATH',
  );
  const protocol = JSON.parse(read('contracts/domains/protocol.json'));
  assert.equal(protocol.logoutPath, generated.LOGOUT_PATH, '契约域文件 logoutPath 必须等于生成物 LOGOUT_PATH');
});

test('index.jsx 不写死退出登录路径与端口兜底，只引用常量与 status 值', () => {
  const src = read('client/index.jsx');
  assert.ok(!src.includes("'/__dsh-pocket/logout'"), '退出登录路径必须引用 LOGOUT_PATH');
  assert.ok(src.includes('LOGOUT_PATH'), 'index.jsx 必须引用 LOGOUT_PATH');
  assert.ok(!/\|\|\s*3081/.test(src), '代理端口不能在 status 缺席时写死 3081');
  assert.ok(!/\?\?\s*3080/.test(src), 'dsh 端口不能在 status 缺席时写死 3080');
});

test('layout-mode.mjs 不写死布局键，app 壳的布局键字面量与常量一致', () => {
  const js = read('client/mobile/layout-mode.mjs');
  assert.ok(!js.includes("'dsh-pocket.layout'"), '布局键必须引用 LAYOUT_STORAGE_KEY');
  assert.ok(js.includes('LAYOUT_STORAGE_KEY'), 'layout-mode.mjs 必须引用常量');
  const rust = read('app/src-tauri/src/lib.rs');
  const lines = rust.split('\n').filter((line) => /localStorage\.(setItem|getItem|removeItem)/.test(line) && /layout/i.test(line));
  assert.ok(lines.length > 0, 'Rust 壳应存在 layout 键的 localStorage 读写');
  for (const line of lines) {
    assert.ok(line.includes(`'${api.LAYOUT_STORAGE_KEY}'`), `Rust 布局键与常量不一致：${line.trim()}`);
  }
});

test('移动端右边栏属性：CSS 模板插值 client/api.js 的常量，不重复字面量', () => {
  assert.equal(api.MOBILE_RIGHTBAR_ATTRIBUTE, 'data-dsh-pocket-mobile-rightbar');
  const css = read('client/mobile/mobile.css.ts');
  assert.ok(!css.includes('data-dsh-pocket-mobile-rightbar'), 'CSS 不得重复属性名字面量');
  assert.ok(css.includes('${MOBILE_RIGHTBAR_ATTRIBUTE}'), 'CSS 模板必须插值属性名常量');
});

test('复制按钮文案走 pocketMobileNav 的 t()，与 pocket 词典的 copy/copied 同一文本', () => {
  const nav = read('client/mobile/locales.ts');
  assert.match(nav, /'copy':\s*'复制'/, 'pocketMobileNav 应有 copy 中文词条');
  assert.match(nav, /'copied':\s*'已复制'/, 'pocketMobileNav 应有 copied 中文词条');
  assert.match(nav, /'copy':\s*'Copy'/, 'pocketMobileNav 应有 copy 英文词条');
  assert.match(nav, /'copied':\s*'Copied'/, 'pocketMobileNav 应有 copied 英文词条');
  const fg = read('client/mobile/fileGuard.ts');
  assert.ok(fg.includes("t('copy')"), '复制按钮必须调用 t("copy")');
  assert.ok(!fg.includes("const COPY_LABEL"), 'fileGuard 不得自带复制文案常量');
  assert.equal(pocket.zh.copy, '复制', 'pocket 词典的中文 copy');
  assert.equal(pocket.zh.copied, '已复制', 'pocket 词典的中文 copied');
  assert.equal(pocket.en.copy, 'Copy', 'pocket 词典的英文 copy');
  assert.equal(pocket.en.copied, 'Copied', 'pocket 词典的英文 copied');
});

test('窄屏断点：单一 MOBILE_MAX_PX=1023，TS 与 CSS 共用，1024px 走桌面口径', () => {
  assert.equal(api.MOBILE_MAX_PX, 1023);
  for (const path of ['client/mobile/mobile.css.ts', 'client/mobile/mobile-apply.tsx', 'client/mobile/MobileNavOverlay.tsx']) {
    const src = read(path);
    assert.ok(src.includes('MOBILE_MAX_PX'), `${path} 必须引用 MOBILE_MAX_PX`);
    assert.ok(!src.includes('1024'), `${path} 不得残留 1024 字面量`);
    assert.ok(!src.includes('1023px'), `${path} 不得残留 1023px 字面量`);
  }
  const css = read('client/mobile/mobile.css.ts');
  assert.ok(css.includes('@media (max-width: ${MOBILE_MAX_PX}px)'), 'CSS 主体断点必须插值常量');
  assert.ok(css.includes('${MOBILE_MAX_PX + 1}px'), '桌面侧断点必须由同一常量派生');
});

test('build.mjs 注释不写过期体积读数，构建开关保持原样', () => {
  const src = read('client/build.mjs');
  assert.ok(!/133\.5|35\.9|33\.7|159(\.0)?\s*KB|40\.9|38\.0/.test(src), '构建注释不得写会漂移的体积数字');
  assert.ok(src.includes('minifyWhitespace: true') && src.includes('minifyIdentifiers: false'), '构建开关不得改动');
});

test('client 注释写当前态：无「改前 / 以前 / 原来 / 去掉原先的」考古词', () => {
  const files = [
    'client/index.jsx',
    'client/build.mjs',
    'client/mobile/icon-compat.mjs',
    'client/mobile/mobile.css.ts',
    'client/mobile/mobile-apply.tsx',
    'client/mobile/MobileNavOverlay.tsx',
    'client/mobile/fileGuard.ts',
    'client/mobile/domScheduler.ts',
  ];
  const bad = [];
  for (const path of files) {
    const src = read(path);
    if (/改前|以前|原来|去掉原先的/.test(src)) bad.push(path);
  }
  assert.deepEqual(bad, [], `这些文件仍有考古注释：${bad.join(', ')}`);
  assert.ok(!read('client/mobile/icon-compat.mjs').includes('2.10.6'), '注释不要写会过期的插件版本号');
});
