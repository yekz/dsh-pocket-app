// 守卫：抽屉里会话行的两件事，本机页（app/src/main.js）与远程页（app/src-tauri/src/lib.rs
// 注入的 REMOTE_FACADE_JS）必须一致，否则同一个 App 的两处抽屉会长得不一样。
//   1. 空白会话（还没发过一句）只显示「当前打开的那条」，其余不画；
//   2. 会话行把状态点 / 标题 / 短模型标签挤在同一行（方案 B），不画时间。
// 两个写多了的症状：点开一堆「新会话」全挤在同一个工作区下面；
// 或者只有图标没有模型名，看不出它到底在跑哪个模型。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

const local = read('app/src/main.js');
const style = read('app/src/style.css');
const rust = read('app/src-tauri/src/lib.rs');

/** 从 lib.rs 里抽出注入脚本与样式本体（去掉转义的引号，便于按普通 JS 断言）。 */
const block = (name) => {
  const m = rust.match(new RegExp(`const ${name}: &str = r#"([\\s\\S]*?)"#;`));
  assert.ok(m, `lib.rs 里找不到 ${name}`);
  return m[1].replace(/\\"/g, '"');
};
const facade = block('REMOTE_FACADE_JS');
const facadeCss = block('REMOTE_FACADE_CSS');

test('本机页抽屉：空白会话只留当前那条，其余不画', () => {
  assert.match(local, /sess\.blank/, 'main.js 没有按 blank 过滤，会堆出一片同名「新会话」');
  assert.match(local, /activeSession/, '过滤要拿当前打开的那条做例外');
});

test('本机页抽屉：会话行行内画模型（品牌图标 + 缩写模型名）', () => {
  assert.match(local, /function modelLine\(/, 'main.js 缺少 modelLine');
  assert.match(local, /brand-marks\.json/, '模型图标要来自随包的 brand-marks.json');
  assert.match(local, /class: 'model'/, '会话行里要有 .model 那一行');
  assert.match(style, /\.drawer-session \.model\s*\{/, 'style.css 缺少 .drawer-session .model');
  assert.match(style, /\.drawer-session \.mbadge svg/, 'style.css 缺少图标尺寸约束（否则图标撑大行高）');
});

test('远程页抽屉：空白会话与模型行跟本机页一致', () => {
  assert.match(facade, /one\.blank && one\.id !== curSession/, '远程页没有按 blank 过滤');
  assert.match(facade, /function modelLine\(/, '远程页缺少 modelLine');
  assert.match(facade, /var BRANDS = __BRANDS__/, '品牌图标表要由壳注入');
  assert.match(facade, /modelLine\(s\.model\)/, '远程页会话行没用上 model 字段');
});

test('方案 B：两份抽屉的会话行都把标题 / 短模型 / 状态点挤在一行，删掉时间', () => {
  // 长模型名去厂商前缀：品牌图标已经说明厂商，deepseek-v4.1-flash → v4.1-flash，全名留在 title。
  assert.match(local, /function shortModel\(/, '本机页缺少模型名缩写');
  assert.match(facade, /function shortModel\(/, '远程页缺少模型名缩写');
  assert.match(local, /shortModel\(model\.model, model\.brand\)/, '本机页模型标签要写缩写');
  assert.match(facade, /shortModel\(model\.model, model\.brand\)/, '远程页模型标签要写缩写');
  assert.match(local, /sess\.model\.model/, '缩写不能丢全名，整行 title 仍带原模型名');
  assert.match(facade, /row\.title = s\.model \?/, '远程页 title 也要留全名');
  // 时间列整列删：相对时间函数与行尾列都是死代码。
  assert.doesNotMatch(local, /function agoText\(/, '本机页 agoText 是死代码');
  assert.doesNotMatch(local, /class: 'when'/, '本机页会话行不再画相对时间');
  assert.doesNotMatch(style, /\.drawer-session \.when\s*\{/, '本机页时间列样式要删');
  assert.doesNotMatch(facade, /function rel\(/, '远程页 rel 是死代码');
  assert.doesNotMatch(facade, /text\('span', 'm', rel\(/, '远程页会话行不再画相对时间');
  assert.doesNotMatch(facadeCss, /\.pd-s \.m\{/, '远程页时间列样式要删');
  // 一行：.body 从竖排改横排。
  assert.match(style, /\.drawer-session \.body\s*\{[^}]*flex-direction:\s*row/, '本机页标题与模型要同一行');
  assert.match(facadeCss, /\.pd-s \.body\{[^}]*flex-direction:row/, '远程页标题与模型要同一行');
});

test('方案 B：两端状态表达统一为前导点，不再画行尾橙点', () => {
  assert.match(local, /drawer-session\$\{sess\.running \? ' running' : ''\}/, '本机页进行中要点亮前导点');
  assert.match(facade, /'pd-s' \+ \(s\.running \? ' running' : ''\)/, '远程页进行中要点亮前导点');
  assert.match(facade, /row\.appendChild\(text\('span', 'dot'\)\);[\s\S]{0,120}var body = text\('span', 'body'\)/, '远程页会话行第一个孩子是状态点');
  assert.doesNotMatch(facade, /text\('span', 'live', ''\)/, '远程页不再画行尾橙点');
  assert.doesNotMatch(facadeCss, /\.pd-s \.live\{/, '远程页行尾橙点样式要删');
  assert.doesNotMatch(style, /\.drawer-session \.live\s*\{/, '本机页旧的进行中标签死样式要删');
  assert.match(facadeCss, /\.pd-s \.dot\{/, '远程页前导点要有样式');
  assert.match(facadeCss, /\.pd-s\.running \.dot\{/, '远程页进行中点要变实心绿');
});

test('当前会话高亮加强、整体间距收紧、两端缩进对齐', () => {
  assert.match(style, /\.drawer-session\.cur\s*\{[^}]*color-mix\(in srgb, var\(--clay\) 24%/, '本机页当前会话底色要看得见（24%）');
  assert.match(style, /\.drawer-session\.cur \.title\s*\{[^}]*color:\s*var\(--clay\)/, '本机页当前会话标题用主题色呼应');
  assert.match(rust, /--bar-wash:rgba\(217,119,87,\.24\)/, '远程页浅色高亮加强到 24%');
  assert.match(rust, /--bar-wash:rgba\(224,138,103,\.24\)/, '远程页深色高亮加强到 24%');
  assert.match(style, /\.drawer-session\s*\{[^}]*padding:\s*5px 10px 5px 28px/, '本机页会话行上下收紧、缩进收到 28px');
  assert.match(style, /padding: 6px 10px 2px;/, '本机页工作区上下留白收紧');
  assert.match(style, /\.drawer-group \.drawer-ws \{ padding-left: 20px; \}/, '本机页工作区缩进收到 20px');
  assert.match(facadeCss, /\.pd-s\{[^}]*padding:5px 14px 5px 28px/, '远程页会话行上下收紧、缩进收到 28px');
  assert.match(facadeCss, /\.pd-g \.pd-ws\{padding-left:20px\}/, '远程页工作区缩进收到 20px');
  assert.match(facadeCss, /\.pd-ws\{[^}]*margin:8px 0 2px/, '远程页工作区上方留白从 14px 收紧到 8px');
});
