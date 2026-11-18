//! 换线决策。
//!
//! 换线路不是没有代价的动作：页面停在本地回环口时只是换中继的转发目标，但那会断掉
//! 所有在跑连接（SSE、WebSocket 都要重连）；页面停在旧 origin 时还要重新导航，
//! 草稿、滚动位置、正在跑的会话视图全丢。所以「什么时候值得换」必须是一次算清楚的
//! 判断，而不是「谁现在的数好看就换谁」。
//!
//! 七条规则，按判定顺序：
//!
//! 1. **断线立即降级**。当前线路不通就换，不等下一轮。用户已经断网了，再让他在
//!    「切换中」上多等十秒是最贵的等待。这条不受冷却与频率上限约束。
//! 2. **换网乐观切换**。网络环境刚变（指纹或系统回调），旧线路的结论全部作废，
//!    立刻切到最近可用线路。不受冷却约束，但受频率上限约束——双 WAN / VPN 起伏时
//!    指纹可能每五秒变一次，不设上限就是一分钟换十二次。
//! 3. **粘性优先**。当前线路还通、候选也不明显更快时不动。
//! 4. **显著更优才升级**。候选要小于当前的 70%（[`UPGRADE_RATIO`]）。
//! 5. **升级要稳住**。同一条候选连续满足 [`UPGRADE_HOLD_MS`] 才换，中途换目标就从
//!    头计时——这条同时管住「目标一致性」，避免两条线轮流当候选。
//! 6. **冷却 60 秒**。任何一次切换之后静默 [`SWITCH_COOLDOWN_MS`]，不区分是否无缝。
//! 7. **频率硬上限**。任何 [`SWITCH_WINDOW_MS`] 窗口内最多 [`SWITCH_MAX_PER_WINDOW`]
//!    次，兜住上面所有分支的抖动。
//!
//! 状态按机器隔离（调用方用 `HashMap<String, SwitchState>` 存），不再是一个全局
//! `switch_streak`——两台机器同时在线时，一台的抖动不该清另一台的计数。

use std::collections::VecDeque;

use crate::line::LineId;

/// 升级要稳住的时长：候选线路连续这么久都明显更快才动手。
pub const UPGRADE_HOLD_MS: u64 = 20_000;

/// 「明显更快」的阈值分子：候选 < 当前 × 0.7。
pub const UPGRADE_RATIO_NUM: u64 = 7;
/// 阈值分母。
pub const UPGRADE_RATIO_DEN: u64 = 10;

/// 切换后的静默期。无缝切换同样有代价（在跑连接全断），所以不再豁免。
pub const SWITCH_COOLDOWN_MS: u64 = 60_000;

/// 频率窗口。
pub const SWITCH_WINDOW_MS: u64 = 300_000;
/// 一个窗口内最多切几次。
pub const SWITCH_MAX_PER_WINDOW: usize = 6;

/// 为什么切。写进日志，排障时先看原因再看数字。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SwitchReason {
    /// 当前线路断了。
    Dead,
    /// 网络环境刚变。
    NetworkChange,
    /// 候选线路明显更快且稳定。
    Upgrade,
}

impl SwitchReason {
    pub fn as_str(self) -> &'static str {
        match self {
            SwitchReason::Dead => "dead",
            SwitchReason::NetworkChange => "network-change",
            SwitchReason::Upgrade => "upgrade",
        }
    }
}

/// 一条线路这一轮的可比结果。`ms` 用纯链路延时（见 `visible_ms`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Probe {
    pub line: LineId,
    pub ok: bool,
    pub ms: u64,
}

/// 一台机器的换线状态。
#[derive(Clone, Debug, Default)]
pub struct SwitchState {
    /// 正在攒时长的候选线路。
    pub candidate: Option<LineId>,
    /// 这条候选从什么时候开始是候选（毫秒，单调钟）。
    pub candidate_since_ms: u64,
    /// 上一次切换的时刻。
    pub last_switch_ms: Option<u64>,
    /// 窗口内的切换时刻，用来算频率。
    pub switches_ms: VecDeque<u64>,
}

impl SwitchState {
    /// 换网：旧线路的结论作废，候选从头攒。冷却与频率窗口保留——
    /// 那是「已经花掉的切换预算」，不该因为换网而清零。
    pub fn on_network_changed(&mut self) {
        self.candidate = None;
    }

    /// 冷却中？上一次切换离现在不到 [`SWITCH_COOLDOWN_MS`]。
    fn cooling(&self, now_ms: u64) -> bool {
        self.last_switch_ms
            .map(|at| now_ms.saturating_sub(at) < SWITCH_COOLDOWN_MS)
            .unwrap_or(false)
    }

    /// 这一轮切完就超过频率上限？
    fn over_rate(&mut self, now_ms: u64) -> bool {
        while let Some(front) = self.switches_ms.front().copied() {
            if now_ms.saturating_sub(front) > SWITCH_WINDOW_MS {
                self.switches_ms.pop_front();
            } else {
                break;
            }
        }
        self.switches_ms.len() >= SWITCH_MAX_PER_WINDOW
    }

