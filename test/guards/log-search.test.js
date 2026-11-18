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
