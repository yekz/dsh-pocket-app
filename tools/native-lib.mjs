// 原生库体检：0.3.57 那次是裸跑 cargo build --release 打出来的 dev 模式 .so
// （5,862,304 B，前端资源没编进二进制），装上只有一行红字
// 「Failed to request http://localhost:1420/」。这个判据不用装机就能看出来：
// 生产包的 .so 里搜得到内嵌的前端入口文件，dev 包的搜不到。
//
// 纯函数，给 tools/clean-build.mjs --collect 用，也给自己上测试用。

// tauri 把 app/dist/ 整个塞进二进制，入口是 vite 的 assets/index-<hash>.js
const FRONTEND_ENTRY = /assets\/index-[A-Za-z0-9_-]{6,}\.js/;

const asText = (buf) => (typeof buf === 'string' ? buf : Buffer.from(buf ?? '').toString('latin1'));

/** @param {Buffer|string} buf 原生库字节 */
export function hasEmbeddedFrontend(buf) {
  return FRONTEND_ENTRY.test(asText(buf));
}

/**
 * @param {Buffer|string} buf 原生库字节
 * @returns {string} 空串 = 是生产包；否则说明为什么不能发
 */
export function devModeProblem(buf) {
  if (hasEmbeddedFrontend(buf)) return '';
  return (
    '这个原生库是 dev 模式：前端资源没编进去，装上只会看到「Failed to request http://localhost:1420/」。' +
    '用 npx tauri android build --apk --target aarch64 重打（别裸跑 cargo build --release），' +
    '再把 target/aarch64-linux-android/release/libdsh_pocket_app_lib.so 拷回 jniLibs/arm64-v8a/。'
  );
}
