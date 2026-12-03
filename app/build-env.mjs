// 构建环境位校验：漏配的东西不在这里拦住，就会一路打出一个「能装、能开，
// 点检查更新却永远说没配服务器」的包，装完才发现，代价是一次发版。
//
// 纯函数，给 app/vite.config.mjs 用。Rust 侧同口径的解析见 app/src-tauri/build_env.rs。

/**
 * @param {Record<string, unknown>} env vite loadEnv 的产物
 * @returns {string} 空串 = 没问题；否则是给人看的、能照做的报错
 */
export function updateUrlProblem(env = {}) {
  const url = String(env?.VITE_UPDATE_URL ?? '').trim();
  if (!url) {
    return (
      '构建缺少 VITE_UPDATE_URL：把 app/.env.example 复制成 app/.env 填上更新清单地址' +
      '（例如 https://dsh-pocket.chonghuo.vip/update.json），' +
      '或用 VITE_UPDATE_URL=… npm --prefix app run build 临时给。'
    );
  }
  if (!/^https?:\/\//i.test(url)) {
    return `VITE_UPDATE_URL 不是 http(s) 地址：${url}`;
  }
  return '';
}
