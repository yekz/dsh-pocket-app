import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

// 换线策略：什么时候换、多久换一次、换的原因要能读出来。
//
// 起因（2026-11-18 真机）：拔 Wi-Fi 后停在「切换中」半分钟，中转与 Tailcat 之间来回跳。
// 原来的判定只有一条：「按偏好取第一条通的，不同就换」，再靠一个全局 switch_streak
// 数到 2 轮才动手。三处不足：
//   1. 延迟完全不参与，所以「差 20ms 也升级」和「差 500ms 也不升级」一个样；
//   2. switch_streak / last_switch_at 是全局单值，两台机器互相串味，且不校验
//      「连续两轮是不是同一条目标线」；
//   3. 无缝切换完全绕过冷却，抖动一次就换一次，而每次换都会断开在跑连接。
//
// 定死：决策收进一个纯函数，状态按机器隔离，七条规则各有一条断言钉住。

const readOr = (p) => (existsSync(new URL(`../../${p}`, import.meta.url)) ? readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8') : '');

const policy = readOr('app/src-tauri/src/switch.rs');
const lib = readOr('app/src-tauri/src/lib.rs');

test('切到「明显更优」的线要先稳住 20 秒，不是一看见更快就换', () => {
  assert.match(policy, /UPGRADE_HOLD_MS:\s*u64\s*=\s*20[_,]?000/, '明显更优要持续 20 秒才升级');
  assert.match(policy, /candidate_since_ms/, '要记住候选线路从什么时候开始是候选');
});

test('当前线路还通、新线路也没明显更快时不动（粘性优先）', () => {
  // 显著门槛：候选要小于当前的 70%，差一点点的抖动不算「更优」。
  assert.match(policy, /UPGRADE_RATIO_NUM:\s*u64\s*=\s*7/, '阈值 0.7：候选 < 当前 * 0.7 才算显著');
  assert.match(policy, /UPGRADE_RATIO_DEN:\s*u64\s*=\s*10/);
});

test('断线立即降级，不等连续两轮', () => {
  assert.match(policy, /SwitchReason::Dead/, '当前线路断了要立刻切，理由记 Dead');
  assert.doesNotMatch(policy, /SWITCH_STREAK/, '不再用「连续两轮」那道闸');
});

test('换网乐观切换：网络一变就切到最近可用，但频率上限仍然管着它', () => {
  assert.match(policy, /SwitchReason::NetworkChange/, '换网切换有独立理由');
  assert.match(policy, /fn network_changed_budget|fn over_rate|SWITCH_MAX_PER_WINDOW/, '换网也不许无限换，频率上限仍是兜底');
});

test('冷却 60 秒，且不再给无缝切换开后门', () => {
  assert.match(policy, /SWITCH_COOLDOWN_MS:\s*u64\s*=\s*60[_,]?000/, '切换后静默 60 秒');
  // 以前 `let cooling = !seamless && …`：页面停在回环口时冷却被整个跳过，
  // 抖一次就换一次。现在冷却与是否无缝无关。
  assert.doesNotMatch(policy, /seamless/, '决策不再接受 seamless 参数——无缝切换同样有代价');
  assert.doesNotMatch(lib, /let cooling = !seamless/, '看门狗里也不许再把冷却按 seamless 豁免');
});

test('频率硬上限：5 分钟内最多 6 次', () => {
  assert.match(policy, /SWITCH_WINDOW_MS:\s*u64\s*=\s*300[_,]?000/, '窗口 5 分钟');
  assert.match(policy, /SWITCH_MAX_PER_WINDOW:\s*usize\s*=\s*6/, '窗口内最多 6 次');
});

test('状态按机器隔离，切换写得出原因', () => {
  assert.match(lib, /switch_state:\s*HashMap<String,\s*switch::SwitchState>/, '每台机器一份策略状态，不再全局单值');
  assert.doesNotMatch(lib, /\n\s{4}switch_streak:/, '全局 switch_streak 字段要删掉');
  assert.match(policy, /pub enum SwitchReason/, '原因是一等值，不是散落的字符串');
  assert.match(lib, /switch::decide\(/, '看门狗调用统一决策函数');
  assert.match(lib, /switch_reason|原因/, '切换要落一条带原因的日志');
});
