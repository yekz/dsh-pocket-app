// 排版尺度守卫：DESIGN_SPEC.md §3 是唯一权威，CSS token 与 Kotlin Theme 必须同值。
// 正文/思考行距曾在三处各自漂移（CSS 1.62/1.65、Kotlin 1.55/1.6），此守卫锁死一致性。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

const TOKENS_V2 = 'design/app-design/tokens.css';
const TOKENS_V3 = 'design/app-v3/tokens.css';
const TOKENS_PAGES = 'design/app-v3/pages/tokens.css';
const APP_CSS = 'design/app-v3/pages/app.css';
const THEME = 'app/src-tauri/android/native/Theme.kt';
const THEME_MIRROR = 'app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/native/Theme.kt';
const SPEC = 'design/app-design/DESIGN_SPEC.md';

// CSS 自定义属性以 -- 开头，转义后按字面匹配；取冒号后的数值。
const def = (css, name) => {
  const m = css.match(new RegExp(name.replace(/[-]/g, '\\-') + '\\s*:\\s*([0-9.]+)'));
  return m ? m[1] : null;
};

test('三份 tokens.css 都定义正文/思考/紧凑行距 token，且数值 = 规范 1.6 / 1.4 / 1.3', () => {
  for (const f of [TOKENS_V2, TOKENS_V3, TOKENS_PAGES]) {
    const css = read(f);
    const body = def(css, '--lh-body') ?? def(css, '--lh');
    const think = def(css, '--lh-think');
    const tight = def(css, '--lh-tight');
    assert.equal(body, '1.6', f + ' 正文行距必须是 1.6');
    assert.equal(think, '1.4', f + ' 思考行距必须是 1.4');
    assert.equal(tight, '1.3', f + ' 紧凑行距必须是 1.3');
    assert.equal(def(css, '--fs-body'), '16', f + ' 正文字号必须是 16px');
  }
});

test('app.css 正文与思考行距引用 token，不再写死 1.62 / 1.65 / 1.55', () => {
  const css = read(APP_CSS);
  const bot = css.match(/\.bot-text\s*\{[^}]*\}/);
  assert.ok(bot, '要有 .bot-text 规则');
  assert.match(bot[0], /line-height:\s*var\(--lh-body\)/, '正文行距必须引用 token');
  assert.doesNotMatch(bot[0], /line-height:\s*1\.62/, '禁止写死 1.62');
  const think = css.match(/\.stream\.thinking\s*\{[^}]*\}/);
  assert.ok(think, '要有 .stream.thinking 规则');
  assert.match(think[0], /line-height:\s*var\(--lh-think\)/, '思考行距必须引用 token');
  assert.doesNotMatch(think[0], /line-height:\s*1\.65/, '禁止写死 1.65');
  assert.doesNotMatch(css, /\.act-detail \.bot-text[^}]*line-height:\s*1\.55/, '明细正文禁止写死 1.55');
});

test('Theme.kt 排版常量 = 设计稿：正文 16sp/1.6、思考 14sp/1.4、默认 1.15', () => {
  const kt = read(THEME);
  assert.match(kt, /BODY_LINE_SPACING\s*=\s*1\.6f/, '正文行距必须是 1.6f');
  assert.match(kt, /THINK_LINE_SPACING\s*=\s*1\.4f/, '思考行距必须是 1.4f');
  assert.match(kt, /BODY_TEXT_SP\s*=\s*16f/, '正文字号必须是 16sp');
  assert.match(kt, /THINK_TEXT_SP\s*=\s*14f/, '思考字号必须是 14sp');
  assert.match(kt, /tv\.setLineSpacing\(0f, 1\.15f\)/, '默认 UI 行距必须是 1.15f');
  assert.doesNotMatch(kt, /setLineSpacing\(0f, 1\.4f\)/, '禁止保留 1.4f 默认行距');
});

// gen/ 被 gitignore：全新检出没有镜像，只有本机跑过 Android 构建才有。
test('Theme.kt 与 gen 镜像逐字节一致', { skip: !existsSync(new URL(THEME_MIRROR, root)) }, () => {
  assert.equal(read(THEME), read(THEME_MIRROR), '改 Theme.kt 必须同步 gen 镜像');
});

test('DESIGN_SPEC.md 不再保留「源码漂移」说明', () => {
  assert.doesNotMatch(read(SPEC), /源码漂移/, '规范已统一，漂移说明必须删除');
});
