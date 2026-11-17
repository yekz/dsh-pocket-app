import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const NATIVE_DIR = 'app/src-tauri/android/native';

// 心跳三档：探通且够快 / 探通但慢 / 探不通。窗口、阈值、判定都只有一个家——
// Rust 的 `beat_sample`。原生壳、网页壳只认 `level`，各写一份就会出现
// 「抽屉里是绿的、点开面板说慢」这类对不上的怪事。

test('三档阈值只在 Rust 定一次', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.ok(rust.includes('pub const BEAT_FAST_MS: u64 = 80'), '畅通阈值要在 Rust 定');
  assert.ok(rust.includes('pub const BEAT_WINDOW: usize = 60'), '窗口长度要在 Rust 定');
  assert.ok(rust.includes('pub const BEAT_SLOW: u8 = 1'), '三档常量要在 Rust 定');

  const beat = read(`${NATIVE_DIR}/Heartbeat.kt`);
  assert.ok(
    !/\b80L?\b/.test(beat),
    'Kotlin 不许再定一份延迟阈值：两处阈值改了就会在格子和折线之间对不上',
  );
  assert.ok(beat.includes('s.level'), '格子的颜色只认 Rust 给的 level');
});

test('心跳跟探测结果一起写回，三个入口都走 store_probe', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.ok(rust.includes('pub beat: Vec<BeatSample>'), 'LineStatus 要带心跳窗口');
  const production = rust.split('mod tests')[0];
  assert.equal(
    (production.match(/store_probe\(&mut st/g) ?? []).length,
    3,
    '看门狗 / 手动重探 / 整轮重探三处都要记心跳，少一处条就会凭空变短',
  );
  // 探不通必须留空，不能写 0：0 ms 读起来是「极快」。
  assert.ok(rust.includes('ms: st.reachable.then_some(st.ms)'), '探不通的格要留 null');
});

test('原生壳读得到心跳：字段、null、三档', () => {
  const models = read(`${NATIVE_DIR}/Models.kt`);
  assert.ok(models.includes('val beat: List<BeatSample>'), '模型要带 beat');
  assert.ok(models.includes('beat = beats(o)'), '解析要带 beat');
  assert.ok(models.includes('if (o.isNull("ms")) null else'), '探不通是 null，不是 0');
  assert.ok(models.includes('val level: Int = 0'), '档位由 Rust 给，模型只照抄');
});

test('抽屉里的条挂在读数下面，整块可点开面板', () => {
  const drawer = read(`${NATIVE_DIR}/DrawerView.kt`);
  assert.ok(drawer.includes('BeatStrip(context) { openHeartbeat(server) }'), '条要能点开面板');
  assert.ok(drawer.includes('setOnClickListener { openHeartbeat(server) }'), '整块读数区也可点');
  assert.ok(drawer.includes('fun refreshLines()'), '状态推送要能只回填条');
  assert.ok(drawer.includes('shell.showHeartbeat('), '面板由壳统一起，抽屉不自己 new Dialog');
});

test('状态落地只有一处：顶栏、心跳条、面板一起回填', () => {
  const shell = read(`${NATIVE_DIR}/NativeShell.kt`);
  assert.equal(
    (shell.match(/statuses = parsed/g) ?? []).length,
    1,
    'statuses 只许在 applyStatuses 里赋值：两处各写一遍就会漏掉回填',
  );
  assert.ok(shell.includes('private fun applyStatuses('), '要有统一落地函数');
  assert.ok(shell.includes('drawer?.refreshLines()'), '推送到了要回填抽屉里的条');
  assert.ok(shell.includes('?.let(panel::refresh)'), '开着的面板要跟着刷新');
  assert.ok(shell.includes('?.takeIf { it.isShowing }?.dismiss()'), '同一时刻只留一张面板');
});

test('面板只画采集得到的项，不编诊断结论', () => {
  const panel = read(`${NATIVE_DIR}/HeartbeatPanel.kt`);
  for (const invented of ['Tailcat', '列表推送', '服务器中转', 'IPv6 直连']) {
    assert.ok(!panel.includes(`row("${invented}`), `「${invented}」本壳没有采集，不许画成正常`);
  }
  assert.ok(panel.includes('shell.bootstrap.version'), '插件版本读真实版本');
  assert.ok(panel.includes('Beat.PANEL_WINDOW_MS'), '折线窗口与别处共用同一个常量');
});
