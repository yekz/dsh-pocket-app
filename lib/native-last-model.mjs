// 原生模式「上次选的模型」：记住用户在模型弹层里主动点选的那一条，
// 加号新建会话时写到新会话上。
//
// 持久状态落在当前电脑插件的 settings.json 的 lastNativeModel。手机按机器把请求送到那台电脑的
// 插件，所以多台电脑各存一份，不按手机 App 另开一份状态。
// 采用过的会话另在进程内
// 记一份，只用于 models.list 回读时把 current 换回这条选择。0.2.x 宿主的目录接口
// 回退全局默认，不读会话自己的投影，光靠回读会把新会话 chip 显示成宿主默认。

import { lastNativeModel, setLastNativeModel } from './settings.mjs';
import { selectModelForSession } from './native/capabilities.mjs';

/** 进程内采用表上限。超出就丢最早的，避免插件长跑时无界增长。 */
const MAX_APPLIED = 256;

const applied = new Map();

function isField(value, max = 200) {
  return typeof value === 'string' && value.length > 0 && value.length <= max
    && !/[\u0000-\u001f\u007f]/.test(value);
}

/** 只接受能在宿主模型选择里用的可见字符串，拒绝控制字符和超长字段。 */
export function validModelPick(pick) {
  if (!pick || typeof pick !== 'object') return false;
  if (!isField(pick.provider) || !isField(pick.model)) return false;
  if (pick.reasoningEffort !== undefined && !isField(pick.reasoningEffort, 64)) return false;
  return true;
}

function cleanPick(pick) {
  if (!validModelPick(pick)) return null;
  const clean = { provider: pick.provider, model: pick.model };
  if (pick.reasoningEffort) clean.reasoningEffort = pick.reasoningEffort;
  return clean;
}

function markApplied(sessionId, pick) {
  if (!isField(sessionId)) return;
  applied.delete(sessionId);
  applied.set(sessionId, pick);
  while (applied.size > MAX_APPLIED) applied.delete(applied.keys().next().value);
}

/**
 * 造一份上次模型状态。两条原生端点共用同一个实例，采用表才会互通。
 * @param {object} ctx 插件上下文，传给宿主的模型选择桥
 * @param {{warn?:Function}} [log]
 */
export function createNativeLastModel(ctx, log = null) {
  const last = () => cleanPick(lastNativeModel());
  const currentFor = (sessionId) => applied.get(sessionId) ?? null;

  function adopt(sessionId, pick) {
    const clean = cleanPick(pick);
    if (!clean) return null;
    setLastNativeModel(clean);
    markApplied(sessionId, clean);
    return clean;
  }

  async function applyTo(sessionId) {
    const pick = last();
    if (!pick || !isField(sessionId)) return null;
    try {
      await selectModelForSession(ctx, sessionId, pick, log);
      markApplied(sessionId, pick);
      return pick;
    } catch (err) {
      // 建会话已经成功，应用失败只记日志：不能让抽屉少一行，也不能把没写成功的会话标成已采用。
      log?.warn?.(`dsh-pocket: 新会话沿用上次模型失败 | ${err?.message ?? err}`);
      return null;
    }
  }

  return { last, currentFor, adopt, applyTo };
}
