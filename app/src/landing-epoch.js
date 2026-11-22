// 落地会话的统一不变量：一次「落地」=打开某台机器的某条会话。
//
// 三个症状（切原生遮罩卡 8 秒、切模式当前会话不加载、后台恢复把原生页冲成网页）
// 里有两个来自「同一件事的异步结果没有代次」：落地开始盖的遮罩被旧挂载揭开、
// 旧会话的历史回包覆盖新会话。这里把「代次」收敛成一台纯状态机：
//   - 每次 openChatView 先 begin() 拿一个递增 epoch，并盖上遮罩；
//   - 挂载完成（成功或退回网页）finally 里 reveal(epoch)，只有当前 epoch 能揭；
//   - 历史后台刷新注入前 isCurrent(epoch)，过期结果直接丢弃。
// 纯状态、可注入，node:test 直测；main.js / chat.jsx 只做接线。
export function createLandingCoordinator() {
  let epoch = 0;
  let covered = false;
  let serverId = null;
  let sessionId = null;

  return {
    /** 开始一次落地：递增 epoch、盖遮罩、记住目标。返回本次落地令牌。 */
    begin(nextServerId, nextSessionId) {
      epoch += 1;
      covered = true;
      serverId = nextServerId ?? null;
      sessionId = nextSessionId ?? null;
      return { epoch, serverId, sessionId };
    },

    /** 挂载完成后揭盖：只有仍是最新的那次落地能揭。返回这次是否真的揭了。 */
    reveal(e) {
      if (e !== epoch || !covered) return false;
      covered = false;
      return true;
    },

    /** 异步结果（历史回包等）是否还属于当前落地。过期一律丢弃。 */
    isCurrent(e) {
      return e === epoch;
    },

    currentEpoch() {
      return epoch;
    },

    isCovered() {
      return covered;
    },

    /** 当前落地的目标，供顶栏/底栏/右栏读同一份，不再各自猜。 */
    target() {
      return { serverId, sessionId, epoch };
    },
  };
}