    fn commit(&mut self, now_ms: u64) {
        self.last_switch_ms = Some(now_ms);
        self.switches_ms.push_back(now_ms);
        self.candidate = None;
    }
}

/// 算这一轮要不要换线。
///
/// 吃当前线路、整轮探测结果、网络是否刚变，返回「换到哪条 + 为什么」。不改别的状态，
/// 只在真决定换的时候更新 [`SwitchState`]（冷却、频率窗口、候选）。
///
/// 纯函数：不读时钟、不发网络、不碰全局。传入 `now_ms` 便于用任意时间轴做单测。
pub fn decide(
    state: &mut SwitchState,
    now_ms: u64,
    current: Option<LineId>,
    probes: &[Probe],
    network_changed: bool,
) -> Option<(LineId, SwitchReason)> {
    // 页面还没定线时不由这里决定换线：那是 connect_to 的活。
    let current = current?;
    let probe_of = |line: LineId| probes.iter().copied().find(|p| p.line == line);
    let ok_ms = |line: LineId| probe_of(line).filter(|p| p.ok).map(|p| p.ms);
    let current_ok = probe_of(current).map(|p| p.ok).unwrap_or(false);

    // 偏好顺序里第一条能用的。
    let best = LineId::PREFERENCE
        .iter()
        .copied()
        .find(|line| ok_ms(*line).is_some());

    // 规则 1：断线立即降级。用户已经断网了，多等一轮就是多断十秒。
    if !current_ok {
        return match best.filter(|line| *line != current) {
            Some(next) => {
                state.commit(now_ms);
                Some((next, SwitchReason::Dead))
            }
            None => {
                state.candidate = None;
                None
            }
        };
    }

    let best = match best {
        Some(best) => best,
        None => {
            state.candidate = None;
            return None;
        }
    };
    if best == current {
        state.candidate = None;
        return None;
    }

    // 规则 2：换网乐观切换。旧线路的结论已经作废，立刻回偏好最高的可用线路；
    // 不受冷却约束，但受频率上限约束——指纹抖动时不能一分钟换十二次。
    if network_changed {
        if state.over_rate(now_ms) {
            return None;
        }
        state.commit(now_ms);
        return Some((best, SwitchReason::NetworkChange));
    }

    // 规则 6 / 7：冷却与频率上限都只挡「为了更好而换」。
    // 候选在这里继续攒时长——冷却走完时它可能已经稳够了，不该让用户再等 20 秒。
    if state.cooling(now_ms) || state.over_rate(now_ms) {
        return None;
    }

    // 规则 3 / 4：够不够「显著更优」。差一点点就换，等于给抖动开了门。
    let current_ms = ok_ms(current).unwrap_or(0);
    let best_ms = ok_ms(best).unwrap_or(0);
    let significant = current_ms > 0
        && best_ms > 0
        && best_ms.saturating_mul(UPGRADE_RATIO_DEN) < current_ms.saturating_mul(UPGRADE_RATIO_NUM);
    if !significant {
        state.candidate = None;
        return None;
    }

    // 规则 5：目标一致 + 稳定 20 秒。候选换人就从头计时。
    if state.candidate != Some(best) {
        state.candidate = Some(best);
        state.candidate_since_ms = now_ms;
        return None;
    }
    if now_ms.saturating_sub(state.candidate_since_ms) < UPGRADE_HOLD_MS {
        return None;
    }
    state.commit(now_ms);
    Some((best, SwitchReason::Upgrade))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probe(line: LineId, ok: bool, ms: u64) -> Probe {
        Probe { line, ok, ms }
    }

    /// 三条线都探过的常规场景：内网 40、Tailcat 90、中转 200。
    fn all_ok() -> Vec<Probe> {
        vec![
            probe(LineId::Lan, true, 40),
            probe(LineId::Tailcat, true, 90),
            probe(LineId::Relay, true, 200),
        ]
    }

    #[test]
    fn dead_line_falls_back_immediately() {
        let mut state = SwitchState::default();
        // 刚切过（冷却中）且窗口已满，也必须换：用户已经断线了。
        state.last_switch_ms = Some(1_000);
        state.switches_ms.extend([1_000, 2_000, 3_000, 4_000, 5_000, 6_000]);
        let probes = vec![
            probe(LineId::Lan, false, 0),
            probe(LineId::Tailcat, false, 0),
            probe(LineId::Relay, true, 210),
        ];
        assert_eq!(
            decide(&mut state, 7_000, Some(LineId::Lan), &probes, false),
            Some((LineId::Relay, SwitchReason::Dead)),
            "当前线路断了要立刻切到能用的那条，冷却和频率都不该拦住它"
        );
    }

    #[test]
    fn keeps_working_line_when_gain_is_small() {
        let mut state = SwitchState::default();
        let probes = vec![
            probe(LineId::Lan, true, 180),
            probe(LineId::Tailcat, true, 200),
            probe(LineId::Relay, true, 210),
        ];
        // 内网 180 比中继 200 快，但只快 10%——换一次要断所有在跑连接，不值。
        for now in [0, 10_000, 25_000, 60_000] {
            assert_eq!(
                decide(&mut state, now, Some(LineId::Relay), &probes, false),
                None,
                "差一点点不算更优，当前线路还通就别动"
            );
        }
    }

    #[test]
    fn upgrade_needs_hold_before_switching() {
        let mut state = SwitchState::default();
        let probes = vec![
            probe(LineId::Lan, true, 50),
            probe(LineId::Tailcat, true, 400),
            probe(LineId::Relay, true, 500),
        ];
        assert_eq!(
            decide(&mut state, 0, Some(LineId::Relay), &probes, false),
            None,
            "第一次看见更快只登记候选，不当场切"
        );
        assert_eq!(
            decide(&mut state, 19_000, Some(LineId::Relay), &probes, false),
            None,
            "19 秒还不够"
        );
        assert_eq!(
            decide(&mut state, 20_000, Some(LineId::Relay), &probes, false),
            Some((LineId::Lan, SwitchReason::Upgrade)),
            "候选稳住 20 秒才升级"
        );
    }

    #[test]
    fn candidate_resets_when_the_target_changes() {
        let mut state = SwitchState::default();
        // 前 10 秒内网最快，之后 Tailcat 反超——候选换人，计时从头算。
        let lan_first = vec![
            probe(LineId::Lan, true, 50),
            probe(LineId::Tailcat, true, 400),
            probe(LineId::Relay, true, 500),
        ];
        // 内网掉了，最快的变成 Tailcat：偏好第一位不再可用，候选换人。
        let tailcat_first = vec![
            probe(LineId::Lan, false, 0),
            probe(LineId::Tailcat, true, 40),
            probe(LineId::Relay, true, 500),
        ];
        assert_eq!(decide(&mut state, 0, Some(LineId::Relay), &lan_first, false), None);
        assert_eq!(state.candidate, Some(LineId::Lan), "先登记内网");
        assert_eq!(decide(&mut state, 10_000, Some(LineId::Relay), &tailcat_first, false), None);
        assert_eq!(state.candidate, Some(LineId::Tailcat), "目标换人，候选跟着换");
        assert_eq!(
            decide(&mut state, 25_000, Some(LineId::Relay), &tailcat_first, false),
            None,
            "从换人那一刻重新计 20 秒，15 秒还不够"
        );
        assert_eq!(
            decide(&mut state, 30_000, Some(LineId::Relay), &tailcat_first, false),
            Some((LineId::Tailcat, SwitchReason::Upgrade))
        );
    }

    #[test]
    fn cooldown_blocks_upgrade_until_it_elapses() {
        let mut state = SwitchState::default();
        state.last_switch_ms = Some(0);
        state.candidate = Some(LineId::Lan);
        state.candidate_since_ms = 0;
        let probes = all_ok();
        assert_eq!(
            decide(&mut state, 30_000, Some(LineId::Relay), &probes, false),
            None,
            "刚切过 30 秒，冷却没走完就不许再升级"
        );
        assert_eq!(
            decide(&mut state, 60_001, Some(LineId::Relay), &probes, false),
            Some((LineId::Lan, SwitchReason::Upgrade)),
            "冷却走完且候选一直在，才升级"
        );
    }

    #[test]
    fn network_change_switches_immediately() {
        let mut state = SwitchState::default();
        // 内网 180 对中继 200，不够「显著更优」，但换网了就该立刻回去。
        let probes = vec![
            probe(LineId::Lan, true, 180),
            probe(LineId::Tailcat, true, 190),
            probe(LineId::Relay, true, 200),
        ];
        assert_eq!(
            decide(&mut state, 5_000, Some(LineId::Relay), &probes, true),
            Some((LineId::Lan, SwitchReason::NetworkChange)),
            "换网后乐观切到偏好最高的可用线路"
        );
    }

    #[test]
    fn rate_cap_holds_back_network_change_flapping() {
        let mut state = SwitchState::default();
        // 双 WAN / VPN 起伏时指纹可能每五秒变一次，窗口里已经切了 6 次。
        state.switches_ms.extend([10_000, 15_000, 20_000, 25_000, 30_000, 35_000]);
        let probes = all_ok();
        assert_eq!(
            decide(&mut state, 40_000, Some(LineId::Relay), &probes, true),
            None,
            "五分鐘内已经切了六次，换网也不许再切"
        );
    }

    #[test]
    fn stays_put_without_an_alternative() {
        let mut state = SwitchState::default();
        let probes = vec![
            probe(LineId::Lan, false, 0),
            probe(LineId::Tailcat, false, 0),
            probe(LineId::Relay, false, 0),
        ];
        assert_eq!(
            decide(&mut state, 1_000, Some(LineId::Lan), &probes, false),
            None,
            "没有一条通，换也白换"
        );
        // 没有当前线路（页面还没定线）不在这里决定。
        assert_eq!(decide(&mut state, 1_000, None, &all_ok(), true), None);
    }
}
