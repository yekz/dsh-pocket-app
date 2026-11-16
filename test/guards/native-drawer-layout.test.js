import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const NATIVE_DIR = 'app/src-tauri/android/native';

test('系统日夜切换时原生壳会重挂，不会停在旧主题', () => {
  const script = read('tools/patch-android-gradle.mjs');
  // AndroidManifest 的 configChanges 带着 uiMode，Activity 不重建：
  // 不在 onConfigurationChanged 里处理，抽屉会一直是切换前的配色。
  assert.ok(script.includes('onConfigurationChanged'), 'MainActivity 模板要覆写 onConfigurationChanged');
  assert.ok(
    script.includes('Configuration.UI_MODE_NIGHT_MASK'),
    '要按 uiMode 判断日夜，而不是读一次就缓存住',
  );
  assert.ok(script.includes('shell?.unmount()'), '换主题要拆掉旧壳，否则旧调色板一直在');
  assert.ok(
    script.includes('installNativeShell(web)'),
    '拆掉之后必须重挂，否则抽屉直接消失',
  );
});

test('抽屉左轨只有一条竖线：机器名、工作区、状态点都落在 34dp', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  // 机器头：12 内边距 + 15 图标 + 7=> 名字落在 34。
  assert.ok(drawer.includes('setPadding(dp(12f), 0, dp(14f), 0)'), '机器头内边距要 12 起手');
  assert.ok(drawer.includes('dp(15f), dp(15f)).apply { rightMargin = dp(7f) }'), '机器名要落在 34dp');
  // 工作区抬头与会话状态点同一条线，会话标题再右一档（34 + 12 + 8 = 54）。
  assert.ok(drawer.includes('setPadding(dp(34f), 0, dp(14f), 0)'), '工作区与会话行共用 34dp 左轨');
  assert.ok(
    drawer.includes('LinearLayout.LayoutParams(dp(12f), dp(12f)).apply { rightMargin = dp(8f) }'),
    '状态点 12dp + 8dp 间距，标题才落在 54dp',
  );
  // 进行中行：平台图标吃最左留白，状态点照样 12 + 10 = 34。
  assert.ok(
    drawer.includes('setPadding(dp(12f), 0, dp(14f), 0)'),
    '进行中行要让平台图标进最左留白',
  );
  assert.ok(
    drawer.includes('dp(12f), dp(12f)).apply { rightMargin = dp(10f) }'),
    '进行中行的状态点也要落在 34dp',
  );
});

test('行高由常量定死，内容撑不动行', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  for (const name of ['HEAD_DP', 'WS_ROW_DP', 'ROW_DP', 'ACTIVE_DP']) {
    assert.ok(drawer.includes(`const val ${name}`), `抽屉要有 ${name}，行高不能靠内容撑`);
  }
  assert.ok(
    drawer.includes('match().apply { height = dp(ROW_DP) }'),
    '会话行要显式给 height：带 emoji 的行不能比别的行高',
  );
  assert.ok(
    !drawer.includes('sessionRow(server.id, session, p), wrap()'),
    '会话行宽度必须撑满：wrap 宽度下标题的 weight 拿不到剩余空间，模型贴不到右缘',
  );
});

test('进行中区不截断，松紧给在容器上', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  assert.ok(!drawer.includes('ACTIVE_MAX'), '不按条数截断：有几件列几件');
  assert.ok(
    !drawer.includes('条待处理'),
    '不再显示「还有 N 条待处理」：条目全部列出来',
  );
  assert.ok(drawer.includes('const val ACTIVE_DP = 28f'), '进行中行高与列表一致 28dp');
  assert.ok(
    drawer.includes('dp(ACTIVE_GAP_DP), 0, dp(ACTIVE_GAP_DP)'),
    '上下留白给在 activeBox 的 padding 上，不靠加行高',
  );
  assert.equal(
    (drawer.match(/\.addView\(separator\(p\.clay\)/g) ?? []).length,
    2,
    '进行中区只上下各一条 1dp 主题色线：不加整圈框，也不铺底色',
  );
  assert.ok(!drawer.includes('ACTIVE_RADIUS_DP'), '不再用圆角外框');
  assert.ok(!drawer.includes('ACTIVE_INSET_DP'), '外框不内缩，与列表同宽');
});

test('模型名去掉版本 v 与连接符，右缘整块对齐', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  assert.ok(drawer.includes('private fun tidyModel'), '模型名要有统一改写函数');
  assert.ok(
    drawer.includes('raw.replace("-", "")'),
    '连接符与词间空格一起去掉：v4.1-flash 读作 4.1flash',
  );
  assert.ok(
    drawer.includes('Regex("flash", RegexOption.IGNORE_CASE)') && drawer.includes('replace(text, "f")'),
    'flash 缩成一个 f：4.1flash 读作 4.1f',
  );
  assert.ok(
    drawer.includes("text[0] == 'v' || text[0] == 'V'") && drawer.includes('text[1].isDigit()'),
    '只削 v 紧跟数字的那一个，别把 vibe 削成 ibe',
  );
  // 图标和名字当作一整块贴右：名字不能再吃 weight，否则中间留出弹性空洞。
  assert.ok(!drawer.includes('MODEL_COL_DP'), '模型列不再定宽，96dp 的固定列会撕出空洞');
  assert.ok(
    drawer.includes('row.addView(name, wrap())'),
    '名字要 wrap 宽度贴图标，别再 rank 满整列',
  );
});

test('当前会话标题用 clayText，clay 本色对比度不够', () => {
  const theme = read(`${NATIVE_DIR}/Theme.kt`);
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  assert.ok(theme.includes('val clayText: Int,'), '调色板要有 clayText 一档');
  assert.ok(drawer.includes('p.clayText'), '当前会话标题要用 clayText');
});

test('进行中行有任务清单时摞一条分格进度条，行高多出那一层', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  const bar = read(`${NATIVE_DIR}/SegmentBar.kt`);
  // 格数就是任务总数：7 件任务画 7 格，完成的填绿、进行中的填主题色。
  assert.ok(bar.includes('const val MAX_SEGMENTS = 14'), '超过 14 格退回连续条，再细分就糊成虚线');
  assert.ok(
    bar.includes('const val DONE_COLOR = 0xFF29C258.toInt()'),
    '完成格用需求指定的绿，深浅两套主题共用同一个值',
  );
  assert.ok(
    bar.includes('i < completed -> doneColor') && bar.includes('i < completed + inProgress -> nowColor'),
    '前 completed 格填完成色，接着 inProgress 格填主题色，其余留轨',
  );
  assert.ok(
    drawer.includes('const val ACTIVE_TASK_DP = 38f') && drawer.includes('const val ACTIVE_BAR_DP = 3f'),
    '有清单的行 38dp：28dp 标题行 + 一层进度条',
  );
  assert.ok(drawer.includes('return withProgress(row, tasks, p)'), '有清单才摞进度条');
  assert.ok(
    drawer.includes('leftMargin = dp(34f)'),
    '进度条左边与标题对齐（12 内边距 + 12 图标 + 10 间距 = 34dp）',
  );
  assert.ok(
    drawer.includes('if (tall) ACTIVE_TASK_DP else ACTIVE_DP'),
    '没有清单的行仍是 28dp，不要为所有行都留一条空轨',
  );
  assert.ok(
    drawer.includes('SegmentBar(context)'),
    '抽屉要复用同一个 SegmentBar，不另画一套',
  );
});
