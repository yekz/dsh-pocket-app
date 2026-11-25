// 守卫：APP 图标的日/夜切换由生成资源钉死，不靠运行时改图标。
// 坏掉的症状：换系统深色后桌面图标不变，或 AdaptiveIconDrawable 取到 Tauri
// init 留下的机器人 foreground（drawable-v24 优先级高于无限定符目录）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ICON, androidIconResources, androidLegacyIcons, ANDROID_DENSITIES } from '../../tools/make-icon.mjs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

test('图标日/夜配色不同，几何母版同源', () => {
  assert.notEqual(ICON.day.bg, ICON.night.bg);
  assert.notEqual(ICON.day.mark, ICON.night.mark);
  assert.notEqual(ICON.day.accent, ICON.night.accent);
  for (const file of ['app/app-icon.svg', 'app/app-icon-night.svg']) {
    const svg = read(file);
    assert.match(svg, /<rect x="224" y="224" width="96" height="576"/, `${file} 少了字干模块`);
    assert.match(svg, /<rect x="608" y="608" width="96" height="96"/, `${file} 少了强调色模块`);
  }
  assert.ok(read('app/app-icon.svg').includes(ICON.day.bg));
  assert.ok(read('app/app-icon-night.svg').includes(ICON.night.bg));
});

test('自适应图标前景由 values(-night) 上色，且 v24 模板被覆盖', () => {
  const res = androidIconResources();
  assert.ok(res['values/ic_launcher_colors.xml'].includes(ICON.day.mark));
  assert.ok(res['values-night/ic_launcher_colors.xml'].includes(ICON.night.mark));
  assert.ok(res['values/ic_launcher_background.xml'].includes(ICON.day.bg));
  assert.ok(res['values-night/ic_launcher_background.xml'].includes(ICON.night.bg));
  const fg = res['drawable/ic_launcher_foreground.xml'];
  assert.equal(res['drawable-v24/ic_launcher_foreground.xml'], fg);
  assert.match(fg, /@color\/ic_launcher_mark/);
  assert.match(fg, /@color\/ic_launcher_accent/);
  assert.match(res['mipmap-anydpi-v26/ic_launcher.xml'], /foreground android:drawable="@drawable\/ic_launcher_foreground"/);
});

test('旧式启动图标每种密度都有日夜两套，且不是空白图', () => {
  const icons = androidLegacyIcons();
  for (const [density] of ANDROID_DENSITIES) {
    for (const name of ['ic_launcher.png', 'ic_launcher_round.png']) {
      const day = icons[`mipmap-${density}/${name}`];
      const night = icons[`mipmap-night-${density}/${name}`];
      assert.ok(day, `缺日间 mipmap-${density}/${name}`);
      assert.ok(night, `缺夜间 mipmap-night-${density}/${name}`);
      assert.ok(day.length > 300 && night.length > 300, `${density}/${name} 是空白图：${day.length}/${night.length} bytes`);
      assert.ok(!day.equals(night), `${density}/${name} 的日夜图相同`);
    }
  }
});

test('Android 补丁脚本从生成器取图标资源，不再写死奶油底', () => {
  const patch = read('tools/patch-android-gradle.mjs');
  assert.match(patch, /writeAndroidResources\(resDir\)/);
  assert.ok(!patch.includes('#F2F3EE'), '旧奶油底还留在补丁脚本里，夜间切换会失效');
});
