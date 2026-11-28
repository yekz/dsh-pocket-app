// 原生聊天页「上滑加载更早历史」守卫。
// 后端 before 分页与传输层 fetchHistoryPage 已具备，这里钉住 View/控制器的四处接线不被回退：
// ① 控制器持有游标与加载锁；② 首屏历史回包写游标；③ 到顶触发；④ prepend 渲染并补偿滚动位置。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；守卫只锁结构。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const chatView = nativeSource();
const controller = readFileSync(
  new URL('../../app/src-tauri/android/native/ChatSessionController.kt', import.meta.url),
  'utf8',
);

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('控制器持有历史分页游标与加载锁，换会话清零', () => {
  assert.match(controller, /var\s+historyBefore\s*:/, '控制器要持有下一页起点 before');
  assert.match(controller, /var\s+historyHasMore\s*:/, '控制器要持有「还有更早」标记');
  assert.match(controller, /var\s+historyLoading\s*:/, '控制器要持有加载锁，防止到顶重复触发');
  const reset = bodyOf(controller, 'fun resetTiming(');
  assert.match(reset, /resetHistoryPaging\(\)/, 'resetTiming 必须一并清掉分页游标，否则跨会话串页');
  const paging = bodyOf(controller, 'fun resetHistoryPaging(');
  assert.match(paging, /historyBefore\s*=\s*0/, 'before 归零');
  assert.match(paging, /historyHasMore\s*=\s*false/, 'hasMore 复位为 false，首屏未拉之前不认为有更早页');
  assert.match(paging, /historyLoading\s*=\s*false/, '加载锁复位');
});

test('首屏历史回包把 total/nextBefore 写入游标', () => {
  const body = bodyOf(chatView, 'private fun loadHistory(');
  assert.match(body, /nextBefore/, '首屏回包要读 nextBefore 作为下一页起点');
  assert.match(body, /historyBefore\s*=/, '把 nextBefore 写进控制器游标');
  assert.match(body, /historyHasMore\s*=/, '按 total/nextBefore 判定是否还有更早');
});

test('滚动到顶触发 loadOlderHistory，且带加载锁', () => {
  const body = bodyOf(chatView, 'scroll.setOnScrollChangeListener');
  assert.match(body, /loadOlderHistory\(\)/, '监听器要在到顶时触发加载更早');
  const older = bodyOf(chatView, 'private fun loadOlderHistory(');
  assert.match(older, /historyLoading/, '加载锁进入判据');
  assert.match(older, /historyHasMore/, '没有更早时不发请求');
  assert.match(older, /historyBefore/, '以游标为 before 起点');
  assert.match(older, /fetchHistoryPage\(/, '走分页端点拉更早页');
});

test('第二页仍有更早轮时不因缺少 seq 游标锁死翻页', () => {
  const older = bodyOf(chatView, 'private fun loadOlderHistory(');
  assert.match(older, /historyHasMore\s*=\s*next\s*>\s*0\b/,
    'nextBefore>0 就允许继续翻页');
  assert.doesNotMatch(older, /historyHasMore\s*=\s*next\s*>\s*0\s*&&/,
    'nextBeforeSeq=0 只表示没有 seq 游标，不能当成已经到最早');
});

test('上滑加载更早时显示 loading，所有回包路径都收起', () => {
  assert.match(chatView, /private fun showHistoryLoading\(/, '要有显示加载态的方法');
  assert.match(chatView, /private fun hideHistoryLoading\(/, '要有收起加载态的方法');
  assert.match(chatView, /ProgressBar\(activity\)/, '加载态要有转圈');
  assert.match(chatView, /正在加载更早会话/, '加载态要有中文文案');
  const older = bodyOf(chatView, 'private fun loadOlderHistory(');
  assert.match(older, /showHistoryLoading\(\)/, '发请求前显示加载态');
  const release = older.indexOf('session.historyLoading = false');
  const hide = older.indexOf('hideHistoryLoading()');
  const crossSession = older.indexOf('if (!session.belongsTo(sessionId))');
  assert.ok(release >= 0 && hide > release, '回包先释放加载锁再收起加载态');
  assert.ok(hide < crossSession, '跨会话与失败分支之前收起加载态');
  const reset = bodyOf(chatView, 'private fun resetForSession()');
  assert.match(reset, /hideHistoryLoading\(\)/, '换会话要收起加载态');
});

test('更早页 prepend 到消息区顶部并补偿 scrollY，不整体重画', () => {
  const prepend = bodyOf(chatView, 'private fun prependHistory(');
  assert.match(prepend, /var index = 0/, '插入位置从 0 起，即消息区顶部');
  assert.match(prepend, /insertIndex = index/, '更早轮次按 index 递增插入，保持从旧到新的顺序');
  assert.doesNotMatch(prepend, /scrollDown\(\)/, 'prepend 路径不能贴底，否则刚加载的内容被划走');
  assert.match(prepend, /scrollY/, '插入新高度后补偿 scrollY，否则视觉位置跳到旧内容');
  assert.match(prepend, /layoutMutationAtMs/, '写入布局变更时间戳，避免把补偿滚动误判成用户上滑');
  assert.doesNotMatch(prepend, /removeAllViews\(\)/, 'prepend 不得清掉当前轮次');
  const older = bodyOf(chatView, 'private fun loadOlderHistory(');
  assert.match(older, /session\.historyBefore\s*=\s*next/, '拉完在取数函数里更新游标，渲染函数不管游标');
});
