import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// 日志页筛选：真机上日志几百行，靠肉眼找 tailcat/enroll 很慢。
// 筛选只作用于已加载内容，不重新拉日志；复制要复制筛选后的正文。
// 这些约束钉在守卫里，免得哪天有人把筛选做成重新请求、或复制又贴回全文。

test('日志页有搜索框，接在文本变化上即时筛选', () => {
  const log = read('app/src-tauri/android/native/LogView.kt');
  assert.ok(/import android\.widget\.EditText/.test(log), '要引入 EditText 做搜索框');
  assert.ok(/private val search = EditText\(activity\)/.test(log), '要有一个搜索框字段');
  assert.ok(/search\.addTextChangedListener/.test(log), '搜索框要挂文本监听，输入即筛选');
});

test('筛选按行忽略大小写匹配，且不重新拉日志', () => {
  const log = read('app/src-tauri/android/native/LogView.kt');
  assert.ok(
    /it\.contains\([^\n]*ignoreCase\s*=\s*true/.test(log),
    '按行筛选要忽略大小写，log 里的标记大小写混用',
  );
  assert.ok(/rawText\.lines\(\)\.filter/.test(log), '筛选要基于已加载的原文逐行过滤');
  // reload 只在刷新按钮和进页面时调用；TextWatcher 里不许再触发 shell.log。
  const watcher = log.match(/addTextChangedListener\([\s\S]*?\}\)/);
  assert.ok(watcher, '要找得到文本监听块');
  assert.ok(!/shell\.log/.test(watcher[0]), '输入筛选时不能重新拉日志，只过滤已加载内容');
});

test('复制复制的是当前筛选结果，标题显示命中行数', () => {
  const log = read('app/src-tauri/android/native/LogView.kt');
  assert.ok(/cm\.setPrimaryClip\(ClipData\.newPlainText\([^\n]*shownText/.test(log),
    '复制要贴当前显示的（筛选后）正文，不是全文');
  assert.ok(/命中/.test(log), '标题要给出命中行数，让用户知道筛掉了多少');
});

test('搜索框加在正文之上，正文顶距要把搜索框高度算进去', () => {
  const log = read('app/src-tauri/android/native/LogView.kt');
  assert.ok(/SEARCH_BAR_DP/.test(log), '搜索框高度要做成常量，方便布局对齐');
  assert.ok(
    /top \+ Theme\.dp\(activity, 52f\) \+ Theme\.dp\(activity, SEARCH_BAR_DP\)/.test(log),
    '正文顶距 = 状态栏 + 顶栏 + 搜索框，否则搜索框会压住第一行日志',
  );
});

// 日志分级：Rust 每行写 [INFO]/[WARN]/[ERROR]，日志页据此筛选与分色。
// 等级名必须与 Rust native_log.rs 的 Level::tag()、ipc-fetch.js 的 emit 同值。

test('日志页按 [LEVEL] 分级筛选，可切换全部/info/warn/error', () => {
  const log = read('app/src-tauri/android/native/LogView.kt');
  assert.ok(/LEVEL_TAGS/.test(log), '要有一份等级标签清单');
  assert.ok(/"INFO"\s*,\s*"WARN"\s*,\s*"ERROR"/.test(log)
    || /listOf\([^)]*"INFO"[^)]*"WARN"[^)]*"ERROR"/.test(log),
    '等级清单要认识 Rust 写出的 INFO/WARN/ERROR 三种标签');
  assert.ok(/levelFilter/.test(log), '要有当前等级筛选状态');
  assert.ok(/setLevelFilter|levelFilter\s*=/.test(log), '要能切换等级筛选');
});

test('分级日志按等级上色：warn 琥珀、error 红、info 中性', () => {
  const log = read('app/src-tauri/android/native/LogView.kt');
  assert.ok(/SpannableString|ForegroundColorSpan/.test(log), '用 Spannable 给等级标签上色');
  assert.ok(/p\.off|p\.clayDeep/.test(log), 'error/warn 用主题里已有的暖色/错误色');
  assert.ok(/"WARN"\s*to\s*"clayDeep"/.test(log), 'WARN 映射到 clayDeep 琥珀色');
  assert.ok(/"ERROR"\s*to\s*"off"/.test(log), 'ERROR 映射到 off 错误红');
  assert.ok(/colorForTag/.test(log), '按等级取色的映射函数要在渲染时被调用');
});

test('ipc-fetch 与 Rust native_log 的等级名一致（info/warn/error）', () => {
  const js = read('app/src/ipc-fetch.js');
  const rs = read('app/src-tauri/src/native_log.rs');
  for (const level of ['info', 'warn', 'error']) {
    assert.ok(js.includes(`'${level}'`), `ipc-fetch 要用 '${level}' 等级`);
  }
  assert.ok(/"warn" \| "warning"/.test(rs), 'Rust 解析要认 warn/warning');
  assert.ok(/"error" \| "err"/.test(rs), 'Rust 解析要认 error/err');
  assert.ok(/Level::Info => "INFO"/.test(rs), 'Rust info 标签是 INFO');
});
