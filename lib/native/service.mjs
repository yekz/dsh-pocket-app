// 原生端点的宿主服务解析：cordis ctx 对未列入 inject 清单的属性会**抛**
// `cannot get property "X" without inject`，不是返回 null（PITFALLS §5.18，
// 2026-11-21 Node 端复发：native/history.mjs 裸调 ctx.get('apiProxy') 把
// dsh web 进程打成 fatal load failure）。
//
// 与 lib/history-replay.mjs / live.mjs 里各写一份的 serviceOf 不同，这里必须
// 吞掉 get 的异常再退回直接属性访问——否则 `?? ctx[name]` 兜底根本没有机会执行。
// 两者都取不到时回 null，由调用方按各自语义降级（history 空轮次 / send、cancel 503）。

/**
 * @param {object|null} ctx 插件上下文（真实宿主里是 cordis 的 ctx）
 * @returns {(name:string)=>object|null} 按需解析宿主服务，取不到回 null，绝不抛
 */
export function serviceOf(ctx) {
  return (name) => {
    if (typeof ctx?.get === 'function') {
      try {
        const got = ctx.get(name);
        if (got) return got;
      } catch { /* 未 inject 的服务：退回直接属性访问 */ }
    }
    // 2026-11-20T17-54 复发点：cordis ctx 是 Proxy，ctx[name] 属性访问与
    // ctx.get(name) 一样会抛 inject 错——上一版这道没包 try/catch，成了漏网之鱼。
    // 两道都吞掉后回 null，由调用方降级，绝不让异常冒泡到代理请求处理器。
    try {
      return ctx?.[name] ?? null;
    } catch {
      return null;
    }
  };
}
