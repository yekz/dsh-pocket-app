// 结构守卫：远程会话页的 App 立面（顶部标题行 + 工作区抽屉 + 整页手势）。
// 这一层是注入到 DSH 页面里的，没有组件树可依赖，所以只能钉住源码里的骨架。
// 拆掉的症状：手机上看着一切正常，只是顶栏没了、抽屉点不开、会话列表永远是空的。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Rust 源码里内联 HTML 是转义过的字符串；先还原引号，断言才好读。
const rust = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8').replace(/\\"/g, '"');

const cssBlock = (name) => {
  const hit = new RegExp(`const ${name}: &str = r#"([\\s\\S]*?)"#;`).exec(rust);
  assert.ok(hit, `lib.rs 里找不到 ${name}`);
  return hit[1];
};

test('顶栏固定、不透明、给刘海留出安全区，且不用 backdrop-filter', () => {
  const css = cssBlock('REMOTE_FACADE_CSS');
  assert.match(css, /#__pocket_top\s*\{[^}]*position:\s*fixed/, '顶栏必须固定，不能跟着会话内容滚走');
  assert.match(css, /#__pocket_top\s*\{[^}]*env\(safe-area-inset-top/, '顶栏要给刘海/状态栏留出高度');
  assert.match(css, /#__pocket_top\s*\{[^}]*background:\s*var\(--bar-solid\)/, '顶栏必须用不透明底色（半透明毛玻璃会让下面的字透上来）');
  assert.doesNotMatch(css, /backdrop-filter/, 'App 立面不要毛玻璃：老 WebView 上又卡又糊');
});

test('抽屉入口挂在现有底栏里，不另造第二套底栏', () => {
  assert.match(rust, /id="__pocket_drawer_btn"/, '抽屉键要作为现有底栏的一颗 .gear 注入');
  assert.match(rust, /id="__pocket_drawer_btn"[^>]*aria-label="工作区"/, '无文字图标必须有 aria-label="工作区"');
  assert.match(rust, /M4 6h16M4 12h9M4 18h16/, '抽屉图标是三条横线（中间短），与设计稿一致');
  assert.match(rust, /id="__pocket_drawer_btn"[^>]*>\{drawer\}</, '按钮要真的用上那颗图标，不能只定义不接');
  assert.match(rust, /id="__pocket_drawer_btn"[\s\S]{0,400}id="__pocket_right"/, '抽屉键放在右侧栏键之前');
});

test('抽屉尺寸、位移与层级对齐本地抽屉', () => {
  const css = cssBlock('REMOTE_FACADE_CSS');
  assert.match(css, /width:\s*min\(86vw,\s*340px\)/, '抽屉宽度要和本地页一致');
  assert.match(css, /transform:\s*translateX\(-100%\)/, '关闭态整体推出屏幕');
  assert.match(css, /transition:\s*transform \.18s/, '开合动画 180ms，和本地一致');
  assert.match(css, /z-index:\s*2147483647/, '抽屉要压过底栏与页面内容');
  assert.match(css, /border-right:\s*1px solid var\(--bar-line\)/, '分隔线用底栏同一套变量');
});

test('会话行单行省略：标题可缩、时间不缩、时间用等宽数字', () => {
  const css = cssBlock('REMOTE_FACADE_CSS');
  assert.match(css, /\.pd-s \.t\s*\{[^}]*flex:\s*1 1 auto/, '标题占满剩余宽度');
  assert.match(css, /\.pd-s \.t\s*\{[^}]*min-width:\s*0/, 'min-width:0 是省略号生效的前提');
  assert.match(css, /\.pd-s \.m\s*\{[^}]*flex:\s*0 0 auto/, '相对时间不能被压扁');
  assert.match(css, /\.pd-s \.m\s*\{[^}]*tabular-nums/, '时间用等宽数字，避免每行抖动');
  assert.match(css, /\.pd-s \.t\s*\{[^}]*white-space:\s*nowrap/, '会话标题只允许一行');
});

test('整页左右滑：只在真横向时拦默认滚动，右滑开、左滑关', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(js, /touchstart/, '用触摸事件（移动端 WebView 上 pointer 事件的 preventDefault 不可靠）');
  assert.match(js, /touchmove/, '滑动过程要能拦下纵向滚动');
  assert.match(js, /passive:\s*false/, '不声明 passive:false 就 preventDefault 不了');
  assert.match(js, /preventDefault\(\)/, '真横向时才拦，纵向要放行给页面滚动');
  assert.match(js, /EDGE_PX\s*=\s*24/, '手势只认屏幕左缘 24px 内起手');
  assert.match(js, /!isOpen && t\.clientX > EDGE_PX/, '页面中部的横滑不要再动抽屉，那是页面自己的手势');
  assert.ok(!/dx > 48 && Math\.abs\(t\.dx\)/.test(js), '不能被「任意位置长横滑」重新打开抽屉');
  assert.match(js, /48/, '横向位移超过 48px 才算一次手势');
  assert.match(js, /Math\.abs\(dy\)\s*\*\s*1\.5/, '横向要明显大于纵向，避免斜着滚一下就把抽屉带出来');
});

test('抽屉数据走同源端点，失败要有兜底，点会话优先走桥接函数', () => {
  const js = cssBlock('REMOTE_FACADE_JS');
  assert.match(js, /fetch\('\/__dsh-pocket\/sessions'/, '会话数据从代理短路端点取，不能跨站');
  assert.match(js, /\.catch\(/, '拉不到会话时要给一句说明，不能留空白抽屉');
  assert.match(js, /__dshPocketOpenSession/, '点会话优先调用插件注入的打开函数');
  assert.match(js, /data-session-id/, '没有桥接函数时退到点页面上同 id 的会话行');
});

// 标题行要放「当前会话标题」，不是机器名：DSH 把会话标题写进 document.title。
test('顶栏标题跟着会话标题走，机器名退成头像提示', () => {
  const rs = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');
  assert.match(rs, /data-pd-title/, '标题位要有可被脚本改写的标记');
  assert.match(rs, /data-pd-fallback/, '拿不到会话标题时要有机器名兜底');
  assert.match(rs, /function syncTitle\(\)/, '标题要由脚本同步，而不是注入时写死');
  assert.match(rs, /new MutationObserver\(syncTitle\)/, '切会话会改 document.title，要盯住 <title>');
  assert.match(rs, /--pocket-top-h:calc\(44px/, '标题行高度按 44px 基准，安全区只补 env()');
});
