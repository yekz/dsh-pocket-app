import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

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
  // 探不通、或没探到延迟（ms=0）都要留空：0 ms 读起来是「极快」。
  assert.ok(rust.includes('(st.reachable && st.ms > 0).then_some(st.ms)'), '探不通或 0ms 的格要留 null');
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
  const shell = nativeSource();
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
  // Tailcat 现在真的采集了（tailcatOk/tailcatMs/tailcatNote 随状态下发），
  // 所以当正常行画；其余没采集的不许编。
  for (const invented of ['列表推送', '服务器中转', 'IPv6 直连']) {
    assert.ok(!panel.includes(`row("${invented}`), `「${invented}」本壳没有采集，不许画成正常`);
  }
  assert.match(panel, /row\(\s*"完整请求 · Tailcat"/, 'Tailcat 线路已采集，要画成正常行');
  assert.ok(panel.includes('shell.bootstrap.version'), '插件版本读真实版本');
  assert.ok(panel.includes('Beat.PANEL_WINDOW_MS'), '折线窗口与别处共用同一个常量');
  assert.ok(panel.includes('takeLast(Beat.PANEL_CELLS)'), '面板取最近 N 格，不把 60 格全画');
});

test('状态新鲜判断：刚刷过就跳过，比较符用 <', () => {
  const shell = nativeSource();
  const m = shell.match(/if \(!force && SystemClock\.elapsedRealtime\(\) - bootstrapAtMs\s*([<>])\s*STATUS_FRESH_MS\)/);
  assert.ok(m, '要找到 STATUS_FRESH_MS 的新鲜判断');
  assert.equal(m[1], '<', 'elapsed 小（刚刷过）时应跳过补刷，比较符必须是 <');
});

test('面板按最近 N 格 + 真实时间戳裁剪，不被固定 60 格全画', () => {
  const beat = read(`${NATIVE_DIR}/Heartbeat.kt`);
  assert.ok(/const val PANEL_CELLS\s*=/.test(beat), '要有面板展示格数常量');
  const panel = read(`${NATIVE_DIR}/HeartbeatPanel.kt`);
  assert.ok(/takeLast\(Beat\.PANEL_CELLS\)/.test(panel), '面板要取最近 N 格');
  assert.ok(/it\.at\s*>=\s*now\s*-\s*Beat\.PANEL_WINDOW_MS/.test(panel), '仍要按真实时间戳裁剪');
});

test('面板状态：ms 为 0 时不当成探通，不显示「· 0 ms」', () => {
  const panel = read(`${NATIVE_DIR}/HeartbeatPanel.kt`);
  const m = panel.match(/val known = ([^\n]+)/);
  assert.ok(m, 'refresh 里要有 known 的计算');
  assert.ok(/status\.reachable\s*&&\s*status\.ms\s*>\s*0/.test(m[1]),
    `known 必须同时要求 reachable 且 ms>0，当前是「${m[1]}」`);
});

test('诊断面板默认展开：诊断明细首屏可见', () => {
  const panel = read(`${NATIVE_DIR}/HeartbeatPanel.kt`);
  assert.ok(/private var expanded = true/.test(panel), '诊断默认展开：expanded 初值必须是 true');
  assert.ok(/detail\.visibility = View\.VISIBLE/.test(panel), '构建时诊断明细要设成 VISIBLE，不能默认 GONE');
});

test('Kotlin 与 Rust 的三档数值一致', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  const beat = read(`${NATIVE_DIR}/Heartbeat.kt`);
  const val = (text, re) => {
    const m = text.match(re);
    assert.ok(m, `没找到档位常量：${re}`);
    return Number(m[1]);
  };
  // 三组数值必须在 Kotlin 与 Rust 两处相等；一处改了另一处没跟就会在这里红。
  for (const [k, r] of [['DOWN', 'BEAT_DOWN'], ['SLOW', 'BEAT_SLOW'], ['FAST', 'BEAT_FAST']]) {
    const kVal = val(beat, new RegExp(`const val ${k} = (\\d+)`));
    const rVal = val(rust, new RegExp(`pub const ${r}: u8 = (\\d+)`));
    assert.equal(kVal, rVal, `档位 ${k}：Kotlin=${kVal} 与 Rust=${rVal} 不一致，需协调`);
  }
});

// 「纯链路延时」＝只量 TCP 握手那一圈，不含 TLS、不含 HTTP。
// 它和「完整请求耗时」并排显示，用户才看得出慢在链路还是慢在服务。

test('纯链路延时只量 TCP 握手，Rust 一处算', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.ok(rust.includes('pub fn tcp_connect_ms'), 'TCP 握手计时要在 Rust 里定义一次');
  assert.ok(rust.includes('pub lan_conn_ms: Option<u64>'), '内网纯链路耗时要进 LineStatus');
  assert.ok(rust.includes('pub wan_conn_ms: Option<u64>'), '公网纯链路耗时要进 LineStatus');
  const production = rust.split('mod tests')[0];
  assert.ok(!/TlsConnector|rustls/.test(production), '计时不许沾 TLS：沾了就又变回完整请求');
});

test('纯链路延时能到达原生壳：桥上带、模型读、面板显示', () => {
  const bridge = read('app/src-tauri/src/native_bridge.rs');
  assert.ok(bridge.includes('"lanConnMs"'), '状态快照要带 lanConnMs，漏了面板只能写「—」');
  assert.ok(bridge.includes('"wanConnMs"'), '状态快照要带 wanConnMs');

  const models = read(`${NATIVE_DIR}/Models.kt`);
  assert.ok(models.includes('val lanConnMs: Long?'), '模型要带可空 lanConnMs');
  assert.ok(models.includes('val wanConnMs: Long?'), '模型要带可空 wanConnMs');
  assert.ok(models.includes('lanConnMs = '), '解析要读 lanConnMs');

  const panel = read(`${NATIVE_DIR}/HeartbeatPanel.kt`);
  assert.ok(panel.includes('纯链路'), '诊断面板要把纯链路延时单独列一行');
});

// 三档同源一个绿。改前按线路分色（内网绿、公网琥珀），21 ms 这种好读数旁边挂着
// 琥珀点，被用户读成「延时告警」——线路由「内 / 公」两个字说，颜色只说好不好。

test('心跳与读数统一用一个绿，不按线路分色', () => {
  const theme = read(`${NATIVE_DIR}/Theme.kt`);
  assert.ok(theme.includes('val pulse: Int'), '底色板要有统一的心跳绿');
  assert.ok(!/val wan: Int/.test(theme), '线路分色用的 wan 应当删掉，留着就会被再引一次');

  const beat = read(`${NATIVE_DIR}/Heartbeat.kt`);
  assert.ok(beat.includes('fun tone(p: Theme.Palette): Int = p.pulse'), '三档取色只认 pulse');
  assert.ok(!/p\.wan/.test(beat), '心跳不许再引用线路分色');

  for (const f of ['DrawerView.kt', 'TopBarView.kt', 'HeartbeatPanel.kt']) {
    const src = read(`${NATIVE_DIR}/${f}`);
    assert.ok(!/p\.wan/.test(src), `${f} 里的读数圆点也要统一绿`);
  }
});
