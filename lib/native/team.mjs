// 智能体团队（宿主 dsh-agent-team 服务）的插件侧读写。
//
// 宿主把团队开关存成会话级状态：根会话 append `team/mode`，读出来的地方是会话投影
// `agentTeam.enabled`。原生壳不加载 DSH 网页，拿不到宿主的模型菜单，所以开关要由
// 插件侧转调：sessionId → 根会话 Agent → TeamService.isEnabled / setEnabled。
//
// 契约（宿主 src/index.ts）：setEnabled(agent, enabled) 只认根会话，子会话调用会抛
// TEAM_LEAD_REQUIRED；宿主没装团队服务时 ctx.get('agentTeams') 为空——此时回
// available:false，壳隐藏入口、图标不画，绝不能把建会话或模型面板打成失败。

/** 服务按需解析：apply 时宿主未必挂好，抓一次引用会永远是 undefined。 */
function serviceOf(ctx, name) {
  if (typeof ctx?.get === 'function') {
    const got = ctx.get(name);
    if (got) return got;
  }
  return ctx?.[name] ?? null;
}

/** 没装团队服务时的统一答复：调用方据此隐藏入口。 */
const UNAVAILABLE = Object.freeze({ available: false, enabled: false });

/**
 * sessionId → 会话 Agent。
 * resolveAgent 与模型选择同一条路（宿主 0.2.x 首选），旧宿主回退 agents.get。
 * 解析不到返回 null，由调用方决定算「不可用」还是重试。
 */
export async function resolveSessionAgent(ctx, sessionId) {
  const controller = serviceOf(ctx, 'sessionController');
  if (typeof controller?.resolveAgent === 'function') {
    try {
      const resolved = await controller.resolveAgent(sessionId);
      const agent = resolved?.agent ?? resolved?.value?.agent ?? null;
      if (agent) return agent;
    } catch { /* 落到 agents.get：新会话刚建出来时这条路可能还没就绪 */ }
  }
  const agents = serviceOf(ctx, 'agents');
  if (typeof agents?.get === 'function') {
    try {
      return agents.get(sessionId) ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 读团队开关。
 * @returns {Promise<{available:boolean, enabled:boolean}>} available=false 表示宿主没有能力，不是「关着」。
 */
export async function readTeamState(ctx, sessionId) {
  const team = serviceOf(ctx, 'agentTeams');
  if (!team || typeof team.isEnabled !== 'function') return { ...UNAVAILABLE };
  // 能力是否存在只看服务在不在；Agent 暂时解析不到只说明这一刻读不到状态，
  // 不能把开关一起藏掉（会话刚建出来时宿主还没挂 Agent 是常见时序）。
  const agent = await resolveSessionAgent(ctx, sessionId);
  if (!agent) return { available: true, enabled: false };
  try {
    return { available: true, enabled: team.isEnabled(agent) === true };
  } catch {
    // 读失败按「关着」画，不把整块模型面板打成错误。
    return { available: true, enabled: false };
  }
}

/**
 * 写团队开关。
 * @param {boolean} enabled 目标状态。
 * @returns {Promise<{available:boolean, enabled:boolean}>}
 * @throws 宿主拒绝（含 TEAM_LEAD_REQUIRED）或服务缺失（team-unavailable）时抛错，
 *         由能力端点归一成 ok:false 交回原生壳。
 */
export async function setTeamState(ctx, sessionId, enabled) {
  const team = serviceOf(ctx, 'agentTeams');
  if (!team || typeof team.setEnabled !== 'function') {
    throw Object.assign(new Error('宿主没有智能体团队服务'), { code: 'team-unavailable' });
  }
  const agent = await resolveSessionAgent(ctx, sessionId);
  if (!agent) {
    throw Object.assign(new Error('找不到会话对应的 Agent'), { code: 'session-not-found' });
  }
  await team.setEnabled(agent, enabled === true);
  return { available: true, enabled: enabled === true };
}

/** 等待若干毫秒；新建会话时用它等宿主把 Agent 挂出来。 */
function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 新建会话后默认开启团队。
 *
 * 调用时机是宿主 sessionController.create 返回之后：Agent 可能还没挂出来（创建是异步的），
 * 所以解析不到时不立刻放弃，隔一小段时间重试几次。最终失败只记日志——建会话本身已经成功，
 * 不能因为团队开关把这次新建判成失败。
 *
 * @param {object} ctx 插件上下文。
 * @param {string} sessionId 刚建出来的会话。
 * @param {{warn?:(msg:string)=>void}} [log]
 * @returns {Promise<{available:boolean, enabled:boolean}>}
 */
export async function enableTeamForSession(ctx, sessionId, log = null, { attempts = 5, delayMs = 80 } = {}) {
  const team = serviceOf(ctx, 'agentTeams');
  if (!team || typeof team.setEnabled !== 'function') return { ...UNAVAILABLE };
  try {
    let agent = null;
    for (let i = 0; i < attempts && !agent; i += 1) {
      if (i > 0) await wait(delayMs);
      agent = await resolveSessionAgent(ctx, sessionId);
    }
    if (!agent) {
      log?.warn?.(`dsh-pocket: 新会话没有 Agent，跳过智能体团队默认开启 | skip team default: ${sessionId}`);
      return { available: true, enabled: false };
    }
    await team.setEnabled(agent, true);
    return { available: true, enabled: true };
  } catch (err) {
    log?.warn?.(`dsh-pocket: 新会话默认开启智能体团队失败 | team default failed：${err?.message ?? err}`);
    return { available: true, enabled: false };
  }
}
