import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // 少了这一条，打出来的包「检查更新」永远显示「还没配置更新服务器」——
  // 而且它不报错、不影响启动，只有真去点更新才发现，所以在这里拦住。
  if (command === 'build' && !env.VITE_UPDATE_URL) {
    throw new Error(
      '构建缺少 VITE_UPDATE_URL：把 app/.env.example 复制成 app/.env 填上更新清单地址' +
        '（例如 https://dsh-pocket.chonghuo.vip/update.json），' +
        '或用 VITE_UPDATE_URL=… npm --prefix app run build 临时给。',
    );
  }
  return {
    clearScreen: false,
    server: { port: 1420, strictPort: true },
    build: { target: 'chrome100', outDir: 'dist', emptyOutDir: true },
  };
});
