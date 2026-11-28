// 原生端点的宿主服务解析：cordis ctx 对未列入 inject 清单的属性会**抛**
// `cannot get property "X" without inject`，不是返回 null（PITFALLS §5.18，
// 2026-11-21 Node 端复发：native/history.mjs 裸调 ctx.get('apiProxy') 把
// dsh web 进程打成 fatal load failure）。
//
// 这里必须吞掉 get 的异常再退回直接属性访问——否则 `?? ctx[name]` 兜底根本没有机会执行。
// 两者都取不到时回 null，由调用方按各自语义降级（history 空轮次 / send、cancel 503）。
// 所有 lib 端点共用本实现（live / archive / sessions / native/*），见 ADR-011。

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

/**
 * 宿主 0.2.x 的统一调用口：`typertGateway.invoke({namespace, method, args, signal})`。
 *
 * 0.2.0 删掉了 `apiProxy` 服务（宿主 RPC 全走网关），原生端点的 send/cancel 之前只认
 * apiProxy，于是桌面宿主上恒回 503 prompt-unavailable。这里按宿主 wire 名直调网关：
 * args 必须是 descriptor 的**确切**形状（少一层 `request` 会被回 400 arguments-invalid）。
 *
 * @param {object|null} ctx 插件上下文
 * @returns {(namespace:string, method:string, args:object)=>Promise<any>} 未注入网关时抛 gateway-unavailable
 */
export function gatewayOf(ctx) {
  const svc = serviceOf(ctx);
  return async (namespace, method, args) => {
    const gateway = svc('typertGateway');
    if (typeof gateway?.invoke !== 'function') {
      throw Object.assign(new Error('宿主网关不可用'), { code: 'gateway-unavailable' });
    }
    const request = { namespace, method, args, signal: new AbortController().signal };
    // connection 可能未注入：取 peer 抛错不该连累整次调用。
    try {
      const peer = svc('connection')?.browserPeer;
      if (peer && typeof peer === 'object') request.peer = peer;
    } catch { /* 没有 peer 就用裸请求 */ }
    return gateway.invoke(request);
  };
}

/**
 * 拆宿主回执信封：{result:{ok:true,value}} → value；{result:{ok:false,error}} → 抛带 code 的错误。
 * 网关直调的回执同样是这个形状，所以 send/cancel 共用一份。
 * @param {any} resp 宿主回执
 * @returns {any} 信封里的 value
 */
export function unwrapEnvelope(resp) {
  const result = resp?.result;
  if (result && result.ok === false) {
    const error = result.error ?? {};
    const wrapped = new Error(error.message || '宿主调用失败');
    wrapped.code = error.code || 'host-error';
    throw wrapped;
  }
  if (result && 'ok' in result) return result.value ?? null;
  return resp;
}

