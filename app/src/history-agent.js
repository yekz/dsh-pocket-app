// 历史注入的时机修复 + 首屏提速。
//
// 背景一（时机）：CopilotKit core 在首次 connectAgent 时无条件 `agent.setMessages([])`
// （node_modules/@copilotkit/core/dist/index.mjs 约 4430 行，isFreshRestore 分支）。
// chat.jsx 原来在挂载 React 之前发 historyOnly 请求、拿到就 setMessages——
// 这一次注入必然被随后的清空覆盖，所以「历史会话流不渲染」。
//
// 背景二（速度）：旧实现在 connectAgent 里 `await loadHistory()`，首屏要等一次
// 完整网络往返（几百毫秒到 2 秒）。super.connectAgent 其实不发网络（HttpAgent
// 只 override run()，connect() 未实现被吞），等待全在 loadHistory 这一跳。
//
// 修复（两段式注入）：
//   ① super 返回（清空已发生）后，同步注入缓存 getCached()——0 网络，首屏立刻有内容；
//   ② 网络刷新 loadHistory() 放后台，返回后整体覆盖，并 saveCached() 回写。
// 两段都在清空之后，语义正确；刷新失败保留缓存，不挡连接也不挡发消息。
//
// AgentClass 由调用方显式传入（chat.jsx 传 HttpAgent，单测传假类），
// 这样本模块不 import React/CopilotKit，node:test 可以直接跑。

export function createHistoryAgent({ AgentClass, url, fetchImpl, loadHistory, getCached, saveCached, retryDelays, isCurrent }) {
  // 落地代次：切会话后旧会话的历史回包若晚到，不能覆盖新会话的页面。
  // main.js 把 openChatView 的 epoch 包成 isCurrent 传进来；没有就默认永远当前。
  const stillCurrent = typeof isCurrent === 'function' ? isCurrent : () => true;
  if (typeof AgentClass !== 'function') {
    throw new Error('history-agent: 需要底层 Agent 构造器');
  }
  // 隧道抖动时会话历史的 remote.mux 流会被掐断。失败一次就放弃会让红字一直挂着，
  // 所以按退避重试几次。默认 0.5/1.5/3 秒；测试传 0 延迟避免真等。
  const delays = Array.isArray(retryDelays) ? retryDelays : [500, 1500, 3000];

  const readCached = () => {
    try {
      const cached = typeof getCached === 'function' ? getCached() : null;
      return Array.isArray(cached) && cached.length ? cached : null;
    } catch {
      return null;
    }
  };

  class HistoryAgent extends AgentClass {
    async connectAgent(input, subscriber) {
      const result = await super.connectAgent(input, subscriber);

      // 第一段：同步注入缓存（无 I/O）。CopilotKit 的清空发生在 super 之前，
      // 这是清空后的第一次写入，首屏立刻看到上次的历史。
      const cached = readCached();
      if (cached) this.setMessages(cached);

      // 第二段：网络刷新走后台，不 await。返回后整体覆盖（不是 merge），
      // 最终态与后端一致。失败按退避重试，都失败才保留缓存（不影响连接与发消息）。
      const refresh = async () => {
        let lastErr;
        for (let i = 0; i <= delays.length; i += 1) {
          try {
            return await loadHistory();
          } catch (err) {
            lastErr = err;
            if (i < delays.length) {
              await new Promise((r) => setTimeout(r, delays[i]));
            }
          }
        }
        throw lastErr;
      };
      Promise.resolve()
        .then(refresh)
        .then((fresh) => {
          // 过期落地的结果直接丢弃：否则切到 B 会话后，A 会话慢到的刷新会把 B 的
          // 消息盖掉，表现为「当前会话不加载，切别条才显示」。
          if (!stillCurrent()) return;
          if (!Array.isArray(fresh) || !fresh.length) return;
          this.setMessages(fresh);
          try { saveCached?.(fresh); } catch { /* 写缓存失败不影响显示 */ }
        })
        .catch(() => {
          /* 重试都失败：保留缓存，不影响连接与发消息 */
        });

      return result;
    }
  }

  return new HistoryAgent({ url, fetch: fetchImpl });
}
