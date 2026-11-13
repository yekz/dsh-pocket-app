import { defineConfig, loadEnv } from 'vite';
import { updateUrlProblem } from './build-env.mjs';

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // 少了这一条，打出来的包「检查更新」永远显示「还没配置更新服务器」——
  // 而且它不报错、不影响启动，只有真去点更新才发现，所以在这里拦住。
  // 判据与文案在 app/build-env.mjs（有测试锁着）。
  if (command === 'build') {
    const problem = updateUrlProblem(env);
    if (problem) throw new Error(problem);
  }
  return {
    clearScreen: false,
    server: { port: 1420, strictPort: true },
    build: { target: 'chrome100', outDir: 'dist', emptyOutDir: true },
  };
});
